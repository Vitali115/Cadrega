/**
 * When a started chat fails, and how its starter goes on with it: the failure
 * said with what can work, the same chat on another model, provider or account,
 * a fork of a started chat, a score whose failed task recovers, and the
 * accounts' headroom before a start (docs/orchestra.md, «Quando una chat
 * fallisce»). The owner, after the first real use (14 November 2026): "If a
 * chat fails I do not want it to pass from one account to another by itself."
 */
import { expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  orchestraSettingsSchema,
  type Push,
  type TurnFailure,
  type UsageSnapshot,
} from "@cadrega/contracts";
import { orchestraInstruction, ORCHESTRA_TOOL_DEFINITIONS } from "./orchestra-mcp";
import { ProviderFailure } from "../../providers/src/failure";
import { TurnEmitter, type ProviderContext } from "../../providers/src/types";
import { WorkspaceService } from "../../workspace/src/service";
import { git } from "../../workspace/src/git";
import type { Engine } from "./engine";
import {
  cleanup,
  open,
  setup,
  chat,
  page,
  executions,
  say,
  until,
  idle,
  children,
  texts,
  model,
  held,
  task,
  accounts,
  THREE,
  opusOnAll,
  fails,
  STORAGE,
  type Fake,
} from "./orchestra.harness";

/* ------------------------------------------------------------ Helpers */

const HOUR = 3_600_000;
/** A failure as a provider reports it (docs/limits.md). */
const failure = (
  kind: TurnFailure["class"],
  message: string,
  more: Partial<TurnFailure> = {},
): TurnFailure => ({
  class: kind,
  message,
  evidence: "structured",
  retryable: kind === "rate_limit" || kind === "transport",
  ...more,
});
/** A turn that binds a native session, so it can be taken up again. */
const session = (c: ProviderContext, nativeId: string) =>
  c.emit({
    type: "session",
    conversationId: c.conversationId,
    provider: c.provider,
    nativeId,
    watermark: 0,
  });
/** What the app last read of the accounts' limits, as the engine holds it. */
const usage = (snapshot: UsageSnapshot) => ({
  usage: {
    snapshot: () => snapshot,
    listeners: new Set(),
    turnEnded() {},
    observe() {},
  },
});
const limits = (
  windows: Array<{
    id: string;
    kind: "session" | "weekly";
    usedPercent: number;
    resetsAt?: number;
  }>,
) => ({ checkedAt: Date.now(), source: "live" as const, windows });
const snapshotOf = (
  rows: Record<string, ReturnType<typeof limits>>,
): UsageSnapshot => ({
  accounts: Object.entries(rows).map(([instanceId, l]) => ({
    instanceId,
    provider: instanceId.split(":")[0] as "claude" | "codex",
    limits: l,
    tokens: null,
  })),
  scannedAt: null,
  scanning: false,
  timeZone: "Europe/Rome",
});
const clockOf = (at: number) =>
  new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/* ------------------------------------------------------------- R1 */

it("says why a chat failed and what can work, and a usage limit keeps it on its account: a plain send, a wake and a restart run it there again", async () => {
  const root = await mkdtemp(join(tmpdir(), "cadrega-orchestra-"));
  const settings = orchestraSettingsSchema.parse({ enabled: true, parallel: 8 });
  const reset = Date.now() + 2 * HOUR + 5 * 60_000;
  const snapshot = snapshotOf({
    "claude:lavoro": limits([
      { id: "five_hour", kind: "session", usedPercent: 100, resetsAt: reset },
    ]),
  });
  const extra = { ...accounts(THREE), catalog: opusOnAll, ...usage(snapshot) };
  const seen: ProviderContext[] = [];
  let hang = false;
  let engine!: Engine;
  let started: any, told = "", listed: any, other: any, sent: any, presence: any;
  const adapter = async (c: ProviderContext, o: Fake) => {
    seen.push(c);
    const t = task(c);
    if (c.text === "delega") {
      started = await o.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito a",
        provider: "claude",
        model: "opus",
        account: "claude:lavoro",
      });
      return say(c, "ok", "Avviata.");
    }
    if (t === "compito a") {
      session(c, "native-a");
      throw new ProviderFailure(
        failure("usage_limit", "You've hit your limit · resets 6pm", { resetAt: reset }),
      );
    }
    if (c.text.includes("[Orchestra:") && c.text.includes("usage limit")) {
      told = c.text;
      listed = await o.call(c.conversationId, "orchestra_list", {});
      presence = await executions(engine, c.conversationId);
      // Another chat now: the choice of an account is for new chats only.
      other = await o.call(c.conversationId, "orchestra_start", {
        key: "b",
        title: "B",
        prompt: "compito b",
        provider: "claude",
        model: "opus",
      });
      sent = await o.call(c.conversationId, "orchestra_send", { to: "a", text: "riprova" });
      return say(c, "ok", "Riprovo.");
    }
    if (t === "compito b") return say(c, "r", "fatto b");
    if (t === "riprova") {
      session(c, "native-a");
      // It starts a chat of its own and ends its turn: it is woken with that answer.
      await o.call(c.conversationId, "orchestra_start", { key: "n", title: "N", prompt: "compito n" });
      return say(c, "w", "Aspetto n.");
    }
    if (t === "compito n") return say(c, "r", "fatto n");
    if (c.text.includes("[Orchestra:") && c.text.includes("fatto n"))
      return say(c, "r", "fatto a");
    if (c.text.includes("[Orchestra:") && c.text.includes("fatto a")) {
      // Its next turn hangs until the app quits.
      hang = true;
      await o.call(c.conversationId, "orchestra_send", { to: "a", text: "ancora" });
      return say(c, "ok", "Ancora.");
    }
    if (t === "ancora" || c.text.includes("Cadrega was restarted")) {
      session(c, "native-a");
      if (hang)
        await new Promise((_, reject) =>
          c.signal.addEventListener("abort", () => reject(new Error("closed"))),
        );
      return say(c, "r", "fatto dopo il riavvio");
    }
    say(c, "ok", "Visto.");
  };
  const first = await open(root, adapter, settings, extra);
  engine = first.engine;
  const parent = await chat(first.engine, root, "claude");
  await first.engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(
    () => texts(seen, parent.id).some((x) => x.includes("fatto a")),
    "a's answer after the wake",
  );
  const a = children(first.engine, parent.id).find((c) => c.orchestra!.key === "a")!;
  const turnsOf = (id: string) => seen.filter((c) => c.conversationId === id);

  // A named account the app last read as used up is taken, with a note.
  expect(started.started[0].limit).toContain(
    'Account "Lavoro" is out of its limit as the app last read it (5-hour limit exhausted until ',
  );
  // The message: the class in plain words, the account, the clock time and how long from now, what can work.
  expect(told).toContain('failed: the usage limit of its account "Lavoro" is reached; it resets at ');
  expect(told).toContain(`${clockOf(reset)} local time (in 2h `);
  expect(told).toContain("You've hit your limit");
  expect(told).toContain(
    'It stays on that account: nothing moves it by itself. orchestra_send goes on there once the limit has reset or the person has added credit; orchestra_send with provider or account (or a model the limit does not cover) goes on in the same chat elsewhere; orchestra_start with context fork and from "a" starts a copy of it on another model.',
  );
  // The list and the summaries say it too.
  const row = listed.chats.find((c: any) => c.key === "a");
  expect(row).toMatchObject({ state: "failed", account: "Lavoro" });
  expect(row.failure).toContain('the usage limit of its account "Lavoro" is reached');
  expect(row.go_on).toContain("It stays on that account");
  expect(presence.find((e: any) => e.chat?.id === a.id).chat.failure).toMatchObject({
    class: "usage_limit",
    resetAt: reset,
  });
  // A plain send goes on there, and says the account is out of its limit as last read.
  expect(sent.limit).toContain('Its account "Lavoro" is out of its limit');
  expect(other.started[0].account).toBe("Personale");

  // Every turn of the chat that exists ran on its own account: the first, the plain send, the wake.
  const own = turnsOf(a.id).slice(0, 3).map((c) => c.claudeLaunch?.instanceId);
  expect(own).toEqual(["claude:lavoro", "claude:lavoro", "claude:lavoro"]);

  // And after a restart cut its next turn, it goes on there again.
  await until(
    () =>
      turnsOf(a.id).length === 4 &&
      first.engine.runs.has(a.id) &&
      !first.engine.runs.has(parent.id),
    "a's turn that the restart cuts",
  );
  await first.engine.close();
  first.db.close();
  hang = false;
  const second = await open(root, adapter, settings, extra);
  engine = second.engine;
  cleanup.push(async () => {
    await second.engine.close();
    second.db.close();
    await rm(root, { recursive: true, force: true });
  });
  await until(
    () => turnsOf(a.id).some((c) => c.text.includes("Cadrega was restarted")),
    "a to go on after the restart",
  );
  await idle(second.engine);
  expect(turnsOf(a.id).at(-1)!.claudeLaunch?.instanceId).toBe("claude:lavoro");
  expect(second.engine.conversations.get(a.id)!.providerInstanceId).toBe("claude:lavoro");
});

it("says each class of failure in plain words, with the one thing that can work for it", async () => {
  let finished: any[] = [];
  const kinds: Record<string, TurnFailure | undefined> = {
    auth: failure("auth", "Invalid API key · Please run /login"),
    rate: failure("rate_limit", "Overloaded"),
    rete: failure("transport", "socket hang up"),
    pieno: failure("context_limit", "prompt is too long"),
    altro: failure("provider", "Internal server error"),
    nudo: undefined,
  };
  const { engine, root } = await setup(
    async (c, o) => {
      const t = task(c);
      if (c.text === "delega") {
        for (const key of Object.keys(kinds))
          await o.call(c.conversationId, "orchestra_start", {
            key,
            title: key,
            prompt: `compito ${key}`,
            provider: "claude",
            model: "opus",
            account: "claude:lavoro",
          });
        const waited = await o.call(c.conversationId, "orchestra_wait", { seconds: 10 });
        finished = waited.finished;
        return say(c, "ok", "Visto.");
      }
      const key = t.replace("compito ", "");
      if (key in kinds) {
        const f = kinds[key];
        throw f ? new ProviderFailure(f) : new Error("il processo è morto");
      }
      say(c, "ok", "Visto.");
    },
    { parallel: 8 },
    { ...accounts(THREE), catalog: opusOnAll },
  );
  const parent = await chat(engine, root, "claude");
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => finished.length === 6, "the six failures");
  await idle(engine);
  const of = (key: string) => finished.find((f) => f.key === key);
  expect(of("auth").failure).toBe(
    'its account "Lavoro" needs the person: a sign-in or billing problem (Settings › Providers)',
  );
  expect(of("auth").go_on).toContain("Nothing runs there until the person fixes it");
  expect(of("rate").failure).toContain("a rate limit, not its quota");
  expect(of("rate").go_on).toContain("A plain retry can work: orchestra_send goes on there");
  expect(of("rete").failure).toBe("the connection to the provider broke");
  expect(of("rete").go_on).toContain("A plain retry can work");
  expect(of("pieno").failure).toBe("it no longer fits its model's context window");
  expect(of("pieno").go_on).toContain("a model that has a larger window");
  expect(of("altro").failure).toBe("the provider reported an error");
  // A turn with no class from its provider says no class, and still what can be done.
  expect(of("nudo").failure).toBeUndefined();
  expect(of("nudo").answer).toContain("il processo è morto");
  expect(of("nudo").go_on).toContain("orchestra_send goes on there");
});

/* ------------------------------------------------------------- R2 */

const CATALOG = async () => ({
  errors: {},
  models: [
    model("codex", "gpt", undefined, ["low", "high"], true),
    model("claude", "opus", undefined, ["low", "high"], true),
    model("claude", "sonnet", undefined, ["low", "high"]),
    model("claude", "opus", "claude:lavoro", ["low", "high"], true),
    model("claude", "opus", "claude:chiave", ["low", "high"], true),
  ],
});

it("goes on with a failed chat in the same chat on another model or provider, checked as a start is, and its row and summaries follow", async () => {
  const gates = new Map<string, () => void>();
  const errors: string[] = [];
  const seen: ProviderContext[] = [];
  let toSonnet: any, toCodex: any, listed: any;
  const { engine, root, pushes } = await setup(
    async (c, o) => {
      seen.push(c);
      const t = task(c);
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", {
          key: "a",
          title: "A",
          prompt: "compito a",
          provider: "claude",
          model: "opus",
          effort: "high",
          account: "claude:default",
        });
        await o.call(c.conversationId, "orchestra_start", {
          key: "w",
          title: "W",
          prompt: "compito w",
          provider: "claude",
          model: "opus",
          account: "claude:default",
        });
        return say(c, "ok", "Avviate.");
      }
      if (t === "compito a") {
        session(c, "native-a");
        throw new ProviderFailure(failure("rate_limit", "Overloaded"));
      }
      if (t === "compito w") {
        await held(c, gates, "w");
        return say(c, "r", "fatto w");
      }
      if (c.text.includes("[Orchestra:") && c.text.includes("Overloaded")) {
        const send = (more: Record<string, unknown>) =>
          o.call(c.conversationId, "orchestra_send", { to: "a", text: "continua", ...more });
        errors.push(
          await fails(o.call(c.conversationId, "orchestra_send", { to: "w", text: "x", model: "sonnet" })),
          await fails(send({ model: "nessuno" })),
          await fails(send({ effort: "max" })),
          await fails(send({ account: "claude:chiave" })),
          await fails(send({ provider: "nessuno" })),
        );
        toSonnet = await send({ model: "sonnet", effort: "low", text: "continua su sonnet" });
        gates.get("w")?.();
        return say(c, "ok", "Su sonnet.");
      }
      if (t === "continua su sonnet") return say(c, "r", "fatto su sonnet");
      if (c.text.includes("[Orchestra:") && c.text.includes("fatto su sonnet")) {
        toCodex = await o.call(c.conversationId, "orchestra_send", {
          to: "a",
          text: "continua su codex",
          provider: "codex",
        });
        return say(c, "ok", "Su codex.");
      }
      if (t === "continua su codex") return say(c, "r", "fatto su codex");
      if (c.text.includes("[Orchestra:") && c.text.includes("fatto su codex")) {
        listed = await o.call(c.conversationId, "orchestra_list", { of: ["a"] });
        return say(c, "ok", "Visto.");
      }
      say(c, "ok", "Visto.");
    },
    { parallel: 8 },
    { ...accounts(THREE), catalog: CATALOG },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => listed, "the list after the chat went on on codex");
  await idle(engine);
  const a = children(engine, parent.id).find((c) => c.orchestra!.key === "a")!;
  const turns = seen.filter((c) => c.conversationId === a.id);

  // Refusals in plain words, with the valid ones; one at work is not changed.
  expect(errors[0]).toContain('"w" is at work: stop it first (orchestra_stop), or send without provider, model, effort and account');
  expect(errors[1]).toContain('claude has no model "nessuno"');
  expect(errors[2]).toContain('opus has no effort "max". It has: low, high');
  expect(errors[3]).toContain('Account "claude:chiave" cannot run started chats: it is an API key');
  expect(errors[4]).toContain('No chat can be started on "nessuno"');

  // Same provider and account, another model: the native session goes on.
  expect(toSonnet).toMatchObject({ runs_on: "claude sonnet (low), account Personale" });
  expect(toSonnet.kept).toContain("The same provider and account: it keeps its native session");
  expect(turns[1]).toMatchObject({ model: "sonnet", effort: "low", provider: "claude" });
  expect(turns[1]!.session?.nativeId).toBe("native-a");
  expect(turns[1]!.claudeLaunch?.instanceId).toBe("claude:default");

  // Another provider: a fresh session that reads the chat's earlier turns, under the starter's permissions.
  expect(toCodex.runs_on).toBe("codex gpt");
  expect(toCodex.kept).toContain("its next turn starts a session there that reads its earlier turns through the history CLI");
  expect(turns[2]).toMatchObject({ provider: "codex", model: "gpt", permissionMode: "fullAccess" });
  expect(turns[2]!.session).toBeFalsy();
  // What it missed comes as a session bridge at the head of its turn's text, from an archive that can
  // give one (session-bridge.engine.test.ts); the instruction has no sequence line any more (D6).
  expect(turns[2]!.instruction).not.toContain("Cadrega sequence");

  // The list, the summaries and the row of the new turn follow.
  expect(listed.chats[0]).toMatchObject({ key: "a", provider: "codex", model: "gpt", state: "completed" });
  const summary = (await executions(engine, parent.id)).find((e) => e.chat?.id === a.id)!;
  expect(summary.chat).toMatchObject({ provider: "codex", model: "gpt" });
  const rows = (await page(engine, parent.id)).filter(
    (item) => item.activity?.kind === "agent" && item.activity.agentId === a.id,
  );
  expect(rows.map((r) => r.provider)).toEqual(["claude", "claude", "codex"]);

  // The person changes the chat's model from its own composer: the starter's summaries follow at once.
  const before = pushes.length;
  await engine.request({
    method: "conversation.configure",
    conversationId: a.id,
    provider: "codex",
    model: "gpt-mini",
  });
  await until(
    () =>
      pushes
        .slice(before)
        .some(
          (p: Push) =>
            p.type === "executions" &&
            p.conversationId === parent.id &&
            p.executions.some((e) => e.chat?.id === a.id && e.chat.model === "gpt-mini"),
        ),
    "the starter's summaries to say the new model",
  );
});

it("changes what a chat still queued for its first turn starts on, and a score task not started", async () => {
  const gates = new Map<string, () => void>();
  const seen: ProviderContext[] = [];
  let queued: any, toTask: any;
  const { engine, root } = await setup(
    async (c, o) => {
      seen.push(c);
      const t = task(c);
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", { key: "w", title: "W", prompt: "compito w" });
        await o.call(c.conversationId, "orchestra_start", { key: "q", title: "Q", prompt: "compito q" });
        queued = await o.call(c.conversationId, "orchestra_send", {
          to: "q",
          text: "e poi questo",
          provider: "claude",
          model: "opus",
        });
        await o.call(c.conversationId, "orchestra_score", {
          key: "s",
          title: "S",
          tasks: [
            { id: "x", title: "X", prompt: "compito x" },
            { id: "y", title: "Y", prompt: "compito y", needs: ["x"] },
          ],
        });
        toTask = await o.call(c.conversationId, "orchestra_send", {
          to: "s:y",
          text: "su claude",
          provider: "claude",
        });
        gates.get("w")?.();
        return say(c, "ok", "Avviate.");
      }
      if (t === "compito w") {
        await held(c, gates, "w");
        return say(c, "r", "fatto w");
      }
      say(c, "r", "fatto");
    },
    { parallel: 1 },
    { catalog: CATALOG },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(
    () => children(engine, parent.id).find((c) => c.orchestra!.key === "s:y")?.orchestra?.report,
    "the score's second task to end",
  );
  await idle(engine);
  expect(queued.sent.delivery).toBe("added to what it waits to start with");
  expect(queued.runs_on).toBe("claude opus");
  const q = children(engine, parent.id).find((c) => c.orchestra!.key === "q")!;
  const first = seen.find((c) => c.conversationId === q.id)!;
  expect(first).toMatchObject({ provider: "claude", model: "opus" });
  expect(first.text).toContain("compito q\n\ne poi questo");
  // A task not started yet starts on what was named, checked now.
  expect(toTask.sent.runs_on).toBe("claude (its default model)");
  const y = children(engine, parent.id).find((c) => c.orchestra!.key === "s:y")!;
  expect(seen.find((c) => c.conversationId === y.id)).toMatchObject({ provider: "claude", model: "opus" });
});

/* ------------------------------------------------------------- R3 */

/** The real fork machinery on a throwaway Git repository: Orchestra forks through it. */
async function withForks(
  adapter: (c: ProviderContext, o: Fake) => Promise<void>,
  overrides: Record<string, unknown> = {},
) {
  for (const method of ["forkPoint", "forkHistory"])
    if (!STORAGE.includes(method)) STORAGE.push(method);
  let engine: Engine | undefined;
  const service = new WorkspaceService((diff) => engine?.workspaceUpdated(diff));
  cleanup.push(() => service.close());
  const forksRoot = await mkdtemp(join(tmpdir(), "cadrega-orchestra-forks-"));
  cleanup.push(() => rm(forksRoot, { recursive: true, force: true }));
  const opened = await setup(adapter, { parallel: 8, ...overrides }, {
    workspaceService: service,
    forks: {
      root: forksRoot,
      native: async (seed: { sourceSessionId: string }) => `fork-of-${seed.sourceSessionId}`,
    },
  });
  engine = opened.engine;
  const repo = join(opened.root, "repo");
  await mkdir(repo);
  await git(repo, ["init", "-b", "main"]);
  await git(repo, ["config", "user.name", "Test"]);
  await git(repo, ["config", "user.email", "test@invalid.example"]);
  await writeFile(join(repo, "file.txt"), "original\n");
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-m", "initial"]);
  return { ...opened, repo };
}

it("starts a fork of a chat it started, at its last ended turn or a failed one with a confirmed boundary, beside it, and refuses what cannot be forked", async () => {
  const gates = new Map<string, () => void>();
  const seen: ProviderContext[] = [];
  const results: Record<string, any> = {};
  const errors: Record<string, string> = {};
  const { engine, repo } = await withForks(async (c, o) => {
    seen.push(c);
    const t = task(c);
    const e = new TurnEmitter(c);
    if (c.text === "delega") {
      for (const key of ["a", "f", "z", "w"])
        await o.call(c.conversationId, "orchestra_start", { key, title: key.toUpperCase(), prompt: `compito ${key}` });
      await o.call(c.conversationId, "orchestra_wait", { of: ["a", "f", "z"], seconds: 20 });
      const fork = (key: string, more: Record<string, unknown>) =>
        o.call(c.conversationId, "orchestra_start", {
          key,
          title: key.toUpperCase(),
          prompt: `continua ${key}`,
          context: "fork",
          ...more,
        });
      results.a2 = await fork("a2", { from: "a", model: "gpt-2" });
      results.f2 = await fork("f2", { from: "f" });
      results.a3 = await fork("a3", { from: "a", provider: "claude" });
      errors.z2 = await fails(fork("z2", { from: "z" }));
      errors.w2 = await fails(fork("w2", { from: "w" }));
      errors.x = await fails(fork("x", { from: "nessuno" }));
      errors.y = await fails(
        o.call(c.conversationId, "orchestra_start", { key: "y", title: "Y", prompt: "p", from: "a" }),
      );
      gates.get("w")?.();
      // All of them end inside this turn: the harness journals strictly, as the app's replay does not,
      // and a row of this turn updated during the next would be refused there.
      await o.call(c.conversationId, "orchestra_wait", { of: ["a2", "f2", "a3", "w"], seconds: 20 });
      return say(c, "ok", "Fatto.");
    }
    if (t === "compito a") {
      e.session(c.session?.nativeId ?? "native-a");
      e.nativeTurn({ turnId: c.turnId }, { kind: "codex-turn", id: c.turnId });
      return say(c, "r", "risposta a");
    }
    if (t === "compito f") {
      e.session(c.session?.nativeId ?? "native-f");
      throw new ProviderFailure(failure("usage_limit", "limit"), { kind: "codex-turn", id: c.turnId });
    }
    if (t === "compito z") throw new Error("rotto");
    if (t === "compito w") {
      await held(c, gates, "w");
      return say(c, "r", "fatto w");
    }
    say(c, "r", "fatto");
  });
  const parent = (await engine.request({
    method: "conversation.create",
    title: "Direttore",
    cwd: repo,
    provider: "codex",
    permissions: { codex: "fullAccess", claude: "fullAccess" },
  })) as { id: string };
  const calls: any[] = [];
  const request = engine.request.bind(engine);
  engine.request = ((input: any, ...rest: any[]) => {
    if (input?.method === "fork.create") calls.push(input);
    return (request as any)(input, ...rest);
  }) as typeof engine.request;
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => results.a3 && !engine.runs.size, "the forks and their first turns", 15_000);
  await idle(engine);
  const by = Object.fromEntries(children(engine, parent.id).map((c) => [c.orchestra!.key, c]));
  const first = (key: string) => seen.find((c) => c.conversationId === by[key]!.id)!;

  // Same provider, another model: a native fork with its memory, beside the original, under the caller.
  expect(results.a2.started[0].fork).toBe(
    'A copy of "a" at its last ended turn, beside it; "a" stays as it is. Same provider and account: a native fork, with its memory up to there.',
  );
  expect(by.a2).toMatchObject({ forkOf: by.a!.id, orchestra: { parent: parent.id, depth: 1, key: "a2" } });
  expect(first("a2")).toMatchObject({ model: "gpt-2" });
  expect(first("a2").session?.nativeId).toBe("fork-of-native-a");
  expect(task(first("a2"))).toBe("continua a2");
  // The original stays as it was.
  expect(by.a!.orchestra).toMatchObject({ turns: 1, report: { status: "completed" } });
  // A failed turn whose provider confirmed where it stopped is a boundary.
  expect(results.f2.started[0].fork).toContain("at its failed turn, where its provider confirmed it stopped");
  expect(first("f2").session?.nativeId).toBe("fork-of-native-f");
  // Another provider: what the fork machinery does, a fresh session that reads the history.
  expect(results.a3.started[0].fork).toContain("Another provider or account: it reads that chat's history");
  expect(first("a3")).toMatchObject({ provider: "claude" });
  expect(first("a3").session).toBeFalsy();
  // Orchestra's own forks never bring chats along.
  expect(calls.length).toBe(3);
  for (const call of calls) expect(call.orchestra).toBe("leave");
  // Refusals in plain words.
  expect(errors.z2).toContain('"z" has no turn to fork from: none of its turns ended, and no failed one has a point its provider confirmed');
  expect(errors.w2).toContain('"w" is in a turn: wait for it to end, or stop it (orchestra_stop), then fork it.');
  expect(errors.x).toContain('No chat you started is called "nessuno"');
  expect(errors.y).toContain('from needs context "fork"');
});

/* ------------------------------------------------------------- R4 */

it("lets a score's failed task recover: more work that completes starts the tasks it held back, with its new answer", async () => {
  const seen: ProviderContext[] = [];
  let failedMessage = "", recovered: any, endMessage = "";
  let attempt = 0;
  const { engine, root } = await setup(async (c, o) => {
    seen.push(c);
    const t = task(c);
    if (c.text === "piano") {
      await o.call(c.conversationId, "orchestra_score", {
        key: "s",
        title: "S",
        tasks: [
          { id: "a", title: "A", prompt: "compito a" },
          { id: "b", title: "B", prompt: "compito b", needs: ["a"] },
          { id: "c", title: "C", prompt: "compito c", needs: ["b"] },
          { id: "d", title: "D", prompt: "compito d" },
        ],
      });
      return say(c, "ok", "Dichiarato.");
    }
    if (t === "compito a") throw new ProviderFailure(failure("transport", "socket hang up"));
    if (t === "riprova") return say(c, "r", `risposta nuova di a ${++attempt}`);
    // Below their prompt come the answers of what they needed.
    if (c.text.includes("[Task from") && c.text.includes("compito b")) return say(c, "r", "fatto b");
    if (c.text.includes("[Task from") && c.text.includes("compito c")) return say(c, "r", "fatto c");
    if (t === "compito d") return say(c, "r", "fatto d");
    if (c.text.includes("Your score") && c.text.includes("socket hang up")) {
      failedMessage = c.text;
      recovered = await o.call(c.conversationId, "orchestra_send", { to: "s:a", text: "riprova" });
      return say(c, "ok", "Riprovo.");
    }
    if (c.text.includes("Your score") && c.text.includes("fatto c")) {
      endMessage = c.text;
      return say(c, "ok", "Finito.");
    }
    say(c, "ok", "Visto.");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "piano" });
  await until(() => endMessage, "the score to end again", 8000);
  await idle(engine);
  // The message that told the failure says how it goes on.
  expect(failedMessage).toContain("2 never started because what they needed did not complete");
  expect(failedMessage).toContain(
    "If it completes after more work (orchestra_send, with or without another model), the tasks that needed it start with its new answer: b, c.",
  );
  expect(recovered.score).toBe(
    'Task a of your score "S" (key s) did not complete: if this turn completes, b, c start with its new answer, and you are told when the score ends again, with every answer.',
  );
  // b starts with a's new answer, c after it; the score ends again, all completed.
  const b = children(engine, parent.id).find((c) => c.orchestra!.key === "s:b")!;
  expect(seen.find((c) => c.conversationId === b.id)!.text).toContain("risposta nuova di a 1");
  expect(endMessage).toContain('Your score "S" (key s) has ended: 4 completed.');
  const score = engine.conversations.get(parent.id)!.scores![0]!;
  expect(score.tasks.map((t) => t.state)).toEqual(["started", "started", "started", "started"]);
  expect(score.endedAt).toBeTruthy();
});

it("says that a score ended by on_failure stop starts nothing again, whatever its failed task does", async () => {
  let sent: any;
  const { engine, root } = await setup(async (c, o) => {
    const t = task(c);
    if (c.text === "piano") {
      await o.call(c.conversationId, "orchestra_score", {
        key: "t",
        title: "T",
        on_failure: "stop",
        tasks: [
          { id: "a", title: "A", prompt: "compito a" },
          { id: "b", title: "B", prompt: "compito b", needs: ["a"] },
        ],
      });
      return say(c, "ok", "Dichiarato.");
    }
    if (t === "compito a") throw new ProviderFailure(failure("rate_limit", "Overloaded"));
    if (t === "riprova") return say(c, "r", "ora sì");
    if (c.text.includes("Your score") && c.text.includes("Overloaded")) {
      sent = await o.call(c.conversationId, "orchestra_send", { to: "t:a", text: "riprova" });
      return say(c, "ok", "Riprovo.");
    }
    say(c, "ok", "Visto.");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "piano" });
  await until(() => sent, "the send to the failed task");
  await until(
    () => children(engine, parent.id).find((c) => c.orchestra!.key === "t:a")?.orchestra?.report?.status === "completed",
    "the failed task to complete after more work",
  );
  await idle(engine);
  expect(sent.score).toBe(
    'Your score "T" (key t) was ended by on_failure stop: the tasks that needed a will not start, whatever this turn does.',
  );
  expect(children(engine, parent.id).map((c) => c.orchestra!.key)).toEqual(["t:a"]);
  expect(engine.conversations.get(parent.id)!.scores![0]!.tasks[1]).toMatchObject({ state: "skipped" });
});

/* ------------------------------------------------------------- R5 */

it("says an account's headroom in the catalogue, chooses one used up only when all are, and takes a named one with a note", async () => {
  const now = Date.now();
  const snapshot = snapshotOf({
    "claude:default": limits([{ id: "five_hour", kind: "session", usedPercent: 100, resetsAt: now + 2 * HOUR }]),
    "claude:lavoro": limits([
      { id: "five_hour", kind: "session", usedPercent: 10 },
      { id: "seven_day", kind: "weekly", usedPercent: 96, resetsAt: now + 3 * HOUR },
    ]),
    "codex:default": limits([{ id: "primary", kind: "session", usedPercent: 80, resetsAt: now + 40 * 60_000 }]),
  });
  let catalog: any;
  const starts: any[] = [];
  const { engine, root } = await setup(
    async (c, o) => {
      if (c.text === "delega") {
        catalog = await o.call(c.conversationId, "orchestra_catalog", {});
        const start = (key: string, more: Record<string, unknown> = {}) =>
          o.call(c.conversationId, "orchestra_start", {
            key,
            title: key,
            prompt: `compito ${key}`,
            provider: "claude",
            model: "opus",
            ...more,
          });
        starts.push(await start("a"));
        starts.push(await start("b", { account: "claude:default" }));
        // Now the other one is used up too.
        snapshot.accounts[1]!.limits!.windows[1]!.usedPercent = 100;
        starts.push(await start("c"));
        return say(c, "ok", "Avviate.");
      }
      say(c, "r", "fatto");
    },
    { parallel: 8 },
    { ...accounts(THREE), catalog: opusOnAll, ...usage(snapshot) },
  );
  const parent = await chat(engine, root, "claude");
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => starts.length === 3, "the three starts");
  await idle(engine);
  const claude = catalog.providers.find((p: any) => p.provider === "claude");
  const of = (id: string) => claude.accounts.find((a: any) => a.id === id);
  expect(of("claude:default").headroom).toMatch(/^5-hour limit exhausted until /);
  expect(of("claude:default").headroom).toContain(clockOf(now + 2 * HOUR));
  expect(of("claude:lavoro").headroom).toBe("weekly limit 96% used, resets in 3h");
  // A provider with one account says its own.
  const codex = catalog.providers.find((p: any) => p.provider === "codex");
  expect(codex.headroom).toBe("5-hour limit 80% used, resets in 40m");
  // Chosen: not the one used up, though the spread would have taken it first.
  const by = Object.fromEntries(children(engine, parent.id).map((c) => [c.orchestra!.key, c]));
  expect(by.a!.providerInstanceId).toBe("claude:lavoro");
  expect(starts[0].started[0].limit).toBeUndefined();
  // Named: taken, with a note.
  expect(by.b!.providerInstanceId ?? "claude:default").toBe("claude:default");
  expect(starts[1].started[0].limit).toContain('Account "Personale" is out of its limit as the app last read it');
  // All used up: one is chosen, and the result says so.
  expect(starts[2].started[0].limit).toContain(
    "Every account of claude that can run it is out of its limit as the app last read it: it runs on",
  );
});

/* ------------------------------------------------------------- R6 */

it("tells the conductor that a failed chat stays where it is, and the tools describe how to go on with it", () => {
  const sentence =
    "A chat that fails stays where it is, on its account and model: nothing moves it by itself";
  expect(orchestraInstruction(false)).toContain(sentence);
  expect(orchestraInstruction(true)).toContain(sentence);
  expect(orchestraInstruction(true, false)).not.toContain(sentence);
  const schema = Object.fromEntries(
    ORCHESTRA_TOOL_DEFINITIONS.map((tool) => [tool.name, tool.inputSchema]),
  ) as Record<string, any>;
  expect(schema.orchestra_send.required).toEqual(["to", "text"]);
  for (const field of ["provider", "model", "effort", "account"])
    expect(schema.orchestra_send.properties[field].description).toBeTruthy();
  expect(schema.orchestra_send.properties.account.description).toContain("never another by itself");
  expect(schema.orchestra_start.required).toEqual(["key", "title", "prompt"]);
  expect(schema.orchestra_start.properties.from.description).toContain("With context fork: a chat you started");
});

/* ------------------------------------------- The review of 14 November 2026 */

/** A score whose task "a" fails, "b" needs it, and "d" is held at work until the test lets it go. */
const SCORE = {
  key: "s",
  title: "S",
  tasks: [
    { id: "a", title: "A", prompt: "compito a" },
    { id: "b", title: "B", prompt: "compito b", needs: ["a"] },
    { id: "d", title: "D", prompt: "compito d" },
  ],
};
const skippedFor = (engine: Engine, parent: string, id: string) =>
  engine.conversations.get(parent)!.scores?.[0]?.tasks.find((t) => t.id === id)?.skippedFor;

it("never starts what a score skipped once its starter stopped the score, even when stopping its last task at work ended it first", async () => {
  const ran: string[] = [];
  const gates = new Map<string, () => void>();
  let stopped: any, sent: any;
  const { engine, root } = await setup(
    async (c, o) => {
      const t = task(c);
      if (c.text === "piano") {
        await o.call(c.conversationId, "orchestra_score", SCORE);
        await until(() => skippedFor(engine, c.conversationId, "b"), "b skipped for a");
        // Stopping the score cancels d, whose end may close the score before the stop reaches it.
        stopped = await o.call(c.conversationId, "orchestra_stop", { of: ["s"] });
        sent = await o.call(c.conversationId, "orchestra_send", { to: "s:a", text: "riprova" });
        await o.call(c.conversationId, "orchestra_wait", { of: ["s"], seconds: 2 });
        return say(c, "ok", "Fermato.");
      }
      if (t === "compito a") throw new ProviderFailure(failure("transport", "socket hang up"));
      if (t === "riprova") return say(c, "r", "ora sì");
      if (t === "compito d") {
        await held(c, gates, "d");
        return say(c, "r", "fatto d");
      }
      if (c.text.includes("[Task from") && c.text.includes("compito b")) ran.push("b");
      say(c, "ok", "Visto.");
    },
    { parallel: 4 },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "piano" });
  await until(() => sent, "the stop and the send");
  await idle(engine);
  const a = children(engine, parent.id).find((c) => c.orchestra!.key === "s:a")!;
  expect(engine.conversations.get(a.id)!.orchestra!.report).toMatchObject({ status: "completed" });
  expect(ran, "a stopped score must not start its skipped tasks when a failed one completes later").toEqual([]);
  expect(stopped.stopped.map((s: any) => s.key)).toEqual(["s:d"]);
  expect(sent.score).toBe(
    'Your score "S" (key s) was stopped: the tasks that needed a will not start, whatever this turn does.',
  );
  expect(skippedFor(engine, parent.id, "b")).toBeUndefined();
});

it("never starts what a score skipped once the person stopped the chat that wrote it", async () => {
  const ran: string[] = [];
  const gates = new Map<string, () => void>();
  let sent: any;
  const { engine, root } = await setup(
    async (c, o) => {
      const t = task(c);
      if (c.text === "piano") {
        await o.call(c.conversationId, "orchestra_score", SCORE);
        return say(c, "ok", "Dichiarato.");
      }
      if (c.text.endsWith("riprova a")) {
        sent = await o.call(c.conversationId, "orchestra_send", { to: "s:a", text: "riprova" });
        return say(c, "ok", "Riprovo.");
      }
      if (t === "compito a") throw new ProviderFailure(failure("transport", "socket hang up"));
      if (t === "riprova") return say(c, "r", "ora sì");
      if (t === "compito d") {
        await held(c, gates, "d");
        return say(c, "r", "fatto d");
      }
      if (c.text.includes("[Task from") && c.text.includes("compito b")) ran.push("b");
      say(c, "ok", "Visto.");
    },
    { parallel: 4 },
  );
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "piano" });
  await until(
    () => skippedFor(engine, parent.id, "b") && gates.has("d") && !engine.runs.has(parent.id),
    "b skipped while d works and the writer rests",
  );
  // The person's Stop on the chat that wrote the score, at rest: it stops d and ends the score.
  await engine.request({ method: "orchestra.stop", conversationId: parent.id });
  await idle(engine);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "riprova a" });
  await until(
    () =>
      engine.conversations.get(children(engine, parent.id).find((c) => c.orchestra!.key === "s:a")!.id)!.orchestra!
        .report?.status === "completed",
    "a to complete after more work",
  );
  await idle(engine);
  expect(ran).toEqual([]);
  expect(sent.score).toContain("the tasks that needed a will not start, whatever this turn does");
  expect(skippedFor(engine, parent.id, "b")).toBeUndefined();
});

it("never starts a skipped task its starter stopped by name, nor what needs it, when the failed task completes later", async () => {
  const ran: string[] = [];
  let stopped: any, sent: any;
  const { engine, root } = await setup(async (c, o) => {
    const t = task(c);
    if (c.text === "piano") {
      await o.call(c.conversationId, "orchestra_score", {
        key: "s",
        title: "S",
        tasks: [
          { id: "a", title: "A", prompt: "compito a" },
          { id: "b", title: "B", prompt: "compito b", needs: ["a"] },
          { id: "c", title: "C", prompt: "compito c", needs: ["b"] },
        ],
      });
      return say(c, "ok", "Dichiarato.");
    }
    if (c.text.includes("Your score") && c.text.includes("socket hang up")) {
      stopped = await o.call(c.conversationId, "orchestra_stop", { of: ["s:b"] });
      sent = await o.call(c.conversationId, "orchestra_send", { to: "s:a", text: "riprova" });
      return say(c, "ok", "Riprovo.");
    }
    if (t === "compito a") throw new ProviderFailure(failure("transport", "socket hang up"));
    if (t === "riprova") return say(c, "r", "ora sì");
    if (c.text.includes("[Task from") && /compito [bc]/.test(c.text)) ran.push(c.text);
    say(c, "ok", "Visto.");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "piano" });
  await until(() => sent, "the stop by name and the send");
  await until(
    () =>
      engine.conversations.get(children(engine, parent.id)[0]!.id)!.orchestra!.report?.status === "completed",
    "a to complete after more work",
  );
  await idle(engine);
  expect(ran).toEqual([]);
  expect(stopped.will_not_start).toEqual(["s:b (you stopped it before it started)"]);
  expect(sent.score).toBe(
    'In your score "S" (key s) the tasks that needed a were stopped: they will not start, whatever this turn does.',
  );
  expect(skippedFor(engine, parent.id, "b")).toBeUndefined();
});

it("does not bring back what a failed task held back for a turn the person drove in its chat, only for one its starter gave", async () => {
  const ran: string[] = [];
  const { engine, root } = await setup(async (c, o) => {
    const t = task(c);
    if (c.text === "piano") {
      await o.call(c.conversationId, "orchestra_score", {
        key: "s",
        title: "S",
        tasks: [
          { id: "a", title: "A", prompt: "compito a" },
          { id: "b", title: "B", prompt: "compito b", needs: ["a"] },
        ],
      });
      return say(c, "ok", "Dichiarato.");
    }
    if (c.text.endsWith("manda ad a")) {
      await o.call(c.conversationId, "orchestra_send", { to: "s:a", text: "riprova" });
      return say(c, "ok", "Riprovo.");
    }
    if (t === "compito a") throw new ProviderFailure(failure("transport", "socket hang up"));
    if (c.text === "ci penso io" || t === "riprova") return say(c, "r", "ora sì");
    if (c.text.includes("[Task from") && c.text.includes("compito b")) ran.push("b");
    say(c, "ok", "Visto.");
  });
  const parent = await chat(engine, root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "piano" });
  await until(() => engine.conversations.get(parent.id)!.scores?.[0]?.endedAt, "the score to end");
  await idle(engine);
  const a = children(engine, parent.id)[0]!;
  // The person writes in the failed task's chat themselves, and it completes.
  await engine.request({ method: "run.start", conversationId: a.id, text: "ci penso io" });
  await idle(engine);
  expect(engine.conversations.get(a.id)!.orchestra!.report).toMatchObject({ status: "completed" });
  expect(ran).toEqual([]);
  expect(skippedFor(engine, parent.id, "b")).toBe("a");
  // Its starter gives it more work: that completion brings b back.
  await engine.request({ method: "run.start", conversationId: parent.id, text: "manda ad a" });
  await until(() => ran.length === 1, "b to start");
  await idle(engine);
});

it("keeps the model a send names for a chat of a work past its budget, and opens its turn only once the person allows more", async () => {
  const totals = new Map<string, number>();
  const seen: ProviderContext[] = [];
  let sent: any;
  let engine!: Engine;
  const opened = await setup(
    async (c, o) => {
      seen.push(c);
      const t = task(c);
      if (c.text === "delega") {
        await o.call(c.conversationId, "orchestra_start", {
          key: "a",
          title: "A",
          prompt: "compito a",
          provider: "claude",
          model: "opus",
        });
        return say(c, "ok", "Avviata.");
      }
      if (t === "compito a") {
        session(c, "native-a");
        totals.set(c.conversationId, 2);
        throw new ProviderFailure(failure("rate_limit", "Overloaded"));
      }
      if (c.text.includes("[Orchestra:") && c.text.includes("Overloaded")) {
        await until(() => engine.conversations.get(c.conversationId)!.orchestraOver, "the work past its budget");
        sent = await o.call(c.conversationId, "orchestra_send", { to: "a", text: "su sonnet", model: "sonnet" });
        return say(c, "ok", "Su sonnet.");
      }
      if (t === "su sonnet") return say(c, "r", "fatto su sonnet");
      say(c, "ok", "Visto.");
    },
    { budget: 1 },
    {
      catalog: CATALOG,
      usage: {
        snapshot: () => ({ accounts: [], scannedAt: null, scanning: false, timeZone: "UTC" }),
        listeners: new Set(),
        turnEnded() {},
        observe() {},
        spent: async (queries: Array<{ id: string }>) =>
          Object.fromEntries(
            queries.map((q) => [q.id, { tokens: (totals.get(q.id) ?? 0) * 100_000, cost: totals.get(q.id) ?? 0, unpriced: 0 }]),
          ),
      },
    },
  );
  engine = opened.engine;
  const parent = await chat(engine, opened.root);
  await engine.request({ method: "run.start", conversationId: parent.id, text: "delega" });
  await until(() => sent, "the send with a model");
  await idle(engine);
  const a = children(engine, parent.id)[0]!;
  const turnsOf = () => seen.filter((c) => c.conversationId === a.id);
  // The change is kept; the turn waits for the person.
  expect(sent.runs_on).toBe("claude sonnet");
  expect(sent.sent.delivery).toContain("The work is past the person's budget");
  expect(engine.conversations.get(a.id)).toMatchObject({ model: "sonnet", orchestra: { pending: { text: "su sonnet" } } });
  expect(turnsOf()).toHaveLength(1);
  await engine.request({ method: "orchestra.more", conversationId: parent.id, budget: 5 });
  await until(() => turnsOf().length === 2, "the turn that waited");
  await idle(engine);
  expect(turnsOf()[1]).toMatchObject({ provider: "claude", model: "sonnet" });
  expect(turnsOf()[1]!.session?.nativeId).toBe("native-a");
});

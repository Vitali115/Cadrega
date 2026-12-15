// Orchestra with real providers, through the real core (docs/orchestra.md). It uses the
// accounts signed in on this machine and spends their limits: opt in with
// CADREGA_NATIVE_SMOKE=1. Each scenario is a person's request in plain words; what is
// checked is what the models did with the tools, and what came back.
//
//   pnpm build && CADREGA_NATIVE_SMOKE=1 node scripts/smoke-orchestra-native.mjs [report.json] [scenario…]
import { execFileSync, fork } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

if (process.env.CADREGA_NATIVE_SMOKE !== "1")
  throw new Error(
    "This check uses native provider accounts. Run with CADREGA_NATIVE_SMOKE=1.",
  );
const out = process.argv[2] ?? ".test-data/reports/orchestra-native.json";
const only = process.argv.slice(3);
const dir = await mkdtemp(join(tmpdir(), "cadrega-orchestra-native-"));
const data = join(dir, "data"),
  cwd = join(dir, "workspace");
await mkdir(data, { recursive: true });
await mkdir(cwd);
const README =
  Array.from({ length: 12 }, (_, i) => `riga ${i + 1} con cinque parole`).join(
    "\n",
  ) + "\n";
await writeFile(join(cwd, "README.md"), README);
const git = (...args) => execFileSync("git", args, { cwd, stdio: "ignore" });
git("init", "-q");
git("add", "-A");
git(
  "-c",
  "user.name=smoke",
  "-c",
  "user.email=smoke@example.invalid",
  "commit",
  "-q",
  "-m",
  "start",
);
// A shell inside Cadrega carries the running app's own variables: a core started
// with them would take the app's socket and data for its own.
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("CADREGA_")),
  ),
  CADREGA_DATA_DIR: data,
  CADREGA_WORKSPACE: cwd,
  CADREGA_BOTS_DIR: join(dir, "bots"),
  CADREGA_CHATS_DIR: join(dir, "chats"),
  // Account folders of its own, in the throwaway folder: without them the core wrote
  // them under ~/.cadrega, the owner's (2026-11-14).
  CADREGA_ACCOUNTS_DIR: join(dir, "codex-accounts"),
  CADREGA_CLAUDE_ACCOUNTS_DIR: join(dir, "claude-accounts"),
  CADREGA_DEMO: "0",
  CADREGA_PORT: "0",
  CADREGA_USAGE: "0",
  CADREGA_PULL_REQUESTS: "0",
  CADREGA_DESKTOP_BROWSER: "0",
};
const child = fork(resolve("dist/core/core.mjs"), [], {
  stdio: ["ignore", "ignore", "pipe", "ipc"],
  env,
});
let diagnostic = "";
child.stderr.on("data", (c) => (diagnostic = (diagnostic + c).slice(-6000)));
const ready = await new Promise((done, reject) => {
  child.once("message", done);
  child.once("error", reject);
  child.once("exit", (code) =>
    reject(new Error(`Core stopped ${code}: ${diagnostic}`)),
  );
});
const rpc = async (command) => {
  const response = await fetch(ready.url + "/rpc", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${ready.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
  });
  const body = await response.json();
  if (body.error) throw new Error(body.error);
  return body.result;
};
const started = Date.now();
const note = (text) =>
  console.error(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${text}`);
const chats = async () => (await rpc({ method: "bootstrap" })).conversations;
const startedBy = async (parent) =>
  (await chats()).filter((c) => c.orchestra?.parent === parent);
const rows = async (id) =>
  (
    await rpc({
      method: "timeline.page",
      conversationId: id,
      scope: "root",
      limit: 100,
    })
  ).items;
const FULL = {
  claude: "fullAccess",
  codex: "fullAccess",
  grok: "fullAccess",
  meta: "fullAccess",
  antigravity: "fullAccess",
};

const report = { date: new Date().toISOString(), scenarios: [] };
/** Runs a request in a new chat and waits until it, and every chat it started, is at rest. */
async function scenario(name, selection, turns, verify, minutes = 6) {
  if (only.length && !only.includes(name)) return;
  const entry = { name, starter: `${selection.provider} ${selection.model}` };
  report.scenarios.push(entry);
  const t0 = Date.now();
  try {
    const parent = await rpc({
      method: "conversation.create",
      title: "New chat",
      cwd,
      provider: selection.provider,
      permissions: FULL,
    });
    let signature = "";
    for (const text of turns) {
      await rpc({
        method: "run.start",
        conversationId: parent.id,
        text,
        selection,
      });
      const deadline = Date.now() + minutes * 60_000;
      let quiet = 0;
      for (;;) {
        await delay(1000);
        if (Date.now() > deadline) throw new Error("Timed out");
        const all = await chats();
        const self = all.find((c) => c.id === parent.id);
        const tree = all.filter((c) => c.orchestra?.root === parent.id);
        const now = JSON.stringify([
          self.state,
          !!self.runId,
          tree.map((c) => [
            c.orchestra.key,
            c.provider,
            c.state,
            !!c.orchestra.live,
            !!c.orchestra.pending,
            !!c.orchestra.held,
            c.orchestra.report?.status,
            !!c.orchestra.report?.read,
          ]),
        ]);
        if (now !== signature) {
          signature = now;
          note(
            `${name}: starter ${self.state}${self.runId ? " (turn open)" : ""} · ${tree.map((c) => `${c.orchestra.key}@${c.provider}:${c.orchestra.live ? "working" : c.orchestra.pending ? "queued" : c.orchestra.held ? "waiting" : (c.orchestra.report?.status ?? "idle")}${c.orchestra.report?.read ? "✓" : ""}`).join(" ") || "no chats yet"}`,
          );
        }
        const busy =
          !!self.runId ||
          tree.some(
            (c) =>
              c.runId ||
              c.orchestra.live ||
              c.orchestra.pending ||
              c.orchestra.held ||
              (c.orchestra.report &&
                !c.orchestra.report.read &&
                !c.orchestra.quiet),
          );
        // At rest for three seconds: a wake opens within tens of milliseconds of the last answer.
        quiet = busy ? 0 : quiet + 1;
        if (quiet >= 3) break;
      }
    }
    const mine = await startedBy(parent.id);
    const parentRows = await rows(parent.id);
    const calls = parentRows
      .filter(
        (i) =>
          i.kind === "tool" &&
          /orchestra_/.test(`${i.title} ${i.activity?.tool ?? ""}`),
      )
      .map(
        (i) =>
          (/orchestra_\w+/.exec(`${i.activity?.tool ?? ""} ${i.title}`) ?? [
            "",
          ])[0],
      );
    const answers = parentRows
      .filter((i) => i.kind === "assistant" && i.text.trim())
      .map((i) => i.text.trim());
    Object.assign(entry, {
      seconds: Number(((Date.now() - t0) / 1000).toFixed(1)),
      starterTurns: (
        await rpc({ method: "turns.list", conversationId: parent.id })
      ).map(
        (t) => `${t.status} ${((t.endedAt - t.startedAt) / 1000).toFixed(1)}s`,
      ),
      // Why the starter's turn failed, when it did: the report said "failed 3.2s" and nothing
      // more (a run of 2026-11-14 with Meta conducting). Its notices and failed rows say it.
      starterNotices: parentRows
        .filter((i) => i.kind === "notice" || i.status === "failed")
        .map((i) => `${i.kind} ${i.status ?? ""}: ${(i.text || i.title || "").slice(0, 600)}`),
      toolCalls: calls,
      chats: await Promise.all(
        mine.map(async (c) => ({
          key: c.orchestra.key,
          title: c.title,
          provider: c.provider,
          model: c.model,
          context: c.orchestra.context,
          cwd: c.cwd === cwd ? "same" : c.cwd,
          report: c.orchestra.report && {
            status: c.orchestra.report.status,
            seconds: Number(
              (
                (c.orchestra.report.at - c.orchestra.report.startedAt) /
                1000
              ).toFixed(1),
            ),
            read: !!c.orchestra.report.read,
          },
          permissions: c.permissions,
          lastAnswer: (await rows(c.id))
            .filter((i) => i.kind === "assistant" && i.text.trim())
            .at(-1)
            ?.text.trim()
            .slice(0, 400),
          historyReads: (await rows(c.id)).filter(
            (i) =>
              i.kind === "tool" &&
              /cadrega-history|history\.mjs/.test(
                `${i.activity?.command ?? ""} ${i.title}`,
              ),
          ).length,
        })),
      ),
      messagesFromChats: parentRows
        .filter((i) => i.botMessage?.direction === "in")
        .map((i) => `${i.title}: ${i.text.slice(0, 120)}`),
      finalAnswer: answers.at(-1)?.slice(0, 600),
    });
    entry.verdict = await verify(entry, { parent, mine });
    entry.ok = entry.verdict === true;
    note(
      `${name}: ${entry.ok ? "OK" : `NOT OK: ${entry.verdict}`} in ${entry.seconds}s · calls ${calls.join(", ")} · final: ${entry.finalAnswer?.replace(/\s+/g, " ").slice(0, 160)}`,
    );
  } catch (error) {
    entry.ok = false;
    entry.error = String(error?.stack ?? error);
    entry.diagnostic = diagnostic.slice(-1500);
    note(`${name}: failed: ${error}`);
  }
}

try {
  await rpc({
    method: "orchestra.settings.save",
    settings: {
      enabled: true,
      parallel: 4,
      depth: 2,
      total: 24,
      wakes: 24,
      providers: [],
      shown: false,
      resume: true,
    },
  });
  const catalog = await rpc({ method: "models.list" });
  const pick = (provider, ...wanted) => {
    const models = catalog.models.filter(
      (m) =>
        m.provider === provider &&
        (m.providerInstanceId ?? `${provider}:default`) ===
          `${provider}:default`,
    );
    for (const pattern of wanted) {
      const found = models.find((m) => pattern.test(`${m.model} ${m.label}`));
      if (found) return found;
    }
    return models.find((m) => m.isDefault) ?? models[0];
  };
  const haiku = pick("claude", /haiku/i),
    codex = pick("codex", /mini/i, /spark/i);
  report.models = {
    claude: haiku && `${haiku.model} (${haiku.label})`,
    codex: codex && `${codex.model} (${codex.label})`,
    errors: catalog.errors,
  };
  note(
    `models: claude ${report.models.claude} · codex ${report.models.codex} · errors ${JSON.stringify(catalog.errors)}`,
  );
  if (!haiku || !codex)
    throw new Error("Both a Claude and a Codex account are needed");
  const claude = { provider: "claude", model: haiku.model },
    gpt = { provider: "codex", model: codex.model };

  // Claude conducts: one chat on Codex, one on Claude, at the same time; it must not wait for them.
  await scenario(
    "claude-conducts",
    claude,
    [
      `Usa Orchestra per avviare due chat in parallelo e poi finisci il turno senza aspettarle. La prima su Codex (modello ${codex.model}, key "righe"): deve contare le righe di README.md in questa cartella e riportare solo il numero. La seconda su Claude (modello ${haiku.model}, key "parole"): deve contare le parole di README.md e riportare solo il numero. Quando ti arrivano le loro risposte, scrivi una riga sola in questa forma: RIGHE=<numero> PAROLE=<numero>.`,
    ],
    (entry) => {
      const byKey = Object.fromEntries(entry.chats.map((c) => [c.key, c]));
      if (
        byKey.righe?.provider !== "codex" ||
        byKey.parole?.provider !== "claude"
      )
        return `chats: ${JSON.stringify(entry.chats.map((c) => [c.key, c.provider]))}`;
      if (
        !/RIGHE=12\b/.test(entry.finalAnswer ?? "") ||
        !/PAROLE=60\b/.test(entry.finalAnswer ?? "")
      )
        return `final answer: ${entry.finalAnswer}`;
      return true;
    },
  );

  // Codex conducts, and the chat it starts reads the starter's own history for what the prompt does not say.
  await scenario(
    "codex-conducts-history",
    gpt,
    [
      `La parola segreta di oggi è «pergola». Usa Orchestra per avviare una chat su Claude (modello ${haiku.model}, key "lettura", context "history") e chiedile di trovare la parola segreta leggendo questa chat con la CLI della cronologia: non scriverle tu la parola nel prompt. Poi finisci il turno. Quando arriva la sua risposta, scrivi una riga sola: SEGRETA=<parola>.`,
    ],
    (entry) => {
      const chat = entry.chats.find((c) => c.key === "lettura");
      if (chat?.provider !== "claude" || chat.context !== "history")
        return `chat: ${JSON.stringify(chat)}`;
      if (!/SEGRETA=«?pergola/i.test(entry.finalAnswer ?? ""))
        return `final answer: ${entry.finalAnswer}`;
      return true;
    },
  );

  // A score across providers: the second task needs the first, and is given its answer by Cadrega.
  await scenario(
    "claude-score",
    claude,
    [
      `Usa orchestra_score per dichiarare un lavoro in due compiti e poi finisci il turno senza aspettare. Compito "numero" su Codex (modello ${codex.model}): contare le righe di README.md in questa cartella e riportare solo il numero. Compito "doppio" su Claude (modello ${haiku.model}), che ha bisogno di "numero": riportare solo il doppio del numero che il compito precedente ha trovato, senza aprire il file. Quando lo spartito è finito, scrivi una riga sola: DOPPIO=<numero>.`,
    ],
    (entry) => {
      const byKey = Object.fromEntries(
        entry.chats.map((c) => [c.key.split(":").at(-1), c]),
      );
      if (
        byKey.numero?.provider !== "codex" ||
        byKey.doppio?.provider !== "claude"
      )
        return `chats: ${JSON.stringify(entry.chats.map((c) => [c.key, c.provider]))}`;
      if (!entry.toolCalls.some((call) => /orchestra_score/.test(call)))
        return `calls: ${entry.toolCalls.join(", ")}`;
      if (entry.starterTurns.length !== 2)
        return `the writer had ${entry.starterTurns.length} turns, not 2`;
      if (!/DOPPIO=24\b/.test(entry.finalAnswer ?? ""))
        return `final answer: ${entry.finalAnswer}`;
      return true;
    },
  );

  // Grok and Meta, when the person is signed in to them: as started chats, then each as the conductor.
  const grok = pick("grok"),
    meta = pick("meta");
  report.models.grok = grok && `${grok.model} (${grok.label})`;
  report.models.meta = meta && `${meta.model} (${meta.label})`;
  note(`models: grok ${report.models.grok} · meta ${report.models.meta}`);
  if (grok && meta)
    await scenario(
      "claude-conducts-grok-meta",
      claude,
      [
        `Usa Orchestra per avviare due chat in parallelo e poi finisci il turno senza aspettarle. La prima su Grok (provider "grok", key "righe"): deve contare le righe di README.md in questa cartella e riportare solo il numero. La seconda su Meta (provider "meta", key "parole"): deve contare le parole di README.md e riportare solo il numero. Quando ti arrivano le loro risposte, scrivi una riga sola in questa forma: RIGHE=<numero> PAROLE=<numero>.`,
      ],
      (entry) => {
        const byKey = Object.fromEntries(entry.chats.map((c) => [c.key, c]));
        if (
          byKey.righe?.provider !== "grok" ||
          byKey.parole?.provider !== "meta"
        )
          return `chats: ${JSON.stringify(entry.chats.map((c) => [c.key, c.provider]))}`;
        if (
          !/RIGHE=12\b/.test(entry.finalAnswer ?? "") ||
          !/PAROLE=60\b/.test(entry.finalAnswer ?? "")
        )
          return `final answer: ${entry.finalAnswer}`;
        return true;
      },
    );
  for (const [name, conductor] of [
    ["grok-conducts", grok],
    ["meta-conducts", meta],
  ])
    if (conductor)
      await scenario(
        name,
        { provider: conductor.provider, model: conductor.model },
        [
          `Usa lo strumento orchestra_start di Orchestra per avviare una chat su Claude (provider "claude", modello ${haiku.model}, key "righe") che conti le righe di README.md in questa cartella e riporti solo il numero. Poi finisci il turno senza aspettarla. Quando ti arriva la sua risposta, scrivi una riga sola: RIGHE=<numero>.`,
        ],
        (entry) => {
          const chat = entry.chats.find((c) => c.key === "righe");
          if (chat?.provider !== "claude")
            return `chats: ${JSON.stringify(entry.chats.map((c) => [c.key, c.provider]))}`;
          if (!/RIGHE=12\b/.test(entry.finalAnswer ?? ""))
            return `final answer: ${entry.finalAnswer}`;
          return true;
        },
        // Meta Code can take minutes before its first tool call.
        name === "meta-conducts" ? 15 : 6,
      );

  // A fork: the started chat begins with everything its starter knew, in a worktree of its own.
  await scenario(
    "claude-fork-worktree",
    claude,
    [
      "Ricorda questo codice: 7391. Rispondi solo OK.",
      `Usa Orchestra per avviare una chat con context "fork" e workspace "worktree" (key "ramo"). Chiedile due cose, senza dirle tu il codice: scrivere nel file prova.txt della sua cartella il codice che ti ho detto prima, e riportare il percorso assoluto di quel file. Poi finisci il turno. Quando arriva la risposta, scrivi una riga sola: FILE=<percorso>.`,
    ],
    async (entry) => {
      const chat = entry.chats.find((c) => c.key === "ramo");
      if (!chat || chat.context !== "fork" || chat.cwd === "same")
        return `chat: ${JSON.stringify(chat)}`;
      const file = join(chat.cwd, "prova.txt");
      if (!existsSync(file)) return `no ${file}`;
      const text = (await readFile(file, "utf8")).trim();
      if (!text.includes("7391"))
        return `prova.txt holds ${JSON.stringify(text)}`;
      if (existsSync(join(cwd, "prova.txt")))
        return "the file was written in the starter's folder too";
      entry.worktree = { cwd: chat.cwd, file: text };
      return true;
    },
    8,
  );
} catch (error) {
  report.error = String(error?.stack ?? error);
  console.error(report.error);
} finally {
  const stopped = new Promise((r) => child.once("exit", r));
  child.kill("SIGTERM");
  await Promise.race([stopped, delay(8000)]);
  if (child.exitCode === null && child.signalCode === null)
    child.kill("SIGKILL");
  await mkdir(join(out, ".."), { recursive: true }).catch(() => {});
  await writeFile(out, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
  process.exitCode =
    report.error || report.scenarios.some((s) => !s.ok) ? 1 : 0;
  // Fork worktrees are registered in the throwaway repository only; the folder goes with it.
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}

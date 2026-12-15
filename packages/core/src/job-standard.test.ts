/**
 * Delivery 4, the owner's change of course (29 Nov, 05:25): A JOB IS AN ORDINARY CHAT OF THAT MAC,
 * STARTED FROM AFAR. Its sessions are saved and resumed as a chat's, it runs on every provider the
 * Mac runs in chat, it is issued what a chat is issued (but `cadrega_computers`), and its permission
 * mode is that Mac's as for any new chat. Two real cores on the in-memory road.
 */
import { expect, it } from "vitest";
import { MACBOOK, MINI, chatOn, computers, delivered, jobsOn, say, until, type Script } from "./delegations.harness";

const PAIRED = { [MACBOOK]: { [MINI]: "Mac mini" }, [MINI]: { [MACBOOK]: "MacBook" } };
const asker: Script = async (c) => say(c, "r", "ok");
let natives = 0;
const runner: Script = async (c) => {
  c.emit({ type: "session", conversationId: c.conversationId, provider: c.provider, nativeId: c.session?.nativeId ?? `native-${++natives}`, watermark: 0 } as never);
  const marker = /marcatore (\S+)/.exec(c.text)?.[1];
  say(c, "r", marker ? `Fatto: ${marker}` : "Fatto.");
};

it("point 3: a job's later turn RESUMES its native session, as an ordinary chat's does (its sessions are saved)", async () => {
  const net = await computers({ [MACBOOK]: asker, [MINI]: runner }, PAIRED);
  const mb = net.side(MACBOOK), mini = net.side(MINI);
  const chat = await chatOn(mb);
  const started = await mb.computers.call(chat.id, "job_start", { computer: "Mac mini", task: "marcatore T4-CALDO-1" });
  await until(async () => (await delivered(mb, chat.id)).length === 1, "the first result");
  await mb.computers.call(chat.id, "job_send", { job: started.job, text: "marcatore T4-CALDO-2" });
  await until(async () => (await delivered(mb, chat.id)).length === 2, "the second result");
  const job = jobsOn(mini)[0]!;
  const [first, second] = mini.seen.filter((c) => c.conversationId === job.id);
  expect(first!.session).toBeNull();
  expect(second!.session?.nativeId).toBeTruthy();
  expect(second!.instruction).not.toContain("<job-thread>");
});

// ── Point 5 (the owner's correction): the job takes the permission level of the chat (or Bot) that
// entrusts it, adapted as Orchestra adapts a starter's; an older asker sends none: «ask». ──────────
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Conversation, JobOffered } from "@cadrega/contracts";
import { cleanup, send } from "./delegations.harness";

const BOTH: JobOffered = {
  providers: [
    { provider: "claude", models: [{ model: "claude-test", efforts: ["low"] }] },
    { provider: "codex", models: [{ model: "gpt-test", efforts: ["low"] }] },
  ],
  defaultSelection: { provider: "claude", model: "claude-test", effort: null },
};
const entruster: Script = async (c, { computers }) => {
  const m = /^affida(?: su (\S+))? (.*)$/s.exec(c.text);
  if (m) await computers.call(c.conversationId, "job_start", { computer: "Mac mini", task: m[2]!, ...(m[1] ? { provider: m[1] } : {}) });
  say(c, "r", "ok");
};
async function entrustedFrom(permissions: Conversation["permissions"], provider: "claude" | "codex" = "claude", askerProvider: "claude" | "codex" = "codex") {
  const net = await computers({ [MACBOOK]: entruster, [MINI]: runner }, PAIRED, {}, BOTH);
  const mb = net.side(MACBOOK), mini = net.side(MINI);
  const chat = (await mb.engine.request({ method: "conversation.create", title: "Chiede", cwd: mb.root, provider: askerProvider, permissions })) as Conversation;
  await send(mb, chat.id, `affida${provider === "codex" ? " su codex" : ""} marcatore T4-PERMESSI`);
  const job = await until(() => jobsOn(mini)[0], "the job");
  const first = await until(() => mini.seen.find((c) => c.conversationId === job.id), "the job's first turn");
  return { net, mb, mini, chat, job, first };
}

it("point 5: an asker in fullAccess → the job starts in fullAccess (its provider has it); in auto → auto; in ask → ask", async () => {
  for (const [asker, expected] of [["fullAccess", "fullAccess"], ["auto", "auto"], ["ask", "ask"]] as const) {
    const { job, first } = await entrustedFrom({ codex: asker });
    expect(job.permissions).toEqual({ claude: expected });
    expect(first.permissionMode).toBe(expected);
  }
});

it("point 5: adapted to the nearest mode the job's provider supports at or below the asker's: a Claude asker in acceptEdits → a Codex job in «ask» (Codex has no acceptEdits)", async () => {
  const { job, first } = await entrustedFrom({ claude: "acceptEdits" }, "codex", "claude");
  expect(job.permissions).toEqual({ codex: "ask" });
  expect(first.permissionMode).toBe("ask");
  const onCodex = await entrustedFrom({ codex: "auto" }, "codex");
  expect(onCodex.job.permissions).toEqual({ codex: "auto" });
});

it("point 5: a Bot that entrusts a job sends its own level (a Bot works in full access)", async () => {
  const bots = await mkdtemp(join(tmpdir(), "cadrega-job-standard-bots-"));
  cleanup.push(() => rm(bots, { recursive: true, force: true }));
  const net = await computers({ [MACBOOK]: entruster, [MINI]: runner }, PAIRED, {}, BOTH, { botsRoot: bots });
  const mb = net.side(MACBOOK), mini = net.side(MINI);
  const bot = (await mb.engine.request({ method: "bot.create", profile: { name: "Aiutante" }, selection: { provider: "codex", model: "", effort: "" } })) as Conversation;
  expect(bot.permissions).toMatchObject({ codex: "fullAccess" });
  await send(mb, bot.id, "affida marcatore T4-DAL-BOT");
  const job = await until(() => jobsOn(mini)[0], "the Bot's job");
  expect(job.permissions).toEqual({ claude: "fullAccess" });
});

it("point 5: an older asker that sends no level → «ask»; the picker changes it afterwards and the next turn runs with it; a job_send does not reset it", async () => {
  const net = await computers({ [MACBOOK]: entruster, [MINI]: runner }, PAIRED, {}, BOTH);
  const mb = net.side(MACBOOK), mini = net.side(MINI);
  const delegationId = randomUUID();
  // Exactly what an older asker sends: no `permissionMode`.
  expect(await net.asking(MACBOOK).call(MINI, "peer.job.start", { delegationId, askingChatId: randomUUID(), askingTitle: "Chiede", task: "marcatore T4-VECCHIO" })).toMatchObject({ ok: true });
  const job = await until(() => jobsOn(mini)[0], "the job");
  const first = await until(() => mini.seen.find((c) => c.conversationId === job.id), "the first turn");
  expect(first.permissionMode).toBe("ask");
  await until(() => (!mini.engine.runs.get(job.id) ? true : undefined), "the first turn's end");
  // The person changes it on the job's chat, from its ordinary picker.
  await mini.engine.request({ method: "permissions.configure", conversationId: job.id, provider: "claude", mode: "auto" });
  expect(await net.asking(MACBOOK).call(MINI, "peer.job.send", { delegationId, sendId: randomUUID(), text: "marcatore T4-DOPO" })).toMatchObject({ ok: true });
  const second = await until(() => mini.seen.filter((c) => c.conversationId === job.id)[1], "the second turn");
  expect(second.permissionMode).toBe("auto");
  await until(() => (!mini.engine.runs.get(job.id) ? true : undefined), "the second turn's end");
  expect(await net.asking(MACBOOK).call(MINI, "peer.job.send", { delegationId, sendId: randomUUID(), text: "marcatore T4-ANCORA" })).toMatchObject({ ok: true });
  const third = await until(() => mini.seen.filter((c) => c.conversationId === job.id)[2], "the third turn");
  expect(third.permissionMode).toBe("auto");
  expect(mini.engine.conversations.get(job.id)!.permissions).toEqual({ claude: "auto" });
  void mb;
});

it("point 7: jobs.offer says whether this Mac takes jobs (off / auto, from jobsFromOthers) and each provider it runs in chat: runs, or why not", async () => {
  const net = await computers({ [MACBOOK]: entruster, [MINI]: runner }, PAIRED, {}, BOTH, {
    catalog: async () => ({ errors: {}, models: [{ provider: "claude", model: "claude-test", label: "Claude", description: "", efforts: ["low"], isDefault: true }] }),
  });
  const mini = net.side(MINI);
  const offer = (await mini.engine.request({ method: "jobs.offer" })) as import("@cadrega/contracts").JobsOfferAnswer;
  expect(offer.mode).toBe("auto");
  expect(offer.providers).toEqual([
    { provider: "codex", label: "Codex", runs: false, why: "Non è installato o non ha un accesso su questo Mac." },
    { provider: "claude", label: "Claude", runs: true },
    { provider: "demo", label: "il provider diagnostico", runs: false, why: "Non è installato o non ha un accesso su questo Mac." },
  ]);
  expect(offer).not.toHaveProperty("selection");
  mini.jobsOn.value = false;
  expect(((await mini.engine.request({ method: "jobs.offer" })) as { mode: string }).mode).toBe("off");
});

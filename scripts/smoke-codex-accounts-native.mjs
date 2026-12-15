// Explicit opt-in: this sends small real GPT Luna turns on two already-connected accounts.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
if (
  process.env.CADREGA_NATIVE_ACCOUNT_SMOKE !== "1" ||
  !process.env.CADREGA_ACCOUNTS_DIR
)
  throw new Error(
    "Requires explicit CADREGA_NATIVE_ACCOUNT_SMOKE=1 and CADREGA_ACCOUNTS_DIR; uses real account quotas.",
  );
const root = await mkdtemp(join(tmpdir(), "cadrega-accounts-native-"));
const cwd = join(root, "workspace");
await mkdir(cwd);
const child = fork(resolve("dist/core/core.mjs"), [], {
  stdio: ["ignore", "ignore", "ignore", "ipc"],
  env: {
    ...process.env,
    CADREGA_DATA_DIR: join(root, "data"),
    CADREGA_WORKSPACE: cwd,
    CADREGA_BOTS_DIR: join(root, "bots"),
    CADREGA_PORT: "0",
    CADREGA_DEMO: "0",
  },
});
const report = {
  date: new Date().toISOString(),
  mode: "real Codex app-server and real connected accounts; isolated Cadrega database",
  model: "",
  checks: [],
  rounds: [],
};
try {
  const ready = await new Promise((yes, no) => {
    child.once("message", yes);
    child.once("error", no);
    child.once("exit", (code) => no(new Error(`Core stopped: ${code}`)));
  });
  async function rpc(command) {
    const response = await fetch(ready.url + "/rpc", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ready.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(command),
    });
    const value = await response.json();
    if (value.error) throw new Error(value.error);
    return value.result;
  }
  const accounts = (
    await rpc({ method: "accounts.list", refresh: true })
  ).filter((a) => a.enabled && a.state === "connected");
  assert.equal(
    accounts.length,
    2,
    "Expected exactly the two connected accounts selected for this test",
  );
  assert.ok(accounts.every((a) => a.authType === "chatgpt"));
  // Do not store personal identities in the evidence artifact.
  assert.ok(
    accounts[0].email &&
      accounts[1].email &&
      accounts[0].email.toLowerCase() !== accounts[1].email.toLowerCase(),
    "The two profiles must identify distinct ChatGPT logins",
  );
  report.checks.push(
    "Both profiles report ChatGPT authentication and distinct emails (not retained in this report)",
  );
  console.log(
    "Two distinct real ChatGPT accounts confirmed; loading per-account models.",
  );
  const catalog = await rpc({ method: "models.list", refresh: true });
  const models = accounts.map((a) =>
    catalog.models.filter(
      (m) =>
        m.provider === "codex" &&
        (m.providerInstanceId ?? "codex:default") === a.id,
    ),
  );
  const shared = models[0]
    .filter(
      (m) =>
        /luna/i.test(m.model) &&
        models[1].some((other) => other.model === m.model),
    )
    .sort((a, b) => b.model.localeCompare(a.model, "en", { numeric: true }));
  assert.ok(shared.length, "No shared GPT Luna model was advertised");
  report.model = shared[0].model;
  const selected = models.map((ms) => ms.find((m) => m.model === report.model));
  const commonEffort =
    ["low", "minimal", "none", "medium", "high"].find((e) =>
      selected.every((m) => m.efforts.includes(e)),
    ) ?? "";
  const markers = accounts.map(() => `LUNA-${randomBytes(6).toString("hex")}`);
  const chats = await Promise.all(
    accounts.map((a, i) =>
      rpc({
        method: "conversation.create",
        provider: "codex",
        providerInstanceId: a.id,
        cwd,
        title: `Test account ${i + 1} · ${report.model}`,
        permissions: { codex: "ask" },
      }),
    ),
  );
  const bindings = [];
  async function round(number, prompts) {
    const startedAt = Date.now();
    await Promise.all(
      chats.map((chat, i) =>
        rpc({
          method: "run.start",
          conversationId: chat.id,
          text: prompts[i],
          selection: {
            provider: "codex",
            providerInstanceId: accounts[i].id,
            model: report.model,
            effort: commonEffort,
            fast: false,
          },
        }),
      ),
    );
    let simultaneous = false;
    for (;;) {
      const boot = await rpc({ method: "bootstrap" });
      const states = chats.map((chat) =>
        boot.conversations.find((c) => c.id === chat.id),
      );
      if (states.every((c) => c.runId)) simultaneous = true;
      if (states.every((c) => !c.runId)) break;
      if (
        Date.now() - startedAt > 180_000 ||
        states.some((c) => c.state === "awaiting_approval")
      ) {
        await Promise.all(
          chats.map((c) => rpc({ method: "run.cancel", conversationId: c.id })),
        );
        throw new Error(
          "Native test timed out or unexpectedly asked for approval",
        );
      }
      await delay(200);
    }
    const turns = await Promise.all(
      chats.map(async (chat, i) => {
        const list = await rpc({
          method: "turns.list",
          conversationId: chat.id,
        });
        const turn = list.at(-1);
        assert.equal(turn.status, "completed", `Account ${i + 1} failed`);
        assert.equal(turn.providerInstanceId, accounts[i].id);
        assert.equal(turn.selection.model, report.model);
        const page = await rpc({
          method: "timeline.page",
          conversationId: chat.id,
        });
        const output = page.items
          .filter(
            (item) => item.kind === "assistant" && item.turnId === turn.id,
          )
          .map((item) =>
            [item.text, ...(item.parts ?? []).map((p) => p.text)]
              .filter(Boolean)
              .join("\n"),
          )
          .join("\n");
        assert.ok(
          output.includes(markers[i]),
          `Account ${i + 1} did not retain its own marker`,
        );
        assert.ok(
          !output.includes(markers[1 - i]),
          `Account ${i + 1} received the other account marker`,
        );
        return turn;
      }),
    );
    assert.notEqual(turns[0].native.sessionId, turns[1].native.sessionId);
    const overlap =
      Math.min(...turns.map((t) => t.endedAt)) -
      Math.max(...turns.map((t) => t.startedAt));
    assert.ok(simultaneous && overlap > 0, "The two core runs did not overlap");
    if (number === 1) bindings.push(...turns.map((t) => t.native.sessionId));
    else
      for (let i = 0; i < turns.length; i++)
        assert.equal(turns[i].native.sessionId, bindings[i]);
    report.rounds.push({
      number,
      accounts: ["default", "managed"],
      completed: 2,
      overlapMs: overlap,
      elapsedMs: Date.now() - startedAt,
      nativeSessionsDistinct: true,
      markersIsolated: true,
      ...(number > 1 ? { resumedOriginalSessions: true } : {}),
    });
    console.log(
      `Round ${number}: both ${report.model} runs completed; overlap ${overlap} ms; distinct sessions and correct markers.`,
    );
  }
  await round(
    1,
    markers.map(
      (marker) =>
        `Test breve di isolamento. Non usare strumenti, non leggere o modificare file e non delegare. Ricorda il marcatore ${marker}. Scrivi sei frasi brevi in italiano sul perché le sessioni separate aiutano a gestire due account. Termina con il marcatore esatto.`,
    ),
  );
  await round(
    2,
    markers.map(
      () =>
        "Senza strumenti e senza leggere file, qual è il marcatore che ti ho chiesto di ricordare nel messaggio precedente? Rispondi soltanto con quel marcatore.",
    ),
  );
  report.checks.push(
    "Two real GPT Luna turns overlap in each of two rounds",
    "Each chat keeps its account, native session and distinct marker on resume",
    "No automatic fallback, no credential copying, no account mutations requested",
  );
  await writeFile(join(root, "report.json"), JSON.stringify(report, null, 2));
  console.log(
    JSON.stringify({ ...report, evidence: join(root, "report.json") }, null, 2),
  );
} finally {
  if (child.exitCode === null) {
    const ended = new Promise((yes) => child.once("exit", yes));
    child.kill("SIGTERM");
    await ended;
  }
}

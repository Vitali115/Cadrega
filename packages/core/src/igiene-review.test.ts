// From GPT-6.2 Sol's independent reading of the hygiene work (26 Nov 2026): review-tests/igiene-engine.test.ts, ported
// as it was written, only its import paths moved beside the code it pins.
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { historySettingsSchema } from "@cadrega/contracts";
import { Engine } from "./engine";
import { jsonFile } from "./json-file";
import { CORE_SHUTDOWN_MS } from "./shutdown";
import { chat, children, idle, say, setup, until } from "./orchestra.harness";
import { TurnEmitter } from "../../providers/src/types";

type HistoryReads = {
  acrossChats(c?: unknown, tolerant?: boolean): Promise<boolean>;
  masksSecrets(tolerant?: boolean): Promise<boolean>;
  historyOn(tolerant?: boolean): Promise<boolean>;
};
async function flags(engine: Engine) {
  const read = engine as unknown as HistoryReads;
  return [await read.historyOn(true), await read.masksSecrets(true), await read.acrossChats(undefined, true)];
}

it.each(["syntax", "schema", "io"] as const)("uses privacy-safe defaults on %s failure before any successful read", async kind => {
  const root = await mkdtemp(join(tmpdir(), "igiene-history-review-"));
  try {
    const file = join(root, "history.json");
    if (kind === "io") await mkdir(file);
    else await writeFile(file, kind === "syntax" ? "{" : '{"enabled":"no"}');
    const settings = jsonFile(root, "history", historySettingsSchema);
    const {engine} = await setup(async () => {}, {}, {historySettings: settings});
    await expect(settings.get()).rejects.toThrow();
    if (kind !== "io") expect((await readdir(root)).filter(f => f.startsWith("history.unreadable-"))).toHaveLength(1);
    const unreadable = await flags(engine);
    await rm(file, {recursive: true});
    const missing = await flags(engine);
    expect({unreadable, missing}).toEqual({unreadable: [false, true, false], missing: [true, true, true]});
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

it("continues an Orchestra turn on last valid settings, while actual history reads remain strict", async () => {
  const root = await mkdtemp(join(tmpdir(), "igiene-history-run-"));
  const settings = jsonFile(root, "history", historySettingsSchema);
  try {
    await settings.save(historySettingsSchema.parse({enabled: true, maskSecrets: false, acrossChats: false}));
    let seen: {prompt: string; access: string} | undefined;
    const {engine, root: cwd} = await setup(async (c, orchestra) => {
      if (c.text === "start") {
        await writeFile(join(root, "history.json"), "{broken json");
        await orchestra.call(c.conversationId, "orchestra_start", {key: "child", title: "Child", prompt: "test job"});
      } else if (children(engine, parent.id).some(child => child.id === c.conversationId)) {
        new TurnEmitter(c).session("fixture-native");
        const access = await engine.request({method: "history", conversationId: c.conversationId, action: "show", chat: parent.id}, c.runId)
          .then(() => "allowed", error => error.constructor.name);
        seen = {prompt: c.instruction, access};
      }
      say(c, "answer", "finished");
    }, {}, {historySettings: settings, history: () => ({instruction: "FIXTURE HISTORY", env: {}, revoke() {}})});
    const parent = await chat(engine, cwd);
    await engine.request({method: "run.start", conversationId: parent.id, text: "start"});
    const child = await until(() => children(engine, parent.id)[0]);
    await until(() => engine.conversations.get(child.id)?.orchestra?.report);
    await idle(engine);
    expect(seen?.prompt).toContain("FIXTURE HISTORY");
    expect(seen?.prompt).not.toMatch(/reads the person's other chats|\[REDACTED\]/);
    expect(seen?.access).toBe("SyntaxError");
    await expect(engine.request({method: "run.start", conversationId: parent.id, text: "second"})).rejects.toThrow();
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

it("a stuck kept provider does not hold back archive flush on quit", async () => {
  let settle!: () => void;
  const providerClosed = new Promise<void>(resolve => { settle = resolve; });
  const called = vi.fn();
  const {engine, root} = await setup(async c => {
    say(c, "answer", "working");
    c.keepRuntime!({key: "", liveTasks: () => 1, stopTask: async () => {}, close: () => { called(); return providerClosed; }});
  });
  const c = await chat(engine, root);
  await engine.request({method: "run.start", conversationId: c.id, text: "hold"});
  await idle(engine);
  const flush = vi.spyOn(engine, "flush");
  vi.useFakeTimers();
  const closed = engine.close();
  try {
    await vi.advanceTimersByTimeAsync(CORE_SHUTDOWN_MS);
    expect(called).toHaveBeenCalledOnce();
    expect(flush).toHaveBeenCalled();
  } finally {
    settle();
    vi.useRealTimers();
    await closed;
    flush.mockRestore();
  }
});

it("ends a turn and revokes credentials when pre-provider Wallet preparation rejects", async () => {
  const revoke = vi.fn();
  const {engine, root} = await setup(async c => { say(c, "answer", "unexpected"); }, {}, {
    wallet: { listeners: new Set(), issue() { throw new Error("fixture Wallet issue failed"); } },
    history: () => ({instruction: "", env: {}, revoke}),
  });
  const c = await chat(engine, root);
  // Observe run.done at the moment it is assigned so the runner itself sees no stray rejection.
  const runs = engine.runs;
  const original = runs.set.bind(runs);
  const promise = vi.spyOn(runs, "set").mockImplementation((key, value) => {
    queueMicrotask(() => void value.done.catch(() => {}));
    return original(key, value);
  });
  try {
    await engine.request({method: "run.start", conversationId: c.id, text: "start"});
    const run = runs.get(c.id);
    await run?.done.catch(() => {});
    expect({stillRunning: runs.has(c.id), revoked: revoke.mock.calls.length}).toEqual({stillRunning: false, revoked: 1});
  } finally {
    promise.mockRestore();
  }
});


it("retains a successfully saved privacy change if the settings file then becomes unreadable", async () => {
  const root = await mkdtemp(join(tmpdir(), "igiene-history-save-"));
  try {
    const settings = jsonFile(root, "history", historySettingsSchema);
    await settings.save(historySettingsSchema.parse({enabled: true, acrossChats: true, maskSecrets: false}));
    const {engine} = await setup(async () => {}, {}, {historySettings: settings});
    expect(await flags(engine)).toEqual([true, false, true]);
    await engine.request({method: "history.settings.save", settings: {enabled: false, acrossChats: false, maskSecrets: true}});
    await writeFile(join(root, "history.json"), "{broken json");
    expect(await flags(engine)).toEqual([false, true, false]);
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});

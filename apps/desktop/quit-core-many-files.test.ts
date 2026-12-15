import { Console } from "node:console";
import { readFileSync } from "node:fs";
import { Writable } from "node:stream";
import { expect, it, vi } from "vitest";

it("prints every accepted file save when the owned core drains more than 100 writes", async () => {
  const source = readFileSync("packages/core/src/server.ts", "utf8");
  const start = source.indexOf("let closing = false;\nasync function close(");
  const end = source.indexOf('\nprocess.on("SIGTERM"', start);
  const saveNames = Array.from({ length: 101 }, (_, index) => `/fixture/queued-${index}.txt`);
  let stderr = "";
  const sink = new Writable({ write(chunk, _encoding, done) { stderr += chunk.toString(); done(); } });
  const output = new Console({ stdout: sink, stderr: sink });
  let timeout!: () => void;
  const bindings = {
    heartbeat: undefined,
    clients: new Map(),
    catalogs: { end() {} },
    server: { close() {} },
    clearCoreRecord() {},
    dataDir: "/fixture",
    workspaceService: { pendingSaves: saveNames.map((target, i) => ({ target, recoveryCopyConfirmed: i % 2 === 0 })) },
    storage: {},
    engine: {},
    mobilePush: undefined,
    connect: { close: () => new Promise(() => {}) },
    console: output,
    setTimeout: (call: () => void) => { timeout = call; return { unref() {} }; },
    process: { exit: vi.fn() },
  };
  const close = new Function(...Object.keys(bindings), source.slice(start, end) + "\nreturn close;")(...Object.values(bindings));
  void close(1000);
  const records = saveNames.map((name, i) =>
    "Unconfirmed file save " + name + (i % 2 === 0 ? " recovery copy confirmed" : " no confirmed recovery copy"));
  records.push("Core closing with unconfirmed file saves 101");
  expect(stderr.trim().split("\n")).toEqual(records);
  stderr = "";
  timeout();
  expect(stderr.split("\n").slice(0, records.length)).toEqual(records);
  expect(stderr.match(/Unconfirmed file save /g)).toHaveLength(101);
});

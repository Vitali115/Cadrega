import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectHost } from "./connect-host";

/**
 * Every child of the core lives by its parent's life line (GPT-6.2 Astra's third reading, T6): no
 * child of connect-host.ts is started without a stdin pipe the core holds, and without the flag
 * that makes connect.mjs end once that stdin ends. The host, the one child left (the rotation is not
 * in the app any more), has `--core-from-stdin`. A child added later without either fails here. The
 * proof that the flag does what it says runs the real bundle (packages/connect/src/cli.test.ts:
 * «the host told its core on its stdin»).
 */
const LIFE_FLAGS = ["--core-from-stdin", "--until-stdin-ends"];
const source = readFileSync(fileURLToPath(new URL("./connect-host.ts", import.meta.url)), "utf8");
const connectMain = readFileSync(fileURLToPath(new URL("../../connect/src/main.ts", import.meta.url)), "utf8");

/** Every call `spawn(…)` in the file, with its arguments up to the matching parenthesis. */
function spawnCalls(text: string) {
  const calls: string[] = [];
  for (const match of text.matchAll(/\bspawn\s*\(/g)) {
    let depth = 0;
    let end = match.index! + match[0].length - 1;
    for (; end < text.length; end++) {
      if (text[end] === "(") depth++;
      else if (text[end] === ")" && --depth === 0) break;
    }
    calls.push(text.slice(match.index!, end + 1));
  }
  return calls;
}

describe("every child of connect-host.ts holds the core's life line", () => {
  it("in its source: each spawn passes a stdin pipe and a flag that ends the child with that stdin", () => {
    const calls = spawnCalls(source);
    // The host, at least: a scan that finds nothing proves nothing.
    expect(calls.length).toBeGreaterThanOrEqual(1);
    for (const call of calls) {
      expect(call, call).toMatch(/stdio:\s*\[\s*"pipe"/);
      expect(
        LIFE_FLAGS.some((flag) => call.includes(`"${flag}"`)),
        `${call}\nhas none of ${LIFE_FLAGS.join(", ")}`,
      ).toBe(true);
    }
    // No other door to a process: everything this file starts goes through `spawn` above.
    expect(source).not.toMatch(/\b(fork|exec|execFile|execSync|execFileSync|spawnSync)\s*\(/);
    expect(source).not.toMatch(/stdio:\s*\[\s*"(ignore|inherit)"/);
  });

  it("in connect.mjs: the commands the core starts read the flag it gives them", () => {
    for (const call of spawnCalls(source)) {
      const command = /"(host|rotate-room|[a-z-]+)"/.exec(call.slice(call.indexOf("connectBundle")))?.[1];
      expect(command, call).toBeTruthy();
      const flag = LIFE_FLAGS.find((f) => call.includes(`"${f}"`))!;
      const body = connectMain.slice(connectMain.indexOf(command === "host" ? "async function host()" : `case "${command}"`));
      expect(body.indexOf(flag), `${command} reads ${flag}`).toBeGreaterThanOrEqual(0);
    }
  });
});

const controls = vi.hoisted(() => ({ read: vi.fn(), spawn: vi.fn() }));
vi.mock("../../connect/src/app-files", async (real) => ({ ...(await real<typeof import("../../connect/src/app-files")>()), readConnectSettings: controls.read }));
vi.mock("node:child_process", async (real) => ({ ...(await real<typeof import("node:child_process")>()), spawn: controls.spawn }));

/** A child that runs until it is told to end (its stdin ended, or a signal), then exits. */
function child() {
  const stdin = new PassThrough();
  const made = Object.assign(new EventEmitter(), {
    pid: 4242,
    stdin,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null as number | null,
    kill() {
      queueMicrotask(() => made.emit("exit", null, "SIGTERM"));
      return true;
    },
  });
  stdin.resume();
  stdin.on("finish", () => queueMicrotask(() => made.emit("exit", 0, null)));
  return made;
}

afterEach(() => vi.resetAllMocks());

describe("as the core really starts it", () => {
  it("the host gets a stdin pipe the core holds open while it runs, and its life flag", async () => {
    const started: Array<{ argv: string[]; options: { stdio: unknown[] }; made: ReturnType<typeof child> }> = [];
    controls.spawn.mockImplementation((_program: string, argv: string[], options: { stdio: unknown[] }) => {
      const made = child();
      started.push({ argv, options, made });
      return made;
    });
    controls.read.mockResolvedValue({ reachable: true, bridge: "ws://127.0.0.1:9", revision: "r".repeat(22) });
    const owner = connectHost({
      dataDir: "/nowhere",
      connectBundle: "connect.mjs",
      record: () => ({ url: "http://127.0.0.1:1", remote: "f".repeat(64), pid: 1, dataDir: "/nowhere", build: "fixture", startedAt: 1 }),
    });
    await owner.reconcile();
    const host = started[0]!;
    expect(host.argv).toContain("host");
    // Held: while the host runs, the core has not ended its stdin.
    expect(host.made.stdin.writableEnded).toBe(false);
    await owner.close();
    expect(host.made.stdin.writableEnded).toBe(true);
    for (const { argv, options } of started) {
      expect(options.stdio[0]).toBe("pipe");
      expect(argv).toContain("--core-from-stdin");
    }
  });
});

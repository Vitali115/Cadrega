import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

/**
 * For the tests of Connect's locks between processes (computer-locks.ts): a process of its own that
 * runs code of packages/connect/src, bundled with esbuild as cli.test.ts bundles the command line, so
 * that a lock is held, or a save made, by ANOTHER process, as the helper, a window and `pair-accept`
 * are. Nothing here is part of the app.
 */

/** What a child runs, by name: the modules at hand, its arguments in `args`, `say(line)` to stdout, `heard()` the next stdin line. */
const BODIES = {
  /** A window's helper: its folder held as main.ts holds it, until it is killed. */
  hold: `import { holdComputerWindow } from "./computer-locks";
holdComputerWindow(args[0], args[1]);
say("held");
setInterval(() => {}, 1 << 30);`,
  /** The one writer: a save of args (dir, data or "", pin, name); "wait": inside the lock, after an open «Dimentica» is finished, says "inside" and waits for a line. */
  save: `import { saveComputer } from "./computer-file";
const [dir, data, pin, name, wait] = args;
try {
  const file = await saveComputer(dir, { name, pin, identity: dir, remote: { host: "127.0.0.1", port: 1 } }, {
    ...(data ? { data } : {}),
    ...(wait === "wait" ? { from: async (current) => { say("inside"); await heard(); return { name, pin, identity: dir, remote: { host: "127.0.0.1", port: 1 } }; } } : {}),
  });
  say("saved " + file);
  process.exit(0);
} catch (error) {
  say("refused " + error.message);
  process.exit(1);
}`,
} as const;

const PRELUDE = `import { createInterface } from "node:readline";
const args = process.argv.slice(2);
const say = (line) => process.stdout.write(line + "\\n");
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const heard = async () => (await lines.next()).value;
`;

export interface Child {
  child: ChildProcessWithoutNullStreams;
  /** The next line it says. */
  line(): Promise<string>;
  exited: Promise<number | null>;
  stderr(): string;
}

/** The bundles, made once per test file; `close` removes them and ends every child still running. */
export async function lockRig() {
  const dir = await mkdtemp(join(tmpdir(), "lock-rig-"));
  const children: Child[] = [];
  const scripts = new Map<keyof typeof BODIES, string>();
  for (const name of Object.keys(BODIES) as Array<keyof typeof BODIES>) {
    const outfile = join(dir, `${name}.mjs`);
    await build({
      stdin: { contents: PRELUDE + BODIES[name], resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts", sourcefile: `${name}.ts` },
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node24",
      outfile,
      logLevel: "silent",
      banner: { js: 'import { createRequire as __nodeRequire } from "node:module"; const require = __nodeRequire(import.meta.url);' },
    });
    scripts.set(name, outfile);
  }
  return {
    run(name: keyof typeof BODIES, ...args: string[]): Child {
      const child = spawn(process.execPath, [scripts.get(name)!, ...args], { stdio: ["pipe", "pipe", "pipe"] });
      let err = "";
      child.stderr.on("data", (d: Buffer) => (err += d));
      const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
      const run: Child = {
        child,
        line: async () => String((await lines.next()).value ?? ""),
        exited: once(child, "exit").then(([code]) => code as number | null),
        stderr: () => err,
      };
      children.push(run);
      return run;
    },
    async close() {
      for (const { child, exited } of children) {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        await exited;
      }
      await rm(dir, { recursive: true, force: true });
    },
  };
}

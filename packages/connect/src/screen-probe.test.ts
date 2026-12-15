import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { parseScreenProbeArgs } from "./screen-probe-args";
import { SCREEN_PORT } from "./screen-service";

/**
 * The probe for the lead (screen-probe.ts): one file, bundled as the docs say, that runs the
 * Computer's own check. Its plumbing is tested here ONLY through its test option, against a loopback
 * port this test owns, with macOS's `/usr/bin/nc` standing for the daemon (as screen-identity.test.ts
 * does): only against a fixture port, never Screen Sharing. The probe without arguments is never run here.
 */
const darwin = process.platform === "darwin";
let dir = "";
let bundle = "";
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "screen-probe-"));
  bundle = join(dir, "screen-probe.mjs");
  await build({ entryPoints: [join(__dirname, "screen-probe.ts")], bundle: true, platform: "node", format: "esm", target: "node20", outfile: bundle, logLevel: "silent" });
});
afterAll(() => rm(dir, { recursive: true, force: true }));
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

async function freePort() {
  const probe = createServer();
  const port = await new Promise<number>((resolve) => probe.listen(0, "127.0.0.1", () => resolve((probe.address() as { port: number }).port)));
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

/** The bundled probe, run as the lead would run it (with this test's option), with what it said. */
async function probe(port: number) {
  if (port === SCREEN_PORT) throw new Error("The probe fixture cannot use the production port");
  const child = spawn(process.execPath, [bundle, "--test-against", String(port)], { stdio: ["ignore", "pipe", "pipe"], env: { PATH: "/usr/bin:/bin" } });
  let out = "";
  let err = "";
  child.stdout.on("data", (d: Buffer) => (out += d));
  child.stderr.on("data", (d: Buffer) => (err += d));
  const [code] = (await once(child, "exit")) as [number];
  const line = out.split("\n").find((l) => l.startsWith("screen-probe-result "));
  return { code, out, err, result: line ? (JSON.parse(line.slice("screen-probe-result ".length)) as { verdict: string; who: string | null }) : undefined };
}

describe("the probe for the lead", () => {
  it("is one file that needs nothing beside it: only Node's own modules", async () => {
    const text = await readFile(bundle, "utf8");
    const imports = [...text.matchAll(/\bfrom\s+"([^"]+)"/g)].map((m) => m[1]);
    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter((i) => !i!.startsWith("node:"))).toEqual([]);
    expect(text).not.toMatch(/\brequire\(/);
  });

  it("runs the Computer's own connector without arguments; its one other form is for fixture ports", async () => {
    const source = await readFile(join(__dirname, "screen-probe.ts"), "utf8");
    expect(source).toMatch(/test === undefined \? await fixedScreenService\(\)\.open\(overall\) : await openVerified\(SCREEN_HOST, port, expected, overall\)/);
    expect(source).not.toMatch(/process\.env|\.write\(\s*opened\.socket|opened\.socket\.write/);
  });

  it("rejects the production port and invalid arguments in the pure parser", () => {
    expect(() => parseScreenProbeArgs(["--test-against", "5900"])).toThrow(/never/);
    for (const args of [["--test-against", "80"], ["--port", "41110"], ["--test-against"], ["--test-against", "41110", "x"]]) {
      expect(() => parseScreenProbeArgs(args), args.join(" ")).toThrow();
    }
    expect(parseScreenProbeArgs([])).toBeUndefined();
    expect(parseScreenProbeArgs(["--test-against", "41110"])).toBe(41110);
  });

  it("Connect tests reserve the real screen port for the parser refusal and spawn the probe only in fixture mode", async () => {
    const port = new RegExp(`\\b${SCREEN_PORT}\\b`);
    const tests = (await readdir(__dirname)).filter((file) => file.endsWith(".test.ts"));
    for (const file of tests) {
      let source = await readFile(join(__dirname, file), "utf8");
      if (file === "screen-probe.test.ts") {
        const parserRefusal = `expect(() => parseScreenProbeArgs(["--test-against", "${SCREEN_PORT}"])).toThrow(/never/);`;
        expect(source).toContain(parserRefusal);
        source = source.replace(parserRefusal, "");
        expect(source.match(/\bspawn\(process\.execPath,/g)).toHaveLength(1);
        expect(source).toContain('[bundle, "--test-against", String(port)]');
      }
      expect(source, file).not.toMatch(port);
      expect(source, file).not.toMatch(/\bfixedScreenService\s*\(/);
    }
  });

  it.runIf(darwin)("against a test's port: Apple's nc verified, with its greeting and who it was; this Node refused at «path differs»; nothing listening; nothing is sent to the service", async () => {
    const port = await freePort();
    const nc = spawn("/usr/bin/nc", ["-l", "127.0.0.1", String(port)], { stdio: ["pipe", "pipe", "ignore"] });
    cleanup.push(() => nc.kill("SIGKILL"));
    let sent = "";
    nc.stdout.on("data", (d: Buffer) => (sent += d));
    nc.stdin.write("RFB 003.889\n");
    let ok = await probe(port);
    for (let i = 0; ok.result?.verdict === "no-service" && i < 60; i++) {
      await new Promise((r) => setTimeout(r, 50));
      ok = await probe(port);
    }
    expect(ok.code).toBe(0);
    expect(ok.result?.verdict).toBe("ok");
    expect(ok.result?.who).toMatch(new RegExp(`^127\\.0\\.0\\.1:${port}<->127\\.0\\.0\\.1:\\d+ held by com\\.apple\\.nc at /usr/bin/nc \\(pid ${nc.pid}\\): verified$`));
    expect(ok.out).toContain(`screen-probe: connecting to 127.0.0.1:${port}, expecting com.apple.nc at /usr/bin/nc`);
    expect(ok.out).toContain('screen-probe: greeting: "RFB 003.889\\n"');
    // nc prints what it receives: nothing came (the probe closed with a reset, having sent nothing).
    await new Promise((r) => setTimeout(r, 200));
    expect(sent).toBe("");

    // A service of this Node's: speaks RFB, is not Apple's code.
    const sockets: Socket[] = [];
    let received = 0;
    const fake = createServer((s) => (s.on("error", () => {}), s.on("data", (d: Buffer) => (received += d.length)), sockets.push(s), s.write("RFB 003.889\n")));
    await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
    cleanup.push(() => new Promise<void>((r) => (sockets.forEach((s) => s.destroy()), fake.close(() => r()))));
    const fakePort = (fake.address() as { port: number }).port;
    const refused = await probe(fakePort);
    expect(refused.code).toBe(2);
    expect(refused.result?.verdict).toBe("not-apple");
    expect(refused.result?.who).toMatch(new RegExp(`^127\\.0\\.0\\.1:${fakePort}<->127\\.0\\.0\\.1:\\d+ held by node at \\S+ \\(pid ${process.pid}\\): path differs \\(expected /usr/bin/nc\\)$`));
    expect(received).toBe(0);

    const none = await freePort();
    const nothing = await probe(none);
    expect(nothing.code).toBe(1);
    expect(nothing.result).toEqual({ verdict: "no-service", who: `nothing listens on 127.0.0.1:${none}` });
  });
});

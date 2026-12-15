import { afterEach, beforeEach, expect, it } from "vitest";
import { createServer, type Server, type ServerResponse } from "node:http";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { OpenCodeClient, OpenCodeHttpError, SseParser, opencodeEventOf, type OpenCodeEvent } from "./opencode-client";
import {
  findOpencodeBinary,
  OpenCodeServer,
  opencodeProbeEnvironment,
  opencodeReadyUrl,
  opencodeServerEnvironment,
  opencodeVersion,
  opencodeVersionAtLeast,
  redactOpencode,
} from "./opencode-runtime";
import { alive, FakeOpencode, fakeOpencodeHome } from "./fixtures/opencode-fake";

let home: Awaited<ReturnType<typeof fakeOpencodeHome>>;
beforeEach(async () => {
  home = await fakeOpencodeHome();
});
afterEach(async () => {
  await home.dispose();
});

it("parses SSE over any chunk boundary: CRLF, multiline data, comments and heartbeats", () => {
  const parser = new SseParser();
  const whole = ': proxy heartbeat\r\ndata: {"type":"a",\r\ndata: "properties":{"x":1}}\r\n\r\nid: 7\ndata: {"type":"server.heartbeat","properties":{}}\n\ndata: {"type":"b","properties":{"t":"é✓"}}\r\r\n';
  const frames: string[] = [];
  // One character at a time: every boundary is crossed.
  for (const ch of whole) frames.push(...parser.feed(ch));
  expect(frames).toEqual(['{"type":"a",\n"properties":{"x":1}}', '{"type":"server.heartbeat","properties":{}}', '{"type":"b","properties":{"t":"é✓"}}']);
  expect(frames.map(opencodeEventOf).map((e) => e?.type)).toEqual(["a", "server.heartbeat", "b"]);
  // `/global/event` wraps events; a frame that is not one is skipped, never thrown.
  expect(opencodeEventOf('{"directory":"/w","payload":{"type":"session.idle","properties":{"sessionID":"s"}}}')).toEqual({ type: "session.idle", properties: { sessionID: "s" } });
  expect(opencodeEventOf("not json")).toBeUndefined();
});

it("calls with HTTP Basic as `opencode`, the directory on every call, and says a refusal with its status", async () => {
  const fake = await new FakeOpencode().start();
  try {
    const client = new OpenCodeClient({ baseUrl: `http://127.0.0.1:${fake.port}`, password: "secret-password", directory: "/private/tmp/w" });
    expect(client.authorization).toBe(`Basic ${Buffer.from("opencode:secret-password").toString("base64")}`);
    const created = await client.createSession({ title: "t", permission: [{ permission: "*", pattern: "*", action: "allow" }] });
    expect(created.id).toMatch(/^ses_/);
    await client.updateSession(created.id, { permission: [] });
    expect(fake.requests.map((r) => [r.method, r.path, r.query.get("directory"), r.auth])).toEqual([
      ["POST", "/session", "/private/tmp/w", client.authorization],
      ["PATCH", `/session/${created.id}`, "/private/tmp/w", client.authorization],
    ]);
    const missing = await client.getSession("ses_none").catch((e) => e);
    expect(missing).toBeInstanceOf(OpenCodeHttpError);
    expect(missing.status).toBe(404);
    expect(() => new OpenCodeClient({ baseUrl: "http://example.com", password: "x", directory: "/" })).toThrow("loopback");
  } finally {
    await fake.close();
  }
});

it("keeps the event stream alive: a silent stream is dropped and reconnected, and gives up after its backoff", async () => {
  const streams = new Set<ServerResponse>();
  let connections = 0;
  let refuse = false;
  const server: Server = createServer((_req, res) => {
    if (refuse) return void res.writeHead(503).end();
    connections++;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(`data: {"type":"server.connected","properties":{"n":${connections}}}\n\n`);
    streams.add(res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const events: OpenCodeEvent[] = [];
  const opened: boolean[] = [];
  const drops: string[] = [];
  let ended: Error | undefined;
  const client = new OpenCodeClient({ baseUrl: `http://127.0.0.1:${port}`, password: "p", directory: "/w" });
  const stream = client.events(
    { onEvent: (e) => events.push(e), onOpen: (again) => opened.push(again), onDrop: (e) => drops.push(e.message), onEnd: (e) => (ended = e) },
    { heartbeatMs: 150, backoff: [20, 20] },
  );
  try {
    await stream.start();
    // Silence past the watchdog: dropped and opened again.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(connections).toBeGreaterThanOrEqual(2);
    expect(opened.slice(0, 2)).toEqual([false, true]);
    expect(drops[0]).toContain("silent");
    expect(events.filter((e) => e.type === "server.connected").length).toBeGreaterThanOrEqual(2);
    // The server refuses from now on: past the backoff, the stream ends for good.
    refuse = true;
    for (const s of streams) s.destroy();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(ended).toBeInstanceOf(Error);
  } finally {
    await stream.close();
    for (const s of streams) s.destroy();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it("starts the server with a fresh password, parses the port of the ready line (4096 included), and ends it", async () => {
  const fake = await new FakeOpencode().start();
  try {
    const server = await OpenCodeServer.start({
      binary: home.binary,
      cwd: home.work,
      env: { PATH: process.env.PATH, FAKE_OPENCODE_PORT: String(fake.port), FAKE_OPENCODE_ENV_DIR: home.envs, OPENCODE_SERVER_PASSWORD: "inherited", OPENCODE_SERVER_USERNAME: "someone" },
      config: { mcp: { cadrega_canvas: { type: "remote", url: "http://127.0.0.1:1/canvas" } } },
    });
    expect(server.url).toBe(`http://127.0.0.1:${fake.port}`);
    expect(server.version).toBe("1.19.6");
    const [started] = await home.started();
    expect(started!.env.OPENCODE_SERVER_PASSWORD).toBe(server.password);
    expect(server.password).not.toBe("inherited");
    expect(started!.env.OPENCODE_SERVER_USERNAME).toBeUndefined();
    expect(fake.requests[0]).toMatchObject({ path: "/global/health", auth: server.authorization });
    await server.close();
    expect(alive(started!.pid)).toBe(false);
  } finally {
    await fake.close();
  }
  // The 4096 a first `--port 0` takes is read like any other port, split chunks included.
  expect(opencodeReadyUrl("Warning: x\nopencode server listening on http://127.0.0.1:4096\n")).toBe("http://127.0.0.1:4096");
  expect(opencodeReadyUrl("opencode server listening on http://127.0.0.1:64324")).toBe("http://127.0.0.1:64324");
  expect(opencodeReadyUrl("opencode server listen")).toBeUndefined();
});

it("retries a locked shared database at start, and says other start failures with stderr redacted", async () => {
  const counter = join(home.root, "count");
  const flaky = join(home.root, "flaky");
  const fake = await new FakeOpencode().start();
  try {
    await writeFile(
      flaky,
      `#!/bin/sh\nn=$(cat "${counter}" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${counter}"\nif [ $n -lt 2 ]; then echo "SQLITE_BUSY: database is locked" >&2; exit 1; fi\necho "opencode server listening on http://127.0.0.1:$FAKE_OPENCODE_PORT"\nexec sleep 600\n`,
      { mode: 0o755 },
    );
    const server = await OpenCodeServer.start({ binary: flaky, cwd: home.work, env: { PATH: process.env.PATH, FAKE_OPENCODE_PORT: String(fake.port) } });
    expect(server.url).toBe(`http://127.0.0.1:${fake.port}`);
    await server.close();
  } finally {
    await fake.close();
  }
  const failure = await OpenCodeServer.start({
    binary: home.binary,
    cwd: home.work,
    env: { PATH: process.env.PATH, FAKE_OPENCODE_STDERR: "boom Authorization: Bearer abcdefghijklmnop ANTHROPIC_API_KEY=sk-123456" },
  }).catch((e) => e);
  expect(failure.message).toContain("exited before it was ready");
  expect(failure.message).not.toContain("abcdefghijklmnop");
  expect(failure.message).not.toContain("sk-123456");
  expect(redactOpencode("pw hunter22 here", ["hunter22"])).toBe("pw [REDACTED] here");
});

it("finds the person's binary: the override only, else PATH, else the installer's folder under HOME; never without HOME", async () => {
  expect(await findOpencodeBinary({ CADREGA_OPENCODE_BINARY: home.binary })).toBe(home.binary);
  expect(await findOpencodeBinary({ CADREGA_OPENCODE_BINARY: join(home.root, "missing") })).toBeUndefined();
  expect(await findOpencodeBinary({ PATH: home.root })).toBe(home.binary);
  const installer = join(home.root, "h");
  await (await import("node:fs/promises")).mkdir(join(installer, ".opencode", "bin"), { recursive: true });
  await writeFile(join(installer, ".opencode", "bin", "opencode"), "#!/bin/sh\n", { mode: 0o755 });
  expect(await findOpencodeBinary({ PATH: "/nonexistent", HOME: installer })).toBe(join(installer, ".opencode", "bin", "opencode"));
  expect(await findOpencodeBinary({})).toBeUndefined();
  expect(await opencodeVersion(home.binary, { PATH: process.env.PATH })).toBe("1.19.6");
  expect(opencodeVersionAtLeast("1.19.6")).toBe(true);
  expect(opencodeVersionAtLeast("1.14.18")).toBe(false);
  expect(opencodeVersionAtLeast("2.0.0")).toBe(true);
});

it("Windows: a PATH folder offers opencode.exe first, then npm's opencode.cmd (started without a shell, windows-shim.ts)", async () => {
  const { mkdir } = await import("node:fs/promises");
  const npm = join(home.root, "npm"), native = join(home.root, "native");
  await mkdir(npm, { recursive: true });
  await mkdir(native, { recursive: true });
  await writeFile(join(npm, "opencode.cmd"), "@ECHO off\r\n", { mode: 0o755 });
  await writeFile(join(npm, "opencode.ps1"), "", { mode: 0o755 });
  // On this host the folders are POSIX paths (executable bits set, as Windows does not ask); only the names and PATH's split follow Windows.
  expect(await findOpencodeBinary({ Path: npm }, "win32")).toBe(join(npm, "opencode.cmd"));
  await writeFile(join(npm, "opencode.exe"), "MZ", { mode: 0o755 });
  expect(await findOpencodeBinary({ Path: npm }, "win32")).toBe(join(npm, "opencode.exe"));
  expect(await findOpencodeBinary({ Path: npm, PATHEXT: ".EXE" }, "win32")).toBe(join(npm, "opencode.exe"));
  await writeFile(join(native, "opencode.cmd"), "@ECHO off\r\n", { mode: 0o755 });
  expect(await findOpencodeBinary({ Path: `${native};${npm}` }, "win32")).toBe(join(native, "opencode.cmd"));
  expect(await findOpencodeBinary({ Path: `${native};${npm}`, PATHEXT: ".COM;.EXE" }, "win32")).toBe(join(npm, "opencode.exe"));
  // macOS and Linux never take a Windows file for the program.
  expect(await findOpencodeBinary({ PATH: npm })).toBeUndefined();
});

it("builds the environments: probes never update or fetch, the server's config merges the person's inline one", () => {
  const probe = opencodeProbeEnvironment({ HOME: "/h", OPENCODE_SERVER_PASSWORD: "x", ELECTRON_RUN_AS_NODE: "1" });
  expect(probe).toMatchObject({ HOME: "/h", OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1", OPENCODE_CLIENT: "cadrega" });
  expect(probe.OPENCODE_SERVER_PASSWORD).toBeUndefined();
  expect(probe.ELECTRON_RUN_AS_NODE).toBeUndefined();
  const env = opencodeServerEnvironment(
    { OPENCODE_CONFIG_CONTENT: JSON.stringify({ theme: "x", mcp: { mine: { type: "local", command: ["m"] } } }) },
    "pw",
    { mcp: { cadrega_canvas: { type: "remote", url: "u" } } },
  );
  expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT!)).toEqual({ theme: "x", mcp: { mine: { type: "local", command: ["m"] }, cadrega_canvas: { type: "remote", url: "u" } } });
  expect(env.OPENCODE_SERVER_PASSWORD).toBe("pw");
});

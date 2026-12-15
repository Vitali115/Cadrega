import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer, type RawData } from "ws";
import type { DeviceAction } from "@cadrega/contracts";
import {
  ROTATION_CYCLE,
  SERVE_SIM_MSG_BUTTON,
  SERVE_SIM_MSG_ORIENTATION,
  SHAKE_NOTIFICATION,
  captureSimulatorPng,
  runDeviceAction,
  sendServeSimInput,
  serveSimMessage,
  validateDeviceUrl,
} from "./DeviceActions";
import type { CommandResult, CommandRunner } from "./DeviceHost";

const U = "A1B2C3D4-E5F6-4711-8899-AABBCCDDEEFF";
const HUB = "http://127.0.0.1:1";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 1, 2, 3, 4]);

const ok = (stdout = "", stderr = ""): CommandResult => ({ stdout, stderr, code: 0 });
const fail = (code: number, stderr = "", stdout = ""): CommandResult => ({ stdout, stderr, code });

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

/** A runner that answers every command with `result`, and writes a PNG where `--type=png` points. */
function runner(result: CommandResult = ok()) {
  const shots: string[] = [];
  const run = vi.fn<CommandRunner>(async (_command, args) => {
    const index = args.indexOf("--type=png");
    if (index >= 0) {
      const out = args[index + 1]!;
      await writeFile(out, PNG);
      shots.push(out);
    }
    return result;
  });
  return { run, shots };
}

const commands = (run: ReturnType<typeof runner>["run"]) => run.mock.calls.map(([command, args]) => [command, [...args]]);

let scratch = "";
beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "dsp-"));
});
afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe("runDeviceAction: simctl actions run as xcrun with an argument array", () => {
  it("appearance", async () => {
    const { run } = runner();
    expect(await runDeviceAction(run, U, { type: "appearance", mode: "dark" })).toEqual({ ok: true, action: "appearance" });
    await runDeviceAction(run, U, { type: "appearance", mode: "light" });
    expect(commands(run)).toEqual([
      ["xcrun", ["simctl", "ui", U, "appearance", "dark"]],
      ["xcrun", ["simctl", "ui", U, "appearance", "light"]],
    ]);
  });

  it("appearance refuses a mode outside light/dark", async () => {
    const { run } = runner();
    await expect(
      runDeviceAction(run, U, { type: "appearance", mode: "sepia" } as unknown as DeviceAction),
    ).rejects.toThrow(/Invalid appearance mode/);
    expect(run).not.toHaveBeenCalled();
  });

  it("shake posts the Simulator's shake notification", async () => {
    const { run } = runner();
    expect(await runDeviceAction(run, U, { type: "shake" })).toEqual({ ok: true, action: "shake" });
    expect(SHAKE_NOTIFICATION).toBe("com.apple.UIKit.SimulatorShake");
    expect(commands(run)).toEqual([["xcrun", ["simctl", "spawn", U, "notifyutil", "-p", "com.apple.UIKit.SimulatorShake"]]]);
  });

  it("openUrl", async () => {
    const { run } = runner();
    expect(await runDeviceAction(run, U, { type: "openUrl", url: "https://example.com/a?b=1&c=2" })).toEqual({ ok: true, action: "openUrl" });
    expect(commands(run)).toEqual([["xcrun", ["simctl", "openurl", U, "https://example.com/a?b=1&c=2"]]]);
  });

  it("installApp takes an absolute .app", async () => {
    const { run } = runner();
    await runDeviceAction(run, U, { type: "installApp", appPath: "/abs/My.app" });
    expect(commands(run)).toEqual([["xcrun", ["simctl", "install", U, "/abs/My.app"]]]);
  });

  it("launchApp", async () => {
    const { run } = runner(ok("com.example.app: 51234"));
    expect(await runDeviceAction(run, U, { type: "launchApp", bundleId: "com.example.app" })).toEqual({
      ok: true,
      action: "launchApp",
      output: "com.example.app: 51234",
    });
    expect(commands(run)).toEqual([["xcrun", ["simctl", "launch", U, "com.example.app"]]]);
  });

  it("boot, tolerating a simulator already booted", async () => {
    const { run } = runner();
    expect(await runDeviceAction(run, U, { type: "boot" })).toEqual({ ok: true, action: "boot" });
    expect(commands(run)).toEqual([["xcrun", ["simctl", "boot", U]]]);

    const booted = runner(
      fail(
        149,
        "An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\nUnable to boot device in current state: Booted",
      ),
    );
    const result = await runDeviceAction(booted.run, U, { type: "boot" });
    expect(result.ok).toBe(true);
    expect(result.action).toBe("boot");
  });

  it("shutdown, tolerating a simulator already shut down", async () => {
    const { run } = runner();
    await runDeviceAction(run, U, { type: "shutdown" });
    expect(commands(run)).toEqual([["xcrun", ["simctl", "shutdown", U]]]);

    const already = runner(fail(149, "Unable to shutdown device in current state: Shutdown"));
    expect((await runDeviceAction(already.run, U, { type: "shutdown" })).ok).toBe(true);
  });

  it("boot and shutdown fail for any other reason, with the text", async () => {
    await expect(runDeviceAction(runner(fail(148, "Invalid device or device pair")).run, U, { type: "boot" })).rejects.toThrow(
      /simctl boot non è riuscito \(codice di uscita 148\): Invalid device or device pair/,
    );
    // The tolerated text of the other command is not tolerated here.
    await expect(
      runDeviceAction(runner(fail(149, "Unable to shutdown device in current state: Shutdown")).run, U, { type: "boot" }),
    ).rejects.toThrow(/simctl boot non è riuscito/);
  });

  it("every call passes a timeout and nothing else is spawned", async () => {
    const { run } = runner();
    for (const action of [
      { type: "appearance", mode: "dark" },
      { type: "shake" },
      { type: "openUrl", url: "myapp://x" },
      { type: "installApp", appPath: "/abs/My.app" },
      { type: "launchApp", bundleId: "com.example.app" },
      { type: "boot" },
      { type: "shutdown" },
      { type: "screenshot" },
    ] satisfies DeviceAction[]) {
      await runDeviceAction(run, U, action);
    }
    expect(run).toHaveBeenCalledTimes(8);
    for (const [command, args, options] of run.mock.calls) {
      expect(command).toBe("xcrun");
      expect(args[0]).toBe("simctl");
      expect(args).toContain(U);
      expect(options?.timeoutMs).toBeGreaterThan(0);
    }
  });
});

describe("runDeviceAction: screenshot", () => {
  it("without saving: base64 back, and the temporary file is removed", async () => {
    const { run, shots } = runner();
    const result = await runDeviceAction(run, U, { type: "screenshot" }, { saveScreenshot: false });
    expect(result).toEqual({ ok: true, action: "screenshot", screenshotBase64: PNG.toString("base64") });
    expect(shots).toHaveLength(1);
    const out = shots[0]!;
    expect(commands(run)).toEqual([["xcrun", ["simctl", "io", U, "screenshot", "--type=png", out]]]);
    expect(out.startsWith(tmpdir())).toBe(true);
    expect(out).toMatch(new RegExp(`sim-${U}-\\d+-[0-9a-f]{8}\\.png$`));
    expect(await exists(out)).toBe(false);
  });

  it("saving with a screenshots dir: the file stays and its path comes back", async () => {
    const dir = join(scratch, "screenshots");
    const { run, shots } = runner();
    const result = await runDeviceAction(run, U, { type: "screenshot" }, { saveScreenshot: true, screenshotsDir: dir });
    expect(result.screenshotPath).toBe(shots[0]);
    expect(result.screenshotPath!.startsWith(`${dir}/`)).toBe(true);
    expect(result.screenshotBase64).toBeUndefined();
    expect((await readFile(result.screenshotPath!)).equals(PNG)).toBe(true);

    const withBase64 = await runDeviceAction(run, U, { type: "screenshot" }, { saveScreenshot: true, screenshotsDir: dir, includeScreenshotBase64: true });
    expect(withBase64.screenshotBase64).toBe(PNG.toString("base64"));
    expect(await exists(withBase64.screenshotPath!)).toBe(true);
  });

  it("saveScreenshot without a dir does not keep the file", async () => {
    const { run, shots } = runner();
    const result = await runDeviceAction(run, U, { type: "screenshot" }, { saveScreenshot: true });
    expect(result.screenshotPath).toBeUndefined();
    expect(result.screenshotBase64).toBe(PNG.toString("base64"));
    expect(await exists(shots[0]!)).toBe(false);
  });

  it("a failed capture is an error, and its temporary file is removed all the same", async () => {
    const { run, shots } = runner(fail(1, "Error: No booted devices"));
    await expect(runDeviceAction(run, U, { type: "screenshot" })).rejects.toThrow(/simctl screenshot non è riuscito.*No booted devices/);
    expect(shots).toHaveLength(1);
    expect(await exists(shots[0]!)).toBe(false);
  });

  it("captureSimulatorPng returns the PNG bytes and leaves no file", async () => {
    const { run, shots } = runner();
    const png = await captureSimulatorPng(run, U);
    expect(png.equals(PNG)).toBe(true);
    expect(await exists(shots[0]!)).toBe(false);
  });
});

describe("runDeviceAction: Home and rotation on serve-sim's input socket", () => {
  const message = (tag: number, payload: unknown) => Buffer.concat([Buffer.from([tag]), Buffer.from(JSON.stringify(payload), "utf8")]);

  it("home sends [0x04, {button:home}]", async () => {
    const { run } = runner();
    const sendInput = vi.fn(async (_origin: string, _udid: string, _message: Buffer) => undefined);
    expect(await runDeviceAction(run, U, { type: "home" }, { hubOrigin: HUB, sendInput })).toEqual({ ok: true, action: "home" });
    expect(sendInput).toHaveBeenCalledTimes(1);
    const [origin, udid, sent] = sendInput.mock.calls[0]!;
    expect(origin).toBe(HUB);
    expect(udid).toBe(U);
    expect(SERVE_SIM_MSG_BUTTON).toBe(0x04);
    expect(sent.equals(message(0x04, { button: "home" }))).toBe(true);
    expect([...sent]).toEqual([0x04, ...Buffer.from('{"button":"home"}')]);
    expect(run).not.toHaveBeenCalled();
  });

  it("rotate sends [0x07, {orientation}] in serve-sim's names; the default is landscapeLeft", async () => {
    const { run } = runner();
    const sendInput = vi.fn(async (_origin: string, _udid: string, _message: Buffer) => undefined);
    expect(await runDeviceAction(run, U, { type: "rotate", orientation: "landscapeRight" }, { hubOrigin: HUB, sendInput })).toEqual({
      ok: true,
      action: "rotate",
      output: "landscapeRight",
    });
    expect(SERVE_SIM_MSG_ORIENTATION).toBe(0x07);
    expect(sendInput.mock.calls[0]![2].equals(message(0x07, { orientation: "landscape_right" }))).toBe(true);

    await runDeviceAction(run, U, { type: "rotate" }, { hubOrigin: HUB, sendInput });
    expect(sendInput.mock.calls[1]![2].equals(message(0x07, { orientation: "landscape_left" }))).toBe(true);

    for (const [orientation, wire] of [
      ["portrait", "portrait"],
      ["portraitUpsideDown", "portrait_upside_down"],
    ] as const) {
      await runDeviceAction(run, U, { type: "rotate", orientation }, { hubOrigin: HUB, sendInput });
      expect(sendInput.mock.calls.at(-1)![2].equals(message(0x07, { orientation: wire }))).toBe(true);
    }
    expect(ROTATION_CYCLE).toEqual(["portrait", "landscapeLeft", "portraitUpsideDown", "landscapeRight"]);
    expect(run).not.toHaveBeenCalled();
  });

  it("rotate refuses an unknown orientation", async () => {
    const sendInput = vi.fn(async (_origin: string, _udid: string, _message: Buffer) => undefined);
    await expect(
      runDeviceAction(runner().run, U, { type: "rotate", orientation: "sideways" } as unknown as DeviceAction, { hubOrigin: HUB, sendInput }),
    ).rejects.toThrow(/Invalid orientation/);
    expect(sendInput).not.toHaveBeenCalled();
  });

  it("without a hub origin, home and rotate throw and nothing is sent or run", async () => {
    const { run } = runner();
    const sendInput = vi.fn(async (_origin: string, _udid: string, _message: Buffer) => undefined);
    for (const hubOrigin of [undefined, null, ""]) {
      await expect(runDeviceAction(run, U, { type: "home" }, { hubOrigin, sendInput })).rejects.toThrow(/aprilo prima/);
      await expect(runDeviceAction(run, U, { type: "rotate", orientation: "portrait" }, { hubOrigin, sendInput })).rejects.toThrow(
        /aprilo prima/,
      );
    }
    expect(sendInput).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("serveSimMessage is one tag byte then JSON", () => {
    expect([...serveSimMessage(0x04, { button: "home" })]).toEqual([0x04, ...Buffer.from('{"button":"home"}')]);
  });
});

describe("runDeviceAction: rejections before anything runs", () => {
  it("refuses bad UDIDs", async () => {
    const { run } = runner();
    const sendInput = vi.fn(async (_origin: string, _udid: string, _message: Buffer) => undefined);
    for (const udid of ["abc", "-flag", "A1B2C3D4 ; rm -rf", "--device=x", "A1B2C3D4/../x", "", "A1B2C3D4\nE5F6"]) {
      await expect(runDeviceAction(run, udid, { type: "shake" }), JSON.stringify(udid)).rejects.toThrow(/UDID non valido/);
      await expect(runDeviceAction(run, udid, { type: "home" }, { hubOrigin: HUB, sendInput })).rejects.toThrow(/UDID non valido/);
    }
    expect(run).not.toHaveBeenCalled();
    expect(sendInput).not.toHaveBeenCalled();
  });

  it("refuses local, script and malformed URLs", async () => {
    const { run } = runner();
    for (const url of [
      "file:///etc/passwd",
      "FILE:///etc/passwd",
      "javascript:alert(1)",
      "data:text/html,x",
      "vbscript:msgbox(1)",
      "blob:https://example.com/uuid",
      "-x",
      "--help",
      "http://a b",
      "https://example.com/\tx",
      "myapp://x$(id)",
      "myapp://x;ls",
      "myapp://x`id`",
      "myapp://x|sh",
      "myapp://x>out",
      "myapp://x'y",
      'myapp://x"y',
      "myapp://x\\y",
      "not a url",
      "noscheme",
      "http://",
    ]) {
      await expect(runDeviceAction(run, U, { type: "openUrl", url }), JSON.stringify(url)).rejects.toThrow();
      expect(() => validateDeviceUrl(url), JSON.stringify(url)).toThrow();
    }
    expect(run).not.toHaveBeenCalled();
  });

  it("allows http(s), an app's own scheme and an Expo dev-client link, passed as one argument unchanged", async () => {
    const allowed = [
      "https://example.com/a?b=1&c=2",
      "http://127.0.0.1:8081/index.bundle?platform=ios",
      "myapp://path/to?x=1",
      "exp+myapp://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A8081",
    ];
    for (const url of allowed) {
      expect(validateDeviceUrl(url)).toBe(url);
      const { run } = runner();
      await runDeviceAction(run, U, { type: "openUrl", url });
      expect(commands(run)).toEqual([["xcrun", ["simctl", "openurl", U, url]]]);
    }
    expect(validateDeviceUrl("  myapp://x  ")).toBe("myapp://x");
  });

  it("refuses app paths a simulator cannot take", async () => {
    const { run } = runner();
    for (const appPath of ["relative/My.app", "./My.app", "/tmp/../etc/My.app", "/tmp/My.ipa", "/tmp/notes.txt", "/tmp/My.app\u0000", "~/My.app"]) {
      await expect(runDeviceAction(run, U, { type: "installApp", appPath }), JSON.stringify(appPath)).rejects.toThrow(/Percorso dell'app non valido/);
    }
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses bad bundle ids", async () => {
    const { run } = runner();
    for (const bundleId of ["com..x;", "-com.x", "com.example app", "com.example.app;id", "nodots", ".com.x", "com.x/../y"]) {
      await expect(runDeviceAction(run, U, { type: "launchApp", bundleId }), JSON.stringify(bundleId)).rejects.toThrow(
        /Bundle ID non valido/,
      );
    }
    expect(run).not.toHaveBeenCalled();
  });
});

describe("runDeviceAction: failures", () => {
  it("a non-zero exit becomes an Error with the stderr text", async () => {
    const { run } = runner(fail(1, "LSApplicationWorkspace: no application is registered to handle myapp://x"));
    await expect(runDeviceAction(run, U, { type: "openUrl", url: "myapp://x" })).rejects.toThrow(
      /simctl openurl non è riuscito \(codice di uscita 1\): LSApplicationWorkspace: no application is registered/,
    );
    const install = runner(fail(22, "", "An error was encountered processing the command: Failed to install the requested application"));
    await expect(runDeviceAction(install.run, U, { type: "installApp", appPath: "/abs/My.app" })).rejects.toThrow(
      /Failed to install the requested application/,
    );
  });

  it("code 127 (no xcrun) names Xcode", async () => {
    const { run } = runner(fail(127, "spawn xcrun ENOENT"));
    await expect(runDeviceAction(run, U, { type: "shake" })).rejects.toThrow(/Xcode/);
    await expect(runDeviceAction(run, U, { type: "boot" })).rejects.toThrow(/xcrun non è stato trovato/);
  });
});

// ---------------------------------------------------------------------------------------------

describe("sendServeSimInput against a real loopback socket", () => {
  const servers: Server[] = [];
  const wsServers: WebSocketServer[] = [];
  afterEach(async () => {
    for (const wss of wsServers.splice(0)) {
      for (const socket of wss.clients) socket.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
    await Promise.all(
      servers.splice(0).map(
        (server) =>
          new Promise<void>((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve());
          }),
      ),
    );
  });

  async function startInputHub() {
    const server = createServer((_req, res) => {
      res.writeHead(404).end();
    });
    servers.push(server);
    const wss = new WebSocketServer({ server, path: "/vendor/serve-sim/helper/ws" });
    wsServers.push(wss);
    const connections: Array<{ url: string; headers: IncomingHttpHeaders; messages: Array<{ data: Buffer; isBinary: boolean }>; closed: Promise<void> }> = [];
    wss.on("connection", (socket, req) => {
      const messages: Array<{ data: Buffer; isBinary: boolean }> = [];
      const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
      socket.on("message", (data: RawData, isBinary) => {
        messages.push({ data: Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data), isBinary });
      });
      connections.push({ url: req.url ?? "", headers: req.headers, messages, closed });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    return { origin: `http://127.0.0.1:${port}`, connections };
  }

  it("sends exactly one binary message for the named device, then closes", async () => {
    const hub = await startInputHub();
    const message = serveSimMessage(SERVE_SIM_MSG_BUTTON, { button: "home" });
    await sendServeSimInput(hub.origin, U, message);
    expect(hub.connections).toHaveLength(1);
    const connection = hub.connections[0]!;
    await connection.closed;
    expect(connection.url).toBe(`/vendor/serve-sim/helper/ws?device=${U}`);
    expect(connection.messages).toHaveLength(1);
    expect(connection.messages[0]!.isBinary).toBe(true);
    expect(connection.messages[0]!.data.equals(message)).toBe(true);
  });

  it("refuses a hub that is not on loopback http, without connecting", async () => {
    const message = serveSimMessage(SERVE_SIM_MSG_BUTTON, { button: "home" });
    for (const origin of ["http://example.com", "https://127.0.0.1:1", "http://10.0.0.2:8080", "ws://127.0.0.1:1"]) {
      await expect(sendServeSimInput(origin, U, message), origin).rejects.toThrow(/loopback/);
    }
  });

  it("rejects when nothing listens on the hub's port", async () => {
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", () => resolve()));
    const { port } = probe.address() as AddressInfo;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    await expect(sendServeSimInput(`http://127.0.0.1:${port}`, U, Buffer.from([0x04]))).rejects.toThrow(/Il simulatore non riceve comandi|si è chiuso prima che il comando partisse/);
  });
});

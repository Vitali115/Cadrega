/**
 * One typed action per control, run by the core itself: `xcrun simctl` through `execFile` (never a
 * shell), or one message on serve-sim's input socket for what simctl cannot do (Home, rotation).
 * Never serve-sim's exec channel, which would give whoever reaches it a shell on this Mac.
 */
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import type { DeviceAction, DeviceActionResult, DeviceOrientation } from "@cadrega/contracts";
import { type CommandRunner, validateAppPath, validateBundleId, validateUdid } from "./DeviceHost";

const URL_SCHEME = /^[a-z][a-z0-9+.-]*:$/;
const BLOCKED_URL_SCHEMES = new Set(["file:", "javascript:", "data:", "vbscript:", "blob:"]);
/** Harmless to execFile, but no deep link needs them, and a log line or a copy-paste might. */
const SHELL_METACHARACTERS = /[`$;|<>\\'"(){}]/;

/** serve-sim's input socket: one tag byte, then JSON (t3code's client-runtime/device/stream.ts). */
export const SERVE_SIM_MSG_BUTTON = 0x04;
export const SERVE_SIM_MSG_ORIENTATION = 0x07;

const SERVE_SIM_ORIENTATION: Record<DeviceOrientation, string> = {
  portrait: "portrait",
  landscapeLeft: "landscape_left",
  portraitUpsideDown: "portrait_upside_down",
  landscapeRight: "landscape_right",
};
/** The order a rotate without an orientation goes through, as the Simulator's own rotate does. */
export const ROTATION_CYCLE: readonly DeviceOrientation[] = ["portrait", "landscapeLeft", "portraitUpsideDown", "landscapeRight"];

/** Simulator.app's Device › Shake posts this Darwin notification, which UIKit turns into a motion event. */
export const SHAKE_NOTIFICATION = "com.apple.UIKit.SimulatorShake";

/**
 * A URL for `simctl openurl`: http(s) or an app's own scheme, no whitespace or control
 * characters, no shell metacharacters, no leading `-`, and never a local or script scheme.
 */
export function validateDeviceUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith("-") || /[\s\0-\x1f\x7f]/.test(trimmed) || SHELL_METACHARACTERS.test(trimmed)) {
    throw new Error("Indirizzo non valido: niente spazi, caratteri di controllo, simboli della shell (come $ ; | ' \") né «-» all'inizio.");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Indirizzo non valido: ${JSON.stringify(trimmed.slice(0, 128))}`);
  }
  const protocol = parsed.protocol.toLowerCase();
  if (!URL_SCHEME.test(protocol) || BLOCKED_URL_SCHEMES.has(protocol)) {
    throw new Error(`Questo tipo di indirizzo non si apre nel simulatore: ${protocol}`);
  }
  if ((protocol === "http:" || protocol === "https:") && !parsed.hostname) {
    throw new Error("Indirizzo non valido: manca il dominio.");
  }
  return trimmed;
}

export function serveSimMessage(tag: number, payload: unknown): Buffer {
  return Buffer.concat([Buffer.from([tag]), Buffer.from(JSON.stringify(payload), "utf8")]);
}

/** Sends one message on the hub's loopback input socket for a simulator, then closes it. */
export function sendServeSimInput(
  hubOrigin: string,
  udid: string,
  message: Buffer,
  timeoutMs = 5_000,
): Promise<void> {
  let url: URL;
  try {
    url = new URL(`/vendor/serve-sim/helper/ws?device=${encodeURIComponent(validateUdid(udid))}`, hubOrigin);
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    return Promise.reject(new Error("The device hub must be on loopback"));
  }
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url.toString().replace(/^http:/, "ws:"), { handshakeTimeout: timeoutMs, perMessageDeflate: false });
    let finished = false;
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        // already closed
      }
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => {
      ws.terminate();
      finish(new Error("Il simulatore non ha risposto in tempo al comando."));
    }, timeoutMs);
    timer.unref?.();
    ws.once("open", () => ws.send(message, { binary: true }, (error) => finish(error ?? undefined)));
    ws.once("error", (error) => finish(new Error(`Il simulatore non riceve comandi: ${error.message}`)));
    ws.once("close", () => finish(new Error("Il collegamento con il simulatore si è chiuso prima che il comando partisse.")));
  });
}

export interface RunDeviceActionOptions {
  /** Where a kept screenshot goes (`saveScreenshot`). */
  readonly screenshotsDir?: string;
  /** Keep the PNG on disk and return `screenshotPath`. */
  readonly saveScreenshot?: boolean;
  /** Also return the PNG as base64 (always, when it is not kept). */
  readonly includeScreenshotBase64?: boolean;
  /** The running hub's loopback origin, for Home and rotation; null when it is stopped. */
  readonly hubOrigin?: string | null;
  /** Sends a serve-sim input message (tests replace it). */
  readonly sendInput?: (hubOrigin: string, udid: string, message: Buffer) => Promise<void>;
}

function assertOk(
  operation: string,
  result: { stdout: string; stderr: string; code: number },
  allowPatterns: readonly RegExp[] = [],
): string {
  if (result.code === 0) return result.stdout.trim();
  const combined = `${result.stderr}\n${result.stdout}`.trim();
  if (allowPatterns.some((re) => re.test(combined))) return combined;
  if (result.code === 127) {
    throw new Error(`Il comando simctl ${operation} non è riuscito: xcrun non è stato trovato. Installa Xcode e i suoi strumenti da riga di comando.`);
  }
  throw new Error(`Il comando simctl ${operation} non è riuscito (codice di uscita ${result.code})${combined ? `: ${combined.slice(0, 400)}` : ""}`);
}

const done = (action: DeviceAction["type"], output: string): DeviceActionResult => ({
  ok: true,
  action,
  ...(output ? { output } : {}),
});

/** Runs one validated `DeviceAction` on an iOS Simulator. */
export async function runDeviceAction(
  run: CommandRunner,
  rawUdid: string,
  action: DeviceAction,
  options: RunDeviceActionOptions = {},
): Promise<DeviceActionResult> {
  const udid = validateUdid(rawUdid);
  const input = async (message: Buffer) => {
    if (!options.hubOrigin) {
      throw new Error("Il simulatore non è aperto: aprilo prima di premere Home o di ruotarlo.");
    }
    await (options.sendInput ?? sendServeSimInput)(options.hubOrigin, udid, message);
  };

  switch (action.type) {
    case "boot": {
      const res = await run("xcrun", ["simctl", "boot", udid], { timeoutMs: 60_000 });
      return done("boot", assertOk("boot", res, [/Unable to boot device in current state:\s*Booted/i]));
    }
    case "shutdown": {
      const res = await run("xcrun", ["simctl", "shutdown", udid], { timeoutMs: 30_000 });
      return done("shutdown", assertOk("shutdown", res, [/Unable to shutdown device in current state:\s*Shutdown/i]));
    }
    case "appearance": {
      if (action.mode !== "light" && action.mode !== "dark") throw new Error(`Invalid appearance mode: ${String(action.mode)}`);
      const res = await run("xcrun", ["simctl", "ui", udid, "appearance", action.mode], { timeoutMs: 15_000 });
      return done("appearance", assertOk("ui appearance", res));
    }
    case "home":
      await input(serveSimMessage(SERVE_SIM_MSG_BUTTON, { button: "home" }));
      return done("home", "");
    case "rotate": {
      const orientation = action.orientation ?? "landscapeLeft";
      const value = SERVE_SIM_ORIENTATION[orientation];
      if (!value) throw new Error(`Invalid orientation: ${String(orientation)}`);
      await input(serveSimMessage(SERVE_SIM_MSG_ORIENTATION, { orientation: value }));
      return done("rotate", orientation);
    }
    case "shake": {
      const res = await run("xcrun", ["simctl", "spawn", udid, "notifyutil", "-p", SHAKE_NOTIFICATION], { timeoutMs: 15_000 });
      return done("shake", assertOk("shake", res));
    }
    case "openUrl": {
      const url = validateDeviceUrl(action.url);
      const res = await run("xcrun", ["simctl", "openurl", udid, url], { timeoutMs: 15_000 });
      return done("openUrl", assertOk("openurl", res));
    }
    case "installApp": {
      const appPath = validateAppPath(action.appPath, "app");
      const res = await run("xcrun", ["simctl", "install", udid, appPath], { timeoutMs: 180_000 });
      return done("installApp", assertOk("install", res));
    }
    case "launchApp": {
      const bundleId = validateBundleId(action.bundleId);
      const res = await run("xcrun", ["simctl", "launch", udid, bundleId], { timeoutMs: 30_000 });
      return done("launchApp", assertOk("launch", res));
    }
    case "screenshot": {
      const persist = Boolean(options.saveScreenshot && options.screenshotsDir);
      const dir = persist ? options.screenshotsDir! : tmpdir();
      if (persist) await mkdir(dir, { recursive: true, mode: 0o700 });
      const outPath = join(dir, `sim-${udid}-${Date.now()}-${randomBytes(4).toString("hex")}.png`);
      try {
        const res = await run("xcrun", ["simctl", "io", udid, "screenshot", "--type=png", outPath], { timeoutMs: 20_000 });
        assertOk("screenshot", res);
        const screenshotBase64 =
          options.includeScreenshotBase64 || !persist ? (await readFile(outPath)).toString("base64") : undefined;
        return {
          ok: true,
          action: "screenshot",
          ...(persist ? { screenshotPath: outPath } : {}),
          ...(screenshotBase64 !== undefined ? { screenshotBase64 } : {}),
        };
      } finally {
        if (!persist) await rm(outPath, { force: true }).catch(() => undefined);
      }
    }
  }
}

/** A PNG of a simulator's screen, through a temporary file that is always removed. */
export async function captureSimulatorPng(run: CommandRunner, rawUdid: string): Promise<Buffer> {
  const result = await runDeviceAction(run, rawUdid, { type: "screenshot" }, { saveScreenshot: false });
  return Buffer.from(result.screenshotBase64 ?? "", "base64");
}

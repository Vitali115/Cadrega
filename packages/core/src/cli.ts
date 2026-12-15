import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { computersDir, identityDir, readConnectSettings } from "../../connect/src/app-files";
import { computerName, DEFAULT_RELAY_URL } from "../../contracts/src/computers";
import { hostCoreFromFile, proveCore } from "../../connect/src/core-file";
import { relayOrigin } from "../../connect/src/room";
import { readCoreRecord } from "./resident";

const help = `cadrega-core start [--data DIR] [--host 127.0.0.1] [--port PORT] [--name NAME] [--connect]
cadrega-core status [--data DIR]
cadrega-core pair [--data DIR]
cadrega-core pair-accept TOKEN [--data DIR]

Connect is off unless asked for: --connect, pair and pair-accept are what reach a relay.
The relay is CADREGA_RELAY_URL, else the bridge saved in Connect settings, else
Cadrega's own (${DEFAULT_RELAY_URL}). Set CADREGA_RELAY_URL to use a relay of yours.
Compare the words on both computers before answering yes.`;

/**
 * The relay `start --connect`, `pair` and `pair-accept` use, in this order: `CADREGA_RELAY_URL` when
 * it is set; else the bridge of this data folder's Connect settings, which is the one saved there,
 * or Cadrega's own relay (`DEFAULT_RELAY_URL`) while none was ever saved (app-files.ts `bridgeOf`).
 * A bridge the person cleared (saved as none) stays none: refused here, in words that say how to
 * name one, never replaced by ours. Reads only: no file is made and nothing is dialled.
 */
export async function connectRelay(data: string, env: { CADREGA_RELAY_URL?: string } = process.env): Promise<string> {
  const named = env.CADREGA_RELAY_URL ?? (await readConnectSettings(data)).bridge;
  if (!named) throw new Error(`Connect has no relay: ${env.CADREGA_RELAY_URL === undefined ? "the bridge was cleared in Connect settings" : "CADREGA_RELAY_URL is empty"}. Set CADREGA_RELAY_URL to a relay of yours, or to Cadrega's own, ${DEFAULT_RELAY_URL}`);
  return relayOrigin(named);
}

export function parseCli(argv: string[]) {
  const [command, ...args] = argv;
  if (command === "--help" || command === "-h") return { command: "help" } as const;
  if (!["start", "status", "pair", "pair-accept"].includes(command)) throw new Error(help);
  const options = new Map<string, string>();
  let token: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (command === "pair-accept" && !arg.startsWith("-") && !token) { token = arg; continue; }
    if (options.has(arg)) throw new Error(`Repeated option ${arg}`);
    if (command === "start" && arg === "--connect") { options.set(arg, "1"); continue; }
    if (arg !== "--data" && !(command === "start" && ["--host", "--port", "--name"].includes(arg))) throw new Error(`Unknown option ${arg}`);
    const value = args[++i];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for ${arg}`);
    options.set(arg, value);
  }
  if (command === "pair-accept" && !token) throw new Error("pair-accept requires a pairing code");
  if ((options.get("--host") ?? "127.0.0.1") !== "127.0.0.1") throw new Error("The core binds to 127.0.0.1. Use --connect for remote access.");
  const port = options.get("--port") ?? "0";
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535) throw new Error("Port must be 0–65535");
  const name = computerName(options.get("--name"));
  if (options.has("--name") && (!name || name.startsWith("--"))) throw new Error("Invalid computer name");
  const data = resolve(options.get("--data") ?? process.env.CADREGA_DATA_DIR ?? join(homedir(), ".cadrega3"));
  return { command, data, port, name, token, connect: options.has("--connect") } as const;
}

export async function runCli(argv: string[]) {
  const args = parseCli(argv);
  if (args.data === undefined) return console.log(help);
  const { command, data } = args;
  if (command === "status") {
    const core = await hostCoreFromFile(data);
    const failed = await proveCore(data, core);
    if (failed) throw new Error(failed);
    return console.log(`Running (pid ${core.pid}) at ${core.url}\nData directory: ${core.dataDir}`);
  }
  const bridge = () => connectRelay(data);
  if (command === "start") {
    const entry = new URL("./core.mjs", import.meta.url);
    entry.searchParams.set("headless", "1");
    if (args.connect) entry.searchParams.set("bridge", await bridge());
    if (args.name) entry.searchParams.set("name", args.name);
    process.env.CADREGA_DATA_DIR = data;
    process.env.CADREGA_PORT = args.port;
    process.env.CADREGA_CORE_RESIDENT = "1";
    delete process.env.CADREGA_DESKTOP_LINK;
    delete process.env.CADREGA_DESKTOP_BROWSER;
    await import(entry.href);
    return;
  }
  const pairing = command === "pair" ? ["pair-offer"] : ["pair-accept", "--code", args.token!, "--computers", computersDir(data), "--relay", await bridge()];
  const name = computerName(readCoreRecord(data)?.name);
  process.argv = [...process.argv.slice(0, 2), ...pairing, "--identity", identityDir(data), ...(name && !name.startsWith("--") ? ["--name", name] : [])];
  await import(new URL("../connect/connect.mjs", import.meta.url).href);
}

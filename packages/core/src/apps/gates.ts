import { readdir, readFile, stat } from "node:fs/promises";
import { extname, join, relative } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { AppGate } from "@cadrega/contracts";
import { scrubSecrets } from "../../../shared/src/secrets";
import { runnable } from "../wallet/stdio";
import { packagedServer, readPackage, type AppPackage } from "./package";

/**
 * What a version of an agent-made app has to pass before it can be published (docs/apps.md),
 * cheapest first. What it fails is said to the agent; the version already published is untouched.
 * The research this follows: verifying before registering is where the gain is, and the builder
 * must not be able to rewrite its judge, so checks of published versions always run.
 */

const MAX_SCAN = 2_000_000;
const SERVER_START_MS = 20_000;
/** Addresses that appear in pages without being reached. */
const NOT_REACHED = /^https?:\/\/(?:www\.w3\.org|schemas\.|json-schema\.org|example\.(?:com|org))/;

export type PageCheck = NonNullable<AppPackage["cadrega"]["checks"]>[number];

async function filesOf(root: string) {
  const files: string[] = [];
  const walk = async (directory: string) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) files.push(path);
    }
  };
  await walk(root);
  return files;
}
const shown = (root: string, path: string) => relative(root, path);

/** Every declared domain a page may reach, for telling what it reaches without saying. */
function declared(pkg: AppPackage) {
  return [...(pkg.cadrega.csp?.connectDomains ?? []), ...(pkg.cadrega.csp?.resourceDomains ?? [])].flatMap((domain) => {
    try {
      return [new URL(domain.replace("*.", "")).host];
    } catch {
      return [];
    }
  });
}

export async function runGates(
  root: string,
  /** A copy for its servers to run from, so nothing they do touches what was scanned. */
  serverRoot: string,
  data: string,
  options: {
    /** Checks of versions published before: a new one cannot drop them. */
    earlierChecks: PageCheck[];
    /** The page in a hidden window. Absent where there is no desktop: that gate is skipped, and says so. */
    render?: ((pkg: AppPackage, checks: PageCheck[]) => Promise<{ errors: string[]; checks: { id: string; ok: boolean; detail?: string }[] }>) | undefined;
  },
): Promise<{ passed: boolean; gates: AppGate[]; pkg?: AppPackage }> {
  const gates: AppGate[] = [];
  let pkg: AppPackage;
  try {
    pkg = await readPackage(root);
  } catch (error) {
    gates.push({ gate: "package", ok: false, detail: error instanceof Error ? error.message : "It could not be read." });
    return { passed: false, gates };
  }
  gates.push(pkg.problems.length ? { gate: "package", ok: false, detail: pkg.problems.join(" ") } : { gate: "package", ok: true });

  const tab = pkg.cadrega.surfaces?.tab;
  if (tab) {
    const info = await stat(join(root, tab.entry)).catch(() => undefined);
    gates.push(info?.isFile() && info.size > 0 ? { gate: "page", ok: true } : { gate: "page", ok: false, detail: `${tab.entry} is missing or empty.` });
  }

  const files = await filesOf(root);
  const leaks: string[] = [];
  const reached = new Set<string>();
  const peers = new Set<string>();
  const allowed = declared(pkg);
  for (const file of files) {
    if ((await stat(file)).size > MAX_SCAN) continue;
    const bytes = await readFile(file);
    if (bytes.subarray(0, 8000).includes(0)) continue;
    const content = bytes.toString("utf8");
    if (scrubSecrets(content) !== content) leaks.push(shown(root, file));
    if (/RTCPeerConnection|RTCDataChannel/.test(content)) peers.add(shown(root, file));
    if ([".html", ".htm", ".js", ".mjs"].includes(extname(file).toLowerCase()))
      for (const [address] of content.matchAll(/https?:\/\/[a-z0-9.-]+(?::\d+)?/gi)) {
        if (NOT_REACHED.test(address)) continue;
        const host = new URL(address).host;
        if (!allowed.some((domain) => host === domain || host.endsWith(`.${domain}`))) reached.add(host);
      }
  }
  gates.push(leaks.length ? { gate: "secrets", ok: false, detail: `A key or token is written out in: ${leaks.join(", ")}.` } : { gate: "secrets", ok: true });
  // Advice: a page's contents stop them anyway. Saying so spares the agent wondering why they never connect.
  gates.push(peers.size && !pkg.cadrega.peerConnections ? { gate: "peer connections", ok: true, detail: `These files use peer connections, which will not connect: ${[...peers].join(", ")}. An app that needs them says "peerConnections": true, and the person allows it in My apps.` } : { gate: "peer connections", ok: true });
  // Advice and not a stop: the frame's policy blocks them whatever the text says, a real attempt fails the
  // render gate, and a bundled library is full of addresses in its comments.
  gates.push(reached.size ? { gate: "addresses", ok: true, detail: `The page names addresses its csp does not declare, and could not reach them: ${[...reached].slice(0, 12).join(", ")}.` } : { gate: "addresses", ok: true });

  // Its server starts and says what it has: a version an agent cannot reach is not one.
  for (const server of pkg.servers) {
    const shaped = packagedServer(server, serverRoot, data);
    if (!shaped || shaped.transport.kind !== "stdio") continue;
    const client = new Client({ name: "cadrega-check", version: "1.0.0" }, { capabilities: {} });
    try {
      await client.connect(new StdioClientTransport({ ...runnable(shaped.transport.command, shaped.environment), args: shaped.transport.args, cwd: shaped.cwd ?? serverRoot, stderr: "ignore" }), { timeout: SERVER_START_MS });
      const { tools } = await client.listTools(undefined, { timeout: SERVER_START_MS });
      const silent = tools.filter((tool) => !tool.description?.trim()).map((tool) => tool.name);
      gates.push(silent.length ? { gate: `server ${server.name}`, ok: false, detail: `These tools say nothing about themselves: ${silent.join(", ")}.` } : { gate: `server ${server.name}`, ok: true });
    } catch (error) {
      gates.push({ gate: `server ${server.name}`, ok: false, detail: `It did not start: ${scrubSecrets(error instanceof Error ? error.message : String(error)).slice(0, 300)}` });
    } finally {
      await client.close().catch(() => {});
    }
  }

  // Checks of this version, and of every one published before: dropping one is not how to pass.
  const byId = new Map<string, PageCheck>();
  for (const check of [...options.earlierChecks, ...(pkg.cadrega.checks ?? [])]) if (!byId.has(check.id)) byId.set(check.id, check);
  // Dropping the page is no way around what a published version promised of it.
  if (!tab && options.earlierChecks.length) gates.push({ gate: "page", ok: false, detail: `A published version promised what this one has no page to do: ${options.earlierChecks.map((check) => check.id).join(", ")}.` });
  if (tab && gates.every((gate) => gate.ok)) {
    if (!options.render)
      gates.push(options.earlierChecks.length ? { gate: "render", ok: false, detail: "There is no window here to try what a published version promised." } : { gate: "render", ok: true, detail: "Skipped: no window to try it in." });
    else {
      const seen = await options.render(pkg, [...byId.values()]);
      gates.push(seen.errors.length ? { gate: "render", ok: false, detail: seen.errors.slice(0, 5).join(" | ").slice(0, 800) } : { gate: "render", ok: true });
      const kept = new Set(options.earlierChecks.map((check) => check.id));
      for (const check of seen.checks)
        gates.push(check.ok ? { gate: `check ${check.id}`, ok: true } : { gate: `check ${check.id}`, ok: false, detail: `${check.detail ?? "It no longer holds."}${kept.has(check.id) ? " A published version promised this: fix the app, and if it should no longer do this, tell the person, who can retire the check in My apps." : ""}` });
    }
  }
  return { passed: gates.every((gate) => gate.ok), gates, pkg };
}

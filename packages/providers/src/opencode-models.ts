import type { ModelDescriptor } from "@cadrega/contracts";
import { EFFORT_ORDER } from "../../shared/src/efforts";
import { person } from "../../shared/src/processes";
import { personEnvironment } from "../../shared/src/person-environment";
import { findOpencodeBinary, opencodeProbeEnvironment } from "./opencode-runtime";
import { launchArgs, launchEnv, programLaunch } from "./windows-shim";
import { OPENCODE_MISSING } from "./opencode-session";

/**
 * OpenCode's model catalog, from the person's own `opencode models --verbose` (offline, ~0.5 s with
 * the models fetch off): only the providers they connected (keys, OAuth, env) and OpenCode Zen's free
 * models. Each `provider/model` line is followed by its `Model` JSON. Efforts are the model's own
 * `variants`, sent back by name on every prompt.
 */

/** One `Model` object as `opencode models --verbose` prints it (only what Cadrega reads). */
export interface OpenCodeModelRecord {
  id?: string;
  providerID?: string;
  name?: string;
  family?: string;
  status?: string;
  capabilities?: { reasoning?: boolean; attachment?: boolean; toolcall?: boolean; input?: { image?: boolean; pdf?: boolean } };
  cost?: { input?: number; output?: number };
  limit?: { context?: number; input?: number; output?: number };
  variants?: Record<string, unknown>;
}

const SLUG = /^([A-Za-z0-9][\w.@-]*)\/(\S+)$/;

/** The JSON object starting at `start` (a `{`), by its braces, strings respected; its end index. */
function objectAt(text: string, start: number): number {
  let depth = 0, inString = false, escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return i + 1;
  }
  return -1;
}

/** `models --verbose` (or plain `models`) output → slugs and their records, in order. */
export function parseOpencodeModels(output: string): Array<{ slug: string; model: OpenCodeModelRecord }> {
  const out: Array<{ slug: string; model: OpenCodeModelRecord }> = [];
  const seen = new Set<string>();
  let at = 0;
  while (at < output.length) {
    const nl = output.indexOf("\n", at);
    const end = nl < 0 ? output.length : nl;
    const line = output.slice(at, end).trim();
    at = end + 1;
    const match = SLUG.exec(line);
    if (!match) continue;
    let model: OpenCodeModelRecord = {};
    // Its JSON, when the next non-blank text is an object.
    let next = at;
    while (next < output.length && /\s/.test(output[next]!)) next++;
    if (output[next] === "{") {
      const close = objectAt(output, next);
      if (close > 0) {
        try {
          const parsed = JSON.parse(output.slice(next, close));
          if (parsed && typeof parsed === "object") model = parsed;
        } catch {
          /* a record that does not read: the slug alone */
        }
        at = close;
      }
    }
    if (seen.has(line) || out.length >= 2000) continue;
    seen.add(line);
    out.push({ slug: line, model });
  }
  return out;
}

/** A model's efforts: its variants, in Cadrega's order of effort, unknown names after in their own order. */
export function opencodeEfforts(variants: unknown): string[] {
  if (!variants || typeof variants !== "object" || Array.isArray(variants)) return [];
  const keys = Object.keys(variants).filter((k) => k && k.length <= 40);
  const rank = (k: string) => {
    const i = EFFORT_ORDER.indexOf(k);
    return i < 0 ? EFFORT_ORDER.length : i;
  };
  return keys.map((k, i) => ({ k, i })).sort((a, b) => rank(a.k) - rank(b.k) || a.i - b.i).map(({ k }) => k);
}
/** T3 Code's default: a single variant; high for Anthropic and Google; medium for OpenAI and Zen; else none. */
export function opencodeDefaultEffort(providerID: string, efforts: string[]) {
  if (efforts.length === 1) return efforts[0]!;
  const preferred = ["anthropic", "google", "google-vertex", "google-vertex-anthropic"].includes(providerID) ? "high" : "medium";
  if (efforts.includes(preferred)) return preferred;
  return efforts.includes("medium") ? "medium" : "";
}

const thousands = (n: number) => (n >= 1_000_000 ? `${Math.round(n / 100_000) / 10}M` : `${Math.round(n / 1000)}K`);
/** The catalog's descriptors: one per connected model, the first listed the default. */
export function opencodeModels(rows: Array<{ slug: string; model: OpenCodeModelRecord }>): ModelDescriptor[] {
  return rows.map(({ slug, model }, index): ModelDescriptor => {
    const [providerID] = slug.split("/", 1) as [string];
    const modelID = slug.slice(providerID.length + 1);
    const efforts = opencodeEfforts(model.variants);
    const free = providerID === "opencode" && model.cost?.input === 0 && model.cost?.output === 0;
    const vision = model.capabilities?.input?.image === true || model.capabilities?.attachment === true;
    const context = typeof model.limit?.context === "number" && model.limit.context > 0 ? model.limit.context : undefined;
    const description = [
      providerID === "opencode" ? "OpenCode Zen" : providerID,
      context ? `${thousands(context)} contesto` : "",
      vision ? "immagini" : "",
      free ? "gratuito" : "",
      model.status === "alpha" || model.status === "beta" ? model.status : "",
    ]
      .filter(Boolean)
      .join(" · ");
    return {
      provider: "opencode",
      model: slug,
      label: (typeof model.name === "string" && model.name.trim()) || modelID,
      description,
      efforts,
      effort: opencodeDefaultEffort(providerID, efforts),
      fast: false,
      isDefault: index === 0,
      ...(model.status === "deprecated" ? { secondary: true } : {}),
    };
  });
}

// A legacy CLI can reject this option (yargs also prints "Unknown argument: verbose").
// A failure to start, a timeout or a broken configuration is final.
const NO_VERBOSE = /\b(?:unknown|unrecogni[sz]ed|unsupported|unexpected|invalid)\s+(?:(?:command[- ]line\s+)?(?:option|flag|arg(?:ument)?s?)\b[\s:="'`-]*|["'`]?--)verbose\b/i;
function run(binary: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeout: number) {
  return new Promise<string | undefined>((resolve, reject) => {
    // Windows: npm's opencode.cmd read, its script started by node.exe, never through cmd (windows-shim.ts).
    const launch = programLaunch(binary, person.env(env), { cwd });
    person.execFile(launch.command, launchArgs(launch, args), { cwd, env: launchEnv(launch, env), timeout, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (!error) return resolve(String(stdout));
      if (args.includes("--verbose") && typeof error.code === "number" && !error.killed &&
        NO_VERBOSE.test(`${String(stderr).slice(0, 4096)}\n${String(stdout).slice(0, 4096)}`))
        return resolve(undefined);
      reject(new Error(`opencode ${args.join(" ")} failed: ${String(stderr || error.message).trim().slice(-500)}`));
    });
  });
}

/**
 * The connected models of the person's OpenCode, never a crash of the catalog: not installed is a
 * clear message (Italian, as Settings shows it), an older CLI without `--verbose` gives slugs only.
 */
export async function probeOpencode(cwd: string, env: NodeJS.ProcessEnv = personEnvironment()): Promise<ModelDescriptor[]> {
  const binary = await findOpencodeBinary(env);
  if (!binary) throw new Error(OPENCODE_MISSING);
  const probeEnv = opencodeProbeEnvironment(env);
  const deadline = performance.now() + 30_000;
  let output = await run(binary, ["models", "--verbose"], cwd, probeEnv, 30_000);
  if (output === undefined) {
    const remaining = Math.ceil(deadline - performance.now());
    if (remaining <= 0) throw new Error("opencode models failed: timed out");
    output = await run(binary, ["models"], cwd, probeEnv, remaining);
  }
  const models = opencodeModels(parseOpencodeModels(output ?? ""));
  if (!models.length) throw new Error("OpenCode non ha modelli disponibili: collega un provider con `opencode auth login`.");
  return models;
}

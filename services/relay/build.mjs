// The relay as it will be deployed (DEPLOY.md): the Worker's module, built by wrangler itself
// without deploying anything (`deploy --dry-run`, no account, no network), and the upload's
// metadata, derived from wrangler.json and nothing else. Both go to deploy/, with their SHA-256 in
// deploy/SHA256SUMS, so a reviewer reads exactly what is uploaded and a test sees any drift.
//
//   node build.mjs           writes deploy/
//   node build.mjs --check   fails if deploy/ is not what a build makes now
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * wrangler with nothing sent anywhere: no usage metrics, no error reports, no tracking, no banner
 * (which asks the npm registry for the latest version), no prompts. Used for every wrangler run of
 * the relay on this Mac (here and in test/local.mjs).
 */
export const QUIET = {
  WRANGLER_SEND_METRICS: "false",
  WRANGLER_SEND_ERROR_REPORTS: "false",
  DO_NOT_TRACK: "1",
  WRANGLER_HIDE_BANNER: "true",
  WRANGLER_NO_SKILLS_UPDATE_PROMPTS: "true",
  X_LOCAL_EXPLORER: "false",
  X_LOCAL_OBSERVABILITY: "false",
};
const config = JSON.parse(readFileSync(join(here, "wrangler.json"), "utf8"));

/** The upload's metadata (multipart part «metadata»), from wrangler.json. */
export function metadata(from = "fresh") {
  const [first, second] = config.migrations;
  if (config.migrations.length !== 2 || first.tag !== "v1" || second.tag !== "v2" || !["fresh", "v1", "v2"].includes(from))
    throw new Error("Unrecognized migration history");
  const migrations = from === "fresh"
    ? { new_tag: second.tag, steps: config.migrations.map(({ tag, ...step }) => step) }
    : from === "v1"
      ? { old_tag: first.tag, new_tag: second.tag, new_sqlite_classes: second.new_sqlite_classes }
      : undefined;
  return {
    main_module: "worker.js",
    compatibility_date: config.compatibility_date,
    compatibility_flags: config.compatibility_flags,
    bindings: [
      ...config.durable_objects.bindings.map((b) => ({ type: "durable_object_namespace", name: b.name, class_name: b.class_name })),
      ...Object.entries(config.vars).map(([name, text]) => ({ type: "plain_text", name, text })),
    ],
    ...(migrations && { migrations }),
    keep_bindings: ["secret_text"],
    observability: config.observability,
    logpush: config.logpush,
  };
}

/** The module, as wrangler builds it for a deploy. */
export function buildModule() {
  const out = mkdtempSync(join(tmpdir(), "cadrega-relay-build-"));
  const home = mkdtempSync(join(tmpdir(), "cadrega-relay-wrangler-"));
  try {
    const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: home, ...QUIET, CI: "1", NO_COLOR: "1" };
    for (const key of Object.keys(env)) if (/^(CLOUDFLARE_|CF_)/.test(key)) delete env[key];
    const run = spawnSync(join(here, "node_modules/.bin/wrangler"), ["deploy", "--dry-run", "--outdir", out, "--minify=false"], { cwd: here, env, encoding: "utf8" });
    if (run.error) throw run.error;
    if (run.status !== 0) throw new Error(`wrangler deploy --dry-run failed:\n${run.stdout}\n${run.stderr}`);
    return readFileSync(join(out, "worker.js"), "utf8");
  } finally {
    rmSync(out, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
}

const sha = (text) => createHash("sha256").update(text).digest("hex");

export function built() {
  return deploymentFiles(buildModule());
}

export function deploymentFiles(module) {
  const meta = JSON.stringify(metadata(), null, 2) + "\n";
  return { "worker.js": module, "metadata.json": meta, SHA256SUMS: `${sha(module)}  worker.js\n${sha(meta)}  metadata.json\n` };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = built();
  const dir = join(here, "deploy");
  if (process.argv.includes("--check")) {
    const stale = Object.entries(files).filter(([name, text]) => {
      try {
        return readFileSync(join(dir, name), "utf8") !== text;
      } catch {
        return true;
      }
    });
    if (stale.length) {
      console.error(`deploy/ is not what the sources build now: ${stale.map(([n]) => n).join(", ")} (node build.mjs)`);
      process.exit(1);
    }
    process.stdout.write(files.SHA256SUMS);
  } else {
    mkdirSync(dir, { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    process.stdout.write(files.SHA256SUMS);
  }
}

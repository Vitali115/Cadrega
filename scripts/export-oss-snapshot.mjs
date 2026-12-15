import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const rootDocs = ["README.md", "CONTRIBUTING.md", "SECURITY.md", "CODE_OF_CONDUCT.md", "CHANGELOG.md", "THIRD_PARTY_NOTICES.md"];
export const requiredFiles = [...rootDocs, "LICENSE", "NOTICE", "vendor/taffy/LICENSE-MIT", ".github/workflows/ci.yml",
  "rust-toolchain.toml", "docs/README.md", "package.json", "Cargo.toml"];
const forbiddenNames = new Set(["EVBOT", "design", "t3code", "node_modules", "target", "out", "dist", ".DS_Store", ".env", ".env.local", ".git", ".cadrega-worktrees"]);
const forbiddenPaths = new Set(["apps/ios/Resources/evbot-bundle.js", "scripts/record-archive-oracle.mjs", "scripts/collaudo", "docs/vm-setup.md"]);
const personalWorktree = /Documents[\\/]+Cadrega-3[\\/]+\.cadrega-worktrees\b/i;

// Exact blobs only. Editing a fixture triggers re-review if its marker is still present.
const keyFixtures = new Map([
  ["apps/shell/src/window_log.rs", "e78f9b062d62bafc0ec954ca4148b0765dcb3de1d288a5ea8a50f60978bc29e1"],
  ["packages/connect/src/identity.test.ts", "ea8173437b9ef85c4c66d737ce8462350eaef18a71eb692dfcf14abda4eb1aa5"],
  ["packages/core/src/browser-remote.test.ts", "23f3e12acc9e1ed1394b91dce734d68119892e80fb9981d49563d12b252f1e90"],
  ["packages/core/src/session-bridge.test.ts", "c8a77804292e9cf76c1ea6ffa4cfd7b324f5ecafadc4100e7936d73924a1c123"],
  ["packages/shared/src/secrets.test.ts", "f614fdc8142627a5bac468b09a4c5c0f429a9c8ab4b71ec75915f5041306e801"],
  ["services/relay/deploy/worker.js", "d4d7beeed2370b69f5c55026e5f39f277e3abcb01e5c8faa17399b61899056e9"],
  ["services/relay/src/apns.ts", "2ddca55bb6b3697b0cc00fdd640cfd0d10a3677743b3c993d0206de66594e48b"],
  ["services/relay/src/push-gateway.test.ts", "645b0aaf319fd499ea3d81059bfa54a941b29f3cafb37b902a8dc9686bcbc900"],
  ["services/relay/src/structure.test.ts", "eac4b18c729ad597a59b6640b61215efaa106c98c77f1be530b63efe1f09b58d"],
]);
// Synthetic home directories used to render sidebar scenes and Markdown samples.
const homeFixtures = new Map([
  ["scripts/shell/avvisi.mjs", "8d48fe4c6ad4f72c8c41d14d8f846f3d310f05b7ea1c9a4f0fe62e73887000a0"],
  ["scripts/shell/bundle.test.mjs", "ab0b2b27f3f9ea8f8524765f5e20257c4ae0a6f5589115fd989a13645e3071c5"],
  ["scripts/shell/orchestra-d.mjs", "a6daaf71c00e71ce622b5babcb6c2c9665434ae99703c262d4e1d2d3bf26057b"],
  ["scripts/shell/sidebar-fixtures.ts", "66617a71aa5ad60285bc39b3f1c2f561f00ac2c86580c9473db4ef3c064d8d3c"],
  ["scripts/shell/sidebar-scene-data.mjs", "be7768acb0d5c86efe0d28b0e00e7660554865fbfb011c99bd937d50289665b3"],
  ["scripts/shell/timeline-corpus/corpus.ts", "fa12bc40005f7a6dd1ca3a8fc107f30e2d5385f1dfbf64367600bb3c637cf1e3"],
  ["scripts/shell/timeline-corpus/testo.md", "2daf1296dde0f3ab73bd17b37484f52ea871ec0ca681ffdc29e7e77ced66aad2"],
  ["scripts/shell/timeline-proto/markdown-fixtures.mjs", "f4a1de72fa16969c1e917c9e1aecf2c3d63187a3b34eda06a99e7c554b9bd6b7"],
  ["scripts/shell/timeline-proto/samples/prose.md", "8dc9ef27f92581dddfb4080a632101a19744afb900b1b949b216a0c21a41fcc3"],
]);

function inside(parent, child) {
  const part = relative(parent, child);
  return part !== ".." && !part.startsWith(".." + sep) && resolve(parent, part) === child;
}

function checkLinks(root, name, content) {
  const links = /\]\(\s*(?:<([^>]+)>|([^\s)]+))|^ {0,3}\[[^\]]+\]:\s*(?:<([^>]+)>|(\S+))/gm;
  for (const match of content.matchAll(links)) {
    const href = match.slice(1).find(Boolean);
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) continue;
    const [url, fragment] = href.split("#");
    const file = resolve(root, decodeURIComponent(url.split("?")[0]) || name);
    if (!inside(root, file) || !existsSync(file) || !inside(root, realpathSync(file))) throw Error(`Broken link in ${name}: ${href}`);
    if (fragment && file.endsWith(".md")) {
      const markdown = readFileSync(file, "utf8");
      const anchors = [...markdown.matchAll(/^#{1,6}\s+(.+?)\s*#*$/gm)].map(([, heading]) =>
        heading.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/ /g, "-"));
      anchors.push(...[...markdown.matchAll(/\b(?:id|name)=["']([^"']+)["']/g)].map(([, id]) => id));
      if (!anchors.includes(decodeURIComponent(fragment))) throw Error(`Broken anchor in ${name}: ${href}`);
    }
  }
}

export function auditSnapshot(directory) {
  const root = realpathSync(directory);
  const files = new Set();
  function visit(folder) {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      const name = relative(root, path).split(sep).join("/");
      if (forbiddenNames.has(entry.name) || forbiddenPaths.has(name) || name.startsWith("scripts/ops/vm-")) throw Error(`Forbidden path: ${name}`);
      if (entry.isDirectory()) { visit(path); continue; }
      if (!entry.isFile()) throw Error(`Unsupported entry: ${name}`);
      const bytes = readFileSync(path);
      const content = bytes.toString("utf8");
      const approved = fixtures => fixtures.has(name) && createHash("sha256").update(bytes).digest("hex") === fixtures.get(name);
      if (/com\.designev\./.test(name) || /com\.designev\./.test(content)) throw Error(`Private identifier: ${name}`);
      if (personalWorktree.test(content)) throw Error(`Personal worktree path: ${name}`);
      const manifest = /^(?:Cargo\.toml|package\.json)$/.test(entry.name);
      if (manifest && /UNLICENSED/.test(content)) throw Error(`Unlicensed manifest: ${name}`);
      if (/-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/.test(content) && !approved(keyFixtures)) throw Error(`Private key marker: ${name}`);
      const docOrScript = manifest || /(?:^|\/)(?:docs|scripts|\.github)\/|\.(?:md|sh|zsh|bash|command|py)$/.test(name);
      if (docOrScript && /\/(?:Users|home)\/[\p{L}\p{N}_.-]+/u.test(content) && !approved(homeFixtures)) throw Error(`Personal home path: ${name}`);
      if (rootDocs.includes(name)) checkLinks(root, name, content);
      if (requiredFiles.includes(name) && !content.trim()) throw Error(`Empty required file: ${name}`);
      files.add(name);
    }
  }
  visit(root);
  for (const name of requiredFiles) if (!files.has(name)) throw Error(`Missing required file: ${name}`);
  return files.size;
}

function canonical(path) {
  if (lstatSync(path, { throwIfNoEntry: false })) return realpathSync(path);
  return join(canonical(dirname(path)), basename(path));
}

function exportSnapshot() {
  const { values } = parseArgs({ options: {
    ref: { type: "string", default: process.env.APPROVED_SHA || "HEAD" },
    out: { type: "string" }, author: { type: "string", default: process.env.PUBLIC_AUTHOR },
    email: { type: "string", default: process.env.PUBLIC_EMAIL }, branch: { type: "string", default: "main" },
    tag: { type: "string", default: "v3.5.0" }, "no-tag": { type: "boolean" }, sign: { type: "boolean" },
    message: { type: "string", default: "Initial public release: Cadrega 3.5 (v3.5.0)" }, "allow-dirty": { type: "boolean" },
  } });
  for (const key of ["author", "email", "out"]) if (!values[key]?.trim()) throw Error(`Missing --${key}`);
  // Insulate the new repository from inherited Git paths, signing defaults, hooks and global ignores.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  Object.assign(env, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_ATTR_NOSYSTEM: "1", GIT_OPTIONAL_LOCKS: "0", GIT_NO_REPLACE_OBJECTS: "1" });
  const git = (cwd, ...args) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd, env, encoding: "utf8" }).trimEnd();
  const source = realpathSync(git(process.cwd(), "rev-parse", "--show-toplevel"));
  const out = canonical(resolve(values.out));
  if (inside(source, out)) throw Error("--out must be outside the source repository");
  if (existsSync(out) && (!lstatSync(out).isDirectory() || readdirSync(out).length)) throw Error("--out must be absent or empty");
  const commit = git(source, "rev-parse", "--verify", "--end-of-options", values.ref + "^{commit}");
  if (!values["allow-dirty"] && commit === git(source, "rev-parse", "HEAD") && git(source, "status", "--porcelain", "-uno")) throw Error("Dirty tracked files at HEAD");
  git(source, "check-ref-format", "--branch", values.branch);
  if (!values["no-tag"]) git(source, "check-ref-format", "refs/tags/" + values.tag);
  // Fixed source timestamp makes identical inputs reproduce the commit and annotated tag.
  const date = git(source, "show", "-s", "--format=%ct", commit) + " +0000";
  Object.assign(env, { GIT_AUTHOR_NAME: values.author, GIT_COMMITTER_NAME: values.author,
    GIT_AUTHOR_EMAIL: values.email, GIT_COMMITTER_EMAIL: values.email, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
  mkdirSync(dirname(out), { recursive: true });
  const temp = mkdtempSync(join(dirname(out), ".oss-export-"));
  try {
    const tree = join(temp, "snapshot");
    mkdirSync(tree);
    const archive = join(temp, "snapshot.tar");
    git(source, "archive", "--format=tar", "--output", archive, commit);
    execFileSync("tar", ["-xf", archive, "-C", tree], { env: { PATH: env.PATH } });
    const count = auditSnapshot(tree);
    const run = (...args) => git(tree, ...args);
    run("init", "--template=", "-b", values.branch);
    run("add", "-f", "-A");
    run("diff", "--cached", "--check");
    run("-c", "commit.gpgSign=false", "commit", ...(values.sign ? ["-S"] : []), "-m", values.message);
    if (!values["no-tag"]) run("-c", "tag.gpgSign=false", "tag", values.sign ? "-s" : "-a", "-m", values.tag, "--", values.tag);
    for (const [expected, ...args] of [["1", "rev-list", "--count", "HEAD"], ["", "log", "-1", "--format=%P"], ["", "remote"], ["", "status", "--short"]]) {
      if (run(...args) !== expected) throw Error(`Integrity check failed: git ${args.join(" ")}`);
    }
    run("fsck", "--full", "--strict");
    const sha = run("rev-parse", "HEAD");
    const treeSha = run("rev-parse", "HEAD^{tree}");
    renameSync(tree, out);
    console.log(`Tree ${treeSha}\nOrphan commit ${sha}\nTag ${values["no-tag"] ? "(none)" : values.tag}\n${count} files. Nothing was pushed.`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { exportSnapshot(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}

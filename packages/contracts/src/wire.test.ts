import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, expect, it } from "vitest";
import { WIRE_VERSION } from "./wire";

/**
 * The wire's TRIPWIRE (wire.ts; docs/connect.md, «Versione del filo»). Two Macs open a window on
 * each other when their WIRE_VERSION is equal. This test fingerprints the sources that define what
 * crosses between a window's pages and another Mac's core, and fails until a change to them either
 * raises WIRE_VERSION or is declared compatible in wire-compat.json, printing what to do.
 *
 * It is a tripwire for review, NOT the gate: a handler of the core can change what an event or a
 * result carries without touching these files (it would not trip), and a refactor of them can change
 * nothing that crosses (it trips, and is declared compatible: it must never refuse compatible builds).
 * What raises the integer is a person's judgement that the other side would not understand.
 *
 * What is hashed, normalised: each file parsed and printed again by TypeScript, comments removed,
 * every node on one line, trailing commas dropped from the syntax tree (never from the text: a
 * string's own commas stay, GPT-6.2 Astra's eighth reading); so formatting and comments do not trip
 * it (a string's own text, a regular expression, a name or a quote style do).
 *
 * The baseline of WIRE_VERSION N is the record on connect-wire-vN, tagged when that version is
 * first installed. A tag can name a commit outside HEAD's ancestry: the installed protocol is
 * the reference for every branch. Without the tag, the first records of N in all of HEAD's
 * history must agree. A shallow clone or a directory without the repository cannot check either.
 */
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const CONTRACTS = "packages/contracts/src";

/** What defines what crosses, and why each is in; what is left out of contracts, and why. */
export const WIRE_SOURCES = [
  { path: CONTRACTS, why: "the commands and their results, the events and the pushes, their schemas (index.ts gathers them), the read capabilities" },
  { path: "packages/shared/src/core-routes.ts", why: "the core's routes: which paths and methods a window's pages may reach" },
  { path: "packages/client/src/index.ts", why: "the pages' side of the wire: the paths, bodies and headers of their requests, the events socket's query" },
];
const LEFT_OUT: Array<[RegExp, string]> = [
  [/\.test\.tsx?$/, "tests"],
  [/(^|\/)fixtures\//, "test fixtures"],
  [/^packages\/contracts\/src\/wire\.ts$/, "the integer itself: raising it is checked against wire-compat.json"],
  [/^packages\/contracts\/src\/wire-compat\.json$/, "the record this test reads"],
  [/^packages\/contracts\/src\/computers\.ts$/, "Settings › Computer, between a window's own page and its own helper (IPC): never crosses"],
  [/^packages\/contracts\/src\/shell\.ts$/, "the shell, its helper and its core on one Mac: never crosses"],
  [/^packages\/contracts\/src\/computer-media\.ts$/, "another Computer's Media view between the shell and that Computer's helper, both on this Mac (docs/media-studio.md): never crosses"],
  [/^packages\/contracts\/src\/unified-window\.ts$/, "the standalone desktop's one window on every Computer, between its own page, its main process and the embedded pages it hosts, all on this machine (IPC): never crosses"],
];

function filesOf(root: string): string[] {
  const out: string[] = [];
  const walk = (at: string) => {
    if (statSync(join(root, at)).isDirectory()) for (const name of readdirSync(join(root, at)).sort()) walk(`${at}/${name}`);
    else if (/\.(tsx?|json)$/.test(at) && !LEFT_OUT.some(([pattern]) => pattern.test(at))) out.push(at);
  };
  for (const { path } of WIRE_SOURCES) walk(path);
  return out.sort();
}

/** A file as it reads once formatting and comments are gone. */
function canonical(file: string, text: string) {
  if (file.endsWith(".json")) return JSON.stringify(JSON.parse(text));
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  // Every node on one line, and no list keeps a trailing comma: decided on the tree, so a comma
  // inside a string or a regular expression is the text's own and stays.
  const oneLine = (node: ts.Node) => {
    ts.setEmitFlags(node, ts.EmitFlags.SingleLine);
    ts.forEachChild(node, oneLine, (nodes) => {
      (nodes as { hasTrailingComma: boolean }).hasTrailingComma = false;
      nodes.forEach(oneLine);
    });
  };
  oneLine(source);
  return ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed }).printFile(source);
}

export function wireFingerprint(root = ROOT) {
  const hash = createHash("sha256");
  for (const file of filesOf(root)) hash.update(`${file}\0${canonical(file, readFileSync(join(root, file), "utf8"))}\0`);
  return hash.digest("hex").slice(0, 32);
}

interface Compat {
  version: number;
  fingerprint: string;
  compatibleWith: Array<{ fingerprint: string; reason: string }>;
}

const COMPAT_FILE = `${CONTRACTS}/wire-compat.json`;
const COMPAT_SHAPE = "{version, fingerprint, compatibleWith: [{fingerprint, reason (one line)}]}";
const tagOf = (version: number) => `connect-wire-v${version}`;
const firstRecords = (tag: string) => `Tag ${tag} is missing; using the first records in HEAD's full history.`;

function isCompat(record: Partial<Compat> | null): record is Compat {
  return (
    !!record &&
    Number.isInteger(record.version) &&
    typeof record.fingerprint === "string" &&
    Array.isArray(record.compatibleWith) &&
    record.compatibleWith.every((c) => typeof c?.fingerprint === "string" && typeof c.reason === "string" && c.reason.trim().length > 0 && !c.reason.includes("\n"))
  );
}

type Baseline = { record: Compat | null; source: string } | { error: string };

export function baseRecord(version: number, root = ROOT): Baseline {
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 << 20 }).toString().trim();
  const tag = tagOf(version);
  const ref = `refs/tags/${tag}`;
  const noHistory = { error: `No history to read the baseline of WIRE_VERSION ${version} from: run this in the repository's checkout, with its whole history (not a shallow clone).` };
  const records = new Map<string, Partial<Compat> | null>();
  function recordAt(object: string) {
    if (!records.has(object)) {
      try {
        records.set(object, JSON.parse(git("show", object)));
      } catch {
        records.set(object, null);
      }
    }
    return records.get(object) ?? null;
  }

  try {
    if (realpathSync(git("rev-parse", "--show-toplevel")) !== realpathSync(root)) return noHistory;
    if (git("rev-parse", "--is-shallow-repository") !== "false") return noHistory;
    if (git("tag", "--list", tag) === tag) {
      const record = recordAt(`${ref}:${COMPAT_FILE}`);
      if (!isCompat(record)) return { error: `Tag ${tag} must have a readable ${COMPAT_FILE} of shape ${COMPAT_SHAPE}.` };
      if (record.version !== version)
        return { error: `Tag ${tag} records WIRE_VERSION ${record.version}, expected ${version}.` };
      return { record, source: `Using the published record on ${tag}.` };
    }

    const source = firstRecords(tag);
    const first: Array<{ commit: string; record: Compat }> = [];
    // A path-limited walk can simplify away a merge side that introduced its own record.
    // Read the actual parents separately: path filtering can rewrite parent lists.
    const commits = git("log", "--full-history", "--format=%H", "HEAD", "--", COMPAT_FILE).split("\n").filter(Boolean);
    if (!commits.length) return { record: null, source };
    // Read the original parents without a path filter. Batch the blobs too: spawning a Git
    // process per revision made this gate time out as the untagged history grew.
    const batch = (args: string[], lines: string[]) =>
      execFileSync("git", ["-C", root, ...args], { input: lines.join("\n") + "\n", maxBuffer: 64 << 20 });
    const revisions = batch(["log", "--no-walk=unsorted", "--format=%H %P", "--stdin"], commits)
      .toString().trim().split("\n").map((line) => line.trim().split(" "));
    const unique = [...new Set(revisions.flat())];
    const blobs = batch(["cat-file", "--batch-check=%(objectname)"], unique.map((id) => `${id}:${COMPAT_FILE}`))
      .toString().trim().split("\n");
    if (blobs.length !== unique.length) return noHistory;
    const byRevision = new Map(unique.map((id, i) => [id, blobs[i]]));
    const at = (revision: string) => {
      const blob = byRevision.get(revision);
      return blob && !blob.endsWith(" missing") ? recordAt(blob) : null;
    };
    for (const [commit, ...parents] of revisions) {
      const record = at(commit);
      if (record?.version !== version) continue;
      if (parents.some((parent) => at(parent)?.version === version)) continue;
      if (!isCompat(record)) return { error: `${source} The first record at ${commit} must have shape ${COMPAT_SHAPE}.` };
      first.push({ commit, record });
    }
    const record = first[0]?.record ?? null;
    if (record && first.some((entry) => entry.record.fingerprint !== record.fingerprint))
      return { error: `${source} The first records of WIRE_VERSION ${version} disagree: ${first.map((entry) => `${entry.commit} (${entry.record.fingerprint})`).join(", ")}. Fetch the published tag if it exists, or resolve the disagreement before releasing this version.` };
    return { record, source };
  } catch {
    return noHistory;
  }
}

/** Whether the wire's sources, integer and record agree, with the baseline read from git. */
export function wireVerdict(root = ROOT, options: { base?: Baseline } = {}): { ok: true } | { ok: false; message: string } {
  const version = Number(/export const WIRE_VERSION = (\d+);/.exec(readFileSync(join(root, CONTRACTS, "wire.ts"), "utf8"))?.[1]);
  let compat;
  try {
    compat = JSON.parse(readFileSync(join(root, COMPAT_FILE), "utf8")) as Partial<Compat> | null;
  } catch {
    return { ok: false, message: `${COMPAT_FILE} must be readable JSON of shape ${COMPAT_SHAPE}` };
  }
  if (!isCompat(compat)) return { ok: false, message: `${COMPAT_FILE} is not ${COMPAT_SHAPE}` };
  const now = wireFingerprint(root);
  const record = (v: number) => `{"version": ${v}, "fingerprint": "${now}", "compatibleWith": []}`;
  if (compat.version !== version)
    return { ok: false, message: `WIRE_VERSION is ${version} but ${CONTRACTS}/wire-compat.json records ${compat.version}: with WIRE_VERSION raised, write there\n  ${record(version)}` };
  const baseline = options.base ?? baseRecord(version, root);
  if ("error" in baseline) return { ok: false, message: baseline.error };
  const base = baseline.record;
  if (base && base.version === version && base.fingerprint !== compat.fingerprint)
    return {
      ok: false,
      message: `${baseline.source} The baseline of WIRE_VERSION ${version} was recorded as ${base.fingerprint} and is ${compat.fingerprint} here, with the integer unchanged: put ${base.fingerprint} back and declare the change in "compatibleWith" with its reason, or raise WIRE_VERSION to ${version + 1}.`,
    };
  if (now === compat.fingerprint || compat.compatibleWith.some((c) => c.fingerprint === now)) return { ok: true };
  return {
    ok: false,
    message: [
      baseline.source,
      `The sources that define what crosses between a window and another Mac's core changed (fingerprint ${now}, recorded ${compat.fingerprint}), and WIRE_VERSION is still ${version}.`,
      `Either a Mac of protocol ${version} would not understand the change: raise WIRE_VERSION to ${version + 1} in ${CONTRACTS}/wire.ts and set ${CONTRACTS}/wire-compat.json to`,
      `  ${record(version + 1)}`,
      `or the change is compatible (two Macs of protocol ${version} still understand each other): add to "compatibleWith" in ${CONTRACTS}/wire-compat.json`,
      `  {"fingerprint": "${now}", "reason": "<one line: why it is compatible>"}`,
    ].join("\n"),
  };
}

const temporary: string[] = [];
afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const wireVerdictOf = (root: string, options: { base?: Baseline }) => wireVerdict(root, options);

/** A copy of what the verdict reads, to change. */
function copy() {
  const root = mkdtempSync(join(tmpdir(), "wire-"));
  temporary.push(root);
  for (const file of [...filesOf(ROOT), `${CONTRACTS}/wire.ts`, `${CONTRACTS}/wire-compat.json`]) cpSync(join(ROOT, file), join(root, file), { recursive: true });
  return root;
}
const edit = (root: string, file: string, change: (text: string) => string) => {
  const before = readFileSync(join(root, file), "utf8");
  const after = change(before);
  expect(after).not.toBe(before);
  writeFileSync(join(root, file), after);
};

it("the wire's sources, WIRE_VERSION and wire-compat.json agree (else: raise the integer, or declare the change compatible)", () => {
  const baseline = baseRecord(WIRE_VERSION);
  if ("source" in baseline && baseline.source === firstRecords(tagOf(WIRE_VERSION))) console.info(baseline.source);
  const verdict = wireVerdict(ROOT, { base: baseline });
  if (!verdict.ok) throw new Error(`\n${verdict.message}\n`);
  expect(WIRE_VERSION).toBe(JSON.parse(readFileSync(join(ROOT, CONTRACTS, "wire-compat.json"), "utf8")).version);
});

it("covers the contracts, the routes and the pages' requests, and nothing that never crosses", () => {
  const files = filesOf(ROOT);
  for (const file of ["packages/contracts/src/index.ts", "packages/contracts/src/read-capability.ts", "packages/shared/src/core-routes.ts", "packages/client/src/index.ts"]) expect(files).toContain(file);
  for (const file of files) expect(file.split(sep).join("/")).not.toMatch(/\.test\.|\/fixtures\/|contracts\/src\/(wire\.ts|wire-compat\.json|computers\.ts|computer-media\.ts|shell\.ts|unified-window\.ts)$/);
});

it("mutation: formatting and comments do not trip it; a changed contract does, until the integer is raised or the change is declared compatible", () => {
  const root = copy();
  // A copy has no history: the baseline is given, as git gives it for the checkout.
  const real = baseRecord(WIRE_VERSION);
  const wireVerdict = (at: string) => wireVerdictOf(at, { base: real });
  const before = wireFingerprint(root);
  expect(wireVerdict(root)).toEqual({ ok: true });
  // Formatting only: indentation, line breaks, a comment, a trailing comma.
  edit(root, "packages/shared/src/core-routes.ts", (text) =>
    `// a comment that changes nothing\n${text
      .replace('const UUID = "', 'const   UUID =\n    "')
      .replace(
        "const route = <Id extends string>(id: Id, path: string, methods: readonly string[], auth: CoreRouteAuth, remote = true): CoreRoute<Id> => ({",
        "const route = <Id extends string>(\n  id: Id,\n  path: string,\n  methods: readonly string[],\n  auth: CoreRouteAuth,\n  remote = true,\n): CoreRoute<Id> => ({ // one per line",
      )}`,
  );
  edit(root, "packages/contracts/src/read-capability.ts", (text) => text.replace(/(\n\s*)\/\*\*/, "$1/* another comment */\n$1/**"));
  expect(wireFingerprint(root)).toBe(before);
  // A contract changed: a field added to a command's schema, neither raised nor declared.
  edit(root, "packages/contracts/src/index.ts", (text) => text.replace(/import \{ z \} from "zod";/, 'import { z } from "zod";\nexport const wireTestField = z.object({ added: z.string() });'));
  const changed = wireFingerprint(root);
  expect(changed).not.toBe(before);
  const failed = wireVerdict(root);
  expect(failed.ok).toBe(false);
  expect((failed as { message: string }).message).toContain(`raise WIRE_VERSION to ${WIRE_VERSION + 1}`);
  expect((failed as { message: string }).message).toContain(`{"fingerprint": "${changed}", "reason": "<one line: why it is compatible>"}`);
  // Declared compatible, with its reason: passes.
  const compatFile = join(root, CONTRACTS, "wire-compat.json");
  const recorded = JSON.parse(readFileSync(compatFile, "utf8")) as Compat;
  writeFileSync(compatFile, JSON.stringify({ ...recorded, compatibleWith: [...recorded.compatibleWith, { fingerprint: changed, reason: "a field no side reads yet" }] }));
  expect(wireVerdict(root)).toEqual({ ok: true });
  // A declaration without a reason is no declaration.
  writeFileSync(compatFile, JSON.stringify({ ...recorded, compatibleWith: [{ fingerprint: changed, reason: " " }] }));
  expect(wireVerdict(root).ok).toBe(false);
  // Raised instead: the integer alone is not enough (the record says what version N's sources were)…
  writeFileSync(compatFile, JSON.stringify(recorded));
  edit(root, `${CONTRACTS}/wire.ts`, (text) => text.replace(`WIRE_VERSION = ${WIRE_VERSION};`, `WIRE_VERSION = ${WIRE_VERSION + 1};`));
  const raised = wireVerdict(root);
  expect(raised.ok).toBe(false);
  expect((raised as { message: string }).message).toContain(`{"version": ${WIRE_VERSION + 1}, "fingerprint": "${changed}", "compatibleWith": []}`);
  // …with the record written as it says: passes.
  writeFileSync(compatFile, JSON.stringify({ version: WIRE_VERSION + 1, fingerprint: changed, compatibleWith: [] }));
  expect(wireVerdict(root)).toEqual({ ok: true });
});

it("a comma inside a literal is the literal's own: changing it trips the wire (GPT-6.2 Astra's eighth reading)", () => {
  const root = copy();
  edit(root, `${CONTRACTS}/index.ts`, (text) => text.replace(/import \{ z \} from "zod";/, 'import { z } from "zod";\nexport const validTag = "item,]";'));
  const with_ = wireFingerprint(root);
  edit(root, `${CONTRACTS}/index.ts`, (text) => text.replace('"item,]"', '"item]"'));
  expect(wireFingerprint(root)).not.toBe(with_);
  // A trailing comma of a list is formatting: it does not.
  edit(root, `${CONTRACTS}/index.ts`, (text) => text.replace('export const validTag = "item]";', 'export const validTag = ["item", "x",];'));
  const trailing = wireFingerprint(root);
  edit(root, `${CONTRACTS}/index.ts`, (text) => text.replace('["item", "x",]', '["item", "x"]'));
  expect(wireFingerprint(root)).toBe(trailing);
});

it("the baseline cannot be moved with the integer unchanged: read from the history, committed or not", () => {
  // The checkout's own baseline is found, with no remote and no branch named.
  const recorded = JSON.parse(readFileSync(join(ROOT, CONTRACTS, "wire-compat.json"), "utf8")) as Compat;
  const real = baseRecord(WIRE_VERSION);
  expect(real).toMatchObject({ record: { fingerprint: recorded.fingerprint } });
  // A copy made a repository of its own, its record committed.
  const root = copy();
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, "-c", "user.name=wire", "-c", "user.email=wire@invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { stdio: "pipe" });
  expect(wireVerdict(root).ok).toBe(false); // no history: refused, and said
  expect((wireVerdict(root) as { message: string }).message).toContain("No history");
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "the record");
  expect(wireVerdict(root)).toEqual({ ok: true });
  edit(root, `${CONTRACTS}/index.ts`, (text) => text.replace(/import \{ z \} from "zod";/, 'import { z } from "zod";\nexport const wireTestField = z.object({ moved: z.string() });'));
  const now = wireFingerprint(root);
  const compatFile = join(root, CONTRACTS, "wire-compat.json");
  // The baseline rewritten to what the sources are now, the integer left as it is: refused…
  writeFileSync(compatFile, JSON.stringify({ ...recorded, fingerprint: now }));
  const moved = wireVerdict(root);
  expect(moved.ok).toBe(false);
  expect((moved as { message: string }).message).toContain(`put ${recorded.fingerprint} back`);
  // …and still refused once committed: the first commit that said this version decides.
  git("commit", "-qam", "the baseline moved");
  expect(wireVerdict(root).ok).toBe(false);
  // Declared compatible instead, the baseline put back: allowed.
  writeFileSync(compatFile, JSON.stringify({ ...recorded, compatibleWith: [...recorded.compatibleWith, { fingerprint: now, reason: "a field no side reads yet" }] }));
  expect(wireVerdict(root)).toEqual({ ok: true });
  // Raised with its new baseline: allowed, before and after its commit.
  writeFileSync(join(root, CONTRACTS, "wire.ts"), readFileSync(join(root, CONTRACTS, "wire.ts"), "utf8").replace(`WIRE_VERSION = ${WIRE_VERSION};`, `WIRE_VERSION = ${WIRE_VERSION + 1};`));
  writeFileSync(compatFile, JSON.stringify({ version: WIRE_VERSION + 1, fingerprint: now, compatibleWith: [] }));
  expect(wireVerdict(root)).toEqual({ ok: true });
  git("commit", "-qam", "raised");
  expect(wireVerdict(root)).toEqual({ ok: true });
});

// GPT-6.2 Astra's eighth reading, her case as she wrote it, on a fixture that is a repository with
// its record committed (the baseline is read from the history: a folder without one is refused).
it.each(["literal", "baseline"])("a wire change trips the checker: %s (GPT-6.2 Astra's eighth reading)", (mode) => {
  const root = mkdtempSync(join(tmpdir(), "wire-case-"));
  temporary.push(root);
  const dir = join(root, CONTRACTS);
  mkdirSync(dir, { recursive: true });
  for (const file of ["packages/shared/src/core-routes.ts", "packages/client/src/index.ts"]) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), "export {};");
  }
  const field = join(dir, "example.ts");
  writeFileSync(field, 'export const validTag = "item,]";');
  const before = wireFingerprint(root);
  writeFileSync(join(dir, "wire.ts"), "export const WIRE_VERSION = 1;");
  writeFileSync(join(dir, "wire-compat.json"), JSON.stringify({ version: 1, fingerprint: before, compatibleWith: [] }));
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, "-c", "user.name=wire", "-c", "user.email=wire@invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { stdio: "pipe" });
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "the record");
  expect(wireVerdict(root).ok).toBe(true);
  writeFileSync(field, mode === "literal" ? 'export const validTag = "item]";' : 'export const validTag = "different";');
  if (mode === "baseline") {
    const now = wireFingerprint(root);
    expect(now).not.toBe(before);
    writeFileSync(join(dir, "wire-compat.json"), JSON.stringify({ version: 1, fingerprint: now, compatibleWith: [] }));
  }
  expect(wireVerdict(root).ok).toBe(false);
});

// Independent introductions, followed by a merge whose tree is identical to its second parent's.
function parallelRecords(same = false) {
  const root = mkdtempSync(join(tmpdir(), "wire-merge-"));
  temporary.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, "-c", "user.name=wire", "-c", "user.email=wire@invalid", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { stdio: "pipe" }).toString().trim();
  const put = (file: string, content: string) => {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), content);
  };
  const tree = () => {
    git("add", ".");
    return git("write-tree");
  };
  const writeVersion = (version: number) => put(`${CONTRACTS}/wire.ts`, `export const WIRE_VERSION = ${version};`);
  const save = (record: Compat) => put(COMPAT_FILE, JSON.stringify(record));
  git("init", "-q");
  const start = git("commit-tree", tree(), "-m", "before wire");
  put("packages/client/src/index.ts", "export {};");
  put("packages/shared/src/core-routes.ts", "export {};");
  writeVersion(1);
  function first(label: string, value: string) {
    put(`${CONTRACTS}/example.ts`, `export const tag = "${value}";`);
    const record = { version: 1, fingerprint: wireFingerprint(root), compatibleWith: [] };
    save(record);
    const commit = git("commit-tree", tree(), "-p", start, "-m", label);
    return { record, commit };
  }
  const published = first("published", "published");
  const parallel = first("parallel", same ? "published" : "parallel");
  git("update-ref", "HEAD", git("commit-tree", tree(), "-p", published.commit, "-p", parallel.commit, "-m", "merge retaining parallel record"));
  return { root, git, published, parallel, save, writeVersion };
}

it("tag missing: a merge retaining the parallel fingerprint refuses disagreeing first records", () => {
  const { root, published, parallel } = parallelRecords();
  const result = wireVerdict(root);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.message).toContain("Tag connect-wire-v1 is missing");
  expect(result.message).toContain(published.commit);
  expect(result.message).toContain(parallel.commit);
});

it("tag present: use the installed record, and require a compatibility declaration or a version bump", () => {
  const { root, git, published, parallel, save, writeVersion } = parallelRecords();
  git("tag", "-a", "connect-wire-v1", "-m", "installed", published.commit);
  expect(wireVerdict(root)).toMatchObject({ ok: false, message: expect.stringContaining(`put ${published.record.fingerprint} back`) });
  save(published.record);
  expect(wireVerdict(root)).toMatchObject({ ok: false, message: expect.stringContaining(`"fingerprint": "${parallel.record.fingerprint}"`) });
  save({ ...published.record, compatibleWith: [{ fingerprint: parallel.record.fingerprint, reason: "a backwards-compatible field" }] });
  // A branch missing the published commit in its own ancestry still checks against the published tag.
  git("update-ref", "HEAD", parallel.commit);
  expect(wireVerdict(root)).toEqual({ ok: true });

  writeVersion(2);
  save({ ...parallel.record, version: 2 });
  expect(wireVerdict(root)).toEqual({ ok: true });
});

it("tag missing: independent first records with the same fingerprint agree", () => {
  const { root } = parallelRecords(true);
  expect(wireVerdict(root)).toEqual({ ok: true });
});

it("tag present: refuse a record of another version or a tag with no readable record", () => {
  const { root, git, parallel, save } = parallelRecords();
  save({ ...parallel.record, version: 2 });
  git("add", COMPAT_FILE);
  const wrong = git("commit-tree", git("write-tree"), "-p", parallel.commit, "-m", "v2");
  git("tag", "connect-wire-v1", wrong);
  save(parallel.record);
  expect(wireVerdict(root)).toMatchObject({ ok: false, message: expect.stringContaining("Tag connect-wire-v1 records WIRE_VERSION 2, expected 1") });

  const empty = git("rev-parse", `${parallel.commit}^`);
  git("tag", "-f", "connect-wire-v1", empty);
  expect(wireVerdict(root)).toMatchObject({ ok: false, message: expect.stringContaining(`Tag connect-wire-v1 must have a readable ${COMPAT_FILE}`) });
});

it("a shallow history still refuses even with a tag", () => {
  const { root, git, parallel } = parallelRecords();
  git("tag", "connect-wire-v1", parallel.commit);
  // The worktree has everything needed for the verdict except its history.
  writeFileSync(join(root, ".git/shallow"), `${git("rev-parse", "HEAD")}\n`);
  expect(wireVerdict(root)).toMatchObject({ ok: false, message: expect.stringContaining("not a shallow clone") });
});

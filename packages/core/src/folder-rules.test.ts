import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { commandSchema } from "@cadrega/contracts";

/**
 * The one rule for the paths a request names (folder-rule.ts; docs/connect.md, «Chi chiede: questo
 * Mac o un altro Mac»). Its behaviour is proved in folder-rule.test.ts; here, that the structure
 * carries it, with a mutation for each check that must make it fail:
 *
 * 1. the file service is reached in ONE place, `workspaceFor` in engine.ts, which takes a folder
 *    the rule admitted; the core's own work in a chat's folder is the only other way, named here;
 * 2. only the rule makes an admitted folder (no cast to one anywhere else);
 * 3. every command whose fields name a path is either admitted by the rule, with the request's
 *    actor, or listed here with why it reaches no file: a new command with a path fails until it
 *    is one or the other.
 */
const repo = join(__dirname, "../../..");
const engineFile = join(__dirname, "engine.ts");
const read = (file: string) => readFileSync(file, "utf8");

/** The method, constructor or function a node is in, by name. */
function enclosing(node: ts.Node, source: ts.SourceFile) {
  for (let at: ts.Node | undefined = node.parent; at; at = at.parent) {
    if (ts.isConstructorDeclaration(at)) return "constructor";
    if ((ts.isMethodDeclaration(at) || ts.isFunctionDeclaration(at)) && at.name) return at.name.getText(source);
  }
  return "(top level)";
}

/** Check 1: where engine.ts reaches the file service (`options.workspaceService`), by method. */
function fileServiceReaches(text: string) {
  const source = ts.createSourceFile("engine.ts", text, ts.ScriptTarget.Latest, true);
  const found = new Set<string>();
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === "workspaceService" && ["options", "this.options"].includes(node.expression.getText(source)))
      found.add(enclosing(node, source));
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The core's own work in a chat's folder: the only ways to the file service besides the rule's. */
const OWN_WORK: Record<string, string> = {
  workspaceFor: "THE one place: it takes a folder the rule admitted",
  constructor: "the forks' worktrees: made by the core from a chat's own folder (forks.ts)",
  execute: "a turn's diff (begin, finish): the folder of the chat the turn runs in, chosen when the chat was made",
  unwatchFolder: "ends a watch a window holds; names no folder to read",
};

/** Every product source file of the packages and apps that run with the core or beside it. */
function productFiles() {
  const out: { file: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === "dist" || name.startsWith(".")) continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$|\.harness\.ts$/.test(name)) out.push({ file: relative(repo, path), text: read(path) });
    }
  };
  for (const dir of ["packages", "apps/desktop"]) walk(join(repo, dir));
  return out;
}

/** Check 2: who makes an admitted folder. A cast to one is making it without the rule. */
function admittedMakers(files: { file: string; text: string }[]) {
  return files.filter(({ text }) => /\bas\s+(unknown\s+as\s+)?AdmittedFolder\b/.test(text)).map(({ file }) => file);
}

/** The cases of Engine.request, each label with the statements it runs (fall-through joined). */
function requestCases(text: string) {
  const source = ts.createSourceFile("engine.ts", text, ts.ScriptTarget.Latest, true);
  let method: ts.MethodDeclaration | undefined;
  const find = (node: ts.Node) => {
    if (ts.isMethodDeclaration(node) && node.name.getText(source) === "request" && ts.isClassDeclaration(node.parent) && node.parent.name?.text === "Engine") method = node;
    ts.forEachChild(node, find);
  };
  find(source);
  const top = method?.body?.statements.find((s): s is ts.SwitchStatement => ts.isSwitchStatement(s) && s.expression.getText(source) === "cmd.method");
  if (!top) throw new Error("Engine.request has no switch on cmd.method where this test looks");
  const cases = new Map<string, string>();
  let pending: string[] = [];
  for (const clause of top.caseBlock.clauses) {
    if (ts.isCaseClause(clause) && ts.isStringLiteral(clause.expression)) pending.push(clause.expression.text);
    if (!clause.statements.length) continue;
    const body = clause.statements.map((s) => s.getText(source)).join("\n");
    for (const label of pending) cases.set(label, body);
    pending = [];
  }
  return cases;
}

/** Check 3, first half: a case admits its folder by the rule, with the request's actor. */
// Delivery 2: a paired Computer's folders go through their own rule (folder-rule.ts `admitRemotePlace`, engine `requireRemotePlace`);
// a chat's folder through `admitChatFolder`: `requireKnownFolder` with the actor for this Mac, from afar folder-rule.ts `admitRemoteChat` (checked below).
const THROUGH_RULE = /this\.(requireKnownFolder|watchFolder|reviewTarget|requireRemotePlace|admitChatFolder)\([^;]*\bactor\b/;
function unguarded(cases: Map<string, string>, commands: readonly string[]) {
  return commands.filter((command) => !THROUGH_RULE.test(cases.get(command) ?? ""));
}

/** The string fields of every command, as `method#.field.field[]`. */
function commandFields() {
  const out: string[] = [];
  const walk = (schema: any, at: string, depth: number, seen: Set<unknown>) => {
    const def = schema?._zod?.def;
    if (!def || depth > 14) return;
    if (def.type === "object") {
      if (seen.has(schema)) return;
      seen.add(schema);
      for (const [key, value] of Object.entries(def.shape)) walk(value, `${at}.${key}`, depth + 1, seen);
      return;
    }
    if (def.type === "string") out.push(at);
    for (const key of ["innerType", "in", "out", "schema", "valueType"]) if (def[key]) walk(def[key], at, depth + 1, seen);
    if (def.element) walk(def.element, `${at}[]`, depth + 1, seen);
    for (const option of def.options ?? []) walk(option, at, depth + 1, seen);
    if (def.left) (walk(def.left, at, depth + 1, seen), walk(def.right, at, depth + 1, seen));
    if (def.getter) walk(def.getter(), at, depth + 1, seen);
  };
  for (const option of (commandSchema as any)._zod.def.options) {
    const method = option._zod.def.shape.method._zod.def;
    for (const name of method.values ?? [method.value]) walk(option, `${name}#`, 0, new Set());
  }
  return out;
}
/** A field that names a folder or a file of the core's Mac, by its name. */
const PATH_FIELD = /^(cwd|path|previousPath|dir|folder|roots?|project)(\[\])?$/;
const commandsNamingPaths = (fields: string[]) =>
  [...new Set(fields.filter((field) => PATH_FIELD.test(field.split(".").at(-1)!)).map((field) => field.split("#")[0]!))].sort();

/** Through the rule: each case admits the folder, and the paths in it, with the request's actor. */
const GUARDED = [
  "files.list", "files.listDir", "files.read", "files.savedDigest", "files.remoteUrl", "files.write",
  "review.summary", "review.patch", "review.contents", "review.bases", "review.remote",
  "git.branches", "git.checkout", "git.init", "git.summary", "project.id", "workspace.watch",
  "conversation.create", "composer.commands", "apps.preview", "wallet.add",
  "folders.list",
];
/** Named paths the core does not read or work in for the request: why each is not a way to a file. */
const NO_FILE: Record<string, string> = {
  "workspace.unwatch": "ends a watch this window holds",
  "usage.report": "a filter over the usage ledger, in the database",
  "widgets.list": "a filter over the chats' widgets, in the database",
  "import.list": "a filter over this Mac's own agents' history, which Cadrega reads from the provider homes",
  "import.plan": "the same filter, for the chats to bring in",
  "import.start": "the same filter; each chat brought in works in the folder its agent worked in on this Mac, or in one the core makes (importer.ts)",
  "sidebar.apply": "the sidebar's order, pins and folds; a project shown again moves only chats imported from that same folder (importer.rehome), and reads nothing there",
  "workspace.apply": "the tabs and panels document; a tab's file is read through files.read",
  "spazio.create": "a page's project: a label kept in the page",
  "spazio.edit": "a page's project: a label kept in the page",
  "wallet.update": "the projects a connection is limited to, matched against the chats' folders",
  // Artefatti v3 (artifact-references.ts): an attached page's project names its chip, the agent reads the page with page_read.
  "run.start": "an attached page's project (artifacts): a label kept on the message, never read",
  "queue.add": "an attached page's project (artifacts): a label kept on the queued row, never read",
  "queue.edit": "an attached page's project (artifacts): a label kept on the queued row, never read",
  "stash.save": "an attached page's project (artifacts) in a parked draft: a label, never read",
  "canvas.create": "a canvas's project: a label kept in canvas.json, never read or worked in",
  "artifacts.pin": "a pinned page's project: a label kept with the pin (a widget's or a media's) or in the page, never read",
  "artifacts.thumb": "a page's project in the reference drawn: a page's thumb is its shape alone, nothing read",
};

describe("the one rule for paths is not bypassed", () => {
  it("the file service is reached in one place, besides the core's own work in a chat's folder", () => {
    const found = fileServiceReaches(read(engineFile));
    expect([...found].sort()).toEqual(Object.keys(OWN_WORK).sort());
    // workspaceFor takes an admitted folder: what TypeScript holds, written down here.
    expect(read(engineFile)).toMatch(/private workspaceFor\(_admitted: AdmittedFolder\): Workspace \| undefined/);
    expect(read(engineFile)).toMatch(/private requireWorkspace\(admitted: AdmittedFolder\)/);
  });

  it("only the rule makes an admitted folder", () => {
    const files = productFiles();
    expect(admittedMakers(files)).toEqual(["packages/core/src/folder-rule.ts"]);
    // The brand is not exported: nothing outside the rule's module can name it to build one.
    const rule = read(join(__dirname, "folder-rule.ts"));
    expect(rule).toMatch(/^declare const admitted: unique symbol;$/m);
    expect(rule).not.toMatch(/export\s+(declare\s+)?const admitted/);
    // The rule is applied by the engine's requireKnownFolder, with this Computer's places.
    const callers = files.filter(({ file, text }) => file !== "packages/core/src/folder-rule.ts" && /\badmitFolder\(/.test(text)).map(({ file }) => file);
    expect(callers).toEqual(["packages/core/src/engine.ts"]);
    expect(read(engineFile).match(/\badmitFolder\(/g)).toHaveLength(1);
    expect(read(engineFile)).toMatch(/requireKnownFolder\(cwd: string, actor: RequestActor, purpose: FolderPurpose, \.\.\.paths: \(string \| undefined\)\[\]\): AdmittedFolder \{\n\s+return admitFolder\(actor, cwd, purpose, paths,/);
    // Delivery 2: a chat's folder: this Mac's pages by the rule as before; from afar exactly a chat's folder or the places' rule (folder-rule.ts admitRemoteChat), never without the reserved places.
    expect(read(engineFile)).toMatch(
      /private async admitChatFolder\(cwd: string, actor: RequestActor\): Promise<string> \{\n\s+if \(actor !== "remote"\) return this\.requireKnownFolder\(cwd, actor, "register"\)\.cwd;\n\s+if \(!this\.options\.remoteReserved\) throw [^\n]*\n\s+try \{\n\s+return admitRemoteChat\(cwd, await this\.remotePlaces\(\)\);/,
    );
  });

  it("every path belongs to an admitted folder, a local CLI selection or a command reaching no file", () => {
    // Selecting an executable is a local user operation, outside any workspace.
    const selection = "provider.cli.binary.set";
    const source = read(engineFile);
    expect(source).toContain("refuseFromAfar(cmd.method, actor)");
    expect(read(join(__dirname, "remote-commands.ts"))).toContain('"provider.cli.binary.set"');
    const body = requestCases(source).get(selection);
    expect(body).toContain('terminalSource !== "user"');
    expect(body).toContain("versions.setBinary(cmd.provider, cmd.path)");
    expect(read(join(__dirname, "provider-binaries.ts"))).toContain("await validBinary(provider, path)");
    const naming = commandsNamingPaths(commandFields());
    expect(naming, "a command with a path field that is neither through the rule nor listed with why").toEqual([...GUARDED, ...Object.keys(NO_FILE), "provider.cli.binary.set"].sort());
    expect(unguarded(requestCases(read(engineFile)), GUARDED)).toEqual([]);
  });

  it("each check fails on its mutation", () => {
    const engine = read(engineFile);
    // A file read straight from the service: a reach outside the one place.
    const direct = engine.replace(
      'return this.requireWorkspace(this.requireKnownFolder(cmd.cwd, actor, "read", cmd.path)).readFile(cmd.cwd, cmd.path);',
      "return this.options.workspaceService!.readFile(cmd.cwd, cmd.path);",
    );
    expect(direct).not.toBe(engine);
    expect([...fileServiceReaches(direct)]).toContain("request");
    expect(unguarded(requestCases(direct), GUARDED)).toEqual(["files.read"]);
    // A folder made by hand, without the rule.
    expect(admittedMakers([{ file: "packages/core/src/new.ts", text: "this.requireWorkspace({ cwd } as unknown as AdmittedFolder)" }])).toEqual(["packages/core/src/new.ts"]);
    // A case that admits for this Mac whoever asks.
    const local = engine.replace(
      'const folder = this.requireKnownFolder(cmd.cwd, actor, "read");\n        const list = ',
      'const folder = this.requireKnownFolder(cmd.cwd, "local", "read");\n        const list = ',
    );
    expect(local).not.toBe(engine);
    expect(unguarded(requestCases(local), GUARDED)).toEqual(["files.list"]);
    // A new command naming a folder, classified nowhere.
    expect(commandsNamingPaths([...commandFields(), "files.copy#.cwd"])).toContain("files.copy");
    expect(commandsNamingPaths([...commandFields(), "files.copy#.cwd"])).not.toEqual([...GUARDED, ...Object.keys(NO_FILE), "provider.cli.binary.set"].sort());
  });
});

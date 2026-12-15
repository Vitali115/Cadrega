// The ONE module of the core's packages that starts processes and workers (processes.ts), proved by
// structure: every module is parsed (TypeScript's own parser, not text), and every form a module can
// take is read: a static import or re-export wherever it stands, `import … = require`, and any call
// given the module's name as a constant (a dynamic `import()`, `require`, a loader of any name, the
// name split into parts and joined). Only processes.ts may reach `node:child_process`, `node:cluster`,
// a worker's constructor (`node:worker_threads` beyond the worker's own `parentPort`/`workerData`) or
// node-pty. Two exceptions, each for a reason: the terminal service loads node-pty and hands it to
// `person.pty` (it calls nothing of it itself); Connect's lock rig, a test rig of Connect's package
// (Connect's to move). In the helper (apps/desktop) Connect's rule table (connect-rules.test.ts)
// governs every use of child_process already: only main.ts (the core, outside helper mode) and
// powers.ts (`open -a` for the person's «Apri con», a window on a Computer) start processes there
// directly, both Cadrega's own; nothing of the person's starts there. «Schermo»'s two (the viewing,
// Screen Sharing) go through this module, each bound to its exact invocation.
import { once } from "node:events";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { holdPersonEnvironment } from "./person-environment";
import { CODE_IDENTITY_ENV, connectModule, nodePathIsElectron, nodePathRuntimeEnv, OWN, own, person, SCREEN_APP_ENV, SCREEN_VIEWER_APP, SCREEN_VIEWING_ENV, screenViewing } from "./processes";
import { SCREEN_VIEWER, SCREEN_VIEWER_APP as CONNECTS_VIEWER_APP } from "../../connect/src/code-identity";

const ROOT = join(__dirname, "../../..");
const ALLOWED: Record<string, string[]> = {
  "packages/shared/src/processes.ts": ["child_process", "worker_threads"],
  "packages/terminal/src/service.ts": ["node-pty"],
  "packages/connect/src/lock-rig.ts": ["child_process"],
  "apps/desktop/main.ts": ["child_process"],
  "apps/desktop/powers.ts": ["child_process"],
};
const WORKER_SIDE = new Set(["parentPort", "workerData", "isMainThread", "threadId"]);

function files(dir: string, keep: (path: string) => boolean, out: string[] = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (name === "node_modules" || name === "fixtures") continue;
    if (statSync(path).isDirectory()) files(path, keep, out);
    else if (keep(path)) out.push(path);
  }
  return out;
}

const kindOf = (spec: string) =>
  /^(node:)?child_process$/.test(spec) ? "child_process" : /^(node:)?worker_threads$/.test(spec) ? "worker_threads" : /^(node:)?cluster$/.test(spec) ? "cluster" : spec === "node-pty" ? "node-pty" : null;

/** The constant string an expression is: a literal, a template, or `+` of such, folded; else none. */
function constant(node: ts.Expression): string | undefined {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isParenthesizedExpression(node)) return constant(node.expression);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const [left, right] = [constant(node.left), constant(node.right)];
    return left !== undefined && right !== undefined ? left + right : undefined;
  }
  if (ts.isTemplateExpression(node)) {
    let text = node.head.text;
    for (const span of node.templateSpans) {
      const part = constant(span.expression);
      if (part === undefined) return undefined;
      text += part + span.literal.text;
    }
    return text;
  }
  return undefined;
}

/** Whether an import or re-export of `kind` brings nothing that runs (types only; a worker's own names). */
function inert(node: ts.ImportDeclaration | ts.ExportDeclaration, kind: string) {
  if (ts.isImportDeclaration(node)) {
    const clause = node.importClause;
    if (!clause) return false;
    if (clause.isTypeOnly) return true;
    if (clause.name || !clause.namedBindings || ts.isNamespaceImport(clause.namedBindings)) return false;
    const values = clause.namedBindings.elements.filter((e) => !e.isTypeOnly);
    return values.length === 0 || (kind === "worker_threads" && values.every((e) => WORKER_SIDE.has((e.propertyName ?? e.name).text)));
  }
  if (node.isTypeOnly) return true;
  if (!node.exportClause || !ts.isNamedExports(node.exportClause)) return false;
  const values = node.exportClause.elements.filter((e) => !e.isTypeOnly);
  return values.length === 0 || (kind === "worker_threads" && values.every((e) => WORKER_SIDE.has((e.propertyName ?? e.name).text)));
}

/** What of the process-starting modules a source reaches, in every form it can take. */
export function reaches(text: string): string[] {
  const found = new Set<string>();
  const source = ts.createSourceFile("module.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const visit = (node: ts.Node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      const name = constant(node.moduleSpecifier);
      const kind = name === undefined ? null : kindOf(name);
      if (kind && !inert(node, kind)) found.add(kind);
    }
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) && !node.isTypeOnly) {
      const name = constant(node.moduleReference.expression);
      const kind = name === undefined ? null : kindOf(name);
      if (kind) found.add(kind);
    }
    // A dynamic import(), require, createRequire(…)(…), a loader of any name: a call given the name.
    if (ts.isCallExpression(node))
      for (const argument of node.arguments) {
        const name = constant(argument);
        const kind = name === undefined ? null : kindOf(name);
        if (kind) found.add(kind);
      }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...found].sort();
}

describe("the one module that starts processes", () => {
  const sources = [
    ...files(join(ROOT, "packages"), (p) => /\/src\/.*\.ts$/.test(p) && !/\.test\.ts$/.test(p)),
    ...files(join(ROOT, "apps/desktop"), (p) => /\.ts$/.test(p) && !/\.test\.ts$/.test(p) && !p.includes("/native/")),
  ];

  it("no other module reaches child_process, a worker's constructor or node-pty", () => {
    const strays: string[] = [];
    for (const file of sources) {
      const where = relative(ROOT, file);
      for (const kind of reaches(readFileSync(file, "utf8"))) if (!(ALLOWED[where] ?? []).includes(kind)) strays.push(`${where}: ${kind}`);
    }
    expect(strays).toEqual([]);
    expect(sources.length).toBeGreaterThan(200);
  });

  it("sees every form an import can take", () => {
    for (const snippet of [
      'import * as child from "node:child_process"; child.execFile("x", [], {});',
      'import { execFile } from "node:child_process"; const run = execFile; run("x");',
      'import cp from "child_process";',
      'export { spawn } from "node:child_process";',
      'const cp = await import("node:child_process");',
      'const cp = require("child_process");',
      'const pty = createRequire(import.meta.url)("node-pty");',
      'import { Worker } from "node:worker_threads"; new Worker("x.js");',
      'import * as threads from "node:worker_threads";',
      // Sol's seventh reading: a static import after another statement on its line, Node's cluster,
      // a name split into parts; and the other forms TypeScript has.
      'const fixture = 1; import { spawn } from "node:child_process";',
      'import cluster from "node:cluster";',
      'const child = createRequire(import.meta.url)("node:" + "child_process");',
      'const cp = await import(`node:${"child_process"}`);',
      'import cp = require("child_process");',
      'export * from "node:child_process";',
      'export { Worker as W } from "node:worker_threads";',
    ])
      expect(reaches(snippet).length, snippet).toBe(1);
    // A string that merely names something is no import.
    expect(reaches('const said = "personEnv( node:child_process";')).toEqual([]);
    // What a worker itself imports, and types, reach nothing.
    expect(reaches('import { parentPort, workerData } from "node:worker_threads";')).toEqual([]);
    expect(reaches('import type { ChildProcess } from "node:child_process";')).toEqual([]);
    expect(reaches('import { type ChildProcess } from "node:child_process";')).toEqual([]);
  });

  it("the terminal service hands node-pty to person.pty and starts nothing of it itself", () => {
    const text = readFileSync(join(ROOT, "packages/terminal/src/service.ts"), "utf8");
    expect(text).toContain("person.pty(");
    expect(text).not.toMatch(/\bpty\.spawn\s*\(/);
  });

  it("names in its table only what is used, and each own start names a reason of the table", () => {
    const used = new Set<string>();
    for (const file of sources) for (const m of readFileSync(file, "utf8").matchAll(/\bown\(\s*"([^"]+)"\s*\)/g)) used.add(m[1]!);
    expect([...used].filter((reason) => !(reason in OWN))).toEqual([]);
    expect(Object.keys(OWN).filter((reason) => !used.has(reason))).toEqual([]);
  });

  it("never starts a person's tool as Cadrega's own", () => {
    for (const tool of ["git", "/usr/bin/git", "gh", "curl", "codex", "claude", "grok", "npx", "uvx"]) {
      expect(() => own("system ps").execFile(tool, [], () => {}), tool).toThrow(/is the person's/);
      expect(() => own("system copy").execFileSync(tool, []), tool).toThrow(/is the person's/);
    }
  });

  it.each(["connect host", "connect link"] as const)("limits %s's semi-space without rewriting NODE_OPTIONS", async reason => {
    const env = { NODE_OPTIONS: "--no-warnings" };
    const args = ["-p", "JSON.stringify([process.execArgv[0], process.env.NODE_OPTIONS])"];
    const child = own(reason).spawn(process.execPath, args, { env });
    let text = "";
    child.stdout.on("data", data => text += data);
    expect(await once(child, "close")).toEqual([0, null]);
    expect(JSON.parse(text)).toEqual(["--max-semi-space-size=8", "--no-warnings"]);
    expect(args[0]).toBe("-p");
  });

  // Sol's seventh reading: each reason runs its own executables, the way it starts, and nothing
  // wrapped; a fork runs this Node.
  it("binds each own reason to its ways and the executables it runs", () => {
    for (const wrapper of ["/usr/bin/env", "/bin/sh", "/bin/zsh", "/usr/bin/sips"]) expect(() => own("system ps").execFileSync(wrapper, ["git"]), wrapper).toThrow(/not allowed for system ps/);
    // A name looked for on a PATH is never one of Cadrega's own programs.
    if (process.platform === "darwin") for (const bare of ["env", "ps", "lsof"]) expect(() => own("system ps").execFileSync(bare, []), bare).toThrow(/not an absolute path/);
    expect(() => own("system images").execFile("/bin/ps", [], () => {})).toThrow(/not allowed for system images/);
    expect(() => own("connect host").spawn("/bin/sh", ["-c", "true"])).toThrow(/not allowed for connect host/);
    expect(() => own("system ps").spawn("/bin/ps", [])).toThrow(/spawn is not how system ps starts/);
    expect(() => own("system ps").worker("x.js")).toThrow(/worker is not how system ps starts/);
    expect(() => own("semantic worker").fork("x.js", [], { execPath: "/bin/sh" })).toThrow(/is not this Node/);
    expect(() => own("smoke").execFileSync("/bin/ps", [])).toThrow(/execFileSync is not how smoke starts/);
    expect(String(own("system ps").execFileSync("/bin/ps", ["-o", "pid=", "-p", String(process.pid)], { encoding: "utf8" })).trim()).toBe(String(process.pid));
  });

  // Sol's eighth reading: what would change what is executed is refused in every way.
  it("refuses a shell, another argv0, Node options of the call's and another Node, in every way", () => {
    const ps = own("system ps");
    expect(() => ps.execFileSync("/bin/ps", [], { shell: "/usr/bin/false", stdio: "ignore" })).toThrow(/a shell is refused/);
    expect(() => ps.execFileSync("/bin/ps", [], { shell: true })).toThrow(/a shell is refused/);
    expect(() => ps.execFile("/bin/ps", [], { shell: "/bin/sh" }, () => {})).toThrow(/a shell is refused/);
    expect(() => own("system copy").spawnSync("/bin/cp", [], { shell: true })).toThrow(/a shell is refused/);
    expect(() => own("connect host").spawn(process.execPath, [], { shell: true })).toThrow(/a shell is refused/);
    expect(() => ps.execFileSync("/bin/ps", [], { argv0: "git" } as never)).toThrow(/argv0 is refused/);
    expect(() => own("semantic worker").fork("x.js", [], { execArgv: ["--require", "/tmp/x.js"] })).toThrow(/execArgv is refused/);
    expect(() => own("smoke").fork("x.js", { execPath: `${process.execPath}-other` })).toThrow(/is not this Node/);
    // A shell set to false is no shell.
    expect(String(ps.execFileSync("/bin/ps", ["-o", "pid=", "-p", String(process.pid)], { encoding: "utf8", shell: false })).trim()).toBe(String(process.pid));
  });

  it("starts the person's programs in the person's environment, with what the call adds", async () => {
    holdPersonEnvironment({ PATH: "/usr/bin:/bin", CADREGA_FIXTURE_PERSON: "theirs" });
    const said = await new Promise<string>((done, fail) =>
      person.execFile("/usr/bin/env", [], { env: { CADREGA_FIXTURE_CALL: "added" } }, (error, stdout) => (error ? fail(error) : done(String(stdout)))),
    );
    expect(said).toContain("CADREGA_FIXTURE_PERSON=theirs");
    expect(said).toContain("CADREGA_FIXTURE_CALL=added");
  });

  // The starter's decision on «Schermo» (fead1b1b): its process starts, and the code identity's
  // tools, go through this module, each reason bound to its exact executable and invocation.
  it("binds «Schermo»'s starts and the code identity's tools to their exact invocations", async () => {
    expect(SCREEN_VIEWER_APP).toBe(CONNECTS_VIEWER_APP);
    // The viewing runs this installation's own Connect module, resolved from where the running code
    // is (the built helper's dist/desktop): a test's process is not that, so it has none, and nothing
    // a caller names is ever taken instead, whatever its name.
    expect(connectModule()).toBeUndefined();
    const pairing = `/data/connect/computers/${"k".repeat(43)}.json`;
    const viewing = ["/app/dist/connect/connect.mjs", "screen", "--computer", pairing, "--computer-fd", "3", "--until-stdin-ends"];
    const asNode = { stdio: ["pipe", "pipe", "ignore", 9] };
    const view = own("screen viewing");
    expect(() => view.spawn("/bin/sh", viewing, asNode as never)).toThrow(/not allowed for screen viewing/);
    expect(() => view.spawn(process.execPath, viewing, asNode as never)).toThrow(/this installation's own Connect bundle \(none/);
    expect(() => view.spawn(process.execPath, ["-e", "1"], asNode as never)).toThrow(/own Connect bundle/);
    expect(() => screenViewing(pairing, 9, "ignore")).toThrow(/own Connect bundle/);
    expect(() => view.execFile(process.execPath, viewing, asNode as never, () => {})).toThrow(/execFile is not how screen viewing starts/);
    const app = own("screen app");
    const shown = ["-a", SCREEN_VIEWER_APP, "vnc://127.0.0.1:5901"];
    expect(() => app.execFile("/usr/bin/open", ["-a", "/Applications/Other.app", "vnc://127.0.0.1:5901"], {}, () => {})).toThrow(/exactly `-a/);
    expect(() => app.execFile("/usr/bin/open", ["-a", SCREEN_VIEWER_APP, "vnc://10.0.0.2:5901"], {}, () => {})).toThrow(/exactly `-a/);
    expect(() => app.execFile("/usr/bin/open", ["-a", SCREEN_VIEWER_APP, "vnc://127.0.0.1:80"], {}, () => {})).toThrow(/exactly `-a|1024 to 65535/);
    expect(() => app.execFile("open", shown, {}, () => {})).toThrow(/not an absolute path|not allowed for screen app/);
    const route = own("system route");
    if (process.platform === "linux") {
      expect(() => route.execFile("/sbin/ip", ["route", "add", "default"], () => {})).toThrow(/only read/);
      expect(() => route.execFile("/sbin/ip", ["-j", "-4", "route", "get", "example.com"], () => {})).toThrow(/only read/);
      expect(() => route.execFile("/sbin/ip", ["-j", "-4", "route", "show", "default"], { env: {} }, () => {})).toThrow(/its environment is this module's own/);
      expect(() => own("computer flock").spawnSync("/usr/bin/flock", ["/tmp/lock", "true"])).toThrow(/inherited descriptor/);
    } else {
      expect(() => route.execFile("/sbin/route", ["add", "default", "10.0.0.1"], {}, () => {})).toThrow(/route is asked only `-n get`/);
      expect(() => route.execFile("/sbin/route", ["-n", "delete", "default"], {}, () => {})).toThrow(/route is asked only `-n get`/);
      expect(() => route.execFile("/sbin/route", ["-n", "get", "192.168.1.2", "extra"], {}, () => {})).toThrow(/route is asked only `-n get`/);
      expect(() => route.execFile("/sbin/route", ["-n", "get", "example.com"], {}, () => {})).toThrow(/route is asked only `-n get`/);
      expect(() => route.execFile("/sbin/route", ["-n", "get", "-inet6", "fe80::1%en0"], {}, () => {})).toThrow(/route is asked only `-n get`/);
      expect(() => route.execFile("/sbin/route", ["-n", "get", "-inet6", "192.168.1.2"], {}, () => {})).toThrow(/route is asked only `-n get`/);
      expect(() => route.execFile("/usr/sbin/netstat", ["-rn"], {}, () => {})).toThrow(/not allowed for system route/);
      expect(() => route.execFile("/sbin/route", ["-n", "get", "default"], { env: { PATH: "/tmp" } }, () => {})).toThrow(/its environment is this module's own/);
    }
    const tools = own("code identity");
    expect(() => tools.execFile("/usr/bin/nettop", ["-L", "1"], {}, () => {})).toThrow(/nettop is asked exactly/);
    expect(() => tools.execFile("/usr/bin/codesign", ["--sign", "-", "/tmp/x"], {}, () => {})).toThrow(/never anything else/);
    expect(() => tools.execFile("/usr/bin/codesign", ["--remove-signature", "/tmp/x"], {}, () => {})).toThrow(/never anything else/);
    expect(() => tools.execFile("/usr/bin/codesign", ["-d", "-vvv", "relative/app"], {}, () => {})).toThrow(/never anything else/);
    expect(() => tools.execFile("/usr/bin/codesign", ["-d", "-vvv", "/System/../tmp/app"], {}, () => {})).toThrow(/never anything else/);
    expect(() => tools.execFile("/usr/bin/security", ["find-generic-password"], {}, () => {})).toThrow(/not allowed for code identity/);
    // Sol's confirmation of the eleventh reading: a reason with a fixed environment takes NONE from
    // the call (not even an equal one, nor one with inherited names, which Node would pass on).
    const inherited = (fixed: Readonly<Record<string, string>>) => Object.assign(Object.create({ CADREGA_FIXTURE_EXTRA: "present" }), fixed);
    for (const env of [{ ...SCREEN_APP_ENV }, inherited(SCREEN_APP_ENV), { PATH: "/usr/bin:/bin", HOME: "/Users/x" }, {}])
      expect(() => app.execFile("/usr/bin/open", shown, { env }, () => {})).toThrow(/its environment is this module's own/);
    for (const env of [{ ...CODE_IDENTITY_ENV }, inherited(CODE_IDENTITY_ENV), { ...CODE_IDENTITY_ENV, DYLD_INSERT_LIBRARIES: "/tmp/x.dylib" }])
      expect(() => tools.execFile("/usr/bin/codesign", ["--verify", "+1"], { env }, () => {})).toThrow(/its environment is this module's own/);
    // The environment the module makes is exactly the fixed one: what codesign's own run sees.
    if (process.platform === "darwin") {
      const said = await new Promise<string>((done) =>
        tools.execFile("/usr/bin/codesign", ["-d", "-vvv", SCREEN_VIEWER.path], { encoding: "utf8" }, (_error, _out, err) => done(String(err))),
      );
      expect(said).toMatch(/Identifier=com\.apple\.ScreenSharing/);
    }
    expect(SCREEN_VIEWING_ENV).toEqual({ ELECTRON_RUN_AS_NODE: "1" });
  });
});

describe("the runtime flag of a child running a given Node (nodePathRuntimeEnv)", () => {
  it("this process's own Node follows NODE_IS_ELECTRON; another path is taken for Electron", () => {
    expect(nodePathIsElectron("/node", false, "/node")).toBe(false);
    expect(nodePathIsElectron("/node", true, "/node")).toBe(true);
    expect(nodePathIsElectron("/Applications/Other.app/Contents/MacOS/Other", false, "/node")).toBe(true);
    expect(nodePathRuntimeEnv("/node", true, "/node")).toEqual({ ELECTRON_RUN_AS_NODE: "1" });
    expect(nodePathRuntimeEnv("/elsewhere/node", false, "/node")).toEqual({ ELECTRON_RUN_AS_NODE: "1" });
  });

  it("a standalone Node's flag is undefined, which hides one in the person's environment from the child", async () => {
    const extra = nodePathRuntimeEnv("/node", false, "/node");
    expect(Object.hasOwn(extra, "ELECTRON_RUN_AS_NODE")).toBe(true);
    expect(extra.ELECTRON_RUN_AS_NODE).toBeUndefined();
    holdPersonEnvironment({ PATH: "/usr/bin:/bin", ELECTRON_RUN_AS_NODE: "1" });
    const seen = await new Promise<string>((done, fail) =>
      person.execFile("/usr/bin/env", [], { env: { ...extra } }, (error, stdout) => (error ? fail(error) : done(String(stdout)))),
    );
    expect(seen).not.toMatch(/^ELECTRON_RUN_AS_NODE=/m);
    expect(seen).toMatch(/^PATH=\/usr\/bin:\/bin$/m);
  });
});

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const childProcess = "child_process";
const moduleApi = "module";
const unknownModule = "<dynamic module>";
const loaders = new Set(["import", "require", "createRequire"]);
const processStarts = new Set(["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]);
const launcher = /(?:^|\/)check-shell\.mjs$/;
const refused = "This check is disabled until it has a shielded launcher";
const root = fileURLToPath(new URL("../", import.meta.url));
let exportedRunners = new Map();

function importedRunners(module, file, tracked) {
  if (!module?.startsWith(".")) return;
  const base = resolve(root, dirname(file), module);
  if (!base.startsWith(root)) return;
  for (const path of [base, base + ".js", base + ".mjs", base + ".ts", base + ".cjs"]) {
    if (!/\.[cm]?[jt]sx?$/.test(path) || (tracked && !tracked.has(relative(root, path)))) continue;
    if (!exportedRunners.has(path)) {
      let names = new Set();
      try {
        if (lstatSync(path).isFile() && realpathSync(path) === path) {
          const source = readFileSync(path, "utf8");
          if (/child_process/.test(source)) processCalls(source, relative(root, path), names, tracked);
        }
      } catch (error) {
        if (!["ENOENT", "EISDIR", "ENOTDIR"].includes(error.code)) throw error;
      }
      exportedRunners.set(path, names);
    }
    const names = exportedRunners.get(path);
    if (names.size) return names;
  }
}
const approvalsFile = new URL("./check-shell-allowlist.json", import.meta.url);

function processCalls(source, name, exports, tracked) {
  const ast = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
  const disabled = ast.statements.some((node) => ts.isExpressionStatement(node) && ts.isCallExpression(node.expression) &&
    node.expression.expression.getText(ast) === "requireElectronEntry" &&
    node.expression.arguments[0] && ts.isStringLiteral(node.expression.arguments[0]) && node.expression.arguments[0].text.startsWith(refused));
  if (disabled) return [];
  if (ast.statements.some((node, i) => {
    if (!ts.isThrowStatement(node) || !node.expression || !ts.isNewExpression(node.expression)) return false;
    const message = node.expression.arguments?.[0];
    return node.expression.expression.getText(ast) === "Error" && message && ts.isStringLiteral(message)
      && message.text.startsWith(refused)
      && ast.statements.slice(0, i).every(ts.isImportDeclaration);
  })) return [];
  const options = { allowJs: true, noLib: true, noResolve: true };
  const program = ts.createProgram([name], options, {
    ...ts.createCompilerHost(options),
    getSourceFile: (file) => file === name ? ast : undefined,
  });
  const checker = program.getTypeChecker();
  const keyOf = (node) => checker.getSymbolAtLocation(node) ?? node.text;
  const bindings = new Map();
  const calls = [];
  const literal = (node) => node && ts.isStringLiteralLike(node) ? node.text : undefined;

  function trackBinding(name, expression) {
    if (ts.isIdentifier(name)) bindings.set(keyOf(name), { expression });
    else for (const element of name.elements) {
      if (ts.isBindingElement(element)) trackBinding(element.name, expression);
    }
  }

  function visit(node) {
    if (ts.isImportDeclaration(node) && node.importClause) {
      const mod = literal(node.moduleSpecifier)?.replace(/^node:/, "");
      const { name, namedBindings } = node.importClause;
      if (name) bindings.set(keyOf(name), { mod });
      if (namedBindings && ts.isNamespaceImport(namedBindings)) bindings.set(keyOf(namedBindings.name), { mod });
      if (namedBindings && ts.isNamedImports(namedBindings)) {
        for (const { name, propertyName } of namedBindings.elements) {
          bindings.set(keyOf(name), { mod, member: (propertyName ?? name).text });
        }
      }
    }
    if (ts.isVariableDeclaration(node) && node.initializer) {
      if (ts.isIdentifier(node.name)) bindings.set(keyOf(node.name), { expression: node.initializer });
      if (ts.isObjectBindingPattern(node.name)) {
        for (const element of node.name.elements) {
          if (ts.isIdentifier(element.name)) {
            bindings.set(keyOf(element.name), { expression: node.initializer, member: (element.propertyName ?? element.name).getText(ast).replace(/['"]/g, "") });
          }
        }
      }
    }
    if (ts.isForOfStatement(node) && ts.isVariableDeclarationList(node.initializer)) {
      for (const { name } of node.initializer.declarations) trackBinding(name, node.expression);
    }
    if (ts.isCallExpression(node)) {
      calls.push(node);
      // import("node:child_process").then(cp => cp.spawn(...)).
      if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "then") {
        const callback = node.arguments[0];
        if (callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) {
          const parameter = callback.parameters[0]?.name;
          if (parameter && ts.isIdentifier(parameter)) {
            bindings.set(keyOf(parameter), { expression: node.expression.expression });
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);

  function memberOf(value, member) {
    return value?.mod ? { mod: value.mod, member: member === "default" ? undefined : member } : undefined;
  }
  function reference(node, depth = 0) {
    if (!node || depth > 20) return undefined;
    const next = (expression) => reference(expression, depth + 1);
    if (ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) return next(node.expression);
    if (ts.isIdentifier(node)) {
      const bound = bindings.get(keyOf(node));
      if (!bound) return loaders.has(node.text) ? { member: node.text } : undefined;
      if (!bound.expression) return bound;
      const base = next(bound.expression);
      return bound.member ? memberOf(base, bound.member) : base;
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const name = ts.isPropertyAccessExpression(node) ? node.name.text : literal(node.argumentExpression);
      const base = next(node.expression);
      if (name === "call" || name === "apply") return base?.member ? base : undefined;
      return memberOf(base, name);
    }
    if (ts.isCallExpression(node)) {
      if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "bind") return next(node.expression.expression);
      if (ts.isPropertyAccessExpression(node.expression) && node.expression.getText(ast) === "process.getBuiltinModule") {
        const mod = literal(node.arguments[0])?.replace(/^node:/, "");
        return { mod: mod ?? unknownModule };
      }
      const loader = node.expression.kind === ts.SyntaxKind.ImportKeyword ? { member: "import" } : next(node.expression);
      if (loader?.member === "createRequire" && loader.mod === moduleApi) return { member: "require" };
      if (loader && ["require", "import"].includes(loader.member)) {
        const mod = literal(node.arguments[0])?.replace(/^node:/, "");
        return { mod: mod ?? unknownModule };
      }
    }
    return undefined;
  }

  const printer = ts.createPrinter({ removeComments: true });
  const print = (node) => printer.printNode(ts.EmitHint.Unspecified, node, ast);
  function signature(call) {
    const expressions = new Set();
    const seen = new Set();
    function dependencies(node) {
      if (ts.isIdentifier(node)) {
        const binding = bindings.get(keyOf(node));
        const value = binding?.expression;
        if (value && !seen.has(value)) {
          seen.add(value);
          expressions.add(`${node.text} = ${print(value)}`);
          ts.forEachChild(value, dependencies);
        }
      }
      ts.forEachChild(node, dependencies);
    }
    for (const argument of call.arguments.slice(0, 2)) dependencies(argument);
    return [print(call), ...[...expressions].sort()].join("\n");
  }

  const wrappers = new Set();
  function processAPI(call) {
    const called = reference(call.expression);
    return (called?.mod === childProcess && (!called.member || processStarts.has(called.member)))
      || (called?.mod === unknownModule && processStarts.has(called.member));
  }
  function rawSupervisor(call) {
    const called = reference(call.expression);
    return launcher.test(called?.mod ?? "") && called.member === "launchInSession";
  }
  function inside(node) {
    for (let current = node.parent; current; current = current.parent) {
      if (ts.isFunctionLike(current)) return current;
    }
  }
  const memberWrappers = new Set();
  const objectRunners = new Set();
  for (const call of calls.filter(processAPI)) {
    const parent = inside(call);
    if (!parent) continue;
    const parameterKeys = new Set();
    for (const { name } of parent.parameters) {
      function parameterKey(node) {
        if (ts.isIdentifier(node)) parameterKeys.add(keyOf(node));
        else ts.forEachChild(node, parameterKey);
      }
      parameterKey(name);
    }
    let forwards = false;
    function touchesArgument(node) {
      if (ts.isIdentifier(node) && parameterKeys.has(keyOf(node))) forwards = true;
      ts.forEachChild(node, touchesArgument);
    }
    if (!call.arguments[0]) continue;
    touchesArgument(call.arguments[0]);
    if (!forwards) continue;
    if (ts.isFunctionDeclaration(parent) && parent.name) wrappers.add(keyOf(parent.name));
    if (ts.isVariableDeclaration(parent.parent) && ts.isIdentifier(parent.parent.name)) wrappers.add(keyOf(parent.parent.name));
    if (ts.isMethodDeclaration(parent) || ts.isPropertyAssignment(parent.parent)) {
      const member = ts.isMethodDeclaration(parent) ? parent.name : parent.parent.name;
      if (ts.isIdentifier(member) || ts.isStringLiteral(member)) memberWrappers.add(member.text);
    }
    // An inline callback passed as an object member is part of its caller's approval.
    if (ts.isPropertyAssignment(parent.parent) || ts.isMethodDeclaration(parent)) {
      const object = ts.isMethodDeclaration(parent) ? parent.parent : parent.parent.parent;
      if (ts.isObjectLiteralExpression(object) && ts.isCallExpression(object.parent)) objectRunners.add(object.parent);
    }
  }
  if (exports) {
    const add = (name, alias = name) => { if (wrappers.has(keyOf(name))) exports.add(alias.text); };
    for (const statement of ast.statements) {
      if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        for (const name of statement.exportClause.elements) add(name.propertyName ?? name.name, name.name);
      }
      if (!(ts.getCombinedModifierFlags(statement) & ts.ModifierFlags.Export)) continue;
      if (ts.isFunctionDeclaration(statement) && statement.name) add(statement.name);
      if (ts.isVariableStatement(statement)) {
        for (const { name } of statement.declarationList.declarations) if (ts.isIdentifier(name)) add(name);
      }
    }
    return [];
  }
  return calls.flatMap((call) => {
    const called = reference(call.expression);
    const exported = called?.member && importedRunners(called.mod, name, tracked)?.has(called.member);
    const wrapper = objectRunners.has(call) || exported
      || (ts.isIdentifier(call.expression) && wrappers.has(keyOf(call.expression)))
      || (ts.isPropertyAccessExpression(call.expression) && memberWrappers.has(call.expression.name.text))
      || (ts.isElementAccessExpression(call.expression) && memberWrappers.has(literal(call.expression.argumentExpression)));
    if (!processAPI(call) && !rawSupervisor(call) && !wrapper) return [];
    return [{
      signature: `${print(call.expression)}(${call.arguments[0] ? print(call.arguments[0]).split("\n")[0] : ""}) ${fingerprint(signature(call))}`,
      at: `${name}:${ast.getLineAndCharacterOfPosition(call.getStart(ast)).line + 1}: ${call.getText(ast).split("\n")[0]}`,
    }];
  });
}

function fingerprint(source) {
  return createHash("sha256").update(source).digest("hex");
}

export function directShellStarts(source, name = "entry.mjs") {
  return processCalls(source, name).map(({ at }) => at);
}

// The same starts' approval signatures, for a test that changes a copy of a file and checks the
// fingerprint follows the change. Reads the text given; starts nothing.
export function directShellSignatures(source, name = "entry.mjs") {
  return processCalls(source, name).map(({ signature }) => signature);
}

const receiptName = "cadrega-install-receipt.json";
const receiptCode = new Set([
  "apps/shell/src/installed.rs",
  "apps/desktop/check-admission.ts",
  "scripts/check-target.mjs",
  "scripts/check-shell-guard.mjs",
]);
const ownerPatch = new Set(["docs/shield-checks.md"]);
const receiptSources = /\.(?:rs|c|cc|cpp|m|mm|h|swift|py|jxa|md|toml|ya?ml)$/;

export function receiptPolicyFinding(name, source) {
  if (!receiptCode.has(name) && !ownerPatch.has(name) &&
      (source.includes(receiptName) || source.includes("install-version.mjs"))) {
    return `${name}: installation receipt is reserved to the owner installer`;
  }
}

export function electronEntrypointFinding(source, name = "entry.mjs") {
  if (!/["']electron["']/.test(source)) return false;
  const ast = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true);
  const lifecycle = new Set(["whenReady", "on", "once", "setPath", "setActivationPolicy"]);
  const windowTypes = new Set(["BrowserWindow", "BaseWindow", "WebContentsView"]);
  const apps = new Set(["app", "electron.app"]);
  function repositoryImport(module, relativePath) {
    if (!module || !ts.isStringLiteral(module) || !module.text.startsWith(".")) return false;
    return resolve(root, dirname(name), module.text) === join(root, relativePath);
  }
  if (ast.statements.some((statement) => ts.isImportDeclaration(statement) &&
      repositoryImport(statement.moduleSpecifier, "scripts/check-electron.mjs"))) return false;
  const gatePath = "scripts/electron-entry.cjs";
  const importsGate = ast.statements.some((statement) => {
    if (ts.isImportDeclaration(statement)) return repositoryImport(statement.moduleSpecifier, gatePath);
    return ts.isVariableStatement(statement) && statement.declarationList.declarations.some(({ initializer }) =>
      initializer && ts.isCallExpression(initializer) && initializer.expression.getText(ast) === "require" &&
      repositoryImport(initializer.arguments[0], gatePath));
  });
  for (const statement of ast.statements) {
    if (!ts.isImportDeclaration(statement) || statement.moduleSpecifier.getText(ast).slice(1, -1) !== "electron") continue;
    const clause = statement.importClause;
    if (clause?.name) apps.add(clause.name.text + ".app");
    if (clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings)) apps.add(clause.namedBindings.name.text + ".app");
    if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const { name, propertyName } of clause.namedBindings.elements) {
        if ((propertyName ?? name).text === "app") apps.add(name.text);
        if (windowTypes.has((propertyName ?? name).text)) windowTypes.add(name.text);
      }
    }
  }
  function mainBody(node) {
    if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isMethodDeclaration(node)) return false;
    if (ts.isCallExpression(node) && node.expression.getText(ast) === "armCheckShield") return false;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const { expression, name } = node.expression;
      if (lifecycle.has(name.text) && apps.has(expression.getText(ast))) return true;
    }
    if (ts.isNewExpression(node) && windowTypes.has(node.expression.getText(ast).split(".").at(-1))) return true;
    return ts.forEachChild(node, mainBody) ?? false;
  }
  for (const statement of ast.statements) {
    if (importsGate && ts.isExpressionStatement(statement) && ts.isCallExpression(statement.expression) &&
        statement.expression.expression.getText(ast) === "requireElectronEntry") return false;
    if (mainBody(statement)) return true;
  }
  return false;
}

function files(local = false) {
  const cwd = root;
  exportedRunners = new Map();
  const tracked = new Set(execFileSync("git", ["ls-files", "--cached", "-z"], { cwd, encoding: "utf8" }).split("\0"));
  const listed = local ? [] : [...tracked];
  // Generated and dependency trees are not repository entry points. Never walk the app's data.
  const skip = new Set([".git", ".cadrega", "node_modules", "dist", "target", "out", "coverage"]);
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory() && !skip.has(entry.name)) walk(path);
      else if (entry.isFile() && (
        receiptSources.test(entry.name) || /(?:\.[cm]?[jt]sx?$|\.(?:sh|zsh|bash|command)$|^package\.json$)/.test(entry.name)
      )) {
        const name = relative(cwd, path);
        if (!tracked.has(name)) listed.push(name);
      }
    }
  };
  if (local) walk(cwd);
  return [...new Set(listed)].sort().flatMap((name) => {
    const javascript = /\.[cm]?[jt]sx?$/.test(name);
    const shell = /\.(?:sh|zsh|bash|command)$/.test(name);
    const packageFile = /(?:^|\/)package\.json$/.test(name);
    if (!javascript && !shell && !packageFile && !receiptSources.test(name) && !(tracked.has(name) && name.endsWith(".json"))) return [];
    const path = join(cwd, name);
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile() || realpathSync(path) !== path) return [];
    const source = readFileSync(path, "utf8");
    const refused = receiptPolicyFinding(name, source);
    const findings = refused ? [{ at: `${refused}` }] : [];
    if (javascript && !name.includes(".test.") && electronEntrypointFinding(source, name)) {
      findings.push({ at: `${name}: Electron entry is missing its admission call` });
    }
    if (name !== "scripts/check-target.mjs" && name !== "scripts/check-shell-guard.mjs" &&
      !ownerPatch.has(name) && !name.includes(".test.") &&
      /Library\/Application Support\/Cadrega[^/\n]*\/versioni\/[^\n]*cadrega-shell/.test(source)) {
      findings.push({ at: `${name}: installed shell paths are reserved to the owner` });
    }
    if (!javascript && !shell && !packageFile) return [[name, findings]];
    if (javascript) {
      if (!/child_process|check-shell\.mjs|(?:from\s*["']\.\.?\/)|\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)\b/.test(source)) return [[name, findings]];
      return [[name, [...findings, ...processCalls(source, name, undefined, local ? undefined : tracked)]]];
    }
    if (packageFile) {
      let json;
      try { json = JSON.parse(source); }
      catch (error) {
        if (!local) throw error;
        return [[name, [...findings, { at: `${name}: invalid package.json` }]]];
      }
      return [[name, [...findings, ...Object.entries(json?.scripts ?? {}).map(([key, command]) => ({
        signature: `${key}: ${command}`, at: `${name}: ${key}: ${command}`,
      }))]]];
    }
    // Shell expansions and substitutions are executable too. Approve the entire script,
    // including its dynamic operands, rather than guessing which words are commands.
    const revision = fingerprint(source);
    return [[name, [...findings, { signature: revision, at: `${name}: shell script has no matching approval` }]]];
  });
}

export function repositoryShellStarts() {
  const approvals = JSON.parse(readFileSync(approvalsFile, "utf8"));
  const unresolved = [];
  for (const [name, calls] of files()) {
    const allowed = [...(Object.hasOwn(approvals, name) ? approvals[name] : [])];
    for (const { signature, at } of calls) {
      const index = allowed.indexOf(signature);
      if (index === -1) unresolved.push(at);
      else allowed.splice(index, 1);
    }
    if (allowed.length) unresolved.push(`${name}: ${allowed.length} unused process start approvals`);
    delete approvals[name];
  }
  for (const name of Object.keys(approvals)) unresolved.push(`${name}: unused process start approvals`);
  return unresolved;
}

// Local file contents never participate in the tracked approval comparison.
export function localShellStarts() {
  return files(true).flatMap(([name, calls]) => calls.map(({ at, signature }) => {
    if (!signature) return at;
    const line = at.slice(name.length + 1).match(/^\d+:/)?.[0];
    return `${name}:${line ?? ""} local process start`;
  }));
}

// Inventory only. Approving a change means editing the checked-in allowlist.
export function processStartInventory() {
  const inventory = files().map(([name, calls]) => [name, calls.filter(({ signature }) => signature)]);
  return Object.fromEntries(inventory.filter(([, calls]) => calls.length)
    .map(([name, calls]) => [name, calls.map(({ signature }) => signature)]));
}

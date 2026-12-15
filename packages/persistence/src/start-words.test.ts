// Decision 2, mechanically: in the modules of the start, replay and recovery path, no `console`
// call and no thrown message outside the closed list of start-words.ts.
import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";
import { REASONS, words } from "./start-words";

const START_PATH = [
  "packages/persistence/src/database.ts",
  "packages/persistence/src/executions.ts",
  "packages/persistence/src/parts.ts",
  "packages/persistence/src/decode.ts",
  "packages/persistence/src/stored-row.ts",
  "packages/persistence/src/stored-event.ts",
  "packages/persistence/src/explain-failure.ts",
  "packages/persistence/src/errors.ts",
  "packages/persistence/src/sql-field.ts",
  "packages/persistence/src/worker.ts",
  "packages/persistence/src/client.ts",
  "packages/persistence/src/row-source.ts",
  "packages/persistence/src/inventory.ts",
  "packages/persistence/src/projection-violation.ts",
  "packages/persistence/src/lint/shapes.ts",
  "packages/persistence/src/lint/events.ts",
  "packages/core/src/startup-read.ts",
  "packages/core/src/bot-workspace.ts",
];
// The function's family: a reason of the closed list, a physical address, nothing else.
const WORDS = new Set(["words", "openingNotice", "startError", "startLog", "unclonable"]);
const ERRORS = new Set(["Error", "TypeError", "RangeError", "SyntaxError", "InternalStorageError"]);
// Row diagnoses (reason and physical address in one constructor): a problem from code only.
const CODE_NAMES = new Set(["column", "field", "path", "table"]);

function offences(file: string) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.ES2022, true);
  const found: string[] = [];
  const where = (node: ts.Node) => `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
  const viaWords = (node: ts.Expression | undefined): boolean =>
    !!node && (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && WORDS.has(node.expression.text)
      || ts.isConditionalExpression(node) && viaWords(node.whenTrue) && viaWords(node.whenFalse));
  const codeText = (node: ts.Expression | undefined): boolean => {
    if (!node) return true;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || viaWords(node)) return true;
    if (ts.isTemplateExpression(node)) return node.templateSpans.every(span => ts.isIdentifier(span.expression) && CODE_NAMES.has(span.expression.text) || ts.isCallExpression(span.expression) && /safePath|join/.test(span.expression.getText()));
    if (ts.isIdentifier(node)) return ["problem", "undescribed", "expectation", "reason"].includes(node.text);
    if (ts.isConditionalExpression(node)) return codeText(node.whenTrue) && codeText(node.whenFalse);
    if (ts.isPropertyAccessExpression(node)) return /^(error\.problem|expectation)$/.test(node.getText());
    return false;
  };
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.expression.getText() === "console")
      found.push(`${where(node)} console.${node.expression.name.text}`);
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
      const name = node.expression.text, args = node.arguments ?? ts.factory.createNodeArray();
      // A builder handed to closedError gets the words closedError made (and closedError sets them
      // as the message whatever the builder does): `closedError((message) => new X(message), …)`.
      const built = (arg: ts.Expression | undefined) => {
        if (!arg || !ts.isIdentifier(arg)) return false;
        let at: ts.Node | undefined = node.parent;
        while (at && !ts.isArrowFunction(at)) at = at.parent;
        return !!at && ts.isArrowFunction(at) && at.parameters[0] !== undefined && ts.isIdentifier(at.parameters[0].name) && at.parameters[0].name.text === arg.text
          && ts.isCallExpression(at.parent) && ts.isIdentifier(at.parent.expression) && at.parent.expression.text === "closedError" && at.parent.arguments[0] === at;
      };
      if (ERRORS.has(name) && args.length && !viaWords(args[0]) && !built(args[0]) && !(name === "RangeError" && ts.isIdentifier(args[0]!) && args[0]!.text === "undescribed"))
        found.push(`${where(node)} new ${name}(${args[0]!.getText().slice(0, 60)})`);
      if (name === "ProjectionViolation" && !(args[0] && ts.isStringLiteral(args[0])))
        found.push(`${where(node)} new ProjectionViolation with a computed message`);
      if (name === "InvalidStorageRow" && !codeText(args[2]))
        found.push(`${where(node)} new InvalidStorageRow with problem ${args[2]?.getText().slice(0, 60)}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

it("routes every log line and thrown message of the start path through the closed list", () => {
  expect(START_PATH.flatMap(offences)).toEqual([]);
});

it("lets the Engine and Orchestra log only the closed list (their start's failures leave through startWithStorage)", () => {
  for (const file of ["packages/core/src/engine.ts", "packages/core/src/orchestra.ts", "packages/core/src/server.ts"])
    expect(offences(file).filter(entry => / console\./.test(entry) && !file.endsWith("server.ts")), file).toEqual([]);
});

it("names only a physical address and never repeats an unknown reason", () => {
  expect(words("Unknown turn", { table: "turns", key: "physical" })).toBe('Unknown turn (tabella turns, riga "physical")');
  expect(words("not in the list" as never)).toBe("Errore interno dell’archivio");
  expect(new Set(REASONS).size).toBe(REASONS.length);
  for (const reason of REASONS) expect(reason).not.toMatch(/\$\{/);
});

/**
 * P1 of the sixth reading: a caught error's own words never become what the start keeps or shows.
 * Where the AST can say it: in orchestra.ts no caught error's `message` (nor `String(error)`) is
 * read at all; in engine.ts, none in the Engine's start (`init`) nor in what Orchestra's start
 * calls back to open a started chat's turn (`task`). What these call further is covered by the
 * marker runs of archive-differential.test.ts and by core/src/start-reasons.test.ts.
 */
function rawMessages(file: string, within?: (node: ts.Node) => boolean) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.ES2022, true);
  const found: string[] = [];
  const caughtNames = (node: ts.Node, names: Set<string>) => {
    if (ts.isCatchClause(node) && node.variableDeclaration && ts.isIdentifier(node.variableDeclaration.name)) names.add(node.variableDeclaration.name.text);
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "catch") {
      const handler = node.arguments[0];
      if (handler && (ts.isArrowFunction(handler) || ts.isFunctionExpression(handler)) && handler.parameters[0] && ts.isIdentifier(handler.parameters[0].name)) names.add(handler.parameters[0].name.text);
    }
  };
  const visit = (node: ts.Node, inside: boolean, names: Set<string>) => {
    const here = inside || !within || within(node);
    const scope = new Set(names);
    caughtNames(node, scope);
    if (here) {
      if (ts.isPropertyAccessExpression(node) && node.name.text === "message" && ts.isIdentifier(node.expression) && scope.has(node.expression.text))
        found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${node.getText()}`);
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "String" && node.arguments[0] && ts.isIdentifier(node.arguments[0]) && scope.has(node.arguments[0].text))
        found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${node.getText()}`);
    }
    ts.forEachChild(node, child => visit(child, here, scope));
  };
  visit(source, false, new Set());
  return found;
}

it("keeps no caught error's own words where the Engine's and Orchestra's start store or show a reason", () => {
  expect(rawMessages("packages/core/src/orchestra.ts")).toEqual([]);
  const start = (node: ts.Node) =>
    (ts.isMethodDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "init" && ts.isClassDeclaration(node.parent) && node.parent.name?.text === "Engine")
    || (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === "task");
  expect(rawMessages("packages/core/src/engine.ts", start)).toEqual([]);
  // The guard sees what it is meant to see.
  expect(rawMessages("packages/core/src/engine.ts").length).toBeGreaterThan(0);
});

/**
 * P3 of the seventh reading: the start's statements are compared through the trace seam, which
 * sees prepare/exec and a statement's calls, a tag store's statements and every other member of
 * node:sqlite that runs SQL or changes a connection. The product uses none of those others: this
 * rule keeps it so in packages/persistence, where every statement of the start runs.
 */
const FORBIDDEN = new Set(["createTagStore", "aggregate", "createSession", "applyChangeset", "enableLoadExtension", "enableDefensive", "loadExtension", "serialize", "deserialize", "setAuthorizer"]);
it("keeps packages/persistence on the node:sqlite members the statement trace compares", async () => {
  const { readdirSync } = await import("node:fs");
  const found: string[] = [];
  for (const name of readdirSync("packages/persistence/src", { recursive: true }) as string[]) {
    if (!name.endsWith(".ts") || name.endsWith(".test.ts")) continue;
    const file = "packages/persistence/src/" + name;
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.ES2022, true);
    const visit = (node: ts.Node) => {
      if (ts.isPropertyAccessExpression(node) && FORBIDDEN.has(node.name.text)) found.push(`${file}: .${node.name.text}`);
      if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression) && FORBIDDEN.has(node.argumentExpression.text)) found.push(`${file}: ["${node.argumentExpression.text}"]`);
      // The archive's connections are opened with their path alone: the options (a busy timeout,
      // string literals, read-only) are node:sqlite's defaults, as in the installed build.
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "DatabaseSync" && (node.arguments?.length ?? 0) !== 1) found.push(`${file}: new DatabaseSync with ${node.arguments?.length ?? 0} arguments`);
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === "node:sqlite" && node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings))
        for (const element of node.importClause.namedBindings.elements) if (["backup", "Session"].includes((element.propertyName ?? element.name).text)) found.push(`${file}: import ${element.name.text}`);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  expect(found).toEqual([]);
});

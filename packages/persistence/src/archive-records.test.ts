import { readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";
import { archiveRecords } from "./archive-records";

const root = dirname(fileURLToPath(import.meta.url));
const repo = join(root, "../../..");
function* productionFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (
      entry.isDirectory() &&
      ![
        "node_modules",
        "dist",
        "target",
        "fixtures",
        "test",
        "tests",
        "__tests__",
        ".git",
      ].includes(entry.name)
    )
      yield* productionFiles(path);
    else if (
      entry.isFile() &&
      /\.(?:[cm]?[jt]sx?)$/.test(entry.name) &&
      !/\.(test|spec)\.[cm]?[jt]sx?$/.test(entry.name)
    )
      yield path;
  }
}

it("resolves production imports, including renamed readers, and inventories SQL publishers in every package", () => {
  const paths = [
    ...productionFiles(join(repo, "packages")),
    ...productionFiles(join(repo, "apps")),
  ];
  const commonJsProbe = join(root, "__archive_import_guard.ts");
  paths.push(commonJsProbe);
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noLib: true,
    allowJs: true,
    types: [],
    jsx: ts.JsxEmit.Preserve,
    baseUrl: repo,
    paths: {
      "@cadrega/contracts": ["packages/contracts/src/index.ts"],
      "@cadrega/client": ["packages/client/src/index.ts"],
      "@cadrega/core/*": ["packages/core/src/*"],
    },
  };
  const host = ts.createCompilerHost(options, true);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (...args) =>
    args[0] === commonJsProbe
      ? ts.createSourceFile(
          commonJsProbe,
          'import {createRequire as make} from "node:module"; const load=make(import.meta.url); const spec="./lint/shapes"; load(spec);',
          ts.ScriptTarget.ESNext,
          true,
        )
      : args[0].includes("/node_modules/")
        ? undefined
        : read(...args);
  const program = ts.createProgram(paths, options, host),
    checker = program.getTypeChecker();
  const covered = new Set(
    Object.entries(archiveRecords).flatMap(([table, s]) =>
      [...s.reads, ...s.writes].map((col) => table + "." + col),
    ),
  );
  const seen = new Set<string>(),
    writers = new Set<string>(),
    violations: string[] = [];
  const product = (file: string) =>
    paths.includes(file) && !file.startsWith(join(root, "lint/"));
  const visited = new Set<string>();
  function guardImports(file: ts.SourceFile) {
    if (
      visited.has(file.fileName) ||
      file.fileName === join(root, "explain-failure.ts")
    )
      return;
    visited.add(file.fileName);
    function edge(node: ts.Node) {
      // Resolve the module argument itself. A loader obtained from createRequire
      // can have any local name, and its specifier may be a const with a literal type.
      const argument =
        ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
          ? node.moduleSpecifier
          : ts.isCallExpression(node)
            ? node.arguments[0]
            : undefined;
      const type =
        argument && ts.isIdentifier(argument)
          ? checker.getTypeAtLocation(argument)
          : undefined;
      const spec =
        argument && ts.isStringLiteralLike(argument)
          ? argument.text
          : type?.isStringLiteral()
            ? type.value
            : undefined;
      if (
        spec &&
        (spec.startsWith(".") ||
          spec.startsWith("/") ||
          spec.startsWith("@cadrega/"))
      ) {
        const path = ts.resolveModuleName(spec, file.fileName, options, host)
          .resolvedModule?.resolvedFileName;
        if (path?.startsWith(join(root, "lint/")))
          violations.push(
            relative(repo, file.fileName) + " imports " + relative(repo, path),
          );
        else if (
          path?.startsWith(repo + "/") &&
          !path.includes("/node_modules/")
        ) {
          const target = program.getSourceFile(path);
          if (target) guardImports(target);
        }
      }
      ts.forEachChild(node, edge);
    }
    edge(file);
  }
  for (const source of program
    .getSourceFiles()
    .filter((f) => product(f.fileName))) {
    guardImports(source);
    const file = relative(repo, source.fileName);
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node)) {
        let symbol = checker.getSymbolAtLocation(
          ts.isPropertyAccessExpression(node.expression)
            ? node.expression.name
            : node.expression,
        );
        if (symbol && symbol.flags & ts.SymbolFlags.Alias)
          symbol = checker.getAliasedSymbol(symbol);
        const declaration = symbol?.declarations?.[0];
        const name = symbol?.getName(),
          origin = declaration?.getSourceFile().fileName,
          args = node.arguments;
        if (
          origin?.startsWith(join(root, "lint/")) &&
          source.fileName !== join(root, "explain-failure.ts")
        )
          violations.push(file + " calls " + relative(repo, origin));
        if (origin === join(root, "sql-field.ts") && name === "sqlField") {
          const table = args[0]!;
          const type = checker.getTypeAtLocation(table);
          for (const member of type.isUnion() ? type.types : [type]) {
            if (member.isStringLiteral())
              seen.add(
                member.value +
                  "." +
                  (member.value === "items" || member.value === "item_versions"
                    ? "detail"
                    : "data"),
              );
            else violations.push(file + " " + node.getText(source));
          }
        }
        const decoder =
          origin === join(root, "decode.ts") && name === "decodeRow";
        const recovery =
          origin === join(root, "database.ts") && name === "decode";
        if (
          (decoder || recovery) &&
          !(
            decoder &&
            source.fileName === join(root, "database.ts") &&
            ts.isSpreadElement(args[0]!)
          )
        ) {
          const table = args[0],
            column = args[3];
          if (!table || !ts.isStringLiteral(table))
            violations.push(file + " " + node.getText(source));
          else if (!column || ts.isStringLiteral(column))
            seen.add(table.text + "." + (column?.text ?? "data"));
          else {
            const type = checker.getTypeAtLocation(column);
            const members = type.isUnion() ? type.types : [type];
            for (const m of members) {
              if (m.isStringLiteral()) seen.add(table.text + "." + m.value);
              else violations.push(file + " " + node.getText(source));
            }
          }
        }
        if (
          origin === join(root, "stored-event.ts") &&
          name === "committedEvent"
        ) {
          const table = args[2];
          if (table && !ts.isStringLiteral(table))
            violations.push(file + " " + node.getText(source));
          else
            seen.add(
              (table ? (table as ts.StringLiteral).text : "events") + ".data",
            );
        }
      }
      if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
        for (const m of node
          .getText(source)
          .matchAll(
            /\b(?:INSERT(?: OR \w+)? INTO|UPDATE|REPLACE INTO)\s+(conversations|turns|pending_questions|outbox|fork_operations)\b/gi,
          )) {
          let method: ts.Node | undefined = node;
          while (method && !ts.isMethodDeclaration(method))
            method = method.parent;
          writers.add(
            [
              file,
              method?.name?.getText(source) ?? "<module>",
              m[1]!.toLowerCase(),
            ].join("."),
          );
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  expect(violations).toEqual([
    relative(repo, commonJsProbe) +
      " imports packages/persistence/src/lint/shapes.ts",
  ]);
  expect([...seen].sort()).toEqual([...covered].sort());
  expect([...writers].sort()).toEqual([
    "packages/core/src/usage/ledger.ts.<module>.turns",
    ...[
      "project.conversations",
      "project.fork_operations",
      "project.outbox",
      "project.pending_questions",
      "saveTurn.turns",
    ].map((x) => "packages/persistence/src/database.ts." + x),
  ]);
}, 30_000);

it("requires product publications even when setup seeded the same record", async () => {
  const { publications, writerCoverage } = await import(
    "../../../scripts/archive-writer-inventory"
  );
  const labels = Object.entries(publications).flatMap(([source, kinds]) =>
    kinds.map((kind) => source + "--" + kind),
  );
  const missing = "Database.recover--turn-unknown";
  expect(() =>
    writerCoverage([
      ...labels.filter((label) => label !== missing),
      "fixture--turn-unknown",
    ]),
  ).toThrow(missing);
  expect(() => writerCoverage([...labels, "Engine.flush--new-shape"])).toThrow(
    "new-shape",
  );
  expect(() => writerCoverage([...labels, "new-writer--bot"])).toThrow(
    "new-writer",
  );
});

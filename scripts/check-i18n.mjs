import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { ACTIVE_LOCALES } from "../packages/i18n/src/locales.ts";

const directory = "packages/i18n/locales";
const namespaces = new Set(["common.json", "shell.json", "settings.json", "bots_voice.json", "chat.json", "workspace.json", "desktop.json"]);
const leaks = process.argv.includes("--leaks");
let errors = 0, calls = 0, residual = 0;
function error(where, why) {
  console.error(`${where}: ${why}`);
  errors++;
}
function read(file) {
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw Error("expected a flat object");
    for (const [key, value] of Object.entries(data)) {
      if (!key.trim() || typeof value !== "string" || !value.trim()) error(file, `invalid translation for "${key}"`);
    }
    return data;
  } catch (e) {
    error(file, e.message);
    return {};
  }
}
function placeholders(text) {
  return (String(text).match(/\{\w+\}/g) ?? []).sort().join(" ");
}

for (const locale of ACTIVE_LOCALES) {
  for (const name of readdirSync(join(directory, locale))) {
    if (name.endsWith(".json") && !namespaces.has(name)) error(name, "namespace missing from the static bundle");
  }
}
const keys = new Map();
for (const name of namespaces) {
  const reference = read(join(directory, "it", name));
  for (const key of Object.keys(reference)) {
    if (keys.has(key)) error(name, `${key} also defined in ${keys.get(key)}`);
    keys.set(key, name);
  }
  for (const locale of ACTIVE_LOCALES) {
    if (locale === "it") continue;
    const file = join(directory, locale, name);
    const entries = read(file);
    for (const key of new Set([...Object.keys(reference), ...Object.keys(entries)])) {
      if (!Object.hasOwn(entries, key)) error(file, `missing ${key}`);
      else if (!Object.hasOwn(reference, key)) error(file, `extra ${key}`);
      else if (placeholders(entries[key]) !== placeholders(reference[key])) error(file, `placeholders differ for ${key}`);
    }
  }
}

function check(path, line, method, key) {
  calls++;
  if (method === "tPlural" || method === "t_plural") key += ".other";
  const ns = keys.get(key);
  if (!ns) error(`${path}:${line}`, `missing ${key}`);
  else if (path.endsWith(".rs") && ns !== "common.json" && ns !== "shell.json") {
    error(`${path}:${line}`, `${key} is outside the Rust catalog`);
  }
}

const methods = /^(?:t|tf|tPlural|t_plural)$/;
function checkJS(path, source) {
  const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest);
  function visit(node) {
    if (ts.isCallExpression(node) && node.arguments.length) {
      const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node.expression;
      const key = node.arguments[0];
      if (ts.isIdentifier(callee) && methods.test(callee.text) && ts.isStringLiteralLike(key)) {
        check(path, tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1, callee.text, key.text);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
}

// Skip comments, strings and balanced #[cfg(test)] / #[test] bodies while
// walking the tokens. A test module can precede more production code.
function checkRust(path, source) {
  const token = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|#\s*\[\s*(?:cfg\s*\(\s*test\s*\)|(?:\w+::)*test)\s*\]|r(#+)"[\s\S]*?"\1|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])'|\w+|[^\s]/g;
  let skip = false, depth = 0, previous, before;
  for (const match of source.matchAll(token)) {
    const word = match[0];
    if (word.startsWith("//") || word.startsWith("/*")) continue;
    if (word.startsWith("#") && word.includes("[")) skip = true;
    if (skip) {
      if (word === "{") depth++;
      if ((word === "}" && --depth === 0) || (word === ";" && !depth)) skip = false;
      continue;
    }
    if (previous === "(" && methods.test(before) && (word.startsWith('"') || match[1])) {
      const key = word.slice(word.indexOf('"') + 1, word.lastIndexOf('"'));
      check(path, source.slice(0, match.index).split("\n").length, before, key);
    }
    before = previous;
    previous = word;
  }
}

function walk(folder) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) {
      if (path !== "apps/ios" && !/^(?:node_modules|target|dist|tests?|__tests__|fixtures)$/.test(entry.name)) walk(path);
      continue;
    }
    if (!entry.isFile() || !/\.(?:[cm]?[jt]sx?|rs)$/.test(path) || /(?:\.(?:test|spec)\.|(?:^|_)tests?\.rs$)/.test(entry.name)) continue;
    const source = readFileSync(path, "utf8");
    if (/\b(?:t|tf|tPlural|t_plural)\s*\(/.test(source)) {
      if (path.endsWith(".rs")) checkRust(path, source);
      else checkJS(path, source);
    }
    if (leaks) {
      source.split("\n").forEach((line, i) => {
        if (/^\s*(?:\/\/|\*)/.test(line)) return;
        if (/["'`>][^"'`<]*(?:[àèéìòù]|\b(?:annulla|impostazioni|apri|chiudi|salva|modifica|elimina|nuova|della|nella|riprova|scegli)\b)/i.test(line)) {
          console.log(`${path}:${i + 1} ${line.trim().slice(0, 140)}`);
          residual++;
        }
      });
    }
  }
}
for (const root of ["apps", "packages", "crates"]) walk(root);
if (leaks) console.log(`${residual} possible Italian strings (advisory only)`);
console.log(`i18n: ${ACTIVE_LOCALES.length} locales, ${namespaces.size} namespaces, ${keys.size} keys, ${calls} static calls, ${errors} errors`);
if (errors) process.exitCode = 1;

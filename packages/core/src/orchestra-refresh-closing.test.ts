import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

/**
 * `Orchestra.refresh` ends its caller with `OrchestraClosing` when the core is closing as the
 * settings read returns (orchestra.ts). Structurally, every caller lets that error end the command
 * before it has written anything: `refresh` is the method's first await, nothing that writes is
 * called before it, and no `try` around it absorbs the error. The only ones that keep the last
 * limits instead (`.catch(unlessClosing)`) are named here, each for a reason: `forkedOnce`, which
 * the close waits for; and the engine's three, which come after a write (the settings saved, a turn
 * opened).
 */
const CALLERS = ["budget", "forkExtra", "forkedOnce", "init", "more", "moreBudget", "tool"];
const KEEPS_LAST = new Set(["forkedOnce"]);
/** What writes, called on `this` (or its host): none may come before the read. */
const WRITES = /^this\.(host\.(update|saveFork|flush|answer|steer|copy|fork|configure|saveScore)|link|saveScore|update|admit|settle|present|presentTree|budgets|read|readNotes|moreBudget|stop|halt)$/;

function findings(text: string): { callers: string[]; wrong: string[] } {
  const file = ts.createSourceFile("orchestra.ts", text, ts.ScriptTarget.Latest, true);
  const callers: string[] = [];
  const wrong: string[] = [];
  const isRefresh = (n: ts.Node): n is ts.CallExpression =>
    ts.isCallExpression(n) && n.expression.getText(file) === "this.refresh" && n.arguments.length === 0;
  const visit = (n: ts.Node) => {
    if (ts.isMethodDeclaration(n) && n.body) {
      const name = n.name.getText(file);
      const calls: ts.CallExpression[] = [];
      const find = (m: ts.Node) => {
        if (isRefresh(m)) calls.push(m);
        if (!ts.isFunctionLike(m) || m === n) m.forEachChild(find);
      };
      n.body.forEachChild(find);
      if (calls.length && name !== "refresh") {
        callers.push(name);
        for (const call of calls) {
          const kept = ts.isPropertyAccessExpression(call.parent) && call.parent.name.text === "catch";
          if (kept) {
            if (!KEEPS_LAST.has(name)) wrong.push(`${name}: keeps the last limits without a reason named here`);
            continue;
          }
          if (!ts.isAwaitExpression(call.parent)) wrong.push(`${name}: refresh not awaited`);
          for (let up: ts.Node = call; up !== n; up = up.parent)
            if (ts.isTryStatement(up.parent) && up.parent.tryBlock === up) wrong.push(`${name}: refresh inside a try that may absorb its error`);
          // Nothing awaited or written before it.
          const before = (m: ts.Node) => {
            if (m.getStart() >= call.getStart()) return;
            if (ts.isAwaitExpression(m) && !isRefresh(m.expression)) wrong.push(`${name}: an await before refresh (${m.expression.getText(file).slice(0, 40)})`);
            if (ts.isCallExpression(m) && WRITES.test(m.expression.getText(file))) wrong.push(`${name}: a write before refresh (${m.expression.getText(file)})`);
            if (!ts.isFunctionLike(m)) m.forEachChild(before);
          };
          n.body.forEachChild(before);
        }
      }
    }
    n.forEachChild(visit);
  };
  visit(file);
  return { callers: callers.sort(), wrong };
}

const orchestra = readFileSync(join(__dirname, "orchestra.ts"), "utf8");
const engine = readFileSync(join(__dirname, "engine.ts"), "utf8");

it("every caller of refresh ends on the closing error, before its first write", () => {
  expect(findings(orchestra)).toEqual({ callers: CALLERS, wrong: [] });
});

it("the engine's callers come after a write (settings saved, a turn opened): each keeps the last limits, and says why", () => {
  const calls = [...engine.matchAll(/this\.orchestra\.refresh\(\)(\.catch\(unlessClosing\))?/g)];
  expect(calls).toHaveLength(3);
  expect(calls.every((m) => m[1])).toBe(true);
  for (const m of calls) expect(engine.slice(engine.lastIndexOf("\n", engine.lastIndexOf("\n", m.index!) - 1), m.index)).toMatch(/\/\/ (Saved already|The turn is open already)/);
});

it("a caller that writes or waits before the read, or absorbs its error, is caught", () => {
  const swap = (from: string, to: string) => {
    expect(orchestra.includes(from)).toBe(true);
    return orchestra.replace(from, to);
  };
  // `more` as it was: the dollars granted (and saved) before the settings are read.
  const moreAsBefore = swap(
    "    // The settings first, before anything is written: a closing core ends here.\n    await this.refresh();\n",
    "",
  ).replace("    const root = this.require(rootId);\n    const { orchestraFull: _full, ...rest } = root;", "    const root = this.require(rootId);\n    await this.refresh();\n    const { orchestraFull: _full, ...rest } = root;");
  expect(findings(moreAsBefore).wrong).toContain("more: a write before refresh (this.moreBudget)");
  // `budget` writing first.
  const at = orchestra.indexOf("  async budget(conversationId: string");
  const refreshAt = orchestra.indexOf("    await this.refresh();\n", at);
  const budgetWrites = orchestra.slice(0, refreshAt) + "    this.host.update(this.require(rootId));\n" + orchestra.slice(refreshAt);
  expect(findings(budgetWrites).wrong).toEqual(["budget: a write before refresh (this.host.update)"]);
  // `tool` absorbing the error.
  const toolAt = orchestra.indexOf("  async tool<N extends OrchestraToolName>(");
  const toolRefresh = orchestra.indexOf("    await this.refresh();\n", toolAt);
  const toolAbsorbs =
    orchestra.slice(0, toolRefresh) + "    try {\n      await this.refresh();\n    } catch {}\n" + orchestra.slice(toolRefresh + "    await this.refresh();\n".length);
  expect(findings(toolAbsorbs).wrong).toEqual(["tool: refresh inside a try that may absorb its error"]);
});

/** In `refresh`, the read sits in a try whose `finally` is the closing check: an answer or a failure. */
function bothWaysOut(text: string) {
  const file = ts.createSourceFile("orchestra.ts", text, ts.ScriptTarget.Latest, true);
  let ok = false;
  const visit = (n: ts.Node) => {
    if (ts.isMethodDeclaration(n) && n.name.getText(file) === "refresh" && n.body) {
      const find = (m: ts.Node) => {
        if (ts.isTryStatement(m) && m.finallyBlock && /this\.host\.settings\(\)/.test(m.tryBlock.getText(file)))
          ok = m.finallyBlock.statements.some((s) => /^this\.endIfClosing\(\);$/.test(s.getText(file)));
        m.forEachChild(find);
      };
      n.body.forEachChild(find);
    }
    n.forEachChild(visit);
  };
  visit(file);
  return ok;
}

it("refresh checks closing on both ways out of its read, an answer or a failure (review Y1)", () => {
  expect(bothWaysOut(orchestra)).toBe(true);
  // The check after the read only: a failed read would skip it.
  const after = orchestra.replace(
    "      try {\n        read = await this.host.settings();\n      } finally {\n        // Both ways out of the read, an answer or a failure: a closing core ends here.\n        this.endIfClosing();\n      }",
    "      read = await this.host.settings();\n      this.endIfClosing();",
  );
  expect(after).not.toBe(orchestra);
  expect(bothWaysOut(after)).toBe(false);
});


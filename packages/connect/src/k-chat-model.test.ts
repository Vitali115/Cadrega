import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { inOtherWindow, otherComputer } from "../../../apps/renderer/src/inWindow";
import { modelStore } from "../../../apps/renderer/src/models";
import { helperCommand } from "./helper-table";
import { between, code, studio, text } from "./k-chat-rig";

/**
 * The model of a chat of another Computer: its catalog is the one that Computer serves (a read,
 * `refresh: false`); asked anew it would make that Computer's providers work, and the helper's door
 * refuses it (helper-table.ts). Settings are the Mac the person sits at (the conductor, 22
 * November): the picker offers no way to them there (M1 of GPT-6.2 Sol's verification of
 * ba312eb0), so no refresh either; a provider not signed in on that Computer is listed, disabled,
 * with its reason. Declared limits: that Computer's model list is refreshed on it, and its
 * settings are changed on it.
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.unstubAllGlobals();
});

/**
 * Whether the model picker draws «Gestisci provider» and «Modello predefinito» in this page: the
 * guard around each row (its nearest enclosing `cond && …`), read from ModelPicker.tsx and
 * evaluated. Settings belong to the Mac the person sits at (the conductor, 22 November): in
 * another Computer's page they would be that Computer's, and the shell opens none for its page
 * (apps/shell/src/computer_helpers.rs: `settings.open` is not served to another Computer's page).
 */
function settingsRows() {
  const path = "apps/renderer/src/ModelPicker.tsx";
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const shown = (action: string) => {
    let row: ts.Node | undefined;
    const walk = (node: ts.Node): void => {
      if (ts.isJsxOpeningElement(node) && node.attributes.properties.some((a) => a.getText(source) === `data-action="${action}"`)) row = node;
      if (!row) ts.forEachChild(node, walk);
    };
    walk(source);
    if (!row) throw new Error(`the picker has no row ${action}`);
    for (let at: ts.Node | undefined = row; at; at = at.parent)
      if (ts.isBinaryExpression(at) && at.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
        return !!Function("inOtherWindow", "return (" + at.left.getText(source) + ")")(inOtherWindow);
    return true;
  };
  return { providers: shown("providers"), defaults: shown("defaults") };
}

/**
 * The picker's provider rows (ModelPicker.tsx, its own code), Claude signed out: what each shows,
 * whether it can be pressed, and what a press asks.
 */
function providerRows() {
  const asked: string[] = [];
  const fragment = between("ModelPicker.tsx", "cat.providers.map((q) => {", "\n                })}");
  const rows = code({
    React, inOtherWindow, otherComputer,
    cat: { providers: ["codex", "claude"], signedOut: new Set(["claude"]), tints: new Map() },
    p: "codex", adapterOf: (q: string) => q, tab: () => 0, label: (q: string) => q, limitsOf: new Map(),
    provBtn: { current: null }, ProviderMark: () => null, UsageLeft: () => null, Icon: () => null,
    onCatalog: (section: string) => asked.push(`settings:${section}`), setProvider: (q: string) => asked.push(`provider:${q}`),
  }, "const rows = " + fragment + "\n                })", "rows") as any[];
  const row = (q: string) => {
    const node = rows.find((r) => r.key === q);
    return { note: text(node.props.children), disabled: !!node.props.disabled, why: node.props["aria-description"], press: () => node.props.onClick() };
  };
  return { codex: row("codex"), claude: row("claude"), asked };
}

it("Studio's page reads Studio's catalog as Studio holds it, and offers no way to Settings", async () => {
  const w = await studio(cleanup);
  const client = w.page();
  const store = modelStore(client);
  await store.load();
  expect(store.catalog.get().models.map((m) => m.model)).toEqual(["studio-codex", "studio-claude"]);
  expect(w.catalogCalls).toEqual([false]);
  expect(client.error.get()).toBeNull();
  // No «Gestisci provider», no «Modello predefinito»: nothing leads to a refresh its door refuses.
  expect(settingsRows()).toEqual({ providers: false, defaults: false });
  expect(w.commands.filter((c) => c.method === "models.list")).toEqual([{ method: "models.list", refresh: false }]);
  // The door is unchanged: asked anew from this window, refused.
  expect(helperCommand(Buffer.from(JSON.stringify({ method: "models.list", refresh: true }))).ok).toBe(false);
});

it("Studio's page lists a provider signed out there, disabled, with its reason", () => {
  vi.stubGlobal("window", { cadregaDesktop: { inWindow: true, computer: "Studio" } });
  const rows = providerRows();
  expect(rows.claude).toMatchObject({ note: "claudeSi collega su Studio", disabled: true, why: "Si collega su Studio" });
  // A provider signed in there is chosen as before.
  expect(rows.codex.disabled).toBe(false);
  rows.codex.press();
  expect(rows.asked).toEqual(["provider:codex"]);
});

it("this Mac's page keeps «Gestisci provider», «Modello predefinito» and the signed-out row's way to Settings", () => {
  vi.stubGlobal("window", { cadregaDesktop: {} });
  expect(settingsRows()).toEqual({ providers: true, defaults: true });
  // Each still opens its section of Settings (its own handler).
  const row = between("ModelPicker.tsx", 'data-action="defaults"', "</button>");
  expect(code({ onCatalog: (section: string) => section }, "const handler = " + row.match(/onClick=\{(.*)\}/)![1], "handler")()).toBe("models");
  const rows = providerRows();
  expect(rows.claude).toMatchObject({ note: "claudeAccedi", disabled: false, why: "Da collegare: apre le impostazioni" });
  rows.claude.press();
  expect(rows.asked).toEqual(["settings:providers"]);
});

/**
 * M2 of GPT-6.2 Sol's reading of gruppo3/azioni: the picker's list walked by the keyboard
 * (ModelPicker.tsx, its own code). Buttons as a browser has them: a disabled one takes no focus.
 */
function pickerKeys(rows: Array<{ name: string; disabled?: boolean; checked?: boolean }>) {
  const doc = { activeElement: null as unknown };
  const buttons = rows.map((r) => ({
    ...r,
    disabled: !!r.disabled,
    focus() { if (!this.disabled) doc.activeElement = this; },
    scrollIntoView() {},
  }));
  const walk = between("ModelPicker.tsx", 'const buttons = [...active.querySelectorAll("button")]', 'buttons[next]?.scrollIntoView({ block: "nearest" });') + 'buttons[next]?.scrollIntoView({ block: "nearest" });';
  const press = (key: string) => {
    code({ active: { querySelectorAll: () => buttons }, document: doc, ev: { key } }, walk, "0");
    return (doc.activeElement as { name: string } | null)?.name;
  };
  const opening = between("ModelPicker.tsx", "    (\n      el?.querySelector<HTMLElement>('[aria-checked=\"true\"]", ")?.focus({ preventScroll: true });") + ")?.focus({ preventScroll: true });";
  const open = () => {
    doc.activeElement = null;
    const el = {
      querySelector: (selector: string) => buttons.find((b) =>
        (selector.startsWith('[aria-checked="true"]') ? b.checked : true) && (selector.endsWith(":not(:disabled)") ? !b.disabled : true)),
    };
    code({ el }, "(" + opening.trim().slice(1), "0");
    return (doc.activeElement as { name: string } | null)?.name;
  };
  const at = (name: string) => { doc.activeElement = buttons.find((b) => b.name === name); };
  return { press, open, at };
}

it("M2: in Studio's page the keyboard passes over a provider signed out there, both ways, by Home and End and on opening", () => {
  const k = pickerKeys([{ name: "codex" }, { name: "claude", disabled: true, checked: true }, { name: "grok" }]);
  k.at("codex");
  expect([k.press("ArrowDown"), k.press("ArrowDown"), k.press("ArrowDown")]).toEqual(["grok", "codex", "grok"]);
  k.at("grok");
  expect([k.press("ArrowUp"), k.press("ArrowUp")]).toEqual(["codex", "grok"]);
  expect([k.press("Home"), k.press("End")]).toEqual(["codex", "grok"]);
  // Opened from the keyboard with the signed-out provider checked: the first row that can take it.
  expect(k.open()).toBe("codex");
});

it("M2: on this Mac's page, nothing disabled, the walk and the opening are as before", () => {
  const k = pickerKeys([{ name: "codex" }, { name: "claude", checked: true }, { name: "grok" }]);
  k.at("codex");
  expect([k.press("ArrowDown"), k.press("ArrowDown"), k.press("ArrowDown")]).toEqual(["claude", "grok", "codex"]);
  k.at("codex");
  expect([k.press("ArrowUp"), k.press("Home"), k.press("End")]).toEqual(["grok", "codex", "grok"]);
  expect(k.open()).toBe("claude");
});

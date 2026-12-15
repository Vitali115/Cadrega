/**
 * The chat's header in the web window: its title is a pill that opens the chat's menu under its
 * left edge, and the field the title is renamed in; the project's folder before it and the "⋯" at
 * its end are gone. Read from the sources as they are written, and drawn once with React.
 */
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Cell, type Client } from "@cadrega/client";
import type { Conversation } from "@cadrega/contracts";

// The menu's «Nuova chat laterale» brings the whole panel (and stylesheets a test cannot load).
vi.mock("../WorkspaceTools", () => ({ createSideChat: () => {} }));
// The menu reads the desktop's bridge off the window: none here, as in the web build.
vi.hoisted(() => {
  (globalThis as any).window = {};
});
import { renameRequest, titleRename } from "../ChatMenu";
import { ChatTitle } from "../RenameDialog";

const read = (name: string) => readFileSync(`apps/renderer/src/${name}`, "utf8");
/** A rule's body, by its selector exactly as written (the last one, for a selector list). */
const rule = (css: string, selector: string) => {
  const at = css.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf("}", at));
};

const conversation = { id: "chat-1", title: "Sessione notturna", cwd: "/work/app", state: "idle" } as Conversation;
const client = { conversations: new Cell<Conversation[]>([conversation]), pushes: new Set(), transport: {}, error: new Cell<string | null>(null) } as unknown as Client;
const draw = () => renderToStaticMarkup(createElement(ChatTitle, { client, conversation, onSelect: () => {} }));

afterEach(() => {
  titleRename.set(null);
  renameRequest.set(null);
});

describe("the chat's title in its header", () => {
  it("is a pill with the title and a chevron, which says it opens a menu", () => {
    const html = draw();
    expect(html).toMatch(/^<button type="button" class="pane-title-pill\s*" aria-label="Sessione notturna, azioni della chat" aria-haspopup="menu" aria-expanded="false">/);
    expect(html).toContain('<span class="pane-title-text">Sessione notturna</span>');
    expect(html).toMatch(/<svg data-icon="down" class="icon\s+pane-title-chevron"/);
    expect(html).not.toContain("<input");
  });

  it("is a field with the title while that chat's title is renamed in place, and the dialog is not asked", () => {
    titleRename.set(conversation.id);
    const html = draw();
    expect(html).toMatch(/^<input type="text" class="pane-title-rename" aria-label="Titolo della chat"/);
    expect(html).toContain('value="Sessione notturna"');
    expect(html).toContain('maxLength="200"');
    expect(html).not.toContain("pane-title-pill");
    expect(renameRequest.get()).toBeNull();
    // Another chat's title renamed: this one stays its pill.
    titleRename.set("another");
    expect(draw()).toContain("pane-title-pill");
  });

  it("has taken the folder's and the ⋯'s place in the header, and the full view's tab keeps its ⋯", () => {
    const app = read("App.tsx");
    expect(app).toContain("<ChatTitle");
    expect(app).not.toMatch(/pane-title-project|folderClosed|ChatMenuButton/);
    // ⌥⌘R: in the title where the header shows it, the dialog where it does not.
    expect(app).toMatch(/if \(thread \|\| chatTab \|\| covered\) act\.rename\(\);\s+else titleRename\.set\(conversation\.id\);/);
    expect(read("WorkspacePanel.tsx")).toContain("<ChatMenuButton");
    // The request that renames is never in ChatMenu.tsx, which a paired Computer's composer page
    // reaches (packages/connect/src/helper-table.test.ts).
    expect(read("ChatMenu.tsx")).not.toContain("conversation.rename");
    expect(read("RenameDialog.tsx")).toContain('method: "conversation.rename"');
  });

  it("is drawn as the reference: nothing at rest, a veil under the pointer, lit while open, in the dark and in the light", () => {
    const css = read("runtime.css");
    const pill = rule(css, ".pane-title-pill");
    for (const line of ["height: 30px;", "margin: 0 0 0 -10px;", "padding: 0 9px;", "border: 1px solid transparent;", "border-radius: 999px;", "background: transparent;", "app-region: no-drag;", "gap: 6px;"])
      expect(pill, line).toContain(line);
    const lit = rule(css, ".pane-title-pill.is-open");
    expect(lit).toContain("background: rgba(255, 255, 255, 0.08);");
    expect(lit).toContain("border-color: rgba(255, 255, 255, 0.05);");
    expect(lit).toContain("backdrop-filter: blur(12px);");
    expect(css).toMatch(/\n\.pane-title-pill\.is-open \{\n  background: rgba\(255, 255, 255, 0\.11\);\n\}/);
    // The light ones are named through the header: they outrank the generated mirror, which
    // comes later with `body.synara-light .pane-title-pill…` and would say the dark amounts.
    expect(css).toMatch(/body\.synara-light \.pane-header \.pane-title-pill\.is-open \{\n  border-color: rgba\(0, 0, 0, 0\.06\);\n  background: rgba\(0, 0, 0, 0\.055\);\n\}/);
    expect(css).toMatch(/body\.synara-light \.pane-header \.pane-title-pill\.is-open \{\n  background: rgba\(0, 0, 0, 0\.08\);\n\}/);
    const field = rule(css, ".pane-title-rename");
    for (const line of ["height: 30px;", "border: 1.5px solid var(--accent, #339cff);", "border-radius: 9px;", "background: rgba(24, 26, 30, 0.94);", "app-region: no-drag;", "max-width: min(640px, calc(100% + 10px));"])
      expect(field, line).toContain(line);
    expect(rule(css, "body.synara-light .pane-header .pane-title-rename")).toContain("background: rgba(255, 255, 255, 0.96);");
    // The "⋯"'s own margin went with it.
    expect(read("workspace-panel.css")).not.toContain(".chat-more");
  });
});

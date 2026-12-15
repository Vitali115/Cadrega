import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Which ways of bringing a chat in front count as the person's (docs/sidebar.md «L'uscita "davanti"»):
 * the window takes a reminder that has come only on a road that calls `choose` (laterFront.ts); one
 * that calls `select` brings the chat in front by itself and takes nothing. Read from App.tsx as it
 * is written, so that a road moved from one to the other fails here.
 */
const PATH = "apps/renderer/src/App.tsx";
const file = ts.createSourceFile(PATH, readFileSync(PATH, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

/** Where a use of `choose` or `select` sits: the JSX attribute of a tag, the property of a call's object, the name it is assigned to, or the function it is in. */
function roadOf(node: ts.Node): string {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if (ts.isJsxAttribute(n)) {
      const tag = n.parent.parent;
      const name = ts.isJsxOpeningElement(tag) || ts.isJsxSelfClosingElement(tag) ? tag.tagName.getText(file) : "?";
      return `<${name}> ${n.name.getText(file)}`;
    }
    if (ts.isPropertyAssignment(n) && ts.isObjectLiteralExpression(n.parent)) {
      let call: ts.Node | undefined = n.parent.parent;
      while (call && !ts.isCallExpression(call)) call = call.parent;
      return `${call && ts.isCallExpression(call) ? call.expression.getText(file) : "?"}({ ${n.name.getText(file)} })`;
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) return `${n.left.getText(file)} =`;
    // A road given to a call that keeps it: an effect, a ref (the chat opener's first value), a chat's actions (archive, fork).
    if (ts.isCallExpression(n) && ["useEffect", "useRef", "chatActions"].includes(n.expression.getText(file))) return n.expression.getText(file);
    if (ts.isVariableDeclaration(n) && (n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer)))) return `const ${n.name.getText(file)}`;
  }
  return "?";
}

/** Every road that brings a chat (not «New chat») in front, by the function it calls. */
function roads() {
  const found: Record<"choose" | "select", string[]> = { choose: [], select: [] };
  const visit = (n: ts.Node) => {
    // Not a name being declared, nor a method of something else (`client.select`), nor a property's name.
    const named = (m: ts.Identifier) => ts.isPropertyAccessExpression(m.parent) || ts.isVariableDeclaration(m.parent) || (ts.isPropertyAssignment(m.parent) && m.parent.name === m);
    if (ts.isIdentifier(n) && (n.text === "choose" || n.text === "select") && !named(n)) {
      const call = ts.isCallExpression(n.parent) && n.parent.expression === n ? n.parent : null;
      // `select("")`: a new chat, nothing to take.
      const empty = call && call.arguments.length === 1 && ts.isStringLiteral(call.arguments[0]!) && call.arguments[0]!.text === "";
      if (!empty) found[n.text].push(roadOf(n));
    }
    n.forEachChild(visit);
  };
  visit(file);
  return { choose: [...new Set(found.choose)].sort(), select: [...new Set(found.select)].sort() };
}

describe("the ways a chat comes in front in the web window, and which are the person's", () => {
  const { choose, select } = roads();

  it("the person's roads take a reminder that has come: the sidebar, the rail, the moveset, a tab, the search, the pill, a chat's link and the island, the floating chat, widgets, Bots", () => {
    expect(choose).toEqual(
      [
        "<BotPanel> onSelect",
        "<BotRail> onSelect",
        "<ChatColumn> onSelect",
        "<FloatingChat> onSelectChat",
        "<Moveset> onSelect",
        "<Sidebar> onSelect",
        "<WidgetViewerLayer> onOpenChat",
        "<WorkspacePanel> onSelectConversation",
        "const openBotSettings",
        "openFromPip.current =",
        "overlayEvent.current =",
        "searchItems({ select })",
        "selectFromPill.current =",
        "selecting.current =",
        // The same opener (Orchestra's rows, a chat's link, the island's «Apri»), its first value.
        "useRef",
        // The one window (Windows and Linux): a row of this Computer clicked in the host's sidebar, as its page hears it.
        "useEmbeddedComputer({ bot })",
        "useEmbeddedComputer({ chat })",
      ].sort(),
    );
  });

  it("a chat that comes in front by itself takes nothing: the one its first message made, a new Bot, the next one after an archive or a fork", () => {
    expect(select).toEqual(["<ChatTitle> onSelect", "<CreateBotDialog> onCreated", "chatActions", "const choose", "const created"].sort());
  });

  it("at start-up, and when a session is made again, nothing is brought in front by the person's road", () => {
    // The window starts on «New chat»…
    expect(file.getText()).toMatch(/const \[selected, setSelected\] = useState\(""\)/);
    // …and no effect (a start, a reconnection, a restored session, a Bot deleted) calls `choose`.
    expect(choose).not.toContain("useEffect");
  });
});

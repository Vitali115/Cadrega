import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * The owner's recording of 2 Dec 2026: swiping from Activity to «Per dopo», Activity's In corso,
 * Completate and Inattivo were drawn without rows and closed upward before the saved chat came
 * (the native shell built the list leaving into the same memory as the one coming in, flip.rs
 * `picture`). Here the web build is safe because of how it is written: an `ActivityList` draws a
 * group it drew before and no longer has as emptied, going (SidebarActivity.tsx `drawn`), so
 * «Per dopo» and Activity must never be one instance passing from one view's groups to the
 * other's; and the copy of the list leaving is inert. Read from the sources as they are written,
 * so that merging the two lists fails here.
 */
function parse(path: string) {
  return ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

/** Every `<ActivityList …>` in Sidebar.tsx: its `key` and whether it sits in the `laterView` branch. */
function activityLists() {
  const file = parse("apps/renderer/src/Sidebar.tsx");
  const found: { key: string | null; later: boolean }[] = [];
  const visit = (n: ts.Node) => {
    if ((ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)) && n.tagName.getText(file) === "ActivityList") {
      const key = n.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(file) === "key");
      const value = key?.initializer && ts.isStringLiteral(key.initializer) ? key.initializer.text : null;
      let later = false;
      for (let p: ts.Node | undefined = n.parent; p; p = p.parent)
        if (ts.isConditionalExpression(p) && p.condition.getText(file) === "laterView" && p.whenTrue.pos <= n.pos && n.end <= p.whenTrue.end) later = true;
      found.push({ key: value, later });
    }
    ts.forEachChild(n, visit);
  };
  visit(file);
  return found;
}

describe("swiping between Activity and «Per dopo»", () => {
  it("draws «Per dopo» and Activity with two lists of their own, never one passing groups between them", () => {
    const lists = activityLists();
    expect(lists).toHaveLength(2);
    const later = lists.filter((l) => l.later),
      activity = lists.filter((l) => !l.later);
    expect(later).toHaveLength(1);
    expect(activity).toHaveLength(1);
    expect(later[0]!.key).toBeTruthy();
    expect(activity[0]!.key).toBeTruthy();
    expect(later[0]!.key).not.toBe(activity[0]!.key);
  });

  it("an ActivityList draws a group it no longer has as going: the reason the two lists stay apart", () => {
    const source = readFileSync("apps/renderer/src/SidebarActivity.tsx", "utf8");
    expect(source).toMatch(/for \(const g of this\.lastGroups\) if \(!present\.has\(g\.id\) && !this\.leaving\.has\(g\.id\)\) this\.leaving\.set\(g\.id, \{ \.\.\.g, chats: \[\] \}\)/);
  });

  it("the copy of the list leaving is inert and hidden from the screen reader", () => {
    const source = readFileSync("apps/renderer/src/Sidebar.tsx", "utf8");
    expect(source).toContain('ghost.className = "sb-view-ghost"');
    expect(source).toContain("ghost.inert = true");
    expect(source).toContain('ghost.setAttribute("aria-hidden", "true")');
  });
});

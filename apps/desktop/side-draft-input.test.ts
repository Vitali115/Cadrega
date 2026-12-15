import { afterEach, expect, it, vi } from "vitest";
import { inputPage } from "./input-page-fake";
import { committedRange, listenForDraftCommits, type DraftMark } from "../renderer/src/surfaces/sideDraftInput";

vi.mock("../renderer/src/appearance", () => ({}));
vi.mock("@numeric-text/react", () => ({}));

afterEach(() => vi.unstubAllGlobals());

it.each([false, true])("commits to the named child while another field has focus (mount pending: %s)", async pending => {
  const page = inputPage();
  const parent = page.add("parent draft");
  page.focus(parent);
  const events = new EventTarget();
  Object.assign(document, {
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
  });
  const drafts = new Map([["child", "draft: "]]);
  const mount = () => listenForDraftCommits((chat, text) => drafts.set(chat, drafts.get(chat) + text));
  if (!pending) mount();
  const first = page.field.insert({ chat: "child", text: "A", draft: true });
  const second = page.field.insert({ chat: "child", text: "日本", draft: true });
  if (pending) mount();
  expect(await Promise.all([first, second])).toEqual(["applied", "applied"]);
  expect([...drafts]).toEqual([["child", "draft: A日本"]]);
  expect(parent.value).toBe("parent draft");
  expect(document.activeElement).toBe(parent);
});

it.each([
  ["aXYb", "aにb", "a日本b"],
  ["aXYb", "aXYb", "a日本b"],
  ["aにb", "aにb", "a日本にb"],
])("reconciles an IME commit with the original selection in %s and the current draft %s", (before, current, expected) => {
  const mark: DraftMark = { start: 1, end: before === "aにb" ? 1 : 3, before, text: "に" };
  const [start, end] = committedRange(current, mark, current.length, current.length);
  expect(current.slice(0, start) + "日本" + current.slice(end)).toBe(expected);
});

it("keeps acknowledged text in the unmounted child’s draft, including a commit over provisional IME text", async () => {
  vi.stubGlobal("window", { addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) });
  vi.stubGlobal("location", new URL("http://localhost/"));
  vi.stubGlobal("sessionStorage", { getItem: () => null });
  const { commitComposerText, draftText } = await import("../renderer/src/Composer");
  const selection = () => ({ provider: "codex" as const, model: "", effort: "", fast: false });
  commitComposerText("parent", "untouched", selection);
  commitComposerText("child", "aにb", selection);
  commitComposerText("child", "日本", selection, { before: "ab", start: 1, end: 1, text: "に" });
  commitComposerText("child", "!", selection);
  expect(draftText("child")).toBe("a日本b!");
  expect(draftText("parent")).toBe("untouched");
});

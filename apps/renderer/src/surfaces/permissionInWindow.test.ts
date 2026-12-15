import { afterEach, expect, it, vi } from "vitest";
import { PermissionCard } from "../PermissionCard";
import { chooseMainField } from "./chosenField";

/**
 * A permission of another Computer, in its composer page inside this Mac's window (P1a, inWindow.ts;
 * the shell reading of 728b8d0c, review-tests/guscio-p1a-permesso.test.ts): with the reply's field
 * empty and in view, a permission that came took the focus by itself, and ⌘↵ typed for the reply
 * approved it with no click. There it is decided only by activating one of its controls on
 * purpose; the card never takes the focus, and no shortcut decides it. This Mac's chats keep the
 * card as it was.
 */
const fx = vi.hoisted(() => ({ effects: [] as (() => void)[] }));
vi.mock("react", async (imports) => ({
  ...(await imports<typeof import("react")>()),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
  useMemo: (get: () => unknown) => get(),
  useState: (v: unknown) => [v, () => {}],
  useRef: (v: unknown) => ({ current: v }),
  useEffect: (f: () => void) => fx.effects.push(f),
  useLayoutEffect: () => {},
}));
afterEach(() => {
  fx.effects.length = 0;
  vi.unstubAllGlobals();
});

type Element = { props: Record<string, unknown> & { children?: unknown } };
/** The first element of the card's tree whose class is `name`. */
function find(node: unknown, name: string): Element | undefined {
  if (!node || typeof node !== "object") return undefined;
  if (Array.isArray(node)) return node.map((n) => find(n, name)).find(Boolean);
  const element = node as Element;
  if (element.props?.className === name) return element;
  return find(element.props?.children, name);
}

function stage(inWindow: boolean, mounted = true) {
  const box = { getAttribute: () => "mini-chat" };
  class Field {
    value = "";
    closest = () => box;
  }
  const document: { body: unknown; activeElement: unknown } = { body: { dataset: { composerFront: "mini-chat" } }, activeElement: null };
  const field = new Field();
  document.activeElement = field;
  vi.stubGlobal("document", document);
  vi.stubGlobal("HTMLTextAreaElement", Field);
  vi.stubGlobal("window", { cadregaDesktop: { computer: "Mini", ...(inWindow ? { inWindow: true } : {}) }, document });
  const request = vi.fn(async () => ({}));
  const card = PermissionCard({ approval: { id: "richiesta", conversationId: "mini-chat", title: "Prova sintetica", detail: "ls" } as never, client: { request } as never, first: true }) as unknown as Element;
  const root = { closest: () => null, focus: () => (document.activeElement = root) };
  (card.props.ref as { current: unknown }).current = root;
  const commitCard = () => fx.effects.forEach((effect) => effect());
  if (mounted) commitCard();
  const key = (init: Partial<KeyboardEvent>) =>
    (card.props.onKeyDown as (e: unknown) => void)({ target: root, nativeEvent: { key: "", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, repeat: false, ...init }, preventDefault() {}, stopPropagation() {} });
  return { card, document, field, root, request, key, commitCard };
}

it("in another Computer's page it never takes the focus, and no key decides it", () => {
  const { card, document, field, request, key } = stage(true);
  expect(document.activeElement, "the reply's empty field keeps the focus").toBe(field);
  for (const init of [{ key: "Enter", metaKey: true }, { key: "Enter", ctrlKey: true }, { key: "Enter", metaKey: true, shiftKey: true }, { key: "1" }, { key: "2" }, { key: "3" }, { key: "Escape" }, { key: "Enter" }])
    key(init);
  expect(request.mock.calls, "no request with no deliberate gesture").toEqual([]);
  // Its controls say no shortcut there.
  expect(find(card, "permission-primary")?.props["aria-keyshortcuts"]).toBeUndefined();
  expect(find(card, "permission-deny")?.props["aria-keyshortcuts"]).toBeUndefined();
  // A control activated on purpose decides it (a click, an accessibility press, or the keyboard on
  // the button the person focused: each one is the button's click).
  (find(card, "permission-primary")!.props.onClick as () => void)();
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ method: "approval.resolve", id: "richiesta", allow: true }));
});

it("on this Mac's chats it is as it was: it takes the focus of an empty field, and its shortcuts decide it", () => {
  const { document, root, request, key } = stage(false);
  expect(document.activeElement).toBe(root);
  key({ key: "Enter", metaKey: true });
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ method: "approval.resolve", allow: true }));
});

/**
 * The conductor's rule 8 (the shell reading of 540c9bff, guscio-p1a2-browser.cjs and
 * guscio-p1a2-host.test.ts:27): a Return admitted for the reply's field approved the permission when
 * ⇧Tab moved the focus to its button before the Return was delivered. In another Computer's page
 * the keyboard never decides a permission: Return and Space on the card's buttons are stopped
 * before they activate them, in any order, and the card says a click decides.
 */
it("in another Computer's page Return and Space on the card's buttons activate nothing, and the card says a click decides", () => {
  const { card, request } = stage(true);
  const button = { closest: (selector: string) => (selector === "button" ? button : null) };
  for (const handler of ["onKeyDownCapture", "onKeyUpCapture"]) {
    for (const key of ["Enter", " "]) {
      const event = { key, target: button, preventDefault: vi.fn(), stopPropagation: vi.fn() };
      (card.props[handler] as (e: unknown) => void)(event);
      expect(event.preventDefault, `${handler} ${JSON.stringify(key)}`).toHaveBeenCalled();
    }
  }
  // Another key on a button, or Return on what is no button, is not the card's to stop.
  const tab = { key: "Tab", target: button, preventDefault: vi.fn(), stopPropagation: vi.fn() };
  (card.props.onKeyDownCapture as (e: unknown) => void)(tab);
  expect(tab.preventDefault).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
  expect(JSON.stringify(find(card, "permission-scope")?.props.children ?? "")).toMatch(/Clic per decidere/);
});

it("on this Mac's chats Return on the card's buttons is left to them, as it was", () => {
  const { card } = stage(false);
  const button = { closest: (selector: string) => (selector === "button" ? button : null) };
  const event = { key: "Enter", target: button, preventDefault: vi.fn(), stopPropagation: vi.fn() };
  (card.props.onKeyDownCapture as (e: unknown) => void)(event);
  expect(event.preventDefault).not.toHaveBeenCalled();
});

it.each(["before the gesture", "while the offer travels", "after the answer"])(
  "the local card mounted %s keeps focus and its Return shortcuts", when => {
  const { document, field, root, key, request, commitCard } = stage(false, false);
  const box = { dataset: { composerChat: "mini-chat", slot: "a" } };
  const focus = vi.fn(() => { document.activeElement = field; });
  Object.assign(field, { dataset: { fieldChat: "mini-chat" }, getClientRects: () => [1],
    closest: (selector: string) => selector === "[data-composer-chat]" ? box : null, focus });
  Object.assign(document, { querySelectorAll: () => [field] });
  const ack = vi.fn();
  const choose = chooseMainField(document as unknown as Document, { surface: "composer" }, ack);
  if (when === "before the gesture") commitCard();
  const choice = { seq: 1, chat: "mini-chat" };
  if (when === "while the offer travels") commitCard();
  choose(choice, "mini-chat");
  expect(ack).toHaveBeenCalledExactlyOnceWith(choice, when === "after the answer");
  if (when === "after the answer") commitCard();
  choose(choice, "mini-chat");
  expect(focus).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(root);
  key({ key: "Enter" });
  expect(request).not.toHaveBeenCalled();
  key({ key: "Enter", metaKey: true });
  expect(request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ method: "approval.resolve", allow: true }));
});

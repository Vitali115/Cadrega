import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ app: {}, BrowserWindow: class {}, dialog: {}, ipcMain: {}, screen: {}, systemPreferences: {} }));
vi.mock("./remote", () => ({ loadRemote() {} }));
vi.mock("./shell-cursor", () => ({ ShellPointer: class {} }));
import { ShellHost } from "./shell-host";
import { inputPage } from "./input-page-fake";

/**
 * KNOWN: a defect of the line, not of P1a, declared by the conductor on 2026-11-21 to be cured
 * there. These tests pass today and SAY the defect; one that fails means it was cured: turn it
 * into the right expectation.
 *
 * The sixth reading's IME findings (guscio-p1a6-host.test.ts:213), asked of THIS Mac's composer
 * page with no second helper: the road of a composition's final commit is the same as on f3019826
 * (the `surface.compose`/`surface.commit` case and the epoch check have no line of P1a), and these
 * two pass on f3019826's shell-host.ts too:
 * - the final commit goes by `Input.insertText`, unawaited and with no check of the chat where it
 *   writes, while the context that moves the field goes by the page's own channel: Chromium may
 *   run it after the switch, in B;
 * - a final commit refused for its epoch returns before `surface.composing = false`, and the next
 *   text takes the IME road too.
 */
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});
function fixture() {
  const page = inputPage();
  const host = Object.create(ShellHost.prototype) as any;
  const s: any = { id: "composer", kind: "page", epoch: 0, seq: 0, confirmed: "A", context: { composer: { front: "A" } }, contents: { isDestroyed: () => false, sendInputEvent: () => {} } };
  const a = page.add("") as any;
  a.matches = (sel: string) => sel === "textarea.composer-input";
  a.closest = () => ({ getAttribute: () => "A", hasAttribute: () => false });
  const b = page.add("") as any;
  b.matches = (sel: string) => sel === "textarea.composer-input";
  b.closest = () => ({ getAttribute: () => "B", hasAttribute: () => false });
  page.focus(a);
  host.surfaces = new Map([[s.id, s]]);
  host.say = () => {};
  host.warn = () => {};
  host.isolated = async (_: unknown, code: string) => Function("return " + code)();
  const sent: string[] = [];
  return { host, s, page, a, b, sent };
}

it("KNOWN (the line's): a final commit Chromium runs after the switch lands in B, on this Mac's page", async () => {
  const { host, s, page, a, b, sent } = fixture();
  let resume!: () => void;
  host.devtools = async (_: unknown, cmd: string, args: any) => {
    sent.push(cmd);
    if (cmd === "Input.insertText") {
      await new Promise<void>((go) => (resume = go));
      page.insert(args.text);
    }
  };
  await host.handle({ type: "surface.compose", id: s.id, text: "か", start: 1, end: 1, seq: 1 }, 0, "A");
  await host.handle({ type: "surface.commit", id: s.id, text: "かな", seq: 2 }, 0, "A");
  // The context that moves the caret to B goes by the page's own channel; Chromium runs the
  // insertion afterwards.
  page.focus(b);
  resume();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  expect(sent).toContain("Input.insertText");
  expect({ A: a.value, B: b.value }).toEqual({ A: "", B: "かな" });
});

it("KNOWN (the line's): a final commit refused for its epoch leaves the composition open, and the next text takes the IME road, on this Mac's page", async () => {
  const { host, s, sent } = fixture();
  host.devtools = async (_: unknown, cmd: string) => void sent.push(cmd);
  await host.handle({ type: "surface.compose", id: s.id, text: "か", start: 1, end: 1, seq: 1 }, 0, "A");
  s.epoch = 1;
  await host.handle({ type: "surface.commit", id: s.id, text: "かな", seq: 2 }, 0, "A");
  expect(s.composing).toBe(true);
  sent.length = 0;
  await host.handle({ type: "surface.commit", id: s.id, text: "x", seq: 3 }, 1, "A");
  expect(sent).toEqual(["Input.insertText"]);
});

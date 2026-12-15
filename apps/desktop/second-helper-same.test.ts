import { expect, it, vi } from "vitest";
vi.mock("electron", () => ({ app: {}, BrowserWindow: class {}, dialog: {}, ipcMain: {}, screen: {}, systemPreferences: {} }));
vi.mock("./remote", () => ({ loadRemote() {} }));
vi.mock("./shell-cursor", () => ({ ShellPointer: class {} }));
import { ShellHost } from "./shell-host";
import { inputPage } from "./input-page-fake";
import { installReturnGuard, type ReturnWord } from "./return-guard";

/**
 * The conductor's criterion after the tenth reading of the shell: another Computer's page has the
 * keyboard of THIS Mac's composer page, and nothing on top. Not a reading hunting for cases: a
 * mechanical comparison. The same sequences of context (a change of chat), focus, keys, Return,
 * text and the page's words, driven against another Computer's composer page through a second
 * helper (`CADREGA_SECOND_HELPER=1`, page `composer@<pin>`) and against this Mac's composer page
 * through the first (`composer`), give the SAME traffic: what each helper says to the shell, what it
 * asks of the page, what it sends it, and the fields as they end, the page's name aside. Any
 * difference is a defect, unless it is one of the wanted ones, none of which lives in the helper's
 * keyboard: the permission's rules (the page's own, inWindow.ts and `Composer.submit`), the
 * gestures taken away (the page's), no pill nor deck (main.ts).
 *
 * The page answers a Return as the real one does: its own guard (return-guard.ts) is told what to
 * expect, says it expects it, and sees the key the helper sends, letting it through or stopping it
 * (the eleventh reading: a page that never said yes left every authorised Return untried, and a
 * helper that dropped each Return after the page's yes passed all 400 sequences). The reviewer's 13
 * sequences, aimed at the Return's waits, run on both helpers too, and the corpus must reach the
 * roads it compares: Returns sent and Returns refused, not only asked for.
 */
const PIN = "K".repeat(43);
// What the 400 sequences must reach, about half of what they reach on the intact head (98 Returns
// sent and let through, 318 refused, 152 sequences writing text; the 13 aimed ones send 3).
const RETURNS_SENT_AT_LEAST = 50;
const RETURNS_REFUSED_AT_LEAST = 100;
type Op =
  | { kind: "front"; chat: "A" | "B" }
  | { kind: "focus"; on: boolean }
  | { kind: "key"; chat: "A" | "B"; key: "a" | "enter" }
  | { kind: "text"; chat: "A" | "B"; text: string }
  | { kind: "word"; word: "focused" | "blur" | "mounted"; chat: "A" | "B" }
  | { kind: "wait"; ms: number }
  // The reviewer's: a ⌘↵ left waiting for the page's yes, its yes, a composition, an Undo.
  | { kind: "beginReturn"; chat: "A" | "B" }
  | { kind: "ack"; chat: "A" | "B" }
  | { kind: "mark"; chat: "A" | "B" }
  | { kind: "edit"; chat: "A" | "B" };

function sequence(seed: number, length: number): Op[] {
  let state = seed;
  const next = () => (state = (state * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const pick = <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]!;
  const chat = () => pick(["A", "B"] as const);
  return Array.from({ length }, (): Op => {
    switch (pick(["front", "focus", "key", "text", "word", "wait"] as const)) {
      case "front":
        return { kind: "front", chat: chat() };
      case "focus":
        return { kind: "focus", on: next() < 0.7 };
      case "key":
        return { kind: "key", chat: chat(), key: pick(["a", "enter"] as const) };
      case "text":
        return { kind: "text", chat: chat(), text: pick(["mini", "ciao", "x"]) };
      case "word":
        return { kind: "word", word: pick(["focused", "blur", "mounted"] as const), chat: chat() };
      default:
        return { kind: "wait", ms: pick([1, 60, 400, 1_600]) };
    }
  });
}

/** One sequence against one helper and its composer page; its traffic, the page's name taken out. */
async function traffic(ops: Op[], second: boolean) {
  vi.useFakeTimers();
  // The same clock for both: what carries a time (a Return's deadline) is compared too.
  vi.setSystemTime(new Date("2026-11-21T20:00:00Z"));
  vi.stubEnv("CADREGA_SECOND_HELPER", second ? "1" : "");
  const page = inputPage();
  const fields = { A: page.add("") as any, B: page.add("") as any };
  for (const [chat, field] of Object.entries(fields)) {
    field.matches = (selector: string) => selector === "textarea.composer-input";
    field.closest = () => ({ getAttribute: () => chat, hasAttribute: () => false });
  }
  const document = (globalThis as any).document;
  document.body.dataset.composerFront = "A";
  page.focus(fields.A);
  const id = second ? `composer@${PIN}` : "composer";
  const trace: string[] = [];
  const host = Object.create(ShellHost.prototype) as any;
  // The page's Return guard, as the preload installs it, its words back to the helper as the
  // page's ipc does (a turn later). `beginReturn` holds its «expecting» until `ack`.
  const listeners = new Map<string, Array<(event: any) => void>>();
  let holding = false;
  const held: ReturnWord[] = [];
  const heard = (word: ReturnWord) => {
    trace.push(`page ${JSON.stringify(word)}`);
    host.returnWord(s, word);
  };
  const guard = installReturnGuard(
    { addEventListener: (type: string, listener: (event: any) => void) => listeners.set(type, [...(listeners.get(type) ?? []), listener]), document },
    (word) => (holding && word.kind === "expecting" ? held.push(word) : setTimeout(() => heard(word), 0)),
  );
  // A key the helper sends through the page's session reaches the page's listeners, trusted.
  const key = (args: any) => {
    const type = args.type === "keyUp" ? "keyup" : "keydown";
    const event = { type, key: args.key, code: args.code, keyCode: args.windowsVirtualKeyCode, location: args.location, isTrusted: true, target: document.activeElement, preventDefault() {}, stopImmediatePropagation() {} };
    for (const listener of listeners.get(type) ?? []) listener(event);
  };
  const s: any = {
    id, kind: "page", epoch: 0, seq: 0, query: "surface=composer",
    context: { composer: { front: "A", generation: 1 }, focusComposer: "A" },
    contents: {
      isDestroyed: () => false,
      sendInputEvent: (event: unknown) => trace.push(`input ${JSON.stringify(event)}`),
      invalidate: () => {},
      // The page applies a context as the composer page does: its front marked, its field focused.
      send: (channel: string, message: any) => {
        trace.push(`send ${channel} ${JSON.stringify(message)}`);
        if (channel === "shell.return") setTimeout(() => ("cancel" in message ? guard.cancel(message.cancel, message.tag) : guard.expect(message)), 0);
        const front = message?.composer?.front;
        if (channel === "shell.context" && (front === "A" || front === "B")) {
          document.body.dataset.composerFront = front;
          page.focus(fields[front as "A" | "B"]);
        }
      },
    },
  };
  host.surfaces = new Map([[id, s]]);
  host.say = (message: unknown) => trace.push(`say ${JSON.stringify(message)}`);
  host.warn = (line: string) => trace.push(`warn ${line}`);
  host.isolated = async (_: unknown, code: string) => {
    trace.push(`isolated ${code}`);
    return Function("return " + code)();
  };
  host.devtools = async (_: unknown, command: string, args: any) => {
    trace.push(`devtools ${command} ${JSON.stringify(args)}`);
    if (command === "Input.dispatchKeyEvent") setTimeout(() => key(args), 0);
  };
  host.intercept = async () => {};
  host.watch = async () => {};
  host.probe = async () => {};
  let epoch = 0,
    generation = 1,
    seq = 0;
  let pending: Promise<unknown> | undefined;
  // A message handled with the clock going on (a Return waits for the page's word on a timer).
  const settle = async (work: Promise<unknown>) => {
    let done = false;
    work.then(() => (done = true), (error) => (trace.push(`threw ${(error as Error).message}`), (done = true)));
    for (let i = 0; i < 200 && !done; i++) await vi.advanceTimersByTimeAsync(25);
    if (!done) trace.push("still pending");
  };
  for (const op of ops) {
    try {
      switch (op.kind) {
        case "beginReturn": {
          holding = true;
          const waiting: Promise<unknown> = host.handle({ type: "surface.key", id, key: "enter", code: "Enter", keyCode: 13, modifiers: 4, commands: [] }, epoch, op.chat);
          waiting.catch((error: Error) => trace.push(`threw ${error.message}`));
          pending = waiting;
          break;
        }
        case "ack":
          holding = false;
          for (const word of held.splice(0)) heard(word);
          if (pending) await settle(pending);
          pending = undefined;
          break;
        case "mark":
          seq += 1;
          await settle(host.handle({ type: "surface.compose", id, text: "è", selection: [0, 1], seq }, epoch, op.chat));
          break;
        case "edit":
          await settle(host.handle({ type: "surface.edit", id, action: "undo" }, epoch, op.chat));
          break;
        case "front":
          epoch += 1;
          generation += 1;
          await settle(host.handle({ type: "surface.context", id, context: { composer: { front: op.chat, generation }, focusComposer: op.chat } }, epoch, undefined));
          break;
        case "focus":
          await settle(host.handle({ type: "surface.focus", id, focused: op.on }, epoch, undefined));
          break;
        case "key":
          await settle(host.handle(op.key === "enter"
            ? { type: "surface.key", id, key: "enter", code: "Enter", keyCode: 13, modifiers: 0, commands: [] }
            : { type: "surface.key", id, key: "a", code: "KeyA", keyCode: 65, modifiers: 0, commands: [] }, epoch, op.chat));
          break;
        case "text":
          seq += 1;
          await settle(host.handle({ type: "surface.commit", id, text: op.text, seq }, epoch, op.chat));
          break;
        case "word":
          host.composerWord(s, { kind: op.word, chat: op.chat });
          break;
        case "wait":
          await vi.advanceTimersByTimeAsync(op.ms);
          break;
      }
    } catch (error) {
      trace.push(`threw ${(error as Error).message}`);
    }
    await vi.advanceTimersByTimeAsync(1);
  }
  await vi.advanceTimersByTimeAsync(5_000);
  trace.push(`fields A «${fields.A.value}» B «${fields.B.value}»`);
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  return trace.map((line) => line.split(id).join("composer"));
}

/** A Return the page let through (authorised, sent, and passed by its guard), and one refused (by the helper, or stopped by the page). */
const sent = (line: string) => line.startsWith("page ") && line.includes('"kind":"seen"') && line.includes('"passed":true');
const refused = (line: string) => (line.startsWith("say ") && line.includes('"surface.dropped"') && line.includes('"gesture":"key"')) || (line.startsWith("page ") && line.includes('"kind":"seen"') && line.includes('"passed":false'));

it("drives another Computer's composer page through a second helper exactly as this Mac's through the first", { timeout: 120_000 }, async () => {
  let compared = 0,
    typed = 0,
    returns = 0,
    refusals = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const ops = sequence(seed, 8);
    const [theirs, ours] = [await traffic(ops, true), await traffic(ops, false)];
    expect(theirs, `seed ${seed}: ${JSON.stringify(ops)}`).toEqual(ours);
    compared += ours.length;
    if (ours.some((line) => line.includes("field.insert"))) typed += 1;
    returns += ours.filter(sent).length;
    refusals += ours.filter(refused).length;
  }
  // The sequences reach the roads they are for: text written, keys and contexts said, Returns
  // authorised AND sent, and Returns refused. A road never taken is not compared.
  expect(compared).toBeGreaterThan(2_000);
  expect(typed).toBeGreaterThan(20);
  expect(returns, "Returns sent").toBeGreaterThan(RETURNS_SENT_AT_LEAST);
  expect(refusals, "Returns refused").toBeGreaterThan(RETURNS_REFUSED_AT_LEAST);
});

// The reviewer's 13 sequences (eleventh reading): a change of chat, A→B→A, the focus lost while
// a Return waits for the page's yes, a late yes, a yes past its time, a composition, an Undo.
const a = { kind: "front", chat: "A" } as const,
  b = { kind: "front", chat: "B" } as const,
  txt = { kind: "text", chat: "A", text: "mini" } as const,
  ret = { kind: "beginReturn", chat: "A" } as const,
  ack = { kind: "ack", chat: "A" } as const,
  blur = { kind: "word", word: "blur", chat: "A" } as const,
  on = { kind: "focus", on: true } as const,
  off = { kind: "focus", on: false } as const;
const AIMED: Op[][] = [
  [txt, a, txt], [a, txt, ret, ack], [a, ret, b, ack], [a, ret, off, ack, on, txt], [a, ret, blur, ack],
  [a, ret, b, a, ack, txt], [a, b, txt], [a, off, b, on, a, txt], [a, blur, on, txt], [a, ret, { kind: "wait", ms: 1_600 }, ack],
  [a, { kind: "mark", chat: "A" }, b, txt], [a, txt, { kind: "edit", chat: "A" }, off, on, txt], [a, b, a, txt, ret, ack],
];

it("the reviewer's sequences aimed at the Return's waits give the same traffic on both helpers", { timeout: 60_000 }, async () => {
  let delivered = 0;
  for (const [i, ops] of AIMED.entries()) {
    const [theirs, ours] = [await traffic(ops, true), await traffic(ops, false)];
    expect(theirs, `sequence ${i}: ${JSON.stringify(ops)}`).toEqual(ours);
    if (ours.some(sent)) delivered += 1;
    // The positive control: a Return the page said yes to is sent and let through.
    if (i === 1) expect(ours.some(sent), ours.join("\n")).toBe(true);
  }
  expect(delivered).toBeGreaterThanOrEqual(3);
});

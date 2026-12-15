// Stage 3 of the continuity, the pages' part, after the conductor's cut (version 2), without a window:
// the REAL arbiter of the helper (apps/desktop/drafts-store.ts, on a temporary folder, with a synthetic
// sealer), each page a document of it with its own fresh copy of the REAL page modules (memory.ts,
// attempts.ts), and the REAL Return of Composer.tsx (`sendToOther`, `completeHeld`, `runHeld`, the
// row's actions, `submit`, `sendHeld`, `update`), evaluated with a fixture as composerBusy.test.ts does.
// «Studio» is a synthetic core: create by launchId, the queue by id; every request it gets is parsed
// with the contract's commandSchema (wire 4).
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { vi } from "vitest";
import { commandSchema, type QueuedMessage, type StopTarget } from "@cadrega/contracts";
import { draftsStore, durableWrite, type Sealer } from "../../../desktop/drafts-store";
import { followUp, returnLine } from "../attempt";
import { placeHeldLine } from "../launcherPlace";
import { KEYBOARD_SEND_HELD, keyboardSendHeld } from "../inWindow";
import { isNoProject } from "../projectless";
import { MessageQueue } from "../queue";

const source = readFileSync("apps/renderer/src/Composer.tsx", "utf8");
export function real(ctx: any, start: string, end: string, name: string) {
  const at = source.indexOf(start);
  if (at < 0) throw new Error(`not in Composer.tsx: ${start}`);
  const text = source.slice(at, source.indexOf(end, at));
  const js = ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function("ctx", `with(ctx){${js}; return ${name};}`)(ctx);
}

export const turns = async (n = 40) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};
/**
 * Until `ready()` holds, in real time (the arbiter writes files): at most two seconds. A condition that
 * answers a promise is awaited (before, a promise counted as true at once, and such a wait waited for nothing).
 */
export async function until(ready: () => unknown, what = "the condition") {
  for (let i = 0; i < 400; i++) {
    if (await ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`never came: ${what}`);
}

export function sealer(): Sealer {
  return {
    available: async () => true,
    seal: async (text) => Buffer.from(`k:${text}`),
    open: async (sealed) => {
      const text = sealed.toString();
      if (!text.startsWith("k:")) throw new Error("another key");
      return text.slice(2);
    },
  };
}

/** That Computer's helper on this Mac: its one arbiter (a restart: `helper(folder)` again). */
export function helper(folder = mkdtempSync(join(tmpdir(), "cadrega-continuity-")), options: Parameters<typeof draftsStore>[4] = {}) {
  const store = draftsStore(folder, sealer(), () => {}, () => false, options);
  return { folder, store };
}
type Store = ReturnType<typeof draftsStore>;

/** One page (one document) of that helper: its preload's calls to the arbiter, and fresh page modules. */
export async function page(
  store: Store,
  options: {
    /** Before a call reaches the arbiter. */
    gate?: (call: string, args: unknown[]) => Promise<void> | void;
    /** After the arbiter answered, before the page has the answer (a reply held on its way back). */
    after?: (call: string, answer: unknown) => Promise<void> | void;
    name?: string;
    /** The «Apri» window: another process, no arbiter, no store (computer set, not inside this window). */
    apri?: boolean;
    /** Another page of that helper than its composer surface (a side composer): it holds no drafts (version 4.2). */
    side?: boolean;
  } = {},
) {
  let doc = crypto.randomUUID();
  const gate = async (call: string, args: unknown[]) => options.gate?.(call, args);
  const back = async <T>(call: string, answer: Promise<T>) => {
    const value = await answer;
    await options.after?.(call, value);
    return value;
  };
  // Its preload numbers this document's saves as they are made (preload.ts `arbiterBridge`); the main
  // process says whether the page is the composer surface (main.ts, shell-host.ts `composerSurface`).
  let saves = 0;
  const composer = !options.side;
  const bridge = {
    drafts: {
      load: async () => (await gate("load", []), back("load", store.load(doc, composer))),
      // As the preload's `ipc.invoke` does, a save leaves at once, in the order it is made (a test's gate
      // holds it on its way when there is one).
      save: (chat: string, draft: unknown, clears: number) => {
        const n = ++saves;
        if (!options.gate) return back("save", store.save(chat, draft, clears, doc, n));
        return (async () => {
          await gate("save", [chat, draft, clears]);
          return back("save", store.save(chat, draft, clears, doc, n));
        })();
      },
    },
    attempts: {
      // Version 5.1: the attempts' read and the pushes reach the composer surface only (main.ts).
      read: async () => (await gate("read", []), composer ? store.read() : null),
      begin: async (key: string, grant: string, content: unknown, clears: number) => {
        await gate("begin", [key, grant]);
        return back("begin", store.begin(key, grant, doc, content, clears));
      },
      claim: async (key: string, grant: string, attemptId: string) => {
        await gate("claim", [key, grant]);
        return back("claim", store.claim(key, grant, doc, attemptId));
      },
      finish: async (grant: string, outcome: any) => {
        await gate("finish", [grant, outcome]);
        return back("finish", store.finish(grant, outcome, doc));
      },
      forget: async (key: string, attemptId: string, to: "draft" | "nothing") => {
        await gate("forget", [key]);
        return back("forget", store.forget(key, attemptId, to, doc));
      },
      reset: async (seen: { reason?: string; incarnation?: number }) => (await gate("reset", [seen]), back("reset", store.reset(seen, doc))),
      subscribe: (listener: (snapshot: any) => void) => (composer ? store.subscribe(listener) : () => undefined),
    },
  };
  vi.resetModules();
  vi.stubGlobal("location", { hash: "#t" });
  vi.stubGlobal("sessionStorage", { getItem: () => null });
  vi.stubGlobal("localStorage", { length: 0, key: () => null, getItem: () => null, setItem: () => {}, removeItem: () => {} });
  vi.stubGlobal("window", { cadregaDesktop: options.apri ? { inWindow: false, computer: options.name ?? "Studio" } : { inWindow: true, computer: options.name ?? "Studio", ...bridge } });
  const memory = await import("./memory");
  const attempts = await import("./attempts");
  return {
    get doc() {
      return doc;
    },
    memory,
    attempts,
    bridge,
    gone: () => store.pageGone(doc),
    /**
     * A navigation of this document that started and was abandoned: its token ended (arbiter-pages.ts),
     * and its preload says hello again at its next call, a new document with the screen it had.
     */
    abandon: () => {
      store.pageGone(doc);
      doc = crypto.randomUUID();
    },
  };
}
export type Page = Awaited<ReturnType<typeof page>>;

const refusal = (status: number, message = `HTTP ${status}`) => Object.assign(new Error(message), { status });
/** A refusal of wire 4 as the client throws it: 409, the code and the object as it now is. */
const refused409 = (code: string, message: string, current?: unknown) => Object.assign(new Error(message), { status: 409, code, ...(current ? { current } : {}) });

/** A fault met by the next request of that method: no effect and 503, no effect and 502, the effect then 502, or a refusal. */
export type Fault = { method: string; kind: "notReceived" | "lostBefore" | "lostAfter" | "refused"; message?: string; /** A refusal of the folder rule (HTTP 403 with its code, delivery 2). */ folder?: string };

/** A synthetic Studio core: what reached it, and what it keeps. */
export class Studio {
  chats: Array<{ id: string; launchId?: string; cwd?: string; projectless?: boolean; provider: string }> = [];
  rows = new Map<string, QueuedMessage>();
  /** Every request this page made, as sent (also those that never reached Studio). */
  requests: any[] = [];
  faults: Fault[] = [];
  /** What a send that is admitted leaves the row as (`sent` normally). */
  afterSend: QueuedMessage["state"] = "sent";
  admissions = 0;
  /** Hold a method's answer until `release()` (an answer still on its way). */
  hold?: { method: string; release?: () => void };

  /** The Stops that took effect, by what they named. */
  stopped: StopTarget[] = [];
  /** The run each chat has now (a Stop of another run finds nothing). */
  runs = new Map<string, string>();

  async request(command: any): Promise<any> {
    // As it goes on the wire (JSON: a key whose value is undefined is not sent).
    this.requests.push(JSON.parse(JSON.stringify(command)));
    // Every request a page sends is a command of the contract (packages/contracts, wire 4).
    commandSchema.parse(command);
    if (this.hold?.method === command.method) await new Promise<void>((release) => (this.hold!.release = release));
    const fault = this.faults.findIndex((f) => f.method === command.method);
    const met = fault >= 0 ? this.faults.splice(fault, 1)[0] : undefined;
    if (met?.kind === "notReceived") throw refusal(503, "Cadrega Connect: not received");
    if (met?.kind === "lostBefore") throw refusal(502, "Cadrega Connect: lost");
    if (met?.kind === "refused") throw met.folder ? Object.assign(refusal(403, met.message ?? "Rifiutato."), { folder: { code: met.folder } }) : refusal(400, met.message ?? "Rifiutato.");
    const answer = this.apply(command);
    if (met?.kind === "lostAfter") throw refusal(502, "Cadrega Connect: lost");
    return structuredClone(answer);
  }

  private apply(command: any): any {
    switch (command.method) {
      case "conversation.create": {
        const found = command.launchId && this.chats.find((c) => c.launchId === command.launchId);
        if (found) return { id: found.id };
        const chat = { id: `chat-${this.chats.length + 1}`, launchId: command.launchId, cwd: command.cwd, projectless: command.projectless, provider: command.provider };
        this.chats.push(chat);
        return { id: chat.id };
      }
      case "queue.add": {
        const old = this.rows.get(command.id);
        const shape = (m: any) => JSON.stringify([m.conversationId, m.text, (m.attachments ?? []).map((a: any) => (typeof a === "string" ? a : a.id)), m.selection]);
        if (old) {
          if (shape(old) !== shape(command)) throw refused409("conflict", "Lo stesso messaggio è già in coda con un altro contenuto.");
          return old;
        }
        if (!this.chats.some((c) => c.id === command.conversationId)) throw refusal(400, "Chat non trovata.");
        const row: QueuedMessage = {
          id: command.id,
          conversationId: command.conversationId,
          text: command.text,
          attachments: (command.attachments ?? []).map((id: string) => ({ id, name: id, size: 1, type: "text/plain" })),
          selection: command.selection,
          state: "queued",
          revision: 1,
          updatedAt: 1,
        };
        this.rows.set(row.id, row);
        return row;
      }
      case "queue.send": {
        const row = this.rows.get(command.id);
        if (!row || row.conversationId !== command.conversationId) throw refused409("wrong_chat", "Questa riga è di un'altra chat.");
        if (row.state === "sent") return row;
        if (row.revision !== command.revision) throw refused409("revision", "La riga è cambiata.", row);
        if (row.state !== "queued") throw refused409("state", "La riga non si può mandare ora.", row);
        this.admissions++;
        const sending = row.revision + 1;
        const next: QueuedMessage = { ...row, state: this.afterSend, revision: this.afterSend === "sending" ? sending : sending + 1, sendingRevision: sending };
        this.rows.set(row.id, next);
        return next;
      }
      case "queue.remove": {
        const row = this.rows.get(command.id);
        if (!row || row.conversationId !== command.conversationId) throw refused409("wrong_chat", "Questa riga è di un'altra chat.");
        if (row.state === "removed" || row.state === "sent") return row;
        if (row.state === "sending") throw refused409("state", "La riga si sta mandando.", row);
        const next = { ...row, state: "removed" as const, revision: row.revision + 1 };
        this.rows.set(row.id, next);
        return next;
      }
      case "run.cancel": {
        const target: StopTarget = command.target;
        if (target.kind === "admission") {
          const row = this.rows.get(target.queueId);
          if (!row || row.conversationId !== command.conversationId || row.state !== "sending" || row.sendingRevision !== target.sendingRevision)
            return { cancelled: false, stop: "gone" };
          this.stopped.push(target);
          this.rows.set(row.id, { ...row, state: "queued", revision: row.revision + 1 });
          return { cancelled: true, stop: "requested" };
        }
        if (target.kind === "run" && this.runs.get(command.conversationId) === target.runId) {
          this.stopped.push(target);
          return { cancelled: true, stop: "requested" };
        }
        return { cancelled: false, stop: "gone" };
      }
      case "approval.resolve":
        return {};
      case "queue.edit": {
        const row = this.rows.get(command.id);
        if (!row || row.conversationId !== command.conversationId) throw refused409("wrong_chat", "Questa riga è di un'altra chat.");
        if (row.revision !== command.revision) throw refused409("revision", "La riga è cambiata.", row);
        const next = { ...row, text: command.text, revision: row.revision + 1 };
        this.rows.set(row.id, next);
        return next;
      }
      case "run.start":
        return { runId: "run-local" };
      case "conversation.configure":
        return {};
      case "orchestra.stopStarted":
        return { stopped: [] };
      default:
        throw refusal(400, `not here: ${command.method}`);
    }
  }

  /** A row as another window or a restart leaves it. */
  set(id: string, change: Partial<QueuedMessage>) {
    const row = this.rows.get(id)!;
    this.rows.set(id, { ...row, ...change, revision: row.revision + 1 });
  }
}


export type FieldOptions = {
  key: string;
  /** An existing chat of Studio (none: the launcher). */
  conversation?: { id: string; runId?: string; canSteer?: boolean; provider?: string };
  cwd?: string;
  text?: string;
  files?: Array<{ id: string; name: string; size: number; type: string; loading?: boolean }>;
  selection?: any;
  /** How the Return comes: the keyboard (the permission guard holds it while a permission shows) or a click. */
  via?: "keyboard" | "pointer";
  /** Whether the saved model (loadout) has been read (default: yes). */
  loaded?: boolean;
};

/** One composer field of a page, with the REAL Return of Composer.tsx. */
export function field(pg: Page, studio: Studio, options: FieldOptions) {
  const drafts = new Map<string, any>();
  const created: Array<[string, number | undefined]> = [];
  const errors: string[] = [];
  let approvals: any[] = [];
  const blank = () => ({ text: "", files: [], selection: options.selection ?? { provider: "codex", model: "m", effort: "", fast: false } });
  const client: any = {
    approvals: { get: () => approvals },
    error: { set: (x: unknown) => x !== null && errors.push(String(x)) },
    mergeQueued() {},
    request: (command: any) => studio.request(command),
  };
  const queue = new MessageQueue(client);
  let loaded = options.loaded ?? true;
  const c: any = {
    ARBITER: pg.attempts.ARBITER,
    toOther: pg.attempts.ARBITER,
    get editing() { return null; },
    edit: null,
    imagine: null,
    conversation: options.conversation,
    key: options.key,
    cwd: options.cwd ?? "/progetto",
    busy: false,
    inChatQuestions: false,
    reply: null,
    simple: false,
    followUp,
    crypto: globalThis.crypto,
    isNoProject,
    otherComputer: () => "Studio",
    store: { isLoaded: () => loaded, readState: { get: () => (loaded ? "read" : "reading") }, retry: async () => {} },
    attemptsNow: pg.attempts.attemptsNow,
    beginSend: pg.attempts.beginSend,
    claimHeld: pg.attempts.claimHeld,
    dispatchAttempt: pg.attempts.dispatch,
    forgetHeld: pg.attempts.forgetHeld,
    isLocked: pg.attempts.isLocked,
    whenUnlocked: pg.attempts.whenUnlocked,
    fieldOf: pg.attempts.fieldOf,
    factNow: pg.memory.factNow,
    launcherVisit: () => c.visit,
    visit: 0,
    returnLine,
    // The one rule of the duplicate (Composer.tsx `sayReturn`): the store's reasons its card shows.
    RESETTABLE: pg.attempts.RESETTABLE,
    // Delivery 2: the place the shell tells (Composer.tsx `place`): none here, as before.
    place: undefined,
    placeHeldLine,
    keyboardSendHeld,
    KEYBOARD_SEND_HELD,
    queue,
    client,
    drafts,
    setBusy: (x: boolean) => (c.busy = x),
    setDraft: (d: any) => (c.latest.current = d),
    botReply: () => ({ set() {} }),
    onCreated: async (id: string, visit?: number) => void created.push([id, visit]),
    fillComposer: () => {},
    submitVia: { current: options.via ?? "pointer" },
    heldVia: { current: "pointer" },
    sending: { current: false },
    configuring: { current: null },
    inCall: false,
    call: {},
    voice: { busy: false },
    nativeChat: false,
  };
  c.keepDraft = (key: string, draft?: any, _upload = false, cleared?: false) => {
    if (draft) drafts.set(key, draft);
    else drafts.delete(key);
    pg.memory.keptDrafts.save(key, draft && { ...draft, files: draft.files.filter((f: any) => !f.loading) }, cleared);
  };
  const kept = pg.memory.keptDrafts.onShow<any>(options.key);
  // A new field's content takes its clear number when it is made (Composer.tsx: one fact, never taken later).
  c.latest = { current: kept ?? { ...blank(), text: options.text ?? "", files: options.files ?? [], clear: pg.memory.clearNow(options.key) } };
  // What a gesture's attempt took is emptied where it shows (Composer.tsx: the page's copy on the page
  // only, and this field without a save); a field showing anything else keeps it.
  const ids = (list: Array<{ id: string }> | undefined) => (list ?? []).map((item) => item.id).join("\n");
  const showsSent = (draft: any, sent: any) =>
    draft.text === sent.text && ids(draft.files.filter((f: any) => !f.loading)) === ids(sent.attachments) && ids(draft.chats) === ids(sent.chats);
  const stopEmptied = pg.attempts.onFieldEmptied((key, sent, clear) => {
    if (key !== options.key || !showsSent(c.latest.current, sent)) return;
    const next = { ...c.latest.current, text: "", files: c.latest.current.files.filter((f: any) => f.loading), chats: [], ...(clear !== undefined ? { clear } : {}) };
    c.latest.current = next;
    c.keepDraft(key, next, false, false);
  });
  // «Nuovo tentativo» gave the text back (Composer.tsx `onDraftGiven`): the field shows it with its number.
  const stopGiven = pg.attempts.onDraftGiven((key, given: any, clear) => {
    if (key !== options.key) return;
    const loading = c.latest.current.files.filter((f: any) => f.loading);
    c.latest.current = { ...c.latest.current, text: given?.text ?? "", files: [...(given?.files ?? []).map((f: any) => ({ ...f })), ...loading], chats: given?.chats, ...(given?.selection ? { selection: given.selection } : {}), ...(clear !== undefined ? { clear } : {}) };
    // And the page's copy, on the page only (Composer.tsx's module listener: it is on this Mac already).
    c.keepDraft(key, c.latest.current, false, false);
  });
  // Its drafts read anew (version 5.1, Composer.tsx's rule `fieldAfterRead`): a changed clear number shows
  // what is stored, unsaved by this; the same number keeps the field.
  const stopReloaded = pg.memory.onKeptDraftsReloaded(({ numbers }) => {
    const stored = pg.memory.keptDrafts.all<any>().find(([key]) => key === options.key)?.[1];
    const next = pg.memory.fieldAfterRead(c.latest.current, numbers[options.key], stored);
    if (next) c.latest.current = next;
  });
  c.clearNow = pg.memory.clearNow;
  c.update = real(c, "  const update = (change: Partial<Draft> | ((current: Draft) => Partial<Draft>), upload = false, cleared?: false) => {", "  owner.update = update;", "update");
  // This field as the owner of its key (Composer.tsx `owner`, registered while mounted).
  c.owner = { gone: false, update: (...args: any[]) => c.update(...args), text: () => c.latest.current.text, selection: c.latest.current.selection };
  const unregister = pg.attempts.registerField(options.key, c.owner);
  c.sendHeld = real(c, "  const sendHeld =", "  // No turn, but chats its agent started", "sendHeld");
  const block = (name: string) => real(c, "  async function sendToOther(", "  async function submit(", name);
  c.sendToOther = block("sendToOther");
  c.completeHeld = block("completeHeld");
  c.runHeld = block("runHeld");
  c.newAttemptFromRow = block("newAttemptFromRow");
  c.forgetFromRow = block("forgetFromRow");
  c.submit = real(c, "  async function submit(", "  const closeStash =", "submit");
  return {
    c,
    created,
    errors,
    /** The row this field draws for its key: what the arbiter says. */
    row: () => pg.attempts.attemptsNow().attempts[options.key],
    /** Whether the field is read-only now: the component's `busy || lockedNow`. */
    locked: () => pg.attempts.isLocked(options.key),
    raise: () => (approvals = [{ conversationId: options.conversation?.id ?? "none", id: "perm" }]),
    ask: (runId: string) => (approvals = [{ conversationId: options.conversation?.id ?? "none", runId, id: "quest-1", questions: [{ id: "q1" }] }]),
    load: (yes: boolean) => (loaded = yes),
    /** Typing (the textarea's onChange): whether the field took it. */
    type: (text: string) => {
      // A locked field is read-only (Composer.tsx): the keystroke is not taken.
      if (c.toOther && c.isLocked(options.key)) return false;
      const before = c.latest.current.text;
      c.update({ text: before + text });
      return c.latest.current.text !== before;
    },
    stop: () => {
      // Unmounted (Composer.tsx's layout effect's cleanup): gone, and no longer the key's field.
      c.owner.gone = true;
      unregister();
      stopGiven();
      stopEmptied();
      stopReloaded();
    },
  };
}

/** A writer whose writes wait until `release()` (a slow disk), for the arbiter of a test. */
export function slowWriter() {
  let gate: Promise<void> | undefined;
  let open: (() => void) | undefined;
  return {
    write: async (path: string, data: string) => {
      if (gate) await gate;
      await durableWrite(path, data);
    },
    hold: () => (gate = new Promise<void>((resolve) => (open = resolve))),
    release: () => {
      open?.();
      gate = undefined;
    },
  };
}

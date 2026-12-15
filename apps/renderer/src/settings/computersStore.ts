/**
 * Settings › Computer's state and what it asks of the window's helper (`ComputersBridge`). Not
 * React: the page draws it, the tests drive it. Everything that cuts something off asks first
 * (`ask` → `confirmNow`); a pairing's events reach the sheet by its id, and those that come
 * before `offer()` / `accept()` answered wait for it.
 */
import { Cell } from "@cadrega/client";
import type { ComputersBridge, ComputersView, PairingEvent, PairingSide, PendingOutcome, ThisMac } from "../../../../packages/contracts/src/computers";
import { STOP_UNCONFIRMED, stoppedSay } from "../../../../packages/contracts/src/computers";
import { answered, editName, newSheet, renameAfter, sheetEvent, submitCode, tick, typeCode, type SheetState } from "./computersPairing";
import { DEFAULT_RELAY_URL, doneSay, failureSay, readBridge, readName, type ConfirmKind } from "./computersWords";
import { t } from "../i18n";

export interface ComputersUi {
  view: ComputersView | null;
  /** `view()` failed: its message. */
  loadError: string | null;
  /** The chosen tile («Altri computer»). */
  selected: string | null;
  /** A sentence after an action (a room changed, a call refused), or a pairing's end the person has still to see (`outcome`: its id). */
  notice: { tone: "ok" | "warn"; text: string; outcome?: string; screenStopPeer?: string } | null;
  /** What asks first: «Rimuovi», «Dimentica», or a bridge that replaces the one this Mac's room is on (`bridge`: the address to save). */
  /** `both`: that key is in «Altri computer» AND in «Chi può entrare» (a Mac that is both: one key, two lists). */
  confirm: { kind: ConfirmKind; id?: string; name?: string; both?: boolean; bridge?: string; busy: boolean; error?: string } | null;
  rename: { kind: "visitor" | "computer"; id: string; name: string; edited: boolean; busy: boolean; error?: string } | null;
  sheet: SheetState | null;
  /** The bridge's address as typed, until saved; and why it cannot be saved. */
  bridgeDraft: string | null;
  bridgeProblem: string | null;
  /** Calls in flight, by what they are about («switch», «name», «check:<id>», «open:<id>»…). */
  busy: string[];
  /** Unconfirmed stops by paired Mac, with the last view request number at the time of refusal. */
  screenStops: Record<string, number>;
}

/** A bridge's address as its origin (ws:// or wss://), or nothing: the helper's own rule (room.ts `relayOrigin`) decides the rest. */
function bridgeOrigin(url: string | null) {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "ws:" || parsed.protocol === "wss:" ? parsed.origin : undefined;
  } catch {
    return undefined;
  }
}
const message = (e: unknown) => (e instanceof Error ? e.message : typeof e === "string" ? e : t("settings.computer.somethingWrong"));

export type ComputersStore = ReturnType<typeof createComputersStore>;

export function createComputersStore(bridge: ComputersBridge) {
  const state = new Cell<ComputersUi>({
    view: null,
    loadError: null,
    selected: null,
    notice: null,
    confirm: null,
    rename: null,
    sheet: null,
    bridgeDraft: null,
    bridgeProblem: null,
    busy: [],
    screenStops: {},
  });
  const get = () => state.get();
  const set = (patch: Partial<ComputersUi>) => state.set({ ...get(), ...patch });
  const sheet = (change: (s: SheetState) => SheetState) => {
    const s = get().sheet;
    if (s) set({ sheet: change(s) });
  };
  const withBusy = async <T>(key: string, run: () => Promise<T>): Promise<T | undefined> => {
    set({ busy: [...get().busy, key] });
    try {
      return await run();
    } catch (e) {
      set({ notice: { tone: "warn", text: message(e) } });
      return undefined;
    } finally {
      set({ busy: get().busy.filter((k) => k !== key) });
    }
  };
  /**
   * «Cartelle per gli altri computer»: the helper's refusal said in its words as they come (without
   * the IPC's own «Error invoking remote method …» before them).
   */
  const foldersBusy = async (run: () => Promise<void>) => {
    set({ busy: [...get().busy, "folders"] });
    try {
      await run();
    } catch (e) {
      set({ notice: { tone: "warn", text: message(e).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, "") } });
    } finally {
      set({ busy: get().busy.filter((k) => k !== "folders") });
    }
  };
  /** The bridge saved; the helper holds the rule of a bridge's address: its refusal is said under the field. */
  const commitBridge = async (url: string | null) => {
    set({ busy: [...get().busy, "bridge"] });
    try {
      setMac(await bridge.setBridge(url));
      set({ bridgeDraft: null, bridgeProblem: null });
    } catch (e) {
      set({ bridgeProblem: message(e) });
    } finally {
      set({ busy: get().busy.filter((k) => k !== "bridge") });
    }
  };
  const setMac = (thisMac: ThisMac) => {
    const view = get().view;
    if (view) set({ view: { ...view, thisMac } });
  };

  /** Events of a pairing whose id is not known yet (they may come before `offer()` answers). */
  let early: PairingEvent[] = [];
  /**
   * Which opening of the sheet is the one open now: each opening and each closing makes a new one.
   * An id that comes back for an opening that is no longer it is cancelled, whatever sheet is
   * open now (GPT-6.2 Astra's A3).
   */
  let generation = 0;
  let unsubscribe: (() => void) | null = null;
  let followers = 0;

  /**
   * Readings of the view, numbered as they are asked: only the LATEST answered is published, so an
   * older reading that answers late never puts back what a newer one no longer has (GPT-6.2
   * Astra's eighth reading: eight Computers gone, back in the menu).
   */
  let asked = 0,
    shown = 0;
  async function load() {
    const mine = ++asked;
    try {
      const view = await bridge.view();
      if (mine < shown) return;
      shown = mine;
      const { selected, screenStops, notice: currentNotice } = get();
      const pendingStops = Object.fromEntries(Object.entries(screenStops).filter(([id, after]) =>
        view.visitors.some((v) => v.id === id && (mine <= after || !view.screenWatchingKnown || v.watching)),
      ));
      set({
        view,
        screenStops: pendingStops,
        ...(currentNotice?.screenStopPeer && pendingStops[currentNotice.screenStopPeer] === undefined ? { notice: null } : {}),
        loadError: null,
        selected: view.computers.some((c) => c.id === selected) ? selected : (view.computers[0]?.id ?? null),
      });
      // A pairing's end the person has still to see, unless its own sheet is showing it (T5): said
      // in place of another such end or of nothing, never over a sentence of the person's last act.
      const pending = (view.outcomes ?? []).find((o) => o.id !== get().sheet?.id);
      const notice = get().notice;
      if (pending && (!notice || (notice.outcome !== undefined && notice.outcome !== pending.id))) set({ notice: outcomeNotice(pending) });
      if (!pending && notice?.outcome !== undefined) set({ notice: null });
    } catch (e) {
      if (mine < shown) return;
      shown = mine;
      set({ loadError: message(e) });
    }
  }
  /** Save the stop outcome for the affected row even when the host's status cannot be read. */
  async function endScreen(id: string, stop: () => Promise<void>) {
    const name = get().view?.visitors.find((v) => v.id === id)?.name ?? "";
    await withBusy(`screen:${id}`, async () => {
      try {
        await stop();
      } catch (error) {
        // Electron wraps exceptions from IPC with the method name.
        if (!message(error).endsWith(STOP_UNCONFIRMED)) throw error;
        set({
          screenStops: { ...get().screenStops, [id]: asked },
          notice: { tone: "warn", text: STOP_UNCONFIRMED, screenStopPeer: id },
        });
        return;
      }
      const screenStops = { ...get().screenStops };
      delete screenStops[id];
      set({ screenStops, notice: { tone: "ok", text: stoppedSay(name) } });
    });
    await load();
  }

  /**
   * A pairing's end that asks the person to act is kept by the helper until the page has shown it
   * and the person has seen it (`view().outcomes`, `seen`: GPT-6.2 Astra's R12 and T5). A sheet
   * closed before its end, Settings left meanwhile: the end is said at the next reading of the view.
   */
  function onEvent(e: PairingEvent | { kind: "view" }) {
    if (e.kind === "view") return void load();
    const s = get().sheet;
    if (!s) return;
    if (s.id === null) {
      if (s.busy) early.push(e);
      return;
    }
    set({ sheet: sheetEvent(s, e) });
  }
  /** The pairing's id came, for the opening `mine`: the sheet takes it, then the events that came before it. */
  function adopt(id: string, mine: number, _side: PairingSide) {
    if (mine !== generation || !get().sheet) {
      void bridge.cancel(id).catch(() => {});
      return;
    }
    const waiting = early;
    early = [];
    let s: SheetState = { ...get().sheet!, id, busy: false };
    for (const e of waiting) s = sheetEvent(s, e);
    set({ sheet: s });
  }
  function failSheet(e: unknown, mine: number) {
    if (mine !== generation) return;
    early = [];
    sheet((s) => ({ ...s, busy: false, failure: { reason: "error", message: message(e) } }));
  }
  /** A new opening of the sheet. */
  function openSheet(next: SheetState) {
    early = [];
    set({ sheet: next });
    return ++generation;
  }

  const api = {
    state,
    /** Listens to the helper and reads the view; returns the stop. */
    /**
     * Follows the helper (its events, and the view read now) until the returned stop. Shared: the
     * page and the context bar's «Lavora in» menu (workWhere.ts) start it each, one subscription
     * serves both, and it ends with the last of them.
     */
    start() {
      if (followers++ === 0) unsubscribe = bridge.subscribe(onEvent);
      void load();
      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        if (--followers > 0) return;
        unsubscribe?.();
        unsubscribe = null;
      };
    },
    load,
    select(id: string) {
      set({ selected: id });
    },
    /** «Chiudi» on the sentence: a pairing's end it said is seen (the helper lets it go), and the next one, if any, comes. */
    dismissNotice() {
      const outcome = get().notice?.outcome;
      set({ notice: null });
      if (outcome !== undefined) void bridge.seen(outcome).catch(() => {}).then(load);
    },

    // ── This Mac ──
    async setReachable(on: boolean) {
      const mac = await withBusy("switch", () => bridge.setReachable(on));
      if (mac) setMac(mac);
    },
    async setDirect(on: boolean) {
      const mac = await withBusy("direct", () => bridge.setDirect(on));
      if (mac) setMac(mac);
    },
    /** Delivery 3, «Browser da altri Computer»: saved by this window's helper; the view read again. */
    browserServed: () => typeof bridge.setBrowserFromOthers === "function",
    async setBrowserFromOthers(on: boolean) {
      if (!bridge.setBrowserFromOthers) return;
      await withBusy("browser", () => bridge.setBrowserFromOthers!(on));
      await load();
    },
    /** Delivery 4, «Lavori da altri Computer»: saved by this window's helper; the view read again. */
    jobsServed: () => typeof bridge.setJobsFromOthers === "function",
    async setJobsFromOthers(on: boolean) {
      if (!bridge.setJobsFromOthers) return;
      await withBusy("jobs", () => bridge.setJobsFromOthers!(on));
      await load();
    },
    async setName(text: string) {
      const read = readName(text);
      if ("problem" in read) return set({ notice: { tone: "warn", text: read.problem } });
      const mac = await withBusy("name", () => bridge.setName(read.name));
      if (mac) setMac(mac);
    },
    typeBridge(text: string) {
      set({ bridgeDraft: text, bridgeProblem: null });
    },
    async saveBridge() {
      const draft = get().bridgeDraft;
      if (draft === null) return;
      const read = readBridge(draft);
      if ("problem" in read) return set({ bridgeProblem: read.problem });
      // Another address than the one this Mac's room is on moves the room, and every computer that
      // may come in must pair again, even if the address of now comes back (GPT-6.2 Astra's S2):
      // asked first, like «Rimuovi», whenever the room EXISTS, whatever the list on the page says
      // (it may be older than a pairing made meanwhile, from the command line: her seventh reading).
      // Compared as the helper keeps it, an origin; an address that is no bridge's goes to the helper, which says why.
      const room = get().view?.thisMac.room;
      const origin = bridgeOrigin(read.url);
      if (origin && room && origin !== room) return set({ confirm: { kind: "bridge", bridge: read.url!, busy: false } });
      await commitBridge(read.url);
    },
    /**
     * «Usa il ponte di Cadrega»: Cadrega's own address in the field, then saved as a typed one is
     * (`saveBridge`), so that it asks first exactly when a typed one would: when this Mac's room is
     * on another bridge and the computers that may come in would have to pair again.
     */
    async restoreDefaultBridge() {
      set({ bridgeDraft: DEFAULT_RELAY_URL, bridgeProblem: null });
      await api.saveBridge();
    },

    // ── What asks first ──
    ask(kind: ConfirmKind, id?: string) {
      const view = get().view;
      // A Mac that is both is in the two lists under the same key, maybe with two names: the name is
      // the one of the list the action is about («Rimuovi»: who may come in; «Dimentica»: the computer).
      const visitor = id ? view?.visitors.find((v) => v.id === id) : undefined;
      const computer = id ? view?.computers.find((c) => c.id === id) : undefined;
      const name = kind === "remove" || kind === "screen" ? visitor?.name : kind === "forget" ? computer?.name : undefined;
      set({ confirm: { kind, id, name, both: !!visitor && !!computer, busy: false } });
    },
    cancelConfirm() {
      if (!get().confirm?.busy) set({ confirm: null });
    },
    async confirmNow() {
      const c = get().confirm;
      if (!c || c.busy) return;
      set({ confirm: { ...c, busy: true, error: undefined } });
      try {
        if (c.kind === "bridge") {
          set({ confirm: null });
          return void (await commitBridge(c.bridge ?? null));
        }
        if (c.kind === "remove") await bridge.removeVisitor(c.id!);
        else if (c.kind === "forget") await bridge.forget(c.id!);
        else if (c.kind === "screen") await bridge.setScreen(c.id!, true);
        set({ confirm: null, notice: null });
        await load();
      } catch (e) {
        set({ confirm: { ...c, busy: false, error: message(e) } });
      }
    },

    // ── Projects for the other Computers (docs/connect.md, «Lavorare su un progetto di un altro Computer») ──
    /** «Cartella dei cloni»: a folder chosen here (the helper checks it), or the default again. */
    async chooseCloneDestination(reset = false) {
      const path = reset ? null : await window.cadregaDesktop?.chooseDirectory?.();
      if (path === undefined || (!reset && !path)) return;
      await withBusy("projects", () => bridge.setCloneDestination(path ?? null));
      await load();
    },
    /** «Gli altri computer possono clonare qui da GitHub»: the owners written, separated by commas or spaces; none turns it off. */
    async setCloneOwners(text: string) {
      const owners = [...new Set(text.split(/[\s,]+/).map((o) => o.trim()).filter(Boolean))];
      await withBusy("projects", () => bridge.setCloneOwners(owners));
      await load();
    },
    async adopt() {
      const path = await window.cadregaDesktop?.chooseDirectory?.();
      if (!path) return;
      await withBusy("projects", () => bridge.adopt(path));
      await load();
    },
    async unadopt(path: string) {
      await withBusy("projects", () => bridge.unadopt(path));
      await load();
    },

    // ── Delivery 2, «Cartelle per gli altri computer»: parents added with this Mac's own picker ──
    /** Whether this window's helper keeps them (an older helper does not: the group says so). */
    foldersServed: () => typeof bridge.addFolderRoot === "function" && typeof bridge.removeFolderRoot === "function",
    /**
     * «Aggiungi cartella…»: this Mac's folder picker, then the helper checks and keeps it; `again`: a
     * folder added before and replaced under its name, trusted anew («Aggiungi di nuovo»).
     */
    async addFolderRoot(again?: string) {
      if (!bridge.addFolderRoot) return;
      const path = again ?? (await window.cadregaDesktop?.chooseDirectory?.());
      if (!path) return;
      await foldersBusy(() => bridge.addFolderRoot!(path));
      await load();
    },
    /** «Togli»: off the list; the folder itself is never touched. */
    async removeFolderRoot(path: string) {
      if (!bridge.removeFolderRoot) return;
      await foldersBusy(() => bridge.removeFolderRoot!(path));
      await load();
    },

    // ── Names ──
    startRename(kind: "visitor" | "computer", id: string) {
      const view = get().view,
        name = (kind === "visitor" ? view?.visitors.find((v) => v.id === id) : view?.computers.find((c) => c.id === id))?.name ?? "";
      set({ rename: { kind, id, name, edited: false, busy: false } });
    },
    typeRename(name: string) {
      const r = get().rename;
      if (r) set({ rename: { ...r, name, edited: true, error: undefined } });
    },
    cancelRename() {
      if (!get().rename?.busy) set({ rename: null });
    },
    async saveRename() {
      const r = get().rename;
      if (!r || r.busy) return;
      if (!r.edited) return set({ rename: null });
      const read = readName(r.name);
      if ("problem" in read) return set({ rename: { ...r, error: read.problem } });
      set({ rename: { ...r, busy: true } });
      try {
        await (r.kind === "visitor" ? bridge.renameVisitor(r.id, read.name) : bridge.rename(r.id, read.name));
        set({ rename: null });
        await load();
      } catch (e) {
        set({ rename: { ...r, busy: false, error: message(e) } });
      }
    },

    // ── The screen (docs/connect.md, «Lo schermo di un Computer») ──
    /** On this Computer: «<nome> può controllare lo schermo». On asks first (`ask("screen")`); off ends that computer's viewing, confirmed. */
    async setScreen(id: string, on: boolean) {
      if (on) {
        // Asks first: whoever controls the screen acts as this Mac's user.
        const visitor = get().view?.visitors.find((v) => v.id === id);
        return void set({ confirm: { kind: "screen", id, name: visitor?.name, busy: false } });
      }
      await endScreen(id, () => bridge.setScreen(id, false));
    },
    /** On this Computer: «Interrompi», which takes the consent away. */
    async stopScreen(id: string) {
      await endScreen(id, () => bridge.stopScreen(id));
    },
    /** On this Mac: «Schermo». */
    async openScreen(id: string) {
      await withBusy(`screen:${id}`, () => bridge.openScreen(id));
      await load();
    },
    /** On this Mac: «Chiudi», confirmed once the viewing's process has ended. */
    async closeScreen(id: string) {
      await withBusy(`screen:${id}`, () => bridge.closeScreen(id));
      await load();
    },

    // ── Other computers ──
    async open(id: string) {
      await withBusy(`open:${id}`, () => bridge.open(id));
    },
    async check(id?: string) {
      await withBusy(id ? `check:${id}` : "check", () => bridge.check(id));
      await load();
    },
    /** «Mostra» on a Computer hidden from the sidebar: the tile changes when the shell has shown it (the helper's `view` event), not before. */
    async show(id: string) {
      await withBusy(`show:${id}`, () => bridge.show(id));
    },

    // ── The sheet ──
    async offer() {
      const mine = openSheet({ ...newSheet("offer"), busy: true });
      try {
        adopt((await bridge.offer()).id, mine, "offer");
      } catch (e) {
        failSheet(e, mine);
      }
    },
    startAccept(typed = "") {
      openSheet(typeCode(newSheet("accept"), typed));
    },
    typeCode(text: string) {
      sheet((s) => typeCode(s, text));
    },
    async submitCode() {
      const s = get().sheet;
      if (!s || s.side !== "accept" || s.busy || s.id) return;
      const { sheet: next, code } = submitCode(s);
      set({ sheet: next });
      if (!code) return;
      early = [];
      const mine = generation;
      try {
        adopt((await bridge.accept(code)).id, mine, "accept");
      } catch (e) {
        failSheet(e, mine);
      }
    },
    tick(index: number) {
      sheet((s) => tick(s, index));
    },
    async answer(yes: boolean) {
      const s = get().sheet;
      if (!s?.id || s.ours !== undefined) return;
      set({ sheet: answered(s, yes) });
      const mine = generation;
      try {
        await bridge.answer(s.id, yes);
      } catch (e) {
        if (yes) failSheet(e, mine);
      }
    },
    editName(name: string) {
      sheet((s) => editName(s, name));
    },
    /** «Fine» / «Apri …» after the end: the person's name saved if changed, then the window opened if asked. */
    async finish(openAfter = false) {
      const s = get().sheet;
      if (!s?.done || s.busy) return;
      const rename = renameAfter(s);
      if (rename && "problem" in rename) return set({ sheet: { ...s, error: rename.problem } });
      set({ sheet: { ...s, busy: true, error: undefined } });
      try {
        if (rename) await (s.side === "offer" ? bridge.renameVisitor(rename.id, rename.name) : bridge.rename(rename.id, rename.name));
        if (openAfter) await bridge.open(s.done.other.id);
        set({ sheet: null });
        await load();
      } catch (e) {
        sheet((x) => ({ ...x, busy: false, error: message(e) }));
      }
    },
    /** «Annulla», Escape, the scrim: a pairing still going is cancelled; an ended one just closes. */
    close() {
      const s = get().sheet;
      if (!s) return;
      const going = !s.done && !s.failure;
      if (going && s.id) void bridge.cancel(s.id).catch(() => {});
      // Its end shown in the sheet and closed by the person: seen.
      if (!going && s.id) void bridge.seen(s.id).catch(() => {});
      // An id still to come is of this opening, which ends here: it is cancelled when it comes.
      generation++;
      early = [];
      set({ sheet: null });
      if (s.done) void load();
    },
    /** The page goes away (Settings closed): a pairing still going is cancelled, open dialogs drop. */
    leave() {
      api.close();
      const { confirm, rename } = get();
      set({ confirm: confirm?.busy ? confirm : null, rename: rename?.busy ? rename : null, bridgeDraft: null, bridgeProblem: null });
    },
    /** The failure's main button: again from the start, the same code once more, or a new code. */
    async again(how: "again" | "retype" | "new-code" | "retry") {
      const s = get().sheet;
      if (!s) return;
      if (s.side === "offer") return api.offer();
      if (how === "retype" || how === "retry") {
        set({ sheet: typeCode(newSheet("accept"), s.typed) });
        if (how === "retry") return api.submitCode();
        return;
      }
      set({ sheet: newSheet("accept") });
    },
  };
  return api;
}

/** The sentence for a pairing's end the person has still to see. */
function outcomeNotice(o: PendingOutcome): NonNullable<ComputersUi["notice"]> {
  const e = o.end;
  const say = e.kind === "failed" ? failureSay(e.reason, o.side) : doneSay(e.outcome, o.side, e.other.name);
  return { tone: "warn", text: [say.title, say.exact ?? say.body].filter(Boolean).join(": "), outcome: o.id };
}

const stores = new WeakMap<ComputersBridge, ComputersStore>();
export function computersStore(bridge: ComputersBridge) {
  let store = stores.get(bridge);
  if (!store) stores.set(bridge, (store = createComputersStore(bridge)));
  return store;
}
export type { PairingSide };

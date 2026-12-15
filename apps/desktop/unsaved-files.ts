import { t } from "@cadrega/i18n";
import { ChosenWrites } from "./chosen-writes";
import { diskEvidenceSchema, type DirtyDocument, type QuitEntry, type InventoryEvidence, type SaveFile } from "../../packages/contracts/src/shell";
import { createHash, randomUUID } from "node:crypto";
import type { ShellToHelper, HelperToShell } from "../../packages/contracts/src/shell";
import { RECEIPT_WAIT_MS, type QuitSeal, type SealReceipt } from "./editor-seal";
import { basename, isAbsolute } from "node:path";
import { actor } from "./computer";
import { recoveredFileSaves, saveChosenFile } from "./powers";
import { ipcMain, type BrowserWindow, type WebContents } from "electron";
import { dialogs, type AppHost } from "./app-host";

// The original best-effort write before a surface replacement has a four-second limit.
const REPLACEMENT_WRITE_MS = 4000;

type Ticket = QuitSeal & {
  decisionEnd: number;
  end: number;
  checkKey?: string;
  checked?: Set<string>;
  shellDisconnected?: true;
};
// Only a preload knows whether this delivery is a duplicate. Its clock keeps
// the first endpoint. Node's clock includes sleep, so it cannot reduce A.
function pageLease({attemptId, mode, durationMs}:Ticket): QuitSeal {
  return {attemptId, mode, durationMs};
}

type LeaveAction = "quit" | "close" | "reload";

/**
 * Files whose edits are not on disk yet, as each app page last reported
 * (apps/renderer/src/code/fileSession.ts). A close or quit first asks the pages
 * to write them, and asks the person only if some cannot be saved (a conflict,
 * a failed write): the core must not stop under a pending save. In helper mode a
 * surface the shell closes is asked the same, for its own files.
 */
export class UnsavedFiles {
  private held = new Map<WebContents, { entries: QuitEntry[]; retire: () => void }>();
  private gone: QuitEntry[] = [];
  private generations = new WeakMap<WebContents, string>();
  private unconfirmed = new WeakSet<WebContents>();
  private diskConfirmed = new WeakSet<QuitEntry>();
  private forcePending?: Set<WebContents>;
  private ownerSequence = new WeakMap<WebContents, number>();
  private owners = new WeakMap<WebContents, Set<string>>();
  private unsealedDepartures = new WeakSet<QuitEntry>();
  hasDocument(page:WebContents) {
    return !!this.owners.get(page)?.size || !!this.held.get(page)?.entries.length;
  }
  private ownerPages() {
    return (this.host()?.pages() ?? []).filter(page => !page.isDestroyed() && !page.isCrashed?.() && this.hasDocument(page));
  }
  async writeBeforeReplacement(page: WebContents) {
    if (!this.hasDocument(page) || page.isDestroyed() || page.isCrashed?.()) return;
    const ticket = randomUUID();
    const before = this.revisions.get(page);
    await new Promise<void>(resolve => {
      const finish = () => {
        clearTimeout(timer);
        ipcMain.off("files.flushed", reply);
        page.off("destroyed", finish);
        page.off("did-navigate", finish);
        page.off("render-process-gone", finish);
        resolve();
      };
      const reply = (event: Electron.IpcMainEvent, answer: unknown, names: unknown, _seal: unknown, docs: DirtyDocument[]) => {
        if (event.sender !== page || answer !== ticket || (event.senderFrame && event.senderFrame !== page.mainFrame)) return;
        if (this.revisions.get(page) === before && fileNames(names) && validDocuments(names, docs))
          this.set(page, names, docs);
        finish();
      };
      const timer = setTimeout(finish, REPLACEMENT_WRITE_MS);
      ipcMain.on("files.flushed", reply);
      page.once("destroyed", finish);
      page.once("did-navigate", finish);
      page.once("render-process-gone", finish);
      try { page.send("files.flush", ticket); }
      catch { finish(); }
    });
  }
  private closeSeals = new WeakMap<WebContents, {id:number; action:LeaveAction; until:number; discarded:QuitEntry[]}>();
  onInventory?: (entries: QuitEntry[], evidence: InventoryEvidence | undefined, pages: QuitEntry[]) => void;
  private pageLabel(page: WebContents) {
    const id = page.id ? " #" + page.id : "";
    const title = !page.isDestroyed() && !page.isCrashed?.() && page.getTitle?.();
    return "Scheda File" + id + (title ? " · " + title : "");
  }
  private generation(page: WebContents) {
    let generation = this.generations.get(page);
    if (!generation) this.generations.set(page, generation = randomUUID());
    return generation;
  }
  private pendingPage(page: WebContents): QuitEntry {
    return { owner: "page", generation: this.generation(page), revision: this.revisions.get(page) ?? 0,
      tabId: this.host()?.workspaceTab?.(page), pageLabel: this.pageLabel(page), path: "Scheda File senza conferma", status: "unconfirmed" };
  }
  private entries(page: WebContents, files: string[], docs: DirtyDocument[]): QuitEntry[] {
    const prior = this.held.get(page)?.entries ?? [];
    return files.map((path, i) => {
      const doc = docs[i]!;
      const previous = prior.find(e => e.owner === doc.owner && e.revision === doc.revision && e.path === path &&
        (typeof e.digest !== "object" || !doc.file || sameFile(e.digest.file,doc.file)));
      const value = doc.bytes === undefined ? undefined : "sha256:" + createHash("sha256").update(doc.bytes).digest("hex");
      const file = doc.file;
      const scoped = file && typeof file.cwd === "string" && typeof file.path === "string" &&
        isAbsolute(file.cwd) && !isAbsolute(file.path) && absoluteName(file) === path;
      const entry: QuitEntry = { owner: doc.owner, generation: this.generation(page),
        revision: doc.revision, tabId: this.host()?.workspaceTab?.(page), pageLabel:this.pageLabel(page), path, status: "dirty",
        digest: value === undefined ? previous?.digest : scoped ? {file:{cwd:file.cwd,path:file.path}, value} : value };
      if (previous && previous.digest && digestValue(previous.digest) === digestValue(entry.digest) && this.diskConfirmed.has(previous)) this.diskConfirmed.add(entry);
      return entry;
    });
  }
  private snapshot(pages: Iterable<WebContents>, pending: (page: WebContents) => boolean): QuitEntry[] {
    const entries = [...this.gone.map(entry => this.forcePending && this.unsealedDepartures.has(entry) ? {...entry,status:"unconfirmed" as const} : entry), ...this.writes.entries()];
    for (const page of pages) {
      const owned = this.held.get(page)?.entries ?? [];
      if (!pending(page)) entries.push(...owned);
      else {
        const pageLabel = this.pageLabel(page);
        if (owned.length) entries.push(...owned.map(entry => ({...entry, pageLabel, status:"unconfirmed" as const})));
        else entries.push({...this.pendingPage(page), pageLabel});
      }
    }
    return entries;
  }
  private retirement(page:WebContents) {
    const generation = this.generation(page);
    const clean = !this.gone.some(entry => entry.generation === generation);
    return {kind:"retired" as const, generation, revision:this.revisions.get(page) ?? 0, clean};
  }
  private inventory(evidence?: InventoryEvidence) {
    if (!this.onInventory) return;
    const pages = this.ownerPages();
    const pending = (page: WebContents) => this.unconfirmed.has(page) ||
      (this.forcePending !== undefined && (!this.held.has(page) || this.forcePending.has(page)));
    this.onInventory(this.snapshot(pages, pending), evidence, pages.map(page => this.pendingPage(page)));
  }
  readVersion?: (file:SaveFile, signal:AbortSignal, checkKey:string) => Promise<string | null>;

  connectCore(core: {url:string; token:string}) {
    this.readVersion = async (file, signal, checkKey) => {
      const response = await fetch(new URL("/rpc", core.url), {
        method: "POST",
        headers: {authorization: `Bearer ${core.token}`, "content-type": "application/json"},
        body: JSON.stringify({method:"files.savedDigest", cwd:file.cwd, path:file.path, checkKey}),
        signal,
      });
      if (!response.ok) return null;
      const {result} = await response.json();
      return typeof result === "string" && /^sha256:[0-9a-f]{64}$/.test(result) ? result : null;
    };
  }

  private async checkDepartures(ticket:Ticket, extra:SaveFile[], signal?:AbortSignal) {
    const read = this.readVersion;
    const candidates = this.gone.filter(entry => typeof entry.digest === "object");
    const paths = new Map<string,SaveFile>();
    for (const file of [...extra, ...candidates.flatMap(e => typeof e.digest === "object" ? [e.digest.file] : [])])
      paths.set(JSON.stringify([file.cwd,file.path]),file);
    if (!read || !paths.size || signal?.aborted) return;
    const checked = ticket.checked ??= new Set();
    const checkKey = ticket.checkKey ??= randomUUID();
    const end = Math.min(ticket.decisionEnd, performance.now() + RECEIPT_WAIT_MS);
    if (performance.now() >= end) return;
    const controller = new AbortController();
    const stop = () => controller.abort();
    signal?.addEventListener("abort",stop,{once:true});
    const timer = setTimeout(stop, Math.max(0,end-performance.now()));
    const queue = paths.entries();
    const checkNext = async () => {
      for (const [key,file] of queue) {
        if (controller.signal.aborted || performance.now() >= end) return;
        if (checked.has(key)) continue;
        checked.add(key);
        try {
          const value = await read(file,controller.signal,checkKey);
          if (!value || controller.signal.aborted || performance.now() >= end) continue;
          const matches = candidates.filter(({digest}) => typeof digest === "object" && digest.value === value &&
            sameFile(digest.file,file));
          this.gone = this.gone.filter(entry => !matches.includes(entry));
          this.inventory(ticket.attemptId > 0 ? {kind:"checked",attemptId:ticket.attemptId,path:absoluteName(file),digest:{file,value},entries:matches} : undefined);
        } catch { /* A refusal keeps the revision named. */ }
      }
    };
    try {
      await Promise.race([new Promise<void>(done => controller.signal.addEventListener("abort", () => done(), {once:true})),
        Promise.all([checkNext(),checkNext()])]);
    } finally {
      stop();
      clearTimeout(timer);
      signal?.removeEventListener("abort",stop);
    }
  }
  private track(page: WebContents, entries: QuitEntry[]) {
    const previous = this.held.get(page);
    if (previous) {
      previous.entries = entries;
      return;
    } else {
      const retire = () => {
        this.localPrompts.get(page)?.abort();
        const permit = this.closeSeals.get(page);
        const held = this.held.get(page)?.entries ?? [];
        const discarded = permit && performance.now() <= permit.until ?
          held.filter(entry => permit.discarded.some(e => sameRevisions([entry], [e]))) : [];
        const retired = held.filter(entry => !discarded.includes(entry));
        const missing = this.forcePending?.has(page);
        const candidates = retired.length ? retired : this.unconfirmed.has(page) || missing ? [this.pendingPage(page)] : [];
        for (const entry of candidates) {
          if (this.diskConfirmed.has(entry)) continue;
          const departed: QuitEntry = {...entry, status:"closed", closed:true};
          this.gone.push(departed);
          if (missing) this.unsealedDepartures.add(departed);
        }
        const retirement = this.retirement(page);
        this.owners.delete(page);
        this.ownerSequence.delete(page);
        page.off("destroyed", retire);
        page.off("did-navigate", retire);
        page.off("render-process-gone", retire);
        this.held.delete(page);
        this.forcePending?.delete(page);
        this.closeSeals.delete(page);
        this.generations.delete(page);
        this.unconfirmed.delete(page);
        this.revisions.set(page, (this.revisions.get(page) ?? 0) + 1);
        if (discarded.length) this.inventory({kind:"discarded", entries:discarded});
        this.inventory(retirement);
        this.notifyAttempt?.(page);
      };
      this.held.set(page,{entries,retire});
      page.once("destroyed",retire);
      page.once("did-navigate",retire);
      page.once("render-process-gone",retire);
    }
  }
  private paths(page: WebContents) { return this.held.get(page)?.entries.map(e => e.path); }
  private revisions = new WeakMap<WebContents, number>();
  private notifyWrites?: () => void;
  readonly writes = new ChosenWrites(() => !!this.activeSeal || (this.standaloneSeal?.mode === "flush-only" && performance.now() < this.standaloneSeal.end), () => { this.notifyWrites?.(); this.inventory(); }, () => this.activeSeal?.mode === "force-seal");
  private lease?: ReturnType<typeof setTimeout>;
  private proposal?: { id:number; entries:QuitEntry[]; pages:Map<WebContents,number>; accepted:boolean };
  committed(id: number): Extract<HelperToShell, {type:"quit.committed"}> {
    const seal = this.activeSeal;
    const proposal = this.proposal;
    const pages = this.ownerPages();
    const entries = this.snapshot(pages, page => this.unconfirmed.has(page));
    const accepted = seal?.mode === "ordinary" && !seal.shellDisconnected && seal.attemptId === id && performance.now() < seal.decisionEnd &&
      proposal?.id === id && proposal.pages.size === pages.length && pages.every(page => proposal.pages.get(page) === (this.revisions.get(page) ?? 0)) &&
      sameRevisions(proposal.entries, entries) && !this.writes.busy;
    if (accepted) proposal.accepted = true;
    else this.releaseUncommitted(id);
    return {type:"quit.committed", attemptId:id, accepted, entries};
  }
  private latestAttempt = 0;
  private closeTicket = 0;
  readonly standaloneTeardownMs = 8000;
  private standaloneSeal?: Ticket;
  private localPrompts = new WeakMap<WebContents,AbortController>();
  private localActions = new Set<AbortController>();

  cancelLocalActions() {
    for (const action of this.localActions) action.abort();
  }

  // A page may disappear while its Electron sheet is still alive. A late
  // button response from that sheet cannot authorize a replacement page.
  private async pagePrompt<T>(pages:WebContents[], action:AbortController, show:()=>Promise<T>) {
    const cancel = () => action.abort();
    for (const page of pages) {
      this.localPrompts.set(page, action);
      page.once("did-navigate", cancel);
      page.once("destroyed", cancel);
      page.once("render-process-gone", cancel);
    }
    let onAbort: (() => void) | undefined;
    try {
      if (action.signal.aborted || pages.some(page => page.isDestroyed() || page.isCrashed?.())) return;
      const cancelled = new Promise<undefined>(resolve => {
        onAbort = () => resolve(undefined);
        action.signal.addEventListener("abort", onAbort, {once:true});
      });
      return await Promise.race([cancelled, show()]);
    } catch (error) {
      if (!action.signal.aborted) throw error;
    } finally {
      if (onAbort) action.signal.removeEventListener("abort", onAbort);
      for (const page of pages) {
        page.off("did-navigate", cancel);
        page.off("destroyed", cancel);
        page.off("render-process-gone", cancel);
        if (this.localPrompts.get(page) === action) this.localPrompts.delete(page);
      }
    }
  }

  private activeSeal?: Ticket;
  private lastQuestionRelease = 0;
  private question?: {id:number; ended:AbortController};
  get shellOwnsQuestion() { return !!this.question; }

  private ownQuestion(id:number) {
    if (this.question?.id === id) return;
    this.question?.ended.abort();
    this.question = {id, ended:new AbortController()};
    this.cancelLocalActions();
  }
  private endQuestion() {
    this.question?.ended.abort();
    this.question = undefined;
  }
  shellDisconnected() {
    // EOF starts teardown. Aborting the collection closes its sheets, while
    // the original ticket still protects current and newly registering pages.
    if (this.activeSeal) this.activeSeal.shellDisconnected = true;
    this.endQuestion();
    this.abortAttempt?.abort();
    this.cancelLocalActions();
  }
  // AppKit can keep a sheet open after all editing leases have ended.
  awaitQuestion(id:number) {
    if (id < this.latestAttempt || id <= this.lastQuestionRelease) return;
    this.latestAttempt = id;
    this.ownQuestion(id);
    if (this.activeSeal) {
      this.abortAttempt?.abort();
      this.release(this.activeSeal.attemptId);
    }
  }
  standaloneTeardownRemaining() {
    return Math.min(this.standaloneTeardownMs, Math.max(0,
      (this.standaloneSeal?.end ?? Infinity) - performance.now()));
  }
  private recipients = new WeakMap<WebContents, number>();
  private abortAttempt?: AbortController;
  private notifyAttempt?: (page: WebContents) => void;
  private settling?: Promise<boolean>;
  private leaving = new WeakSet<WebContents>();
  /** The whole app has committed to teardown. A page-local close never sets this. */
  ending = false;
  constructor(private host: () => AppHost | undefined) {}
  /** Only the local core's startup receipt ids: a helper reconnect must not
   * offer another window a draft which is still being saved. */
  async recover(ids: string[] | null) {
    const drafts = recoveredFileSaves(actor());
    const host = this.host();
    if (!host) return;
    if (!ids) {
      await dialogs.message(host, { type: "warning", message: t("desktop.unsaved.cannotCheck"), detail: drafts.directory });
      return;
    }
    for (const id of ids) {
      try {
        const draft = await drafts.read(id);
        if (!draft) continue;
        const { response } = await dialogs.message(host, {
          type: "warning", message: t("desktop.unsaved.unconfirmed"),
          detail: t("desktop.unsaved.unconfirmedDetail", { target: draft.target, file: draft.file }),
          buttons: [t("desktop.unsaved.keepForLater"), t("desktop.unsaved.saveCopy"), t("desktop.unsaved.alreadyRecovered")],
          defaultId: 0, cancelId: 0,
        });
        if (response === 1) {
          const saved = await this.writes.run(draft.target, async (admit, rename, check) => {
            const choice = await dialogs.save(host, {
              defaultPath: basename(draft.target) + ".recuperato", properties: ["createDirectory"],
              message: t("desktop.unsaved.chooseRecovery"),
            });
            if (choice.canceled || !choice.filePath) return false;
            check();
            rename(choice.filePath);
            await saveChosenFile(actor(), choice.filePath, draft.text, admit, true);
            return true;
          });
          if (!saved) continue;
        }
        if (response === 1 || response === 2) await drafts.discard(id);
      } catch (error) {
        await dialogs.message(host, { type: "warning", message: t("desktop.unsaved.copyKept"), detail: `${drafts.directory}\n${String(error)}` });
      }
    }
  }
  get count() { return (this.host()?.pages() ?? []).reduce((n, page) => n + (this.paths(page)?.length ?? 0), 0); }

  installIpc() {
    const register = (event: Electron.IpcMainEvent, id:unknown, open:unknown, sequence:unknown) => {
      event.returnValue = null;
      const page = event.sender;
      if (!this.host()?.owns(page) || page.isDestroyed() || (event.senderFrame && event.senderFrame !== page.mainFrame) ||
          typeof id !== "string" || typeof open !== "boolean" || typeof sequence !== "number" ||
          !Number.isSafeInteger(sequence) || sequence < 1) return;
      // Registration and its fallback share one sequence. A delayed open must
      // not re-register a document this preload has already closed.
      if (sequence < (this.ownerSequence.get(page) ?? 0)) {
        event.returnValue = "registered";
        return;
      }
      this.ownerSequence.set(page, sequence);
      const owners = this.owners.get(page) ?? new Set<string>();
      this.owners.set(page, owners);
      const changed = owners.has(id) !== open;
      if (open) owners.add(id); else owners.delete(id);
      this.track(page, this.held.get(page)?.entries ?? []);
      if (changed) {
        this.revisions.set(page, (this.revisions.get(page) ?? -1) + 1);
        this.inventory(this.hasDocument(page) ? undefined : this.retirement(page));
        this.notifyAttempt?.(page);
      }
      event.returnValue = (open && this.inherited(page)) || "registered";
    };
    ipcMain.on("files.owner", register);
    ipcMain.on("files.quitSeal", (event, id?:unknown, open?:unknown, sequence?:unknown) => {
      if (id !== undefined) register(event, id, open, sequence);
      else event.returnValue = this.inherited(event.sender);
    });
    ipcMain.on("files.saved", (event, value: unknown) => {
      if (!this.host()?.owns(event.sender) || (event.senderFrame && event.senderFrame !== event.sender.mainFrame)) return;
      const evidence = diskEvidenceSchema.safeParse(value);
      if (!evidence.success) return;
      const {owner,revision,path,digest} = evidence.data;
      const entries = this.held.get(event.sender)?.entries ?? [];
      const entry = entries.find(e => e.owner === owner && e.revision === revision && e.path === path && digestValue(e.digest) === digest);
      if (!entry) return;
      const written = evidence.data.source === "write";
      if (written) this.diskConfirmed.add(entry);
      // A current matching read can answer the transient page warning. Only
      // the owner's write acknowledgement can settle a still-dirty retirement.
      if (entries.every(e => e === entry || this.diskConfirmed.has(e))) this.unconfirmed.delete(event.sender);
      this.inventory(written ? {kind:"saved",entry} : undefined);
    });
    ipcMain.on("files.unsaved", (event, files: unknown, docs: DirtyDocument[] = []) => {
      if (!this.host()?.owns(event.sender) || event.sender.isDestroyed() || (event.senderFrame && event.senderFrame !== event.sender.mainFrame) || !fileNames(files)) return;
      if (!validDocuments(files, docs)) return;
      this.revisions.set(event.sender, (this.revisions.get(event.sender) ?? 0) + 1);
      if (!files.length) this.unconfirmed.delete(event.sender);
      else if (this.activeSeal) this.unconfirmed.add(event.sender);
      this.set(event.sender, files, docs, true);
    });
  }

  private set(page: WebContents, files: string[], docs: DirtyDocument[] = [], advanced = false) {
    const owned = this.hasDocument(page);
    const entries = this.entries(page, files, docs);
    const cleaned = (this.held.get(page)?.entries ?? []).filter(old => !entries.some(e => e.owner === old.owner));
    this.track(page, entries);
    if (cleaned.length) {
      if (!advanced) this.revisions.set(page, (this.revisions.get(page) ?? 0) + 1);
      this.inventory({kind:"clean", generation:this.generation(page), revision:this.revisions.get(page)!, entries:cleaned});
    }
    if (owned && !this.hasDocument(page)) this.inventory(this.retirement(page));
    else if (!cleaned.length) this.inventory();
    this.notifyAttempt?.(page);
  }

  /** Guard a standalone window close or a renderer-vetoed reload. Navigation keeps the entry-point filter. */
  guardWindow(window: BrowserWindow, allowed: (url:string) => boolean, navigate: (url:string) => Promise<void>) {
    const page = window.webContents;

    this.inventory();
    let pending: LeaveAction | undefined;
    const leave = async (action: Exclude<LeaveAction,"quit">, next?: string) => {
      if (pending) return;
      pending = action;
      let permit: ReturnType<typeof this.closeSeals.get>;
      let failed = false;
      let ownsOperation = false;
      try {
        if (!await this.settle(action, [page]) || page.isDestroyed()) return;
        this.leaving.add(page);
        ownsOperation = true;
        permit = this.closeSeals.get(page);
        if (action === "close") window.destroy();
        else {
          let timer:ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([navigate(next ?? page.getURL()), new Promise<void>(resolve => {
              timer = setTimeout(() => {
                try {
                  if (!page.isDestroyed() && this.closeSeals.get(page) === permit) {
                    failed = true;
                    page.stop();
                  }
                } catch { failed = true; }
                finally { resolve(); }
              }, Math.max(0, (permit?.until ?? performance.now()+RECEIPT_WAIT_MS)-performance.now()));
            })]);
          } finally { clearTimeout(timer); }
        }
      } catch { failed = true; } finally {
        if (permit !== undefined && this.closeSeals.get(page) === permit) {
          this.releasePage(page, permit.id);
          this.closeSeals.delete(page);
        }
        let retry = false;
        try {
          const host = this.host();
          if (failed && host && !page.isDestroyed()) {
            const controller = new AbortController();
            this.localActions.add(controller);
            try {
              const answer = await this.pagePrompt([page], controller, () => dialogs.message(host, {
                type:"warning", message:t("desktop.unsaved.operationFailed"), detail:this.pageLabel(page),
                buttons:[t("common.cancel"), t("common.retry")], defaultId:0, cancelId:0, signal:controller.signal,
              }));
              retry = answer?.response === 1;
            } finally { this.localActions.delete(controller); controller.abort(); }
          }
        } finally {
          if (ownsOperation) this.leaving.delete(page);
          pending = undefined;
        }
        if (retry) void leave(action, next);
      }
    };
    window.on("close", event => {
      if (this.ending) return;
      event.preventDefault();
      void leave("close");
    });
    page.on("will-navigate", (event, url) => {
      if (!allowed(url)) event.preventDefault();
    });
    page.on("will-prevent-unload", event => {
      const permit = this.closeSeals.get(page);
      if (this.ending || (pending === "reload" && permit?.action === "reload" && permit.until > performance.now()) || !this.hasDocument(page)) event.preventDefault();
      else void leave("reload").catch(() => console.warn("Document reload did not complete"));
    });
  }

  private async flush(pages: WebContents[], attempt: Ticket, signal: AbortSignal | undefined,
    receipt: (page: WebContents, seal?: SealReceipt, applied?:boolean) => void) {
    const ticket = randomUUID();
    await Promise.all(pages.map(page => new Promise<void>(resolve => {
      const generation = this.generation(page);
      const revision = this.revisions.get(page);
      let sealedRevision: number | undefined;
      const sealed = (event: Electron.IpcMainEvent, answer: unknown, seal?: SealReceipt) => {
        if (answer === ticket && event.sender === page && seal?.attemptId === attempt.attemptId
            && Number.isSafeInteger(seal.revision) && seal.revision >= 0)
          sealedRevision ??= seal.revision;
      };
      const finish = (seal?: SealReceipt, applied = false) => {
        clearTimeout(timer);
        ipcMain.off("files.flushed", reply);
        ipcMain.off("files.sealed", sealed);
        page.off("destroyed", failed);
        signal?.removeEventListener("abort", failed);
        page.off("did-navigate", failed);
        page.off("render-process-gone", failed);
        receipt(page, seal, applied);
        resolve();
      };
      const failed = () => finish();
      const reply = (event: Electron.IpcMainEvent, answer: unknown, files: unknown, seal?: SealReceipt, docs: DirtyDocument[] = [], admitted?: number) => {
        if (event.sender !== page || answer !== ticket ||
            (event.senderFrame && event.senderFrame !== page.mainFrame)) return;
        if (performance.now() >= attempt.decisionEnd || this.generation(page) !== generation) return failed();
        if (seal?.attemptId !== attempt.attemptId || sealedRevision === undefined || seal.revision !== sealedRevision) return;
        if (!fileNames(files) || !validDocuments(files, docs)) return failed();
        if (admitted !== undefined && seal && seal.revision !== admitted) return failed();
        // A dirty report since dispatch is more recent evidence than this pass
        // can certify. Leave it in place for the next pass.
        const applied = this.revisions.get(page) === revision;
        if (applied) this.set(page, files, docs);
        else if (attempt.attemptId < 0 &&
            !sameRevisions(this.entries(page, files, docs), this.held.get(page)?.entries ?? [])) return failed();
        finish(seal, applied);
      };
      const timer = setTimeout(failed, RECEIPT_WAIT_MS);
      if (page.isDestroyed() || page.isCrashed?.() || signal?.aborted) return failed();
      ipcMain.on("files.flushed", reply);
      ipcMain.on("files.sealed", sealed);
      page.once("did-navigate", failed);
      page.once("render-process-gone", failed);
      page.once("destroyed", failed);
      signal?.addEventListener("abort", failed, {once:true});
      if (this.activeSeal === attempt) this.recipients.set(page, attempt.attemptId);
      try { page.send("files.flush", ticket, pageLease(attempt)); } catch { failed(); }
    })));
  }

  private async ask(host: AppHost, action: LeaveAction, files: string[], signal: AbortSignal) {
    const {response} = await dialogs.message(host, {
      type: "warning",
      message: t("desktop.unsaved.unsavedChanges"),
      detail: t("desktop.unsaved.unsavedDetail", { files: files.join("\n") }),
      buttons: [t("common.cancel"), action === "quit" ? t("desktop.unsaved.quitWithoutSaving") : action === "close" ? t("desktop.unsaved.closeWithoutSaving") : t("desktop.unsaved.reloadWithoutSaving"), t("desktop.unsaved.retrySave")],
      defaultId: 0, focusId: 2, cancelId: 0, discard:true, signal,
    });
    return response === 2 ? "retry" : response === 1;
  }

  /** A helper decision never tears down its own pages. The shell closes the link on allow. */
  async preflight(request: Extract<ShellToHelper,{type:"quit"}>, reply: (state: Extract<HelperToShell,{type:"quit.state"}>) => void,
    sealedPage?: (receipt: Extract<HelperToShell,{type:"quit.sealed"}>) => void) {
    if (request.release) {
      // The release can arrive before a delayed request for the same ticket.
      this.latestAttempt = Math.max(this.latestAttempt, request.attemptId);
      this.lastQuestionRelease = Math.max(this.lastQuestionRelease, request.attemptId);
      if (this.question && this.question.id <= request.attemptId) this.endQuestion();
      if (this.activeSeal?.attemptId === request.attemptId) {
        this.abortAttempt?.abort();
        this.release(request.attemptId);
      } else this.releaseRecipients(request.attemptId);
      return;
    }
    if (request.attemptId <= this.latestAttempt) return;
    if (this.activeSeal) this.release(this.activeSeal.attemptId);
    this.latestAttempt = request.attemptId;
    this.ownQuestion(request.attemptId);
    clearTimeout(this.lease);
    this.proposal = undefined;
    const start = performance.now();
    const decisionEnd = start + Math.min(request.decisionMs ?? request.durationMs, request.durationMs);
    const ticket: Ticket = {attemptId:request.attemptId, mode:request.mode, checkKey:request.checkKey, decisionEnd, end:start + request.durationMs, durationMs:request.durationMs};
    this.activeSeal = ticket;
    this.forcePending = request.mode === "force-seal" ? new Set() : undefined;
    this.abortAttempt?.abort();
    const controller = new AbortController();
    this.abortAttempt = controller;
    const signal = controller.signal;
    const host = this.host();
    const pages = () => this.ownerPages();
    for (const [page, owner] of this.held) if (!pages().includes(page)) owner.retire();
    for (const page of pages()) {
      this.track(page, this.held.get(page)?.entries ?? []);
      this.unconfirmed.add(page);
      this.forcePending?.add(page);
    }
    const force = request.mode === "force-seal";
    const current = () => !signal.aborted && performance.now() < decisionEnd;
    let allowed = false;
    let lastPending: string | undefined;
    let waiting: (() => void) | undefined;
    const outstanding = new Set(pages());
    const certified = new Set<WebContents>();
    const snapshot = () => this.snapshot(outstanding, page => !certified.has(page));
    const say = (state: "pending" | "allow" | "cancel", entries: QuitEntry[], confirmed = false) => {
      if (signal.aborted || (state !== "pending" && !current())) return;
      if (state === "pending") {
        const key = JSON.stringify([entries, confirmed]);
        if (lastPending === key) return;
        lastPending = key;
      }
      if (state === "allow") {
        allowed = true;
        if (request.mode === "ordinary") this.proposal = {id:request.attemptId, entries, pages:new Map(pages().map(page => [page, this.revisions.get(page) ?? 0])), accepted:false};
      }
      const gone = entries.filter(e => e.closed || e.status === "closed").map(e => e.path);
      reply({type:"quit.state", attemptId:request.attemptId, state, entries, ...(state === "allow" ? {pages:pages().map(page => this.pendingPage(page))} : {}), files:entries.map(e => e.path),
        ...(gone.length ? {gone} : {}), ...(confirmed ? {confirmed:true} : {})});
    };
    const remember = (page: WebContents) => {
      if (pages().includes(page)) outstanding.add(page);
      else outstanding.delete(page);
      say("pending", snapshot());
      waiting?.();
    };
    this.notifyWrites = () => { say("pending", snapshot()); waiting?.(); };
    this.notifyAttempt = page => {
      certified.delete(page);
      if (pages().includes(page)) this.forcePending?.add(page);
      remember(page);
    };
    say("pending",snapshot());
    const timer = setTimeout(() => {
      controller.abort();
      this.releaseUncommitted(request.attemptId);
    }, Math.max(0,decisionEnd - performance.now()));
    this.expireAt(request.attemptId, ticket.end);
    try {
      // Even an expired force request closes admission immediately. No extra
      // flush pass or decision time is granted after the original cutoff.
      let firstPass = true;
      while (current() || (force && firstPass && !signal.aborted)) {
        firstPass = false;
        const held = pages();
        const revisions = new Map(held.map(page => [page,this.revisions.get(page)]));
        const unchanged = () => {
          const now = pages();
          return now.length === revisions.size &&
            now.every(page => revisions.has(page) && revisions.get(page) === this.revisions.get(page));
        };
        for (const page of held) {
          if (outstanding.has(page)) continue;
          this.track(page, this.held.get(page)?.entries ?? []);
          this.unconfirmed.add(page);
          remember(page);
        }
        const silent = new Set<WebContents>();
        await this.flush(held, ticket, signal, (page, seal, applied) => {
          // A clean transition returned by this flush is part of its receipt.
          if (applied) revisions.set(page, this.revisions.get(page));
          if (seal) { certified.add(page); this.unconfirmed.delete(page); this.forcePending?.delete(page); }
          else { certified.delete(page); silent.add(page); }
          remember(page);
          if (seal && current() && pages().includes(page) && applied) {
            sealedPage?.({type:"quit.sealed", attemptId:request.attemptId,
              page:this.pendingPage(page), entries:this.held.get(page)?.entries ?? []});
          }
        });
        if (this.readVersion && (this.gone.length || request.checkPaths?.length))
          await this.checkDepartures(ticket, request.checkPaths ?? [], signal);
        if (!current()) return;
        if (request.mode === "ordinary" && pages().some(page => silent.has(page))) {
          const entries = snapshot();
          reply({type:"quit.state", state:"pending", stalled:true, attemptId:request.attemptId, entries, files:entries.map(e => e.path)});
          return;
        }
        if (!unchanged()) continue;
        const files = snapshot();
        const allReceipts = [...outstanding.keys()].every(page => certified.has(page));
        say("pending", files, allReceipts);
        const sealed = !this.writes.busy && allReceipts;
        if (force && allReceipts) { say("allow", files, true); return; }
        if (sealed && !files.length) { say("allow", [], true); return; }
        if (sealed && request.mode === "ordinary" && host) {
          const discard = await this.ask(host,"quit",files.map(entry => entry.status === "closed" ? entry.path + " (scheda chiusa)" : entry.path),signal);
          if (!current()) return;
          if (discard === "retry") continue;
          if (!discard) {
            if (this.question?.id === request.attemptId) this.endQuestion();
            say("cancel", snapshot());
            return;
          }
          // The sheet covers the revisions it displayed, including each retired owner.
          if (!unchanged() || this.writes.busy || JSON.stringify(snapshot()) !== JSON.stringify(files)) continue;
          say("allow", files, true);
          return;
        }
        // A conflict needs new input. A renderer notification wakes this pass;
        // at the deadline the shell already holds the latest pending filenames.
        await new Promise<void>(resolve => {
          const wake = () => {
            signal.removeEventListener("abort",wake);
            resolve();
          };
          waiting = wake;
          signal.addEventListener("abort",wake,{once:true});
        });
        waiting = undefined;
      }
    } finally {
      if (!allowed || request.mode !== "ordinary") clearTimeout(timer);
      if (this.abortAttempt === controller) {
        this.abortAttempt = undefined;
        this.notifyAttempt = undefined;
        this.notifyWrites = undefined;
        if (!allowed) this.releaseUncommitted(request.attemptId);
      }
    }
  }

  private inherited(page?:WebContents) {
    const now = performance.now();
    const native = this.activeSeal && now < this.activeSeal.end ? this.activeSeal : undefined;
    const local = this.standaloneSeal && now < this.standaloneSeal.end ? this.standaloneSeal : undefined;
    if (native && page) this.recipients.set(page, native.attemptId);
    if (native && local) return [pageLease(native), pageLease(local)];
    const seal = native ?? local;
    return seal ? pageLease(seal) : null;
  }

  private expireAt(id:number, until:number) {
    clearTimeout(this.lease);
    this.lease = setTimeout(() => this.release(id, false), Math.max(0, until-performance.now()));
  }

  private releasePage(page: WebContents, id: number) {
    if (page.isDestroyed()) return;
    try { page.send("files.release", id); }
    catch (error) { console.warn("Could not release editor page", id, error); }
  }

  // A release can arrive after our timer, while a delayed preload delivery
  // still holds its lease. Keep recipient history for the life of each page.
  private releaseRecipients(id:number) {
    for (const page of this.host()?.pages() ?? []) {
      if ((this.recipients.get(page) ?? 0) >= id) this.releasePage(page, id);
    }
  }

  private releaseUncommitted(id: number) {
    const ticket = this.activeSeal;
    if (ticket?.attemptId === id && ticket.mode === "ordinary" && !ticket.shellDisconnected && !this.proposal?.accepted)
      this.release(id);
  }

  private release(id: number, notify = true) {
    if (this.activeSeal?.attemptId !== id) return;
    clearTimeout(this.lease);
    this.activeSeal = undefined;
    this.forcePending = undefined;
    this.proposal = undefined;
    this.writes.release();
    this.unconfirmed = new WeakSet();
    if (notify) this.releaseRecipients(id);
  }

  private helperShutdown?: Promise<boolean>;
  private quietExitReady = false;
  get quietExitInProgress() { return !!this.helperShutdown && !this.quietExitReady; }
  finishHelperExit() {
    this.reportHelperExit(true);
    this.quietExitReady = true;
    this.ending = true;
  }
  private exitReceipts = new WeakMap<WebContents,{generation:string;revision:number | undefined}>();
  reportHelperExit(log:boolean) {
    const pages = this.ownerPages();
    const entries = this.snapshot(pages, page => {
      const receipt = this.exitReceipts.get(page);
      return !receipt || receipt.generation !== this.generation(page) || receipt.revision !== this.revisions.get(page);
    });
    this.onInventory?.(entries, undefined, pages.map(page => this.pendingPage(page)));
    if (log) for (const entry of entries)
      console.warn("Helper exit with unconfirmed file", entry.path, entry.pageLabel ?? entry.owner);
  }

  private async flushForHelperExit() {
    const start = performance.now();
    const ticket:Ticket = {attemptId:--this.closeTicket, mode:"flush-only", durationMs:this.standaloneTeardownMs,
      decisionEnd:start + RECEIPT_WAIT_MS, end:start + this.standaloneTeardownMs};
    this.standaloneSeal = ticket;
    await Promise.all([
      this.writes.drain(ticket.end),
      this.flush(this.ownerPages(), ticket, undefined, (page, receipt) => {
        if (receipt) this.exitReceipts.set(page, {generation:this.generation(page),revision:this.revisions.get(page)});
      }),
    ]);
    this.reportHelperExit(false);
    return true;
  }

  settle(operation: LeaveAction | "helper-exit", pages?: WebContents[]) {
    // The shell keeps its question even after the editing lease expires.
    if (operation === "helper-exit" && (this.question || this.helperShutdown))
      return this.helperShutdown ??= this.flushForHelperExit();
    // Outside a shell attempt the usual local Close/Reload decision finishes first.
    const local = operation === "helper-exit" ? [...this.localActions] : [];
    const action = operation === "helper-exit" ? "quit" : operation;
    if (operation === "quit") this.cancelLocalActions();
    const host = this.host();
    if (!host) return Promise.resolve(true);
    const owners = () => (pages ?? host.pages()).filter(page => {
      if (page.isDestroyed() || page.isCrashed?.()) { this.held.get(page)?.retire(); return false; }
      return this.hasDocument(page);
    });
    const otherEntries = () => action === "quit" && !pages ? [...this.gone, ...this.writes.entries()] : [];
    if (!owners().length && (action !== "quit" || otherEntries().length)) {
      const remaining = otherEntries();
      if (!remaining.length) return Promise.resolve(true);
      if (!host.pages().some(page => !page.isDestroyed() && !page.isCrashed?.())) {
        const report = () => {
          for (const entry of otherEntries()) console.warn("Quit without a window: unconfirmed file", entry.path, entry.pageLabel ?? entry.owner);
          return true;
        };
        if (!this.readVersion || !this.gone.length) return Promise.resolve(report());
        const end = performance.now() + RECEIPT_WAIT_MS;
        return this.checkDepartures({attemptId:--this.closeTicket, mode:"flush-only", durationMs:RECEIPT_WAIT_MS,
          decisionEnd:end, end}, []).then(report);
      }
    }
    if (!pages && this.settling) return this.settling;

    const controller = new AbortController();
    if (operation !== "quit") this.localActions.add(controller);
    const reserved = new Set<WebContents>();
    const priorQuit = this.settling;
    const run = async () => {
      for (const other of local) {
        const wait = AbortSignal.any([other.signal, controller.signal]);
        if (!wait.aborted) await new Promise<void>(done => wait.addEventListener("abort", () => done(), {once:true}));
      }
      if (action !== "quit" && priorQuit && await priorQuit) return false;
      const checked = new Set<string>();
      const checkKey = randomUUID();
      let approved:QuitEntry[] | undefined;
      let approvedMissing: string[] = [];
      for (;;) {
        if (controller.signal.aborted) return false;
        // Editing can reopen while AppKit still owns the discard question.
        while (operation !== "quit" && this.question) {
          const signal = AbortSignal.any([this.question.ended.signal, controller.signal]);
          await new Promise<void>(done => signal.addEventListener("abort", () => done(), {once:true}));
          if (controller.signal.aborted) return false;
        }
        if (controller.signal.aborted) return false;
        const asked = owners();
        if (action !== "quit" && asked.some(page => !reserved.has(page) && this.leaving.has(page))) return false;
        if (action !== "quit") for (const page of asked) {
          reserved.add(page);
          this.leaving.add(page);
        }
        const end = performance.now() + RECEIPT_WAIT_MS;
        const teardown = action === "quit" ? this.standaloneTeardownMs : 0;
        const seal: Ticket = {attemptId: --this.closeTicket, mode:"ordinary", decisionEnd:end, checked, checkKey,
          end:end+teardown, durationMs:RECEIPT_WAIT_MS+teardown};
        if (action === "quit") this.standaloneSeal = seal;
        const certified = new Set<WebContents>();
        let authorized = false;
        try {
          await this.flush(asked, seal, controller.signal, (page, receipt) => {
            if (receipt) certified.add(page);
          });
          if (controller.signal.aborted) return false;
          if (action === "quit" && this.readVersion && this.gone.length)
            await this.checkDepartures(seal, [], controller.signal);
          if (controller.signal.aborted) return false;
          const live = asked.filter(page => {
            if (!page.isDestroyed() && !page.isCrashed?.()) return true;
            this.held.get(page)?.retire();
            return false;
          });
          const missing = live.filter(page => !certified.has(page) || performance.now() >= seal.decisionEnd);
          const entries = (page: WebContents) => this.held.get(page)?.entries ?? [];
          const others = otherEntries();
          const shown = [...others, ...live.flatMap(entries)];
          const generations = new Map(live.map(page => [page, this.generation(page)]));
          const sameOwners = () => owners().every(page => generations.get(page) === this.generation(page));
          if (!sameOwners() && !missing.length) continue;
          if (shown.length || missing.length) {
            const revisions = new Map(live.map(page => [page, this.revisions.get(page)]));
            const unknown = new Set(missing);
            const names = [
              ...others.map(e => e.status === "closed" ? e.path + " (scheda chiusa)" : e.path),
              ...live.filter(page => !unknown.has(page)).flatMap(page => entries(page).map(e => e.path)),
            ];
            for (const page of missing) {
              const known = this.paths(page)?.join(", ");
              names.push(this.pageLabel(page) + " senza conferma" + (known ? " · " + known : "") + ". Proseguendo rinunci anche alle modifiche ancora in memoria.");
            }
            const missingGenerations = missing.map(page => this.generation(page));
            const sameMissing = approvedMissing.length === missing.length &&
              missingGenerations.every(generation => approvedMissing.includes(generation));
            const alreadyApproved = approved && sameMissing && sameRevisions(approved, shown);
            const ask = () => this.ask(host, action, names, controller.signal);
            const discard = alreadyApproved || (action === "quit" ? await ask() :
              await this.pagePrompt(live, controller, ask));
            if (controller.signal.aborted || !discard) return false;
            if (discard === "retry") { approved = undefined; continue; }
            approved = shown;
            approvedMissing = missingGenerations;
            // Reading the sheet can outlive its ticket. Collect again before
            // committing; an identical inventory keeps the person's consent.
            if (action === "quit" && !alreadyApproved && performance.now() > seal.decisionEnd) continue;
            // A missing page's memory was named explicitly. For every other
            // live owner consent still needs the revision certified by its lease.
            if (!sameOwners() || !sameRevisions(others, otherEntries()) || owners().some(page => !unknown.has(page) &&
                (performance.now() >= seal.decisionEnd || this.revisions.get(page) !== revisions.get(page)))) continue;
            for (const page of missing) {
              console.warn("Document contents abandoned by consent", this.pageLabel(page),
                [...new Set([...shown.filter(e => e.generation === generations.get(page)), ...entries(page)].map(e => e.path))]);
            }
          }
          for (const page of live) {
            const missingReceipt = missing.includes(page);
            const until = missingReceipt ? performance.now()+RECEIPT_WAIT_MS : seal.decisionEnd;
            this.closeSeals.set(page, {id:seal.attemptId, action, until, discarded:approved ?? []});
            this.unconfirmed.delete(page);
          }
          authorized = true;
          return true;
        } finally {
          if (this.standaloneSeal === seal) {
            if (authorized) setTimeout(() => {
              if (this.standaloneSeal === seal) this.standaloneSeal = undefined;
            }, Math.max(0, seal.end-performance.now())).unref?.();
            else this.standaloneSeal = undefined;
          }
          if (!authorized) for (const page of (action === "quit" ? host.pages() : asked)) this.releasePage(page, seal.attemptId);
        }
      }
    };
    const result = run().finally(() => {
      this.localActions.delete(controller);
      controller.abort();
      for (const page of reserved) this.leaving.delete(page);
    });
    if (pages) return result;
    return this.settling = result.finally(() => { this.settling = undefined; });
  }
}

function digestValue(digest:QuitEntry["digest"]) { return typeof digest === "object" ? digest.value : digest; }
function sameFile(a:SaveFile,b:SaveFile) { return a.cwd === b.cwd && a.path === b.path; }
function absoluteName(file:SaveFile) { return file.cwd.replace(/\/$/,"") + "/" + file.path; }

function fileNames(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(name => typeof name === "string");
}

function validDocuments(files: string[], docs: DirtyDocument[]) {
  return (Array.isArray(docs) && docs.length === files.length && docs.every(d =>
    d && typeof d.owner === "string" && Number.isSafeInteger(d.revision) && d.revision >= 0 &&
    (d.bytes === undefined || typeof d.bytes === "string")));
}


function sameRevisions(shown: QuitEntry[], current: QuitEntry[]) {
  return shown.length === current.length && current.every(entry => shown.some(previous =>
    previous.owner === entry.owner && previous.generation === entry.generation &&
    previous.revision === entry.revision && previous.path === entry.path && previous.status === entry.status));
}

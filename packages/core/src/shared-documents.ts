import {
  applySidebarOp,
  applyWorkspaceOp,
  pruneWorkspace,
  SIDEBAR_REFUSAL_WORDS,
  sidebarOpRefusal,
  sidebarStateSchema,
  SubjectRefusal,
  workspaceFromSaved,
  workspaceStateSchema,
  workspaceToSaved,
  type SidebarOp,
  type SidebarState,
  type WorkspaceDoc,
  type WorkspaceOp,
  type WorkspaceState,
} from "@cadrega/contracts";

/** A page's batch of ops: who sent it, and its number among that page's batches. */
export interface SharedBatch<Op> {
  ops: Op[];
  clientId?: string;
  seq?: number;
}
/** The document at a revision, and the page whose batch made it. */
export interface SharedChange<Doc> {
  doc: Doc;
  revision: number;
  clientId?: string;
}
/** One small file of the data directory (server.ts's jsonFile). */
export interface DocumentFile<T> {
  get(): Promise<T | null>;
  save(value: T): Promise<void>;
}
/** Pages remembered for a batch sent again; a page has a new id each time it loads. */
const PAGES_KEPT = 1000;

/**
 * A document the pages of the window edit at once: the workspace's tabs and
 * panels, the sidebar's arrangement. The core holds it and is its only writer.
 *
 * Pages send batches of ops. The core applies one batch at a time, with the
 * reducer each page already ran on its own copy, writes the file, and only then
 * answers and tells every page the result: a page never sees a revision the
 * disk does not have, and pushes leave in the order of their revisions.
 * Revisions only grow, across restarts of the core too: they start from the
 * clock. A batch carries its page's id and its number among that page's
 * batches, so one sent again after a timeout gets the revision the first made
 * and is not applied twice.
 */
export class SharedDocument<Doc, Op> {
  readonly listeners = new Set<(change: SharedChange<Doc>) => void>();
  private doc: Doc | undefined;
  private revision = Date.now();
  private loading?: Promise<void>;
  private queue: Promise<unknown> = Promise.resolve();
  /** Each page's last batch applied: its number, and the revision it left. */
  private batches = new Map<string, { seq: number; revision: number }>();
  constructor(
    private options: {
      read(): Promise<Doc>;
      write(doc: Doc): Promise<void>;
      apply(doc: Doc, op: Op): Doc;
      /** Why an op is refused on the document as the batch has made it so far: the whole batch is, nothing written. */
      refuse?(doc: Doc, op: Op): Error | undefined;
      /** What a batch leaves behind, as the file will hold it; throws to refuse the batch. */
      settle?(doc: Doc): Doc;
    },
  ) {}
  /** Reads the file once: the core waits for it before it serves any page. */
  load() {
    this.loading ??= this.options.read().then(
      (doc) => {
        this.doc = doc;
      },
      (error) => {
        this.loading = undefined;
        throw error;
      },
    );
    return this.loading;
  }
  /** The document as it is now, once read: what a new connection is told first. */
  current(): SharedChange<Doc> | undefined {
    return this.doc === undefined ? undefined : { doc: this.doc, revision: this.revision };
  }
  async get(): Promise<SharedChange<Doc>> {
    await this.load();
    return { doc: this.doc as Doc, revision: this.revision };
  }
  apply(batch: SharedBatch<Op>): Promise<{ revision: number }> {
    const commit = this.queue.then(() => this.commit(batch));
    this.queue = commit.catch(() => {});
    return commit;
  }
  /** Settles once the batches already sent are written. */
  idle() {
    return this.queue;
  }
  private async commit({ ops, clientId, seq }: SharedBatch<Op>) {
    await this.load();
    const last = clientId && seq !== undefined ? this.batches.get(clientId) : undefined;
    if (last && seq! <= last.seq) return { revision: last.revision };
    const before = this.doc as Doc;
    let doc: Doc = before;
    for (const op of ops) {
      const refused = this.options.refuse?.(doc, op);
      if (refused) throw refused;
      doc = this.options.apply(doc, op);
    }
    const changed = doc !== before;
    if (changed) {
      if (this.options.settle) doc = this.options.settle(doc);
      await this.options.write(doc);
      this.doc = doc;
      this.revision++;
    }
    if (clientId && seq !== undefined) {
      this.batches.delete(clientId);
      this.batches.set(clientId, { seq, revision: this.revision });
      if (this.batches.size > PAGES_KEPT)
        this.batches.delete(this.batches.keys().next().value!);
    }
    if (changed) {
      const change = { doc, revision: this.revision, ...(clientId ? { clientId } : {}) };
      for (const listener of this.listeners) {
        try {
          listener(change);
        } catch {
          // One page's failure must not keep the others behind.
        }
      }
    }
    return { revision: this.revision };
  }
}

/** A file that cannot be read starts the document over, and the next change
 * replaces it: what a renderer's whole save did before the core held it. */
const unreadable = (name: string) => (error: unknown) => {
  console.error(`${name}.json could not be read; starting it over`, error);
  return null;
};

/** The workspace as the core holds it, kept in `workspace.json`. */
export function workspaceDocument(file: DocumentFile<WorkspaceState>) {
  return new SharedDocument<WorkspaceDoc, WorkspaceOp>({
    read: async () => workspaceFromSaved(await file.get().catch(unreadable("workspace"))),
    write: (doc) => file.save(workspaceToSaved(doc)),
    apply: applyWorkspaceOp,
    // Past the cap the oldest chats' tabs go; what is kept must read back as written.
    settle(doc) {
      const kept = pruneWorkspace(doc);
      workspaceStateSchema.parse(workspaceToSaved(kept));
      return kept;
    },
  });
}

/** The sidebar's arrangement as the core holds it, kept in `sidebar.json`. */
export function sidebarDocument(file: DocumentFile<SidebarState>) {
  return new SharedDocument<SidebarState, SidebarOp>({
    read: async () =>
      sidebarStateSchema.parse((await file.get().catch(unreadable("sidebar"))) ?? {}),
    write: (doc) => file.save(doc),
    apply: applySidebarOp,
    // Wire 4: a pin or a save «Per dopo» of an archived chat, and an addition past the limits, are
    // refused with their reason, for every page alike, and leave every flag as it was (the reducer
    // makes them no change; here the batch says why).
    refuse: (doc, op) => {
      const why = sidebarOpRefusal(doc, op);
      return why ? new SubjectRefusal(why, SIDEBAR_REFUSAL_WORDS[why]) : undefined;
    },
    settle: (doc) => sidebarStateSchema.parse(doc),
  });
}

/** The person's words for a save «Per dopo» of a chat it never lists (`laterRefusalOf`), refused by the engine, which knows the chat (contracts `SIDEBAR_REFUSAL_WORDS`). */
export const LATER_UNSAVEABLE_WORDS = SIDEBAR_REFUSAL_WORDS.later_unsaveable;

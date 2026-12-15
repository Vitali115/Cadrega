import { randomUUID } from "node:crypto";
import { copyFile, mkdir, open, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { walletConnectionSchema, type WalletActivity, type WalletConnectionRecord } from "@cadrega/contracts";
import type { WalletSealer } from "./seal";

/** How a connection signed in. Sealed with its tokens: none of it is shown anywhere. */
export type WalletOAuthState = {
  authorizationServerUrl: string;
  /** The registered client belongs to this issuer and is dropped if the server moves to another. */
  issuer: string;
  metadata: Record<string, unknown>;
  client?: Record<string, unknown> & { client_id: string };
  /** A client the person registered by hand: never replaced by a new registration. */
  ownClient?: boolean;
  resource?: string;
  tokens?: { access_token: string; refresh_token?: string; token_type?: string; scope?: string; refreshAt?: number };
};
/** All a connection holds in the clear only in memory. */
export type WalletSecrets = { oauth?: WalletOAuthState; values?: Record<string, string> };

const LIST_VERSION = 1;
const ACTIVITY_KEPT = 500;
const FLUSH_MS = 5000;
const BACKUPS_KEPT_MS = 30 * 24 * 60 * 60_000;

/**
 * The Wallet on disk (docs/wallet.md):
 * - `connections.json`: what a connection is, no value in it;
 * - `sealed/<id>`: its secrets, sealed by the OS store, one file each, so that a
 *   refresh token's rotation rewrites one and a crash loses at most that write;
 * - `activity.json`: which tool was called when, never with what.
 * Secrets stay in memory once unsealed: a tool call must not wait for the
 * desktop process, and each unseal is an IPC round trip.
 */
export class WalletStore {
  private connections = new Map<string, WalletConnectionRecord>();
  private secretGeneration = new Map<string, number>();
  private secretsCache = new Map<string, WalletSecrets>();
  private secretLocks = new Map<string, Promise<unknown>>();
  private writing: Promise<unknown> = Promise.resolve();
  private activityLog: WalletActivity[] = [];
  private flushTimer?: NodeJS.Timeout;
  private dirtyUse = false;
  private dirtyActivity = false;
  private closed = false;

  constructor(
    private directory: string,
    private sealer: WalletSealer,
  ) {}

  /** One record that cannot be read costs that record: the file is copied aside and the others stay. */
  async load() {
    await mkdir(join(this.directory, "sealed"), { recursive: true, mode: 0o700 });
    const file = join(this.directory, "connections.json");
    let raw: string | undefined;
    try {
      raw = await readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (raw !== undefined) {
      let unreadable = false;
      try {
        const { connections } = z.object({ connections: z.array(z.unknown()) }).parse(JSON.parse(raw));
        for (const entry of connections) {
          const connection = walletConnectionSchema.safeParse(entry);
          if (connection.success) this.connections.set(connection.data.id, connection.data);
          else unreadable = true;
        }
      } catch {
        unreadable = true;
      }
      if (unreadable) {
        console.error("Some Wallet connections could not be read; the file is kept aside");
        await copyFile(file, `${file}.unreadable-${Date.now()}`).catch(() => {});
      }
    }
    await this.pruneBackups();
    try {
      const kept = JSON.parse(await readFile(join(this.directory, "activity.json"), "utf8"));
      if (Array.isArray(kept)) this.activityLog = kept.slice(-ACTIVITY_KEPT);
    } catch {
      /* The log is a convenience: without it the Wallet works the same. */
    }
  }

  list() {
    return [...this.connections.values()].sort((a, b) => a.createdAt - b.createdAt);
  }
  get(id: string) {
    return this.connections.get(id);
  }
  bySlug(slug: string) {
    for (const connection of this.connections.values()) if (connection.slug === slug) return connection;
    return undefined;
  }

  private async atomicWrite(file: string, content: string) {
    const temporary = `${file}.${randomUUID()}.tmp`;
    const handle = await open(temporary, "wx", 0o600);
    try {
      try {
        await handle.writeFile(content);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temporary, file);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  }
  /** After close nothing touches the disk: a late answer from a server has nowhere to land. */
  private enqueue(work: () => Promise<unknown>): Promise<void> {
    if (this.closed) return Promise.resolve();
    const next = this.writing.catch(() => {}).then(work).then(() => {});
    this.writing = next;
    return next;
  }
  private writeList() {
    return this.enqueue(() =>
      this.atomicWrite(
        join(this.directory, "connections.json"),
        JSON.stringify({ version: LIST_VERSION, connections: this.list() }, null, 2),
      ),
    );
  }

  /** Checked before it is kept: nothing goes on disk that the next start could not read. */
  async put(connection: WalletConnectionRecord) {
    const checked = walletConnectionSchema.parse(connection);
    this.connections.set(checked.id, checked);
    await this.writeList();
    return checked;
  }
  async update(id: string, change: Partial<WalletConnectionRecord>) {
    const current = this.connections.get(id);
    if (!current) throw new Error("This connection is gone.");
    const next = walletConnectionSchema.parse({ ...current, ...change, updatedAt: Date.now() });
    this.connections.set(id, next);
    await this.writeList();
    return next;
  }
  async remove(id: string) {
    // Gone from the list first: a change already waiting finds nothing to write to.
    this.connections.delete(id);
    await this.secretLocks.get(id)?.catch(() => {});
    this.secretLocks.delete(id);
    this.secretGeneration.set(id, (this.secretGeneration.get(id) ?? 0) + 1);
    this.secretsCache.delete(id);
    this.activityLog = this.activityLog.filter((entry) => entry.connectionId !== id);
    this.dirtyActivity = true;
    await this.writeList();
    await this.enqueue(() => rm(join(this.directory, "sealed", id), { force: true }));
    this.scheduleFlush();
  }

  /** Unsealed once, then from memory. An id is ours: it never comes from outside the store. */
  async secrets(id: string): Promise<WalletSecrets> {
    const cached = this.secretsCache.get(id);
    if (cached) return cached;
    const generation = this.secretGeneration.get(id);
    const path = join(this.directory, "sealed", id);
    let sealed: string;
    try {
      sealed = await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return {};
    }
    const plaintext = await this.sealer.unseal(sealed);
    const secrets = JSON.parse(plaintext) as WalletSecrets;
    if (generation === this.secretGeneration.get(id)) this.secretsCache.set(id, secrets);
    if (!sealed.startsWith("v2-native:") && this.sealer.resealLegacy) {
      // A refused keychain, removal, or rotation while sealing leaves the original alone.
      // Compare inside the same writer queue as all other changes to this directory.
      try {
        const upgraded = await this.sealer.resealLegacy(plaintext);
        if (upgraded.startsWith("v2-native:")) await this.enqueue(async () => {
          if (this.connections.has(id) && await readFile(path, "utf8") === sealed)
            await this.atomicWrite(path, upgraded);
        });
      } catch {
        // This read succeeded; the next process can still read its legacy ciphertext.
      }
    }
    return secrets;
  }
  /** A new connection's first secrets, before it is on the list. */
  async createSecrets(id: string, secrets: WalletSecrets) {
    const sealed = await this.sealer.seal(JSON.stringify(secrets));
    await this.enqueue(() => this.atomicWrite(join(this.directory, "sealed", id), sealed));
    this.cacheWrite(id, secrets);
  }
  private cacheWrite(id: string, secrets: WalletSecrets) {
    this.secretGeneration.set(id, (this.secretGeneration.get(id) ?? 0) + 1);
    this.secretsCache.set(id, secrets);
  }
  /**
   * One change at a time per connection, on what is there when its turn comes. A
   * refresh waits on the network; what it read before may be signed out or removed by
   * the time it answers. Written before it is trusted: a rotated refresh token that
   * only lived in memory is a lost sign-in. Undefined from `change` writes nothing.
   */
  changeSecrets(id: string, change: (current: WalletSecrets) => WalletSecrets | undefined) {
    const run = async () => {
      if (!this.connections.has(id)) return false;
      const next = change(await this.secrets(id));
      if (!next) return false;
      const sealed = await this.sealer.seal(JSON.stringify(next));
      if (!this.connections.has(id)) return false;
      await this.enqueue(() => this.atomicWrite(join(this.directory, "sealed", id), sealed));
      if (this.connections.has(id)) this.cacheWrite(id, next);
      return true;
    };
    const work = (this.secretLocks.get(id) ?? Promise.resolve()).catch(() => {}).then(run);
    this.secretLocks.set(id, work);
    return work;
  }

  /** Where a file's copy goes before Cadrega changes it: out of any repository, and not forever. */
  get backups() {
    return join(this.directory, "backups");
  }
  private async pruneBackups() {
    const names = await readdir(this.backups).catch(() => [] as string[]);
    for (const name of names) {
      const path = join(this.backups, name);
      const age = await stat(path).then((info) => Date.now() - info.mtimeMs, () => 0);
      if (age > BACKUPS_KEPT_MS) await rm(path, { force: true }).catch(() => {});
    }
  }

  /** Counted on every call, written at most every few seconds. */
  recordUse(entry: WalletActivity) {
    const connection = this.connections.get(entry.connectionId);
    if (connection) {
      this.connections.set(entry.connectionId, { ...connection, calls: connection.calls + 1, lastUsedAt: entry.at });
      this.dirtyUse = true;
    }
    this.activityLog.push(entry);
    if (this.activityLog.length > ACTIVITY_KEPT) this.activityLog.splice(0, this.activityLog.length - ACTIVITY_KEPT);
    this.dirtyActivity = true;
    this.scheduleFlush();
  }
  /** What happened to a card, kept with its calls: a card's history is both. */
  recordEvent(connectionId: string, event: NonNullable<WalletActivity["event"]>) {
    this.activityLog.push({ at: Date.now(), connectionId, tool: "", conversationId: "", outcome: "ok", event });
    if (this.activityLog.length > ACTIVITY_KEPT) this.activityLog.splice(0, this.activityLog.length - ACTIVITY_KEPT);
    this.dirtyActivity = true;
    this.scheduleFlush();
  }
  activity(id: string | undefined, limit: number) {
    const entries = id ? this.activityLog.filter((entry) => entry.connectionId === id) : this.activityLog;
    return entries.slice(-limit).reverse();
  }
  private scheduleFlush() {
    if (this.flushTimer || this.closed) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      void this.flush().catch((error) => console.error("Wallet activity could not be saved", error));
    }, FLUSH_MS);
    this.flushTimer.unref();
  }
  async flush() {
    const use = this.dirtyUse,
      activity = this.dirtyActivity;
    this.dirtyUse = this.dirtyActivity = false;
    if (use) await this.writeList();
    if (activity) await this.enqueue(() => this.atomicWrite(join(this.directory, "activity.json"), JSON.stringify(this.activityLog)));
    await this.writing;
  }
  async close() {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    await this.flush();
    this.closed = true;
    await this.writing.catch(() => {});
  }
}

/** `linear`, then `linear_2`: what agents read, so it stays the service's own word. */
export function freeSlug(label: string, taken: (slug: string) => boolean) {
  const base =
    label
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "_")
      .slice(0, 34)
      .replace(/^_+|_+$/g, "") || "server";
  if (!taken(base)) return base;
  for (let n = 2; n < 10_000; n++) if (!taken(`${base}_${n}`)) return `${base}_${n}`;
  return `${base}_${randomUUID().slice(0, 4)}`;
}

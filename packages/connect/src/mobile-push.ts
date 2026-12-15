import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import type { PushCommand } from "../../../services/relay/src/push-protocol";
import { mobilePinSchema, mobilePushRegisterSchema, type MobilePushContext } from "../../contracts/src/mobile";
import { sealMobilePushRoute } from "../../contracts/src/mobile-push-crypto";
import type { HostPushCommand, HostPushOutcome } from "./host-events";
import { readPrivate, removePrivate, writePrivate } from "./private-file";
import type { RelayAgent } from "./relay-agent";
import { check, DEFAULT_RELAY_URL, readRoomNow, type Room, type RoomHeld } from "./room";
import { findTrusted } from "./trust";

const FILE = "mobile-push.bin";
const MAX_RECORDS = 256;
const MAX_BYTES = 512 * 1024;
const DAY = 86_400_000;
const LOCAL_LIFE = 30 * DAY;
const PROOF_LIFE = 5 * 60_000;
const DOMAIN = "cadrega.push.storage.v1";
const integer = z.int().nonnegative();
const record = mobilePushRegisterSchema.omit({ method: true, clientId: true, expectedRevision: true }).extend({
  peerPin: mobilePinSchema, trustAddedAt: integer, revision: z.int().positive(),
  state: z.enum(["pending", "verified"]), createdAt: integer, lastConfirmedAt: integer,
  validUntilMs: integer.optional(), expiresAt: integer,
});
type Registration = z.infer<typeof record>;
const store = z.array(record).max(MAX_RECORDS);
type Relay = Pick<RelayAgent, "pushCapabilities" | "requestPush">;
type Outcome = HostPushOutcome;
type Drop = Pick<Registration, "env" | "link" | "revision">;
type Flight = {
  kind: "register" | "confirm" | "send";
  rec: Registration;
  prior?: Registration;
  result: Promise<Outcome>;
};
const result = (code: Outcome["code"], revision = 0): Outcome => ({ code, revision });
const invalid = (revision = 0) => result("invalid-registration", revision);
const status = (rec: Registration): Outcome => ({ code: rec.state, revision: rec.revision, validUntilMs: rec.expiresAt });
const frame = ({ env, link, revision }: Drop) => ({ id: randomBytes(16).toString("base64url"), v: 1 as const, env, link, revision });

/** One authenticated file under the host's room lock. This protects an isolated
 * copy of the file. Compromise of all of connect/identity, including the room
 * private key, also compromises this store. No wrapping key leaves Connect.
 * The header commits to all trust epochs without exposing pins or timestamps. */
function storage(dir: string, room: Room, selfPin: string) {
  const path = join(dir, FILE);
  const context = Buffer.from(JSON.stringify([DOMAIN, selfPin, room.room, room.relay]));
  const secret = room.key.export({ type: "pkcs8", format: "der" });
  const material = Buffer.from(hkdfSync("sha256", secret, Buffer.from(room.room, "base64url"), DOMAIN, 64));
  const key = material.subarray(0, 32);
  secret.fill(0);
  const epochs = (nonce: Buffer, records: Registration[]) => createHmac("sha256", material.subarray(32))
    .update("epochs").update(nonce).update(JSON.stringify(records.map(r => [r.peerPin, r.trustAddedAt]))).digest();
  return {
    async read(): Promise<Registration[]> {
      const bytes = await readPrivate(path, MAX_BYTES);
      if (!bytes) return [];
      try {
        const nonce = bytes.subarray(0, 12);
        const binding = bytes.subarray(12, 44);
        const decipher = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
        decipher.setAAD(Buffer.concat([context, binding]));
        decipher.setAuthTag(bytes.subarray(-16));
        const plain = Buffer.concat([decipher.update(bytes.subarray(44, -16)), decipher.final()]);
        const records = store.parse(JSON.parse(plain.toString("utf8")));
        if (epochs(nonce, records).equals(binding)) return records;
      } catch {
        // A replaced identity/room or damaged ciphertext requires fresh proof.
      }
      await removePrivate(path);
      return [];
    },
    async write(records: Registration[]) {
      if (!records.length) return removePrivate(path);
      const nonce = randomBytes(12);
      const binding = epochs(nonce, records);
      const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
      cipher.setAAD(Buffer.concat([context, binding]));
      const body = cipher.update(JSON.stringify(store.parse(records)), "utf8");
      const bytes = Buffer.concat([nonce, binding, body, cipher.final(), cipher.getAuthTag()]);
      if (bytes.length > MAX_BYTES) throw new Error("Push store full");
      await writePrivate(dir, FILE, bytes);
    },
  };
}

/** The only writer, owned by host --core-from-stdin while it holds the room.
 * Serialize local checks and commits, never a network round trip. A drop can
 * therefore overtake an APNs request. Check the pairing and generation again
 * before acting on its answer, even a late invalid-registration. */
export class MobilePushHost {
  private records: Registration[] = [];
  private starting: Registration[] = [];
  private drops: Drop[] = [];
  private boxes = new Map<string, { rec: Registration; body: string; box: string; until: number }>();
  private turn = Promise.resolve();
  private checking?: Promise<void>;
  private checkAgain = false;
  private closed = false;
  private readonly file: ReturnType<typeof storage>;
  private constructor(
    private readonly token: RoomHeld,
    private readonly room: Room,
    private readonly selfPin: string,
    private readonly relay: Relay,
    private readonly now: () => number,
  ) {
    this.file = storage(token.dir, room, selfPin);
  }

  static async open(token: RoomHeld, selfPin: string, relay: Relay, now: () => number = Date.now) {
    check(token);
    const room = readRoomNow(token.dir);
    if (!room || !mobilePinSchema.safeParse(selfPin).success) throw new Error("Push unavailable");
    const host = new MobilePushHost(token, room, selfPin, relay, now);
    host.records = await host.file.read();
    await host.reconcile();
    return host;
  }

  private local<T>(work: () => Promise<T>) {
    const next = this.turn.then(async () => {
      check(this.token);
      if (this.closed) throw new Error("Push unavailable");
      return work();
    });
    this.turn = next.then(() => {}, () => {});
    return next;
  }

  async close() {
    this.closed = true;
    await this.turn;
    this.records = [];
    this.starting = [];
    this.boxes.clear();
  }

  private async save(next: Registration[]) {
    try {
      await this.file.write(next);
      this.records = next;
    } catch {
      // No more sends on uncertain durable state.
      this.closed = true;
      throw new Error("Push unavailable");
    }
  }

  private available() {
    return !this.closed && this.room.relay === DEFAULT_RELAY_URL && this.relay.pushCapabilities().length > 0;
  }

  /** No token, key, box or peer identity in deferred cleanup. On startup the
   * relay may still be authenticating. Never probe a relay without push.cap. */
  flushDrops() {
    if (!this.available()) return;
    for (const drop of this.drops.splice(0))
      void this.relay.requestPush(this.room, { ...frame(drop), t: "push.drop" }).catch(() => {});
  }

  private forget(rec: Registration) {
    this.starting = this.starting.filter(r => r !== rec);
    for (const [eid, item] of this.boxes) if (item.rec === rec) this.boxes.delete(eid);
    const { env, link, revision } = rec;
    if (this.drops.length >= MAX_RECORDS) this.drops.shift();
    this.drops.push({ env, link, revision });
    this.flushDrops();
  }

  private async remove(rec: Registration) {
    this.forget(rec);
    if (this.records.includes(rec)) await this.save(this.records.filter(r => r !== rec));
  }

  private async pairing(peerPin: string) {
    const device = await findTrusted(this.token.dir, peerPin);
    const current = readRoomNow(this.token.dir);
    if (!current || current.room !== this.room.room || current.publicKey !== this.room.publicKey ||
        current.relay !== this.room.relay || this.closed) throw new Error("Push unavailable");
    const now = this.now();
    const rec = this.records.find(r => r.peerPin === peerPin);
    const starting = this.starting.find(r => r.peerPin === peerPin);
    for (const r of [starting, rec]) {
      if (!r) continue;
      if (device?.addedAt !== r.trustAddedAt || now >= r.expiresAt || now >= (r.validUntilMs ?? Infinity) ||
          now >= r.lastConfirmedAt + LOCAL_LIFE) await this.remove(r);
    }
    const stale = (rec && !this.records.includes(rec)) || (starting && !this.starting.includes(starting));
    if (!device || stale || device.fingerprint !== peerPin) return;
    return { addedAt: device.addedAt, rec, starting };
  }

  /** Also called by the existing trust watcher and its periodic fallback. */
  reconcile(): Promise<void> {
    if (this.checking) {
      this.checkAgain = true;
      return this.checking;
    }
    return this.checking = this.local(async () => {
      const peers = new Set([...this.records, ...this.starting].map(r => r.peerPin));
      for (const peer of peers) await this.pairing(peer);
    }).catch(() => {}).finally(() => {
      this.checking = undefined;
      // Coalesce a change during the read into one further pass, after any
      // already waiting commands. Each command also rechecks its own peer.
      if (this.checkAgain && !this.closed) {
        this.checkAgain = false;
        return this.reconcile();
      }
    });
  }

  async handle(command: HostPushCommand): Promise<Outcome> {
    try {
      const work = await this.local(() => this.prepare(command));
      if (!("result" in work)) return work;
      const reply = await work.result.catch(() => result("unavailable", work.rec.revision));
      return await this.local(() => this.finish(work, reply));
    } catch {
      return result("unavailable");
    }
  }

  private async prepare(command: HostPushCommand): Promise<Outcome | Flight> {
    const { peerPin, selfPin } = command.input;
    if (selfPin !== this.selfPin || peerPin === selfPin) return invalid();
    const pair = await this.pairing(peerPin);
    if (!pair) return invalid();
    const { rec, starting, addedAt } = pair;
    if (command.t === "status") {
      if (!rec) return result("disabled");
      if (command.input.installationId && command.input.installationId !== rec.installationId) return invalid();
      return status(rec);
    }
    if (command.t === "drop") {
      const { installationId, link, expectedRevision } = command.input;
      const target = rec ?? starting;
      if (!target) return result("accepted");
      if (installationId !== target.installationId || (link && link !== target.link) ||
          (expectedRevision !== undefined && expectedRevision !== (rec?.revision ?? 0))) return invalid();
      if (starting) this.forget(starting);
      if (rec) await this.remove(rec);
      return result("accepted", rec?.revision);
    }
    if (starting) return result("throttled");
    if (!this.available()) return result("unavailable");
    const now = this.now();
    if (command.t === "register") {
      const { installationId, link, env, topic, key, tokenHex, expectedRevision } = command.input;
      if (!this.relay.pushCapabilities().includes(env)) return result("disabled");
      if ((rec?.revision ?? 0) !== expectedRevision) return invalid();
      if (rec && rec.link === link) {
        if (rec.installationId !== installationId || rec.key !== key || rec.tokenHex !== tokenHex ||
            rec.topic !== topic || rec.env !== env) return invalid();
        // Only a live, unchanged, verified registration renews the local lease.
        if (rec.state === "verified") {
          rec.lastConfirmedAt = now;
          rec.expiresAt = Math.min(now + LOCAL_LIFE, rec.validUntilMs ?? Infinity);
          await this.save(this.records);
        }
        return status(rec);
      }
      const all = [...this.records, ...this.starting];
      if (all.some(r => r.link === link || r.key === key || (r.peerPin !== peerPin && r.installationId === installationId))) return invalid();
      if (!rec && all.length >= MAX_RECORDS) return result("throttled");
      // A fresh epoch even after deletion (the relay may still know a dropped
      // link). The number stays exactly representable in JSON and Swift.
      const revision = rec ? rec.revision + 1 : randomBytes(6).readUIntBE(0, 6) + 1;
      const next: Registration = {
        v: 1, peerPin, trustAddedAt: addedAt, installationId, link, env, topic, tokenHex, key,
        revision, state: "pending", createdAt: now, lastConfirmedAt: now, expiresAt: now + PROOF_LIFE,
      };
      this.starting.push(next);
      return this.submit("register", next, { ...frame(next), t: "push.begin", tokenHex }, rec);
    }
    if (!rec || command.input.link !== rec.link) return invalid();
    if (!this.relay.pushCapabilities().includes(rec.env)) return result("disabled");
    if (command.t === "confirm") {
      const { expectedRevision, nonce } = command.input;
      if (rec.state !== "pending" || expectedRevision !== rec.revision) return invalid();
      return this.submit("confirm", rec, { ...frame(rec), t: "push.confirm", tokenHex: rec.tokenHex, nonce });
    }
    const { installationId, route, eid, ttlSec } = command.input;
    if (rec.state !== "verified" || installationId !== rec.installationId) return invalid();
    if (now >= (route.actionUntilMs ?? route.validUntilMs)) return result("temporary", rec.revision);
    const ctx: MobilePushContext = {
      v: 1, macPin: this.selfPin, visitorPin: rec.peerPin, installationId: rec.installationId,
      topic: rec.topic, link: rec.link, env: rec.env,
    };
    for (const [id, item] of this.boxes) if (item.until <= now) this.boxes.delete(id);
    const body = createHash("sha256").update(JSON.stringify(route)).digest("base64url");
    const cached = this.boxes.get(eid);
    if (cached && (cached.rec !== rec || cached.body !== body)) return invalid();
    const box = cached?.box ?? sealMobilePushRoute(ctx, rec.key, eid, route);
    if (!cached) {
      if (this.boxes.size >= MAX_RECORDS) this.boxes.delete(this.boxes.keys().next().value!);
      this.boxes.set(eid, { rec, body, box, until: Math.min(route.validUntilMs, now + 600_000) });
    }
    return this.submit("send", rec, { ...frame(rec), t: "push.send", tokenHex: rec.tokenHex, eid, box, ttl: ttlSec });
  }

  private submit(kind: Flight["kind"], rec: Registration, command: PushCommand, prior?: Registration): Flight {
    return { kind, rec, prior, result: this.relay.requestPush(this.room, command) };
  }

  private async finish({ kind, rec, prior }: Flight, reply: Outcome): Promise<Outcome> {
    const pair = await this.pairing(rec.peerPin);
    if (kind === "register") {
      if (pair?.starting !== rec || pair.rec !== prior) {
        this.forget(rec);
        return invalid();
      }
      this.starting = this.starting.filter(r => r !== rec);
    } else if (pair?.rec !== rec || (kind === "confirm" && rec.state !== "pending")) return invalid();
    if (reply.revision !== rec.revision) return result("unavailable");
    if (reply.code === "invalid-registration") {
      await this.remove(rec);
      return reply;
    }
    if (kind === "send") return reply.code === "pending" || reply.code === "verified" ? result("unavailable") : reply;
    if (reply.code !== (kind === "register" ? "pending" : "verified")) {
      // Never accept a cached relay verification in place of a new challenge.
      if (["pending", "verified", "accepted", "duplicate"].includes(reply.code)) return invalid();
      return reply;
    }
    const now = this.now();
    const verified = kind === "confirm";
    rec.state = verified ? "verified" : "pending";
    rec.lastConfirmedAt = now;
    const limit = verified ? now + 90 * DAY : rec.createdAt + PROOF_LIFE;
    rec.validUntilMs = Math.min(reply.validUntilMs ?? limit, limit);
    rec.expiresAt = Math.min(rec.validUntilMs, now + LOCAL_LIFE);
    if (rec.expiresAt <= now) {
      await this.remove(rec);
      return invalid();
    }
    if (prior) this.forget(prior);
    await this.save([...this.records.filter(r => r.peerPin !== rec.peerPin), rec]);
    return status(rec);
  }
}

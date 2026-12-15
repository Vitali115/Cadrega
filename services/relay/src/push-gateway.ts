import { configured, sendApns, signJWT, type AppleOutcome, type Credential, type Delivery, type Transport } from "./apns";
import { base64url, fromBase64url, randomId } from "./protocol";
import { isPushCommand, type PushCommand, type PushHost, type PushOutcome } from "./push-protocol";

/** The SQLite and scheduling surface of a PushGateway DO. No Place storage here. */
export interface GatewayStorage {
  sql: { exec(query: string, ...args: (number | string | null)[]): { toArray(): unknown[] } };
  transactionSync<T>(work: () => T): T;
  getAlarm(): Promise<number | null>;
  setAlarm(at: number): Promise<void>;
}

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const VALID = 90 * DAY, PROOF = 5 * MIN, CACHE = 50 * MIN;
const utf8 = new TextEncoder();
const digest = async (...parts: (string | number)[]) =>
  base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", utf8.encode(JSON.stringify(parts)))));
const hostOf = ({ room, hostKey }: PushHost) => digest("host", room, hostKey);

type Registration = { token: string; proof: string | null; since: number; until: number };
type Reservation = { deadline: number; generation: string; token: string; since: number; delivery: Delivery };
type Cached = { credential: string; iv: string; sealed: string; until: number; renewed: number };
type Lease = { jwt: string; credential: string; until: number };

const invalid = { code: "invalid-registration" } as const;
const temporary = { code: "temporary" } as const;
const throttle = (retryAfterMs: number): PushOutcome => ({ code: "throttled", retryAfterMs });

/** One instance per (environment, configured topic). The Cloudflare entry in worker.ts
 * supplies the native constant-time comparison and serializes just local reservations.
 * No signing or network I/O in a transaction or behind an input gate. */
export class Gateway {
  private flight?: Promise<Lease>;

  private readonly store: GatewayStorage;
  private readonly equal: (a: Uint8Array<ArrayBuffer>, b: Uint8Array<ArrayBuffer>) => boolean;
  private readonly now: () => number;
  private readonly transport?: Transport;
  private readonly serial: <T>(work: () => Promise<T>) => Promise<T>;

  constructor(store: GatewayStorage, options: {
    equal: Gateway["equal"];
    now?: () => number;
    transport?: Transport;
    serial?: Gateway["serial"];
  }) {
    this.store = store;
    this.equal = options.equal;
    this.now = options.now ?? Date.now;
    this.transport = options.transport;
    this.serial = options.serial ?? (work => work());
    this.sql(`CREATE TABLE IF NOT EXISTS registrations (
      generation TEXT PRIMARY KEY, host TEXT NOT NULL, token TEXT NOT NULL, proof TEXT, since INTEGER, until INTEGER)`);
    this.sql("CREATE INDEX IF NOT EXISTS by_host ON registrations(host, proof)");
    this.sql(`CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY, generation TEXT REFERENCES registrations(generation) ON DELETE CASCADE, until INTEGER)`);
    this.sql("CREATE INDEX IF NOT EXISTS by_generation ON events(generation)");
    this.sql("CREATE TABLE IF NOT EXISTS quota (kind TEXT, room TEXT, token TEXT, at INTEGER, until INTEGER)");
    this.sql("CREATE INDEX IF NOT EXISTS by_kind ON quota(kind, at)");
    this.sql("CREATE INDEX IF NOT EXISTS by_room ON quota(kind, room, at)");
    this.sql("CREATE INDEX IF NOT EXISTS by_token ON quota(kind, token, at)");
    this.sql("CREATE TABLE IF NOT EXISTS pauses (scope TEXT PRIMARY KEY, until INTEGER)");
    this.sql(`CREATE TABLE IF NOT EXISTS provider (
      slot INTEGER PRIMARY KEY, credential TEXT, iv TEXT, sealed TEXT, renewed INTEGER, until INTEGER)`);
    for (const table of tables) this.sql(`CREATE INDEX IF NOT EXISTS expiry_${table} ON ${table}(until)`);
  }

  private sql<T = Record<string, unknown>>(query: string, ...args: (number | string | null)[]) {
    return this.store.sql.exec(query, ...args).toArray()[0] as T | undefined;
  }

  private clean(now: number) {
    for (const table of tables) this.sql(`DELETE FROM ${table} WHERE until <= ?`, now);
  }

  private async arm() {
    const set = await this.store.getAlarm();
    const next = this.sql<{ at: number | null }>(nearest)?.at;
    if (next != null && (set === null || next < set)) await this.store.setAlarm(next);
  }

  async alarm() {
    this.store.transactionSync(() => this.clean(this.now()));
    await this.arm();
  }

  async invalidateRoom(host: PushHost) {
    await this.serial(async () => {
      const owner = await hostOf(host);
      this.store.transactionSync(() => {
        this.clean(this.now());
        this.sql("DELETE FROM registrations WHERE host = ?", owner);
      });
    });
  }

  async command(host: PushHost, request: PushCommand, credential: Credential, enabled: () => boolean): Promise<PushOutcome> {
    try {
      if (!isPushCommand(request)) return { code: "configuration" };
      if (request.t !== "push.drop") {
        if (!enabled()) return { code: "disabled" };
        if (!configured(credential) || credential.env !== request.env) return { code: "unavailable" };
      }
      const arrived = this.now();
      const result = await this.serial(async () => {
        const owner = await hostOf(host);
        const generation = await digest("registration", owner, request.env, credential.topic, request.link, request.revision);
        const token = request.t === "push.drop" ? "" : await digest("token", request.tokenHex);
        const room = await digest("room", host.room);
        const nonce = request.t === "push.begin" ? randomId(16) : request.t === "push.confirm" ? request.nonce : "";
        const proof = nonce ? await digest("proof", generation, token, nonce) : "";
        const event = request.t === "push.send" ? await digest("event", generation, request.eid) : "";
        const outcome = this.store.transactionSync(() => {
          const now = this.now();
          this.clean(now);
          return this.reserve(request, { owner, generation, token, room, proof, nonce, event, arrived }, now);
        });
        if ("delivery" in outcome || outcome.code === "verified") await this.arm();
        return outcome;
      });
      if ("code" in result) return result;
      const response = await this.deliver(credential, result, enabled);
      const outcome = this.store.transactionSync(() => this.finish(result, response, this.now()));
      await this.arm();
      return outcome;
    } catch {
      return temporary;
    }
  }

  private registration(generation: string) {
    return this.sql<Registration>("SELECT token, proof, since, until FROM registrations WHERE generation = ?", generation);
  }

  private reserve(
    request: PushCommand,
    { owner, generation, token, room, proof, nonce, event, arrived }: {
      owner: string; generation: string; token: string; room: string; proof: string; nonce: string; event: string; arrived: number;
    },
    now: number,
  ): PushOutcome | Reservation {
    if (request.t === "push.drop") {
      this.sql("DELETE FROM registrations WHERE generation = ?", generation);
      return { code: "accepted" };
    }
    const row = this.registration(generation);
    if (row && token !== row.token) return invalid;
    if (request.t === "push.confirm") {
      if (!row?.proof || !this.equal(fromBase64url(row.proof)!, fromBase64url(proof)!)) return invalid;
      const validUntilMs = now + VALID;
      this.sql("UPDATE registrations SET proof = NULL, since = ?, until = ? WHERE generation = ?", now, validUntilMs, generation);
      return { code: "verified", validUntilMs };
    }
    const begin = request.t === "push.begin";
    if (begin && row?.proof === null) return { code: "verified", validUntilMs: row.until };
    if (!begin) {
      if (!row || row.proof !== null) return invalid;
      if (this.sql("SELECT 1 FROM events WHERE id = ?", event)) return { code: "duplicate" };
    }
    const wait = this.blocked(token, now) || this.limited(begin, room, token, owner, now);
    if (wait) return throttle(wait);
    const expiresMs = begin ? arrived + PROOF : request.ttl ? arrived + request.ttl * 1000 : 0;
    const deadline = expiresMs || arrived + 4000;
    if (deadline <= now) return temporary;
    // No new storage keys before authorization, dedup and ALL quota checks.
    this.sql("INSERT INTO quota VALUES (?, ?, ?, ?, ?)", begin ? "proof" : "send", room, token, now, now + (begin ? DAY : HOUR));
    if (begin) {
      this.sql("INSERT INTO registrations VALUES (?, ?, ?, ?, ?, ?)", generation, owner, token, proof, now, expiresMs);
    } else {
      this.sql("INSERT INTO events VALUES (?, ?, ?)", event, generation, now + 15 * MIN);
    }
    return {
      generation, token, deadline, since: row?.since ?? now,
      delivery: {
        alert: begin ? { link: request.link, nonce } : { link: request.link, eid: request.eid, box: request.box },
        tokenHex: request.tokenHex, expiresMs, id: crypto.randomUUID(),
      },
    };
  }

  /** Exact sliding windows: at the boundary the oldest debit has just expired. */
  private limited(begin: boolean, room: string, token: string, owner: string, now: number) {
    const kind = begin ? "proof" : "send";
    const window = (span: number, limit: number, scope?: "room" | "token") => {
      const clause = scope ? ` AND ${scope} = ?` : "";
      const args = scope ? [scope === "room" ? room : token] : [];
      const row = this.sql<{ at: number }>(
        `SELECT at FROM quota WHERE kind = ? AND at > ?${clause} ORDER BY at DESC LIMIT 1 OFFSET ?`,
        kind, now - span, ...args, limit - 1,
      );
      return row ? row.at + span - now : 0;
    };
    if (begin) {
      const wait = window(MIN, 60) || window(DAY, 1000) || window(10 * MIN, 1, "token")
        || window(DAY, 3, "token") || window(HOUR, 5, "room");
      if (wait) return wait;
      const pending = this.sql<{ until: number }>(
        "SELECT until FROM registrations WHERE host = ? AND proof IS NOT NULL ORDER BY until DESC LIMIT 1 OFFSET 1", owner,
      );
      return pending ? pending.until - now : 0;
    }
    const bucket = (scope: "room" | "token") => {
      const wait = window(MIN, 10, scope) || window(HOUR, 100, scope);
      if (wait) return wait;
      // Burst capacity 3, refill one every 6 s. Reconstruct the debt from the
      // existing debits (at most 100). With n previous sends since t, the next
      // needs n + 1 - 3 refills from t. Simultaneous debits count separately.
      const debt = this.sql<{ due: number | null }>(
        `SELECT MAX(at + (n - 2) * 6000) AS due FROM (
           SELECT at, ROW_NUMBER() OVER (ORDER BY at DESC) AS n FROM quota
           WHERE kind = 'send' AND ${scope} = ? AND at > ?
         )`, scope === "room" ? room : token, now - HOUR,
      );
      return Math.max(0, (debt?.due ?? now) - now);
    };
    return window(MIN, 600) || bucket("room") || bucket("token");
  }

  private blocked(token: string, now: number) {
    const end = this.sql<{ until: number | null }>("SELECT MAX(until) AS until FROM pauses WHERE scope IN ('provider', ?)", token)?.until;
    return end && end > now ? end - now : 0;
  }

  private pause(scope: string, until: number) {
    this.sql("INSERT INTO pauses VALUES (?, ?) ON CONFLICT(scope) DO UPDATE SET until = MAX(until, excluded.until)", scope, until);
  }

  private current({ generation, token, since }: Reservation, now: number) {
    const row = this.registration(generation);
    return row && row.token === token && row.since === since && row.until > now ? row : undefined;
  }

  private async deliver(credential: Credential, reservation: Reservation, enabled: () => boolean): Promise<AppleOutcome | { code: "disabled" }> {
    const { delivery, token, deadline } = reservation;
    let rejected: string | undefined;
    for (;;) {
      if (!enabled()) return { code: "disabled" };
      if (rejected && (!this.current(reservation, this.now()) || this.blocked(token, this.now()))) return temporary;
      let lease: Lease;
      try {
        lease = await this.provider(credential, rejected);
      } catch {
        return { code: "configuration" };
      }
      const now = this.now();
      if (!enabled()) return { code: "disabled" };
      if (!this.current(reservation, now) || now >= deadline || now >= lease.until || this.blocked(token, now)) return temporary;
      const response = await sendApns(credential, lease.jwt, delivery, this.now, this.transport);
      if (response.code !== "expired") return response;
      if (rejected || !delivery.expiresMs || this.now() >= deadline) return { code: "configuration" };
      rejected = lease.jwt;
    }
  }

  private finish(reservation: Reservation, result: AppleOutcome | { code: "disabled" }, now: number): PushOutcome {
    const { generation, token, since, delivery } = reservation;
    const begin = "nonce" in delivery.alert;
    const row = this.current(reservation, now);
    if (result.code === "throttled") this.pause(result.provider ? "provider" : token, now + result.retryAfterMs);
    if (!row) return temporary; // Revoked, rotated or expired during the network call.
    if (result.code === "accepted") return begin ? { code: "pending", validUntilMs: row.until } : { code: "accepted" };
    if (begin) this.sql("DELETE FROM registrations WHERE generation = ? AND proof IS NOT NULL", generation);
    if (result.code === "invalid-registration") {
      if (result.timestamp !== undefined && result.timestamp < since) return temporary;
      if (result.timestamp === undefined) {
        // Repeated bad-token responses may mean broken provisioning. Stop purging.
        this.sql("INSERT INTO quota VALUES ('bad', NULL, NULL, ?, ?)", now, now + MIN);
        if (this.sql("SELECT 1 FROM quota WHERE kind = 'bad' AND until > ? LIMIT 1 OFFSET 4", now)) {
          this.pause("provider", now + 15 * MIN);
          return { code: "configuration" };
        }
      }
      this.sql("DELETE FROM registrations WHERE generation = ? AND token = ? AND since = ?", generation, token, since);
      return invalid;
    }
    if (result.code === "throttled") return throttle(result.retryAfterMs);
    if (result.code === "expired") return { code: "configuration" };
    return { code: result.code };
  }

  /** Normal requests and a concurrent wave of expired-token responses share one
   * read/sign/write. A late rejection cannot evict a newer lease. */
  private async provider(credential: Credential, rejected?: string): Promise<Lease> {
    const fingerprint = await digest("credential", credential.env, credential.topic, credential.team, credential.kid, credential.pem);
    while (this.flight) {
      const lease = await this.flight;
      if (lease.credential === fingerprint && lease.jwt !== rejected) return lease;
    }
    this.flight = this.load(credential, fingerprint, rejected);
    try {
      return await this.flight;
    } catch {
      this.pause("provider", this.now() + MIN);
      throw new Error("APNs unavailable");
    } finally {
      this.flight = undefined;
    }
  }

  private async load(credential: Credential, fingerprint: string, rejected?: string): Promise<Lease> {
    const now = this.now();
    const secret = await crypto.subtle.importKey("raw", utf8.encode(credential.pem), "HKDF", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey({
      name: "HKDF", hash: "SHA-256", salt: utf8.encode(fingerprint), info: utf8.encode("cadrega.push.provider.v1"),
    }, secret, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const aad = (until: number, renewed: number) => utf8.encode(JSON.stringify([fingerprint, until, renewed]));
    const row = this.sql<Cached>("SELECT * FROM provider WHERE slot = 1");
    if (row && row.credential === fingerprint && now < row.until && row.until <= now + CACHE) {
      const clear = await crypto.subtle.decrypt({
        name: "AES-GCM", iv: fromBase64url(row.iv)!, additionalData: aad(row.until, row.renewed),
      }, key, fromBase64url(row.sealed)!);
      const jwt = new TextDecoder().decode(clear);
      if (jwt !== rejected) return { jwt, until: row.until, credential: fingerprint };
      if (row.renewed && now < row.until - CACHE + 20 * MIN) throw new Error("Refresh limited");
    }
    const jwt = await signJWT(credential, now);
    const until = Math.floor(now / 1000) * 1000 + CACHE;
    const renewed = rejected ? 1 : 0;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(until, renewed) }, key, utf8.encode(jwt));
    this.sql("INSERT OR REPLACE INTO provider VALUES (1, ?, ?, ?, ?, ?)", fingerprint, base64url(iv), base64url(new Uint8Array(sealed)), renewed, until);
    return { jwt, until, credential: fingerprint };
  }
}

const tables = ["events", "registrations", "quota", "pauses", "provider"];
const nearest = "SELECT MIN(expiry) AS at FROM (" + tables.map(t => `SELECT MIN(until) AS expiry FROM ${t}`).join(" UNION ALL ") + ")";

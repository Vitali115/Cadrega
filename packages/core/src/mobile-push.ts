import { randomBytes } from "node:crypto";
import { z } from "zod";
import {
  mobileNoticeSchema, mobileOpaqueIdSchema, mobilePushCommands, mobilePushRouteSchema,
  type MobileNotice, type MobilePushCommand, type MobilePushEnvironment, type MobilePushError,
  type MobilePushResults, type MobilePushRoute, type MobileRequest, type NotificationSettings,
} from "@cadrega/contracts";
import type { MobilePushHandler } from "./engine";
import { mobileSource, type MobileSource, type MobileVisitor } from "./remote-commands";
import { deliveryRules, eligible, eventIdentity, type MobileEvent } from "./mobile-push-policy";
import {
  MobilePushSettingsStore, PolicyRefusal, outcomeCode, publicDevice, sameRegistration, type MobileOutcome, type MobileRegistration,
} from "./mobile-push-settings";

export type MobilePushHostCode =
  | "pending" | "verified" | "accepted" | "duplicate" | "unavailable"
  | "disabled" | "throttled" | "invalid-registration" | "temporary" | "configuration";

export interface MobilePushHostResult {
  code: MobilePushHostCode;
  revision: number;
  retryAfterMs?: number;
  validUntilMs?: number;
}

export interface MobilePushHostBridge {
  pushCapabilities(): MobilePushEnvironment[];
  onPushCapabilities(listener: (envs: MobilePushEnvironment[]) => void): () => void;
  pushRegister(input: {
    peerPin: string; selfPin: string; installationId: string; link: string;
    env: MobilePushEnvironment; topic: string; tokenHex: string; key: string; expectedRevision: number;
  }): Promise<MobilePushHostResult>;
  pushConfirm(input: {
    peerPin: string; selfPin: string; link: string; expectedRevision: number; nonce: string;
  }): Promise<MobilePushHostResult>;
  pushSend(input: {
    peerPin: string; selfPin: string; installationId: string; link: string;
    eid: string; route: MobilePushRoute; ttlSec: number;
  }): Promise<MobilePushHostResult>;
  pushDrop(input: {
    peerPin: string; selfPin: string; installationId: string; link?: string; expectedRevision?: number;
  }): Promise<MobilePushHostResult>;
  pushStatus(input: {
    peerPin: string; selfPin: string; installationId?: string;
  }): Promise<MobilePushHostResult>;
}

export interface MobileNoticeTarget {
  peerPin: string;
  selfPin: string;
  trustAddedAt: number;
  window: string;
  clientId: string;
}
interface Options {
  store: MobilePushSettingsStore;
  desktopSettings(): Promise<NotificationSettings>;
  host?: MobilePushHostBridge;
  /** A receipt checks the exact socket used, even after a reconnect with the same client id. */
  sendMobileNotice(target: MobileNoticeTarget, notice: MobileNotice): (() => boolean) | undefined;
  now?: () => number;
}

interface Candidate {
  event: MobileEvent;
  useful: () => boolean;
  row: MobileRegistration;
  eid: string;
}
interface Waiting {
  candidate: Candidate;
  timer: NodeJS.Timeout;
  receipt?: { session: MobileNoticeTarget; connected: () => boolean; until: number };
}
interface Group {
  entries: Candidate[];
  timer: NodeJS.Timeout;
}

const commands = z.discriminatedUnion("method", mobilePushCommands);
const unavailable = { ok: false, code: "unavailable" } as const;
const forbidden = { ok: false, code: "forbidden" } as const;
const stale = { ok: false, code: "stale" } as const;
const done = { ok: true } as const;
const limit = 2048;

function rejected(result: MobilePushHostResult): MobilePushError {
  const { code, retryAfterMs } = result;
  if (code === "pending" || code === "verified" || code === "accepted" || code === "duplicate") return unavailable;
  return { ok: false, code, ...(retryAfterMs != null ? { retryAfterMs } : {}) };
}
function status(row: MobileRegistration, now: number): MobilePushResults["mobile.push.status"] {
  const { state, hostRevision: revision, validUntilMs } = row;
  return {
    ok: true, revision, state: validUntilMs != null && validUntilMs <= now ? "disabled" : state,
    ...(validUntilMs != null ? { validUntilMs } : {}),
  };
}
function validWindow(visitor: MobileVisitor): visitor is MobileVisitor & { window: string } {
  return !!visitor.window?.startsWith("ios-") && mobileOpaqueIdSchema.safeParse(visitor.window.slice(4)).success;
}
const pins = ({ peerPin, selfPin }: Pick<MobileNoticeTarget, "peerPin" | "selfPin">) => ({ peerPin, selfPin });

/** A delivery is independent of the journal and of the desktop notification ledger. */
export class MobilePushService implements MobilePushHandler {
  private readonly now: () => number;
  private readonly sessions = new Map<string, MobileNoticeTarget>();
  private readonly waiting = new Map<string, Waiting>();
  private readonly groups = new Map<string, Group>();
  private readonly seen = new Map<string, { until: number; eid?: string }>();
  private readonly unsubscribe?: () => void;
  private closed = false;
  private readonly changing = new Set<string>();

  constructor(private readonly options: Options) {
    this.now = options.now ?? Date.now;
    this.unsubscribe = options.host?.onPushCapabilities(envs => {
      this.cancel(c => !envs.includes(c.row.env));
    });
    // Clean up forgotten pairings at boot, without waiting on the Core startup path.
    void options.store.snapshot().catch(() => {});
  }

  close() {
    this.closed = true;
    this.cancel(() => true);
    this.sessions.clear();
    this.unsubscribe?.();
  }

  private capabilities() {
    return this.closed ? [] : this.options.host?.pushCapabilities() ?? [];
  }

  private remember(visitor: MobileVisitor & { window: string }, clientId: string, trustAddedAt: number) {
    const current = this.sessions.get(visitor.peerPin);
    if (current?.window === visitor.window && current.clientId === clientId &&
        current.selfPin === visitor.selfPin && current.trustAddedAt === trustAddedAt) return;
    if (this.sessions.size >= 256) this.sessions.delete(this.sessions.keys().next().value!);
    this.sessions.set(visitor.peerPin, { ...pins(visitor), window: visitor.window, clientId, trustAddedAt });
  }

  async environments(visitor: MobileVisitor, clientId?: string) {
    try {
      if (!validWindow(visitor) || !this.capabilities().length) return [];
      mobileSource("mobile.capabilities", visitor.actor, "user", visitor.peerPin, visitor.selfPin, visitor.window);
      const { trust, devices } = await this.options.store.snapshot();
      const epoch = trust.get(visitor.peerPin);
      if (epoch == null || devices.some(d => d.peerPin === visitor.peerPin && d.selfPin !== visitor.selfPin)) return [];
      if (clientId) this.remember(visitor, clientId, epoch);
      return this.capabilities();
    } catch { return []; }
  }

  /** The strict v1 devices result carries only public device fields. The local
   * Settings read has this advisory, keyed by policy revision, without identifiers. */
  async desktopStatus() {
    try {
      const { devices } = await this.options.store.snapshot();
      const environments = this.capabilities();
      return Object.fromEntries(devices.map(d => [d.revision, {
        available: environments.includes(d.env), ...(d.lastOutcome ? { lastOutcome: d.lastOutcome } : {}),
      }]));
    } catch { return {}; }
  }

  async request(command: MobilePushCommand, source: MobileSource): Promise<MobilePushResults[MobilePushCommand["method"]]> {
    if (this.closed) return unavailable;
    const parsed = commands.safeParse(command);
    if (!parsed.success) return { ok: false, code: "invalid-registration" };
    const cmd = parsed.data;
    const visitor = source.actor === "remote" ? source : undefined;
    try {
      mobileSource(cmd.method, source.actor, "user", visitor?.peerPin, visitor?.selfPin, visitor?.window);
    } catch { return forbidden; }
    try {
      const { store, host } = this.options;
      switch (cmd.method) {
        case "mobile.push.devices": {
          const { devices } = await store.snapshot();
          return { ok: true, devices: devices.map(publicDevice) };
        }
        case "mobile.push.configure": {
          const row = await store.configure(cmd.installationId, cmd.expectedRevision, cmd.patch, this.now());
          this.cancel(c => c.row.installationId === row.installationId && c.row.revision !== row.revision);
          return { ok: true, device: publicDevice(row) };
        }
        case "mobile.push.remove": {
          const { devices } = await store.snapshot();
          const row = devices.find(d => d.installationId === cmd.installationId);
          if (!row) return done;
          if (cmd.expectedRevision !== row.revision) return stale;
          return await this.remove(row);
        }
      }
      if (!visitor || !validWindow(visitor)) return forbidden;
      const { trust, devices } = await store.snapshot();
      const epoch = trust.get(visitor.peerPin);
      const row = devices.find(d => d.peerPin === visitor.peerPin);
      if (epoch == null || (row && row.selfPin !== visitor.selfPin)) return forbidden;
      if (cmd.method === "mobile.notice.seen") return this.ack(cmd, visitor, row);
      if ("installationId" in cmd && cmd.installationId && devices.some(d =>
        d.installationId === cmd.installationId && d.peerPin !== visitor.peerPin)) return forbidden;
      if (cmd.method === "mobile.push.unregister") {
        if (!row) {
          if (!host) return unavailable;
          const { installationId, link, expectedRevision } = cmd;
          return this.dropResult(await host.pushDrop({ ...pins(visitor), installationId, link, expectedRevision }));
        }
        if (row.installationId !== cmd.installationId || (cmd.link && cmd.link !== row.link) ||
            (cmd.expectedRevision != null && cmd.expectedRevision !== row.hostRevision)) return stale;
        return await this.remove(row);
      }
      if (!host) return unavailable;
      if (cmd.method === "mobile.push.status") {
        if (row && cmd.installationId && row.installationId !== cmd.installationId) return forbidden;
        const result = await host.pushStatus({ ...pins(visitor), installationId: cmd.installationId });
        if (result.code !== "verified" && result.code !== "pending" &&
            result.code !== "disabled" && result.code !== "invalid-registration") return rejected(result);
        if (row && row.hostRevision === result.revision && row.state === result.code &&
            (row.validUntilMs == null || row.validUntilMs > this.now())) return status(row, this.now());
        // A lost registration response or an expired host lease must not
        // reactivate policy. Expose only the CAS for a new explicit opt-in.
        if (row && row.state !== "disabled") await store.record(row, { code: "invalid-registration", at: this.now() });
        return { ok: true, state: "disabled", revision: result.revision };
      }
      if (this.changing.has(visitor.peerPin)) return stale;
      if (cmd.method === "mobile.push.register") {
        if (!this.capabilities().includes(cmd.env)) return unavailable;
        const session = this.sessions.get(visitor.peerPin);
        if (session?.window === visitor.window && session.trustAddedAt === epoch && session.clientId !== cmd.clientId)
          return forbidden;
      } else {
        if (!row || row.hostRevision !== cmd.expectedRevision || row.link !== cmd.link || row.state !== "pending" ||
            (row.validUntilMs != null && row.validUntilMs <= this.now()) || !this.capabilities().includes(row.env)) return stale;
        const session = this.sessions.get(visitor.peerPin);
        if (session && session.window !== visitor.window) return forbidden;
      }

      this.changing.add(visitor.peerPin);
      try {
        const { link, expectedRevision } = cmd;
        if (cmd.method === "mobile.push.register" && expectedRevision !== (row?.hostRevision ?? 0)) {
          if (row && row.state !== "disabled" && (row.validUntilMs == null || row.validUntilMs > this.now())) return stale;
          // If Core lost the last write, only the host can corroborate an
          // orphan revision. The registration itself will CAS once more.
          const current = await host.pushStatus(pins(visitor));
          if (current.code !== "verified" && current.code !== "pending" && current.code !== "disabled") return rejected(current);
          if (expectedRevision !== current.revision) return stale;
        }
        const result = cmd.method === "mobile.push.register"
          ? await host.pushRegister({ ...pins(visitor), link, expectedRevision, installationId: cmd.installationId,
              env: cmd.env, topic: cmd.topic, tokenHex: cmd.tokenHex, key: cmd.key })
          : await host.pushConfirm({ ...pins(visitor), link, expectedRevision, nonce: cmd.nonce });
        if (result.code !== "pending" && result.code !== "verified") return rejected(result);
        if (result.revision < expectedRevision ||
            (cmd.method === "mobile.push.confirm" && (result.code !== "verified" || result.revision !== expectedRevision))) return stale;
        const { installationId, env } = cmd.method === "mobile.push.register" ? cmd : row!;
        const unchanged = row != null && (row.validUntilMs == null || row.validUntilMs > this.now());
        const saved = await store.register({
          ...pins(visitor), trustAddedAt: epoch, installationId, env, link, state: result.code,
          hostRevision: result.revision, validUntilMs: result.validUntilMs,
        }, row?.revision ?? 0, unchanged);
        if (cmd.method === "mobile.push.register") this.remember(visitor, cmd.clientId, epoch);
        return status(saved, this.now());
      } finally { this.changing.delete(visitor.peerPin); }
    } catch (error) {
      return error instanceof PolicyRefusal ? { ok: false, code: error.code } : unavailable;
    }
  }

  private dropResult(result: MobilePushHostResult) {
    return result.code === "disabled" || result.code === "accepted" || result.code === "duplicate" ? done : rejected(result);
  }

  private async remove(row: MobileRegistration) {
    // Revoke locally before crossing the pipe. An offline host can never
    // restore consent, even if a register/confirm completes late.
    await this.options.store.remove(row.installationId, row.revision);
    this.cancel(c => c.row.peerPin === row.peerPin);
    this.sessions.delete(row.peerPin);
    if (!this.options.host) return unavailable;
    return this.dropResult(await this.options.host.pushDrop({
      ...pins(row), installationId: row.installationId, link: row.link, expectedRevision: row.hostRevision,
    }));
  }

  private ack(cmd: MobileRequest<"mobile.notice.seen">, visitor: MobileVisitor, row?: MobileRegistration) {
    const waiting = this.waiting.get(cmd.eid);
    const receipt = waiting?.receipt;
    if (!waiting || !receipt || !row || this.now() >= receipt.until || waiting.candidate.row.revision !== row.revision ||
        waiting.candidate.event.conversationId !== cmd.conversationId || receipt.session !== this.sessions.get(visitor.peerPin) ||
        receipt.session.window !== visitor.window || receipt.session.selfPin !== visitor.selfPin ||
        receipt.session.trustAddedAt !== row.trustAddedAt || !receipt.connected()) return forbidden;
    clearTimeout(waiting.timer);
    this.waiting.delete(cmd.eid);
    return done;
  }

  private cancel(matches: (candidate: Candidate) => boolean) {
    for (const [eid, entry] of this.waiting) if (matches(entry.candidate)) {
      clearTimeout(entry.timer);
      this.waiting.delete(eid);
    }
    for (const [key, group] of this.groups) {
      group.entries = group.entries.filter(c => !matches(c));
      if (!group.entries.length) {
        clearTimeout(group.timer);
        this.groups.delete(key);
      }
    }
  }

  resolved(id: string) {
    this.cancel(({ event }) => (event.kind === "question" || event.kind === "approval") && event.subjectId === id);
  }

  private async policy() {
    // Read the serialized consent last. A revocation completed while the
    // desktop file was busy must already be visible when the host is called.
    const desktop = await this.options.desktopSettings();
    return { ...await this.options.store.snapshot(), desktop };
  }

  private allowed(c: Candidate, policy: Awaited<ReturnType<MobilePushService["policy"]>>) {
    const current = policy.devices.find(d => d.installationId === c.row.installationId);
    return current && current.revision === c.row.revision && sameRegistration(current, c.row) && !this.changing.has(current.peerPin) &&
      eligible(current, c.event, policy.desktop, policy.trust, this.capabilities(), this.now()) && c.useful();
  }

  /** Only called after a successful commit. Never replay a snapshot after
   * Quiete, and never let a stalled delivery delay the next turn. */
  async publish(event: MobileEvent, useful: () => boolean) {
    try {
      if (!this.capabilities().length || !useful()) return;
      const policy = await this.policy();
      const now = this.now();
      const identity = eventIdentity(event);
      for (const row of policy.devices) {
        const key = JSON.stringify([row.installationId, row.peerPin, row.trustAddedAt, identity]);
        const previous = this.seen.get(key);
        this.seen.delete(key);
        if (previous && now < previous.until) {
          this.seen.set(key, previous);
          continue;
        }
        if (this.seen.size >= limit) this.seen.delete(this.seen.keys().next().value!);
        const allowed = eligible(row, event, policy.desktop, policy.trust, this.capabilities(), now) &&
          !this.changing.has(row.peerPin) && useful();
        const eid = allowed ? randomBytes(16).toString("base64url") : undefined;
        this.seen.set(key, { until: now + 600_000, eid });
        if (!eid) continue;
        const candidate = { event, useful, row, eid };
        // Only aggregate when distinct priorities can compete. This also
        // handles a ready callback preceding the outcome in the same run.
        const groupKey = JSON.stringify([row.revision, event.conversationId, event.runId]);
        const group = this.groups.get(groupKey);
        if (group) {
          if (group.entries.length < 128) group.entries.push(candidate);
          continue;
        }
        const options = row.settings.categories;
        const outcomes = options.replyDone || options.blockingError || options.botMessage || options.scoreDone || options.scoreFailed;
        const asks = options.question || options.approval;
        const calls = options.botRing || options.callback;
        if (event.runId && ((outcomes && asks) || (calls && (outcomes || asks)))) {
          if (this.groups.size >= limit) continue;
          const timer = setTimeout(() => {
            const ready = this.groups.get(groupKey);
            this.groups.delete(groupKey);
            if (ready) void this.select(ready.entries).catch(() => {});
          }, 25);
          this.groups.set(groupKey, { timer, entries: [candidate] });
        } else {
          this.offer(candidate);
        }
      }
    } catch { /* No push when policy, desktop settings or trust cannot be read. */ }
  }

  private async select(entries: Candidate[]) {
    const policy = await this.policy();
    const priority = (c: Candidate) => deliveryRules[c.event.kind].priority;
    const eligible = entries.filter(c => this.allowed(c, policy));
    const highest = Math.max(...eligible.map(priority));
    for (const candidate of eligible) if (priority(candidate) === highest) this.offer(candidate);
  }

  private offer(candidate: Candidate) {
    const { row, event, eid } = candidate;
    const { kind, conversationId, subjectId, at } = event;
    const notice = mobileNoticeSchema.parse({ type: "mobile.notice", eid, kind, conversationId, subjectId, at });
    const session = this.sessions.get(row.peerPin);
    if (session && session.trustAddedAt === row.trustAddedAt && session.selfPin === row.selfPin && this.waiting.size < limit) {
      const wait = deliveryRules[kind].ttlSec === 0 ? 150 : 350;
      const until = this.now() + wait;
      let connected;
      try { connected = this.options.sendMobileNotice(session, notice); }
      catch { /* A broken socket is not a receipt. */ }
      if (connected) {
        const timer = setTimeout(() => {
          this.waiting.delete(eid);
          void this.send(candidate).catch(() => {});
        }, wait);
        this.waiting.set(eid, { candidate, timer, receipt: { session, connected, until } });
        return;
      }
    }
    void this.send(candidate).catch(() => {});
  }

  private async send(candidate: Candidate, retry?: MobilePushRoute) {
    const { row, event, eid } = candidate;
    const { host, store } = this.options;
    if (!host || !this.allowed(candidate, await this.policy())) return;
    const { kind, conversationId, subjectId, expiresAt } = event;
    const { ttlSec } = deliveryRules[kind];
    const now = this.now();
    const route = retry ?? mobilePushRouteSchema.parse({
      kind, conversationId, subjectId, issuedAtMs: now, validUntilMs: now + 86_400_000,
      ...(ttlSec === 0 ? { actionUntilMs: expiresAt } : {}),
    });
    let outcome: MobileOutcome["code"] = "unavailable";
    let delay = 0;
    try {
      const result = await host.pushSend({ ...pins(row), installationId: row.installationId, link: row.link, eid, route, ttlSec });
      outcome = outcomeCode.parse(result.code);
      if (outcome === "temporary" && !retry && ttlSec > 0) delay = Math.max(250, result.retryAfterMs ?? 0);
    } catch { /* A transport exception may contain secrets. */ }
    if (delay > 0 && delay <= 5_000 && !this.closed && this.waiting.size < limit) {
      const timer = setTimeout(() => {
        this.waiting.delete(eid);
        void this.send(candidate, route).catch(() => {});
      }, delay);
      this.waiting.set(eid, { candidate, timer });
    }
    await store.record(row, { code: outcome, at: this.now() });
  }
}

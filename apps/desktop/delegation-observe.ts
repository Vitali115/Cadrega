import { delegationRowSchema, type DelegationRow, type HelperToShell } from "@cadrega/contracts";

/**
 * Delivery 4 (`t4-guscio-disegno.md` §4): the helper's observation of an asking chat's
 * delegations for the native shell.
 *
 * On `delegation.observe { owner, watch }`:
 * - `owner: null`: stops the events subscription, invalidates any read in flight, says nothing.
 * - `owner: string`: subscribes to `/events` (`delegation.changed`) BEFORE the first
 *   `delegation.list` snapshot so no revision is missed between the two, reads again on every
 *   revision jump (`push.revision > lastRevision`) and on every socket reconnect, and reports
 *   `delegation.rows { owner, watch, revision, rows }` ONLY for the visit currently observed.
 *
 * Works identically on this Mac's helper (local asking chat) and on a paired Computer's helper
 * (asking chat living on that Computer). Keeps no delegation state across visits.
 */

export type DelegationDoorAnswer =
  | { ok: true; result?: unknown }
  | { ok: false; status: number; code?: string };

export interface DelegationDoor {
  request(command: Record<string, unknown>, signal?: AbortSignal): Promise<DelegationDoorAnswer>;
  events(on: { push: (push: Record<string, unknown>) => void; open: () => void; close?: () => void }): () => void;
}

const RETRY_FIRST = 250,
  RETRY_LAST = 3000;

function frameText(data: unknown): string {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
  if (ArrayBuffer.isView(data)) return new TextDecoder().decode(data);
  return "";
}

/**
 * That core's door as this helper reaches it: `POST /rpc` for `delegation.list`, and `/events`
 * for `delegation.changed` pushes (reconnected with exponential backoff; every connection fires
 * `open` so the observation reads again).
 */
export function delegationDoorOf(
  url: string,
  token: string,
  fetcher: typeof fetch = fetch,
  socket: (url: string) => WebSocket = (u) => new WebSocket(u),
): DelegationDoor {
  return {
    async request(command, signal) {
      try {
        const timeout = AbortSignal.timeout(15_000);
        const combined = signal ? AbortSignal.any([timeout, signal]) : timeout;
        const response = await fetcher(`${url}/rpc`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify(command),
          signal: combined,
        });
        const body = (await response.json().catch(() => null)) as { result?: unknown; code?: unknown } | null;
        if (response.ok) return { ok: true, result: body?.result };
        return { ok: false, status: response.status, ...(typeof body?.code === "string" ? { code: body.code } : {}) };
      } catch {
        return { ok: false, status: 0, code: "unavailable" };
      }
    },
    events(on) {
      const address = `${url.replace(/^http/, "ws")}/events?token=${encodeURIComponent(token)}&conversationId=`;
      let current: WebSocket | undefined,
        retry: ReturnType<typeof setTimeout> | undefined,
        delay = RETRY_FIRST,
        stopped = false;
      const open = () => {
        const ws = (current = socket(address));
        ws.onopen = () => {
          if (current !== ws) return;
          delay = RETRY_FIRST;
          on.open();
        };
        (ws as { binaryType?: string }).binaryType = "arraybuffer";
        ws.onmessage = (event) => {
          if (current !== ws) return;
          try {
            const parsed = JSON.parse(frameText(event.data));
            if (parsed && typeof parsed === "object") on.push(parsed as Record<string, unknown>);
          } catch {
            // Non-JSON frame: ignore.
          }
        };
        ws.onclose = () => {
          if (stopped || current !== ws) return;
          on.close?.();
          retry = setTimeout(open, delay);
          delay = Math.min(delay * 2, RETRY_LAST);
        };
      };
      open();
      return () => {
        stopped = true;
        clearTimeout(retry);
        current?.close();
      };
    },
  };
}

function parseList(value: unknown): { revision: number; rows: DelegationRow[] } | null {
  const o = value as { revision?: unknown; rows?: unknown } | null | undefined;
  if (!o || typeof o !== "object") return null;
  if (typeof o.revision !== "number" || !Number.isSafeInteger(o.revision) || o.revision < 0) return null;
  if (!Array.isArray(o.rows)) return null;
  const rows: DelegationRow[] = [];
  for (const item of o.rows) {
    const parsed = delegationRowSchema.safeParse(item);
    if (parsed.success) rows.push(parsed.data);
  }
  return { revision: o.revision, rows };
}

const MAX_REVISION_CATCHUP = 8;

export class DelegationObservation {
  private owner: string | null = null;
  private watch = 0;
  /** The highest revision published to the shell in the current visit (-1 before the first snapshot). */
  private lastRevision = -1;
  /** The highest revision seen via `delegation.changed` in the current visit. */
  private pendingRevision = -1;
  private catchupAttempts = 0;
  private reading = 0;
  private inFlight = false;
  private reread = false;
  private flight?: AbortController;
  private stopEvents?: () => void;

  constructor(
    private readonly door: DelegationDoor,
    private readonly say: (message: HelperToShell) => void,
  ) {}

  /** `delegation.observe`: observe `owner` under `watch`, or stop when `owner` is null. */
  observe(owner: string | null, watch: number) {
    this.flight?.abort();
    this.flight = undefined;
    this.owner = owner;
    this.watch = watch;
    this.lastRevision = -1;
    this.pendingRevision = -1;
    this.catchupAttempts = 0;
    this.inFlight = false;
    this.reread = false;
    this.reading++;
    if (!owner) {
      this.stopEvents?.();
      this.stopEvents = undefined;
      return;
    }
    // Subscribe BEFORE the first snapshot so a change between the two is never lost.
    if (!this.stopEvents) {
      this.stopEvents = this.door.events({
        push: (push) => this.push(push),
        open: () => {
          if (!this.owner) return;
          this.catchupAttempts = 0;
          if (this.inFlight) this.reread = true;
          else void this.read();
        },
      });
    }
    void this.read();
  }

  dispose() {
    this.observe(null, 0);
  }

  private push(push: Record<string, unknown>) {
    if (!this.owner) return;
    if (push.type !== "delegation.changed" || push.conversationId !== this.owner) return;
    const rev = push.revision;
    if (typeof rev !== "number" || !Number.isSafeInteger(rev) || rev < 0) return;
    if (rev <= this.lastRevision) return;
    this.pendingRevision = Math.max(this.pendingRevision, rev);
    this.catchupAttempts = 0;
    if (this.inFlight) {
      this.reread = true;
      return;
    }
    void this.read();
  }

  private async read() {
    const owner = this.owner,
      watch = this.watch,
      asked = ++this.reading;
    if (!owner) return;
    this.flight?.abort();
    const controller = (this.flight = new AbortController());
    this.inFlight = true;
    this.reread = false;
    try {
      const answer = await this.door.request({ method: "delegation.list", conversationId: owner }, controller.signal);
      if (this.flight === controller) this.flight = undefined;
      if (asked !== this.reading || this.owner !== owner || this.watch !== watch) return;
      this.inFlight = false;
      if (!answer.ok) {
        // Permanent older-core refusal (404 / unknown_method): stop quietly.
        const unsupported = answer.status === 404 || answer.code === "unknown_method";
        // Transient refusal (e.g. 503): if a push or reconnect open arrived during flight, reread once so it is not lost.
        if (!unsupported && this.reread) {
          this.reread = false;
          void this.read();
        }
        return;
      }
      const list = parseList(answer.result);
      if (!list) return;
      if (this.lastRevision === -1 || list.revision > this.lastRevision) {
        this.lastRevision = list.revision;
        this.say({
          type: "delegation.rows",
          owner,
          watch,
          revision: list.revision,
          rows: list.rows,
        });
      }
      if (this.lastRevision >= this.pendingRevision) {
        this.catchupAttempts = 0;
      }
      // A push arrived during flight, or the snapshot still lags behind an announced revision (bounded).
      if (this.reread) {
        this.reread = false;
        void this.read();
      } else if (this.pendingRevision > this.lastRevision && this.catchupAttempts < MAX_REVISION_CATCHUP) {
        this.catchupAttempts += 1;
        void this.read();
      }
    } catch {
      if (this.flight === controller) this.flight = undefined;
      if (asked === this.reading) {
        this.inFlight = false;
        if (this.reread) {
          this.reread = false;
          void this.read();
        }
      }
    }
  }
}

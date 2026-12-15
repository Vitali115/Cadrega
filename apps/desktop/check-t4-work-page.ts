import { CHAT_ID, COMPUTER_ID } from "../../packages/contracts/src/projects";
import { parseRemotePage } from "./computer-media";

/**
 * The Riepilogo's delegation rows as the scenes read them, in ONE builder for both samples: this work
 * page's and (bot-remoto, REVISION 2) the Bot panel's «Lavori affidati» (check-t4-bot-page.ts), the
 * same row (ActivityDelegations) in both places. A fixed fragment of each fixed script, which must
 * have `doc`, `at`, `num`, `aim` and `digest` in scope: `id`, `targetPin`, `phase`, `reach`, `since`,
 * `stopAsked`, `tokens`, `cost`, the «Apri» and «Ferma» points (only while armed) and the row's
 * notice as a digest.
 */
export const DELEGATION_ROWS = `[...doc.querySelectorAll("[data-delegation-row]")].map((row) => ({
    id: at(row, "data-delegation-row") ?? "",
    targetPin: at(row, "data-delegation-target") ?? "",
    phase: at(row, "data-delegation-phase") ?? "",
    reach: at(row, "data-delegation-reach") ?? "",
    since: num(at(row, "data-delegation-since")),
    stopAsked: at(row, "data-delegation-stop-asked") === "1",
    tokens: num(at(row, "data-delegation-tokens")),
    cost: num(at(row, "data-delegation-cost")),
    open: aim(row.querySelector("[data-delegation-open]")),
    stop: aim(row.querySelector("[data-delegation-stop]")),
    notice: digest(row.querySelector("[data-delegation-said]")),
  }))`;

/**
 * Delivery 4 (T4 — «Bot e Affida»): fixed, read-only observation of the work-out pages (Riepilogo
 * delegations, «Ferma tutte», «Affidato da …» header, composer bands, and attached chat chips) for
 * the shielded window scenes and two-Mac bench.
 *
 * Three gates, all evaluated on every request:
 * 1. `process.env.CADREGA_SHELL_CHECK === "1"` (in `shell-host.ts`);
 * 2. `isShielded()` (the helper runs under the check shield);
 * 3. `process.env.CADREGA_CHECK_T4_WORK_PAGES === "1"` (this reader's own switch).
 *
 * Fixed script in the isolated world: nothing from the request is interpolated; DOM reads only (no
 * writes, no globals, no events, no focus, no clicks). Reads ONLY `data-*` attributes filled with
 * codes/ids; free text (titles, notices, reports, chip labels) is returned ONLY as `{ length, hash }`
 * (FNV-1a 32-bit digest), NEVER in clear. Consequential controls (`open`, `stop`, `stopAll.point`)
 * return `[x, y]` ONLY when hit-tested in the viewport and armed (`data-armed` on `[data-arm]` when
 * `body[data-arming="1"]`).
 */
export const T4_WORK_PAGE = `(() => {
  const doc = document;
  const view = [0, 0, globalThis.innerWidth, globalThis.innerHeight];
  const part = (r, box) => {
    const x0 = Math.max(r.x, box[0]), y0 = Math.max(r.y, box[1]);
    const x1 = Math.min(r.x + r.width, box[2]), y1 = Math.min(r.y + r.height, box[3]);
    return r.width > 0 && r.height > 0 && x1 > x0 && y1 > y0 ? [x0, y0, x1, y1] : null;
  };
  const point = (el) => {
    if (!el || el.disabled) return null;
    const seen = part(el.getBoundingClientRect(), view);
    if (!seen) return null;
    const x = (seen[0] + seen[2]) / 2, y = (seen[1] + seen[3]) / 2;
    const hit = doc.elementFromPoint(x, y);
    return hit && (hit === el || el.contains(hit)) ? [x, y] : null;
  };
  const at = (el, name) => el?.getAttribute?.(name) ?? null;
  const num = (v) => {
    if (v === null || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const digest = (el) => {
    const text = el?.textContent ?? "";
    if (!text) return null;
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return { length: text.length, hash: h.toString(16).padStart(8, "0") };
  };
  const gated = doc.body?.dataset?.arming === "1";
  const aim = (el) => (!gated || !!el?.closest("[data-arm]")?.hasAttribute("data-armed") ? point(el) : null);

  const delegations = ${DELEGATION_ROWS};

  const stopAllBtn = doc.querySelector("[data-stop-all]");
  const stopAll = stopAllBtn
    ? {
        point: aim(stopAllBtn),
        targets: (at(stopAllBtn, "data-stop-all-targets") ?? "").split(",").filter(Boolean),
        report: digest(doc.querySelector("[data-stop-all-report]")),
      }
    : null;

  const originEl = doc.querySelector("[data-job-origin]");
  const headerOrigin = originEl
    ? {
        askingPin: at(originEl, "data-origin-pin") ?? "",
        askingChatId: at(originEl, "data-origin-chat") ?? "",
        delegationId: at(originEl, "data-origin-delegation") ?? "",
        hasTitle: at(originEl, "data-origin-has-title") === "1",
        text: digest(originEl.querySelector("[data-origin-text]")),
      }
    : null;

  const keys = doc.body?.dataset?.composerFront ?? "";
  const bands = [...doc.querySelectorAll("[data-composer-chat]")]
    .filter((b) => !b.inert && b.dataset.slot !== "none")
    .map((b) => ({
      chat: b.dataset.composerChat ?? "",
      side: b.dataset.composerSide === "1",
      keys: (b.dataset.composerChat ?? "") === keys,
      slot: b.dataset.slot ?? null,
    }));
  const bandGeneration = doc.body?.dataset?.composerBand ? Number(doc.body.dataset.composerBand) : null;

  const chips = [...doc.querySelectorAll("[data-chat-chip]")].map((el) => ({
    key: at(el, "data-chat-chip") ?? "",
    computerPin: at(el, "data-chip-computer") || null,
    place: at(el, "data-chip-place") ?? "message",
    state: at(el, "data-chip-state") ?? "ready",
    label: digest(el.querySelector("[data-chip-title]")),
    point: point(el),
  }));

  return {
    bandGeneration,
    delegations,
    stopAll,
    headerOrigin,
    bands,
    chips,
    moved: !!doc.querySelector("[data-delegation-moved]"),
  };
})()`;

const LABEL = /^[\w-]{1,80}$/;
const GEN = /^([1-9][0-9]{0,15})$/;
const LOCAL_COMPOSER = /^composer#([1-9][0-9]{0,15})$/;
const SIDE_COMPOSER = /^composer:side#([1-9][0-9]{0,15})$/;
const REMOTE_COMPOSER = /^composer@([^/#]+)#([1-9][0-9]{0,15})$/;
const LOCAL_ACTIVITY = /^activity#([1-9][0-9]{0,15})$/;
const LOCAL_CHAT = /^chat:([^/#]+)#([1-9][0-9]{0,15})$/;

export const T4_WORK_PAGE_KINDS = [
  "composer",
  "composer-side",
  "composer-remote",
  "activity",
  "activity-remote",
  "chat",
] as const;
export type T4WorkPageKind = (typeof T4_WORK_PAGE_KINDS)[number];

const validGen = (raw: string | undefined) => !!raw && GEN.test(raw) && Number.isSafeInteger(Number(raw));

/**
 * Second + third gates (evaluated on every request; first gate is `CADREGA_SHELL_CHECK === "1"` in
 * `shell-host.ts`): shielded helper AND `CADREGA_CHECK_T4_WORK_PAGES === "1"`.
 */
export function t4WorkPageOn(shielded: boolean, env: { CADREGA_CHECK_T4_WORK_PAGES?: string } = process.env): boolean {
  return shielded && env.CADREGA_CHECK_T4_WORK_PAGES === "1";
}

/**
 * Parses a `check.t4-work-page` request against the closed six-kind allow-list of work-out /
 * chat-reference web surfaces (`composer#<n>`, `composer:side#<n>`, `composer@<pin>#<n>`,
 * `activity#<n>`, `activity@<pin>/<owner>#<n>`, `chat:<CHAT_ID>#<n>`), each parsed by its kind's
 * own parser with a positive `#<n>` generation required. Rejects every sibling surface kind
 * (agents, browser, media, bot tabs, ungenerated ids, `chat#<n>`, and non-existent
 * `chat@<pin>/<owner>#<n>` — paired chats use the native timeline with `composer@<pin>`).
 */
export function t4WorkPageRequest(value: unknown): { id: string; label: string; kind: T4WorkPageKind } | null {
  const m = value as { type?: unknown; id?: unknown; label?: unknown } | null;
  if (m?.type !== "check.t4-work-page" || typeof m.id !== "string" || typeof m.label !== "string" || !LABEL.test(m.label)) return null;

  const lc = LOCAL_COMPOSER.exec(m.id);
  if (lc && validGen(lc[1])) return { id: m.id, label: m.label, kind: "composer" };

  const sc = SIDE_COMPOSER.exec(m.id);
  if (sc && validGen(sc[1])) return { id: m.id, label: m.label, kind: "composer-side" };

  const rc = REMOTE_COMPOSER.exec(m.id);
  if (rc && COMPUTER_ID.test(rc[1]!) && validGen(rc[2])) return { id: m.id, label: m.label, kind: "composer-remote" };

  const la = LOCAL_ACTIVITY.exec(m.id);
  if (la && validGen(la[1])) return { id: m.id, label: m.label, kind: "activity" };

  const page = parseRemotePage(m.id);
  if (page && page.kind === "activity" && page.generation !== undefined) {
    return { id: m.id, label: m.label, kind: "activity-remote" };
  }

  const lch = LOCAL_CHAT.exec(m.id);
  if (lch && CHAT_ID.test(lch[1]!) && validGen(lch[2])) return { id: m.id, label: m.label, kind: "chat" };

  return null;
}

/** One stderr line (`t4.work-page <json>\n`) with fixed field order. */
export function t4WorkPageLine(request: { id: string; label: string; kind: T4WorkPageKind }, seen: unknown): string | null {
  const o = seen as {
    bandGeneration?: unknown;
    delegations?: unknown;
    stopAll?: unknown;
    headerOrigin?: unknown;
    bands?: unknown;
    chips?: unknown;
    moved?: unknown;
  } | null;
  if (!o || typeof o !== "object" || !Array.isArray(o.delegations) || !Array.isArray(o.bands) || !Array.isArray(o.chips)) return null;
  const line = {
    label: request.label,
    page: request.id,
    kind: request.kind,
    bandGeneration: typeof o.bandGeneration === "number" ? o.bandGeneration : null,
    delegations: o.delegations,
    stopAll: o.stopAll ?? null,
    headerOrigin: o.headerOrigin ?? null,
    bands: o.bands,
    chips: o.chips,
    moved: o.moved === true,
  };
  return `t4.work-page ${JSON.stringify(line)}\n`;
}

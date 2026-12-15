import { parseRemotePage } from "./computer-media";
import { DELEGATION_ROWS } from "./check-t4-work-page";

/**
 * Delivery 4 (Bot pages: «Nuovo Bot» with «Vive su» and the remote Bot panel) seen from inside by
 * the window scenes, in an isolated world: one fixed observation, never a string from outside,
 * enabled only behind the shield AND `CADREGA_CHECK_T4_BOT_PAGES=1`.
 *
 * Accepted pages (each with its generation `#<n>`):
 * - `overlay#<n>`: this Mac's overlay hosting «Nuovo Bot» (`kind: "overlay"`)
 * - `bot-create@<pin>/<visit>#<n>`: a paired Computer's «Nuovo Bot» form (`kind: "bot-create"`)
 * - `tab@<pin>/<botChat>/bot#<n>`: a paired Computer's Bot panel (`kind: "bot"`). bot-remoto: the
 *   panel first shows BotPanelBody (this Mac's panel, in its paired mode), whose edits are behind its
 *   settings wheel: `panel` is then `{chat, sight, settings}` (the wheel's hittable centre, or null),
 *   and once the wheel opened the remote editor, every field below as before, `settings` (null: the
 *   wheel is hidden while a page is open) beside them. REVISION 2: `delegations`, the panel's
 *   «Lavori affidati» rows (the Riepilogo's own), in the SAME shape as the `t4.work-page` sample's
 *   rows, by the same builder (`DELEGATION_ROWS`): `id`, `targetPin`, `phase` (`stopped` once a stop
 *   is confirmed), `reach`, `since`, `stopAsked`, `tokens`, `cost`, `open` / `stop` (their points only
 *   while armed), `notice` (a digest). Never the job's title (the person's words).
 *
 * Never exports user-entered text in clear: name and description are reported as an 8-hex FNV-1a
 * digest over UTF-16 code units plus length (`nameDigest`/`nameLen`, `descriptionDigest`/`descriptionLen`),
 * so scenes can verify carry-over and edits without ever leaking text. Consequential controls
 * (`submit`, `retry`, `save`) return a hittable `[x, y]` point ONLY while their anchor carries
 * `data-armed` on a gated page (`document.body.dataset.arming === "1"`), and `null` otherwise.
 */
export const T4_BOT_PAGE = `(() => {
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
  const gated = doc.body?.dataset?.arming === "1";
  const armed = (el) => (!gated || !!el?.closest("[data-arm]")?.hasAttribute("data-armed") ? point(el) : null);
  const at = (el, name) => el.getAttribute(name);
  const textDigest = (value) => {
    const s = typeof value === "string" ? value : "";
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h ^= c & 0xff;
      h = Math.imul(h, 0x01000193) >>> 0;
      h ^= (c >>> 8) & 0xff;
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, "0");
  };
  const readFields = (root) => {
    const nameEl = root.querySelector("[data-bot-field='name']");
    const descEl = root.querySelector("[data-bot-field='description']");
    const provEl = root.querySelector("[data-bot-field='provider']");
    const modEl = root.querySelector("[data-bot-field='model']");
    const effEl = root.querySelector("[data-bot-field='effort']");
    const nameVal = typeof nameEl?.value === "string" ? nameEl.value : "";
    const descVal = typeof descEl?.value === "string" ? descEl.value : "";
    return {
      nameDigest: textDigest(nameVal),
      nameLen: nameVal.length,
      nameDisabled: !!nameEl?.disabled,
      namePoint: point(nameEl),
      descriptionDigest: textDigest(descVal),
      descriptionLen: descVal.length,
      descriptionDisabled: !!descEl?.disabled,
      descriptionPoint: point(descEl),
      provider: provEl && typeof provEl.value === "string" ? provEl.value : null,
      providerDisabled: !!provEl?.disabled,
      model: modEl && typeof modEl.value === "string" ? modEl.value : null,
      modelDisabled: !!modEl?.disabled,
      effort: effEl && typeof effEl.value === "string" ? effEl.value : null,
      effortDisabled: !!effEl?.disabled,
    };
  };

  let dialog = null;
  const createRoot = doc.querySelector("[data-bot-create]");
  if (createRoot) {
    const visitAttr = at(createRoot, "data-bot-create-visit");
    const computerAttr = at(createRoot, "data-bot-create-computer");
    const submitEl = createRoot.querySelector("[data-bot-create-submit]");
    const retryEl = createRoot.querySelector("[data-bot-create-retry]");
    const primaryEl = retryEl ?? submitEl;
    dialog = {
      visit: visitAttr ? Number(visitAttr) : null,
      computer: !computerAttr || computerAttr === "here" ? null : computerAttr,
      state: at(createRoot, "data-bot-create-state") || null,
      attemptId: at(createRoot, "data-bot-create-attempt-id") || null,
      refusal: at(createRoot, "data-bot-create-refusal") || null,
      models: at(createRoot, "data-bot-create-models") || null,
      away: at(createRoot, "data-bot-create-away") === "1",
      moved: Number(at(createRoot, "data-arm-moved") ?? 0),
      submitDisabled: !primaryEl || !!primaryEl.disabled,
      choices: [...createRoot.querySelectorAll("[data-bot-home]")].map((el) => {
        const comp = at(el, "data-bot-home");
        return {
          computer: !comp || comp === "here" ? null : comp,
          available: at(el, "data-bot-home-available") === "1",
          selected: at(el, "data-bot-home-selected") === "1",
          hasReason: at(el, "data-bot-home-reason") === "1",
          disabled: !!el.disabled || at(el, "aria-disabled") === "true",
          point: point(el),
        };
      }),
      fields: readFields(createRoot),
      submit: armed(submitEl),
      retry: armed(retryEl),
      cancel: point(createRoot.querySelector("[data-bot-create-cancel]")),
      close: point(createRoot.querySelector("[data-bot-create-close]")),
    };
  }

  let panel = null;
  const panelRoot = doc.querySelector("[data-bot-panel]");
  const bodyRoot = doc.querySelector("[data-bot-panel-body]");
  const sightOf = () => {
    const el = doc.querySelector("[data-bot-surface-sight]");
    return el ? at(el, "data-bot-surface-sight") || null : null;
  };
  const settings = point(doc.querySelector("[data-bot-settings]"));
  // The Riepilogo's row, read by the work page's own builder (check-t4-work-page.ts DELEGATION_ROWS).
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
  const aim = armed;
  const delegations = ${DELEGATION_ROWS};
  if (!panelRoot && bodyRoot) {
    panel = { chat: at(bodyRoot, "data-bot-panel-body") || null, sight: sightOf(), settings, delegations };
  }
  if (panelRoot) {
    const revAttr = at(panelRoot, "data-bot-panel-revision");
    const saveEl = panelRoot.querySelector("[data-bot-panel-save]");
    const homeOnlyEl = panelRoot.querySelector("[data-bot-panel-home-only]");
    const homeOnlyControls = homeOnlyEl
      ? homeOnlyEl.querySelectorAll("button").length +
        homeOnlyEl.querySelectorAll("input").length +
        homeOnlyEl.querySelectorAll("select").length +
        homeOnlyEl.querySelectorAll("textarea").length
      : 0;
    panel = {
      chat: at(panelRoot, "data-bot-panel-chat") || null,
      revision: revAttr !== null && revAttr !== "" ? Number(revAttr) : null,
      dirty: at(panelRoot, "data-bot-panel-dirty") === "1",
      state: at(panelRoot, "data-bot-panel-state") || null,
      refusal: at(panelRoot, "data-bot-panel-refusal") || null,
      models: at(panelRoot, "data-bot-panel-models") || null,
      away: at(panelRoot, "data-bot-panel-away") === "1",
      sight: sightOf(),
      shape: at(panelRoot, "data-bot-panel-shape") || null,
      color: at(panelRoot, "data-bot-panel-color") || null,
      moved: Number(at(panelRoot, "data-arm-moved") ?? 0),
      hasFolder: !!panelRoot.querySelector("[data-bot-panel-folder]"),
      homeOnlyKeys: [...panelRoot.querySelectorAll("[data-bot-home-only]")].map((el) => at(el, "data-bot-home-only") || ""),
      homeOnlyControls,
      saveDisabled: !saveEl || !!saveEl.disabled,
      fields: readFields(panelRoot),
      save: armed(saveEl),
      reload: point(panelRoot.querySelector("[data-bot-panel-reload]")),
      settings,
      delegations,
    };
  }

  return { dialog, panel };
})()`;

/** A label the scene names its sample with: echoed, never evaluated. */
const LABEL = /^[\w-]{1,80}$/;
/** This Mac's overlay surface with its generation (`overlay#<n>`). */
const OVERLAY = /^overlay#([1-9][0-9]{0,15})$/;

export type T4BotPageKind = "overlay" | "bot-create" | "bot";

/** Whether this helper answers `check.t4-bot-page` at all: shield on AND `CADREGA_CHECK_T4_BOT_PAGES=1`. */
export function t4BotPageOn(shielded: boolean, env: { CADREGA_CHECK_T4_BOT_PAGES?: string } = process.env): boolean {
  return shielded && env.CADREGA_CHECK_T4_BOT_PAGES === "1";
}

/**
 * Validates a `check.t4-bot-page` message: accepted ONLY for `overlay#<n>`,
 * `bot-create@<pin>/<visit>#<n>`, or `tab@<pin>/<botChat>/bot#<n>`, with a valid generation and
 * plain label.
 */
export function t4BotPageRequest(value: unknown): { id: string; label: string; kind: T4BotPageKind } | null {
  const m = value as { type?: unknown; id?: unknown; label?: unknown } | null;
  if (m?.type !== "check.t4-bot-page" || typeof m.id !== "string" || typeof m.label !== "string" || !LABEL.test(m.label)) return null;
  const ov = OVERLAY.exec(m.id);
  if (ov) return Number.isSafeInteger(Number(ov[1])) ? { id: m.id, label: m.label, kind: "overlay" } : null;
  const page = parseRemotePage(m.id);
  if (!page || page.generation === undefined) return null;
  if (page.kind !== "bot-create" && page.kind !== "bot") return null;
  return { id: m.id, label: m.label, kind: page.kind };
}

/** Formats the single stderr observation line (`t4.bot-page <json>\n`). */
export function t4BotPageLine(request: { id: string; label: string; kind: T4BotPageKind }, seen: unknown): string | null {
  const o = seen as { dialog?: unknown; panel?: unknown } | null;
  if (!o || typeof o !== "object") return null;
  const line = {
    label: request.label,
    page: request.id,
    kind: request.kind,
    dialog: request.kind === "bot" ? null : (o.dialog ?? null),
    panel: request.kind === "bot" ? (o.panel ?? null) : null,
  };
  return `t4.bot-page ${JSON.stringify(line)}\n`;
}

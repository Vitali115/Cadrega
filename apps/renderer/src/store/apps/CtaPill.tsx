import { t, useT } from "../../i18n";
import { useState } from "react";
import type { AppEntry } from "@cadrega/contracts";
import type { AppProgress } from "../../settings/appsStore";
import type { StoreApp } from "./appsCatalog";
import { InstallRing, PrepSpinner, clampProgress } from "./InstallRing";
import { useStore } from "./parts";

/**
 * One state machine for every CTA of an app, wherever it shows (shelf, hero, story, detail, updates):
 * they all read the same entry and the same progress cell, so they agree.
 *
 *   get → preparing → downloading(p) → open
 *   update → updating(p) → open        approve (widens) → updating(p) → open
 *   enable · installed · included · managed(section)
 */
export type CtaState =
  | { kind: "get" }
  | { kind: "preparing" }
  | { kind: "downloading"; progress: number }
  | { kind: "open" }
  | { kind: "installed" }
  | { kind: "update" }
  | { kind: "approve" }
  | { kind: "updating"; progress: number }
  | { kind: "enable" }
  | { kind: "included" }
  | { kind: "managed"; section: string };

export type CtaInput = {
  /** The app as `apps.list` has it; absent, it is not here (a package seen in a preview). */
  entry?: (Pick<AppEntry, "tier" | "enabled" | "next" | "current" | "nextWidens" | "managedIn" | "surfaces"> & Partial<Pick<AppEntry, "opensAs">>) | null;
  /** What the core's pushes (or the Store itself) say is under way for it. */
  progress?: AppProgress | undefined;
  /** It opens here: a tab, a page or a section of Settings. Absent, a package opens when the core says it is a tab. */
  opens?: boolean;
};

export function resolveAppCtaState({ entry, progress, opens }: CtaInput): CtaState {
  if (progress?.phase === "preparing") return { kind: "preparing" };
  if (progress?.phase === "installing") return { kind: "downloading", progress: clampProgress(progress.progress) };
  if (progress?.phase === "updating") return { kind: "updating", progress: clampProgress(progress.progress) };
  if (!entry) return { kind: "get" };
  if (entry.tier === "certified") {
    if (entry.managedIn) return { kind: "managed", section: entry.managedIn };
    if (opens) return { kind: "open" };
    if (entry.surfaces.settings) return { kind: "managed", section: entry.surfaces.settings };
    return { kind: "included" };
  }
  if (!entry.enabled) return { kind: "enable" };
  if (entry.next && entry.next !== entry.current) {
    // What reaches something new waits for the person's word; so does an agent-made app's first version.
    return entry.nextWidens?.length || (entry.tier === "built" && !entry.current) ? { kind: "approve" } : { kind: "update" };
  }
  return (opens ?? (entry.opensAs ? entry.opensAs === "tab" : !!entry.surfaces.tab)) ? { kind: "open" } : { kind: "installed" };
}

export const CTA_LABELS: Readonly<Record<CtaState["kind"], string>> = {
  get get() { return t("chat.store.ctaPill.get"); },
  get preparing() { return t("chat.store.ctaPill.preparingDownload"); },
  get downloading() { return t("chat.shared.installing"); },
  get open() { return t("chat.shared.open"); },
  get installed() { return t("chat.shared.installed"); },
  get update() { return t("chat.store.ctaPill.update"); },
  get approve() { return t("chat.store.ctaPill.approve"); },
  get updating() { return t("chat.shared.update"); },
  get enable() { return t("chat.store.ctaPill.enable"); },
  get included() { return t("chat.shared.includedLabel"); },
  get managed() { return t("chat.shared.setUp"); },
};

/** The state of one app's CTA, read from the Store's catalog and progress. */
export function useCtaState(app: StoreApp): CtaState {
  const api = useStore();
  return resolveAppCtaState({ entry: app.entry, progress: api.progress.get(app.id), opens: app.opens });
}

/**
 * The pill: «Ottieni», «Apri», «Aggiorna»… and, while something runs, the ring. `primary` is the detail
 * page's solid one, `glass` the white one on a story's frosted bar.
 */
export function CtaPill({ app, variant = "shelf", here }: { app: StoreApp; variant?: "shelf" | "primary" | "glass"; here?: boolean }) {
  const t = useT();
  const api = useStore();
  const state = useCtaState(app);
  const [tip, setTip] = useState(false);
  const label = CTA_LABELS[state.kind];
  const look = variant === "primary" ? " is-primary" : variant === "glass" ? " is-glass" : "";
  if (state.kind === "preparing")
    return (
      <span className={`ax-cta${look}`} onMouseEnter={() => setTip(true)} onMouseLeave={() => setTip(false)}>
        <PrepSpinner label={label} />
        {tip && <span className="ax-tip">{t("chat.store.ctaPill.preparingDownload")}</span>}
      </span>
    );
  if (state.kind === "downloading" || state.kind === "updating")
    return (
      <span className={`ax-cta${look}`}>
        <InstallRing progress={state.progress} label={label} />
      </span>
    );
  const still = state.kind === "included" || state.kind === "installed";
  return (
    <span className={`ax-cta${look}`}>
      <button
        type="button"
        key={state.kind}
        className={`ax-pill${look}${still ? " is-static" : ""}${state.kind === "approve" ? " is-warn" : ""}`}
        aria-label={`${label} ${app.name}`}
        onClick={(event) => {
          event.stopPropagation();
          void api.run(app, state, here);
        }}
      >
        {label}
      </button>
    </span>
  );
}

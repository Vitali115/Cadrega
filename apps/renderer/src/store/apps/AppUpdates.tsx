import { t, useT } from "../../i18n";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { AppEntry } from "@cadrega/contracts";
import { appsStore } from "../../settings/appsStore";
import { Icon } from "../../ui";
import { formatBytes, versionLabel, type StoreApp } from "./appsCatalog";
import { CtaPill, resolveAppCtaState } from "./CtaPill";
import { AppIcon, StickyBar, dayOf, useEscape, useStore } from "./parts";
import { SafeMarkdown } from "./SafeMarkdown";

/** What the version waiting says of itself: its changelog entry, else its note. */
export function updateNotes(app: StoreApp): { text: string; fromPackage: boolean } {
  const entry = app.entry;
  const next = entry.versions?.find((version) => version.id === entry.next);
  const semver = next?.version;
  const logged = semver ? app.changelog.find((item) => item.version === semver) : undefined;
  if (logged) return { text: logged.notes, fromPackage: true };
  if (next?.note) return { text: next.note, fromPackage: true };
  return { text: entry.tier === "built" ? t("chat.store.appUpdates.aNewVersionBuiltByTheAgent") : t("chat.store.appUpdates.thisPackageHasNoNotesForThis"), fromPackage: false };
}
/** Two lines of the notes for the card: list items as «•», no Markdown marks. */
export const plainNotes = (text: string) =>
  text
    .split("\n")
    .map((line) => line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "• ").replace(/^#+\s*/, "").replace(/[*_`>]/g, "").trim())
    .filter(Boolean)
    .join(" ");
const previousOf = (entry: AppEntry) => [...(entry.versions ?? [])].filter((version) => version.id !== entry.current && version.id !== entry.next).sort((a, b) => b.createdAt - a.createdAt)[0];

/** The release notes, over the card they belong to (frame 16). */
function NotesPopover({ app, anchor, onClose }: { app: StoreApp; anchor: HTMLElement; onClose: () => void }) {
  const t = useT();
  const api = useStore();
  const pop = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  useEscape(() => onClose());
  useLayoutEffect(() => {
    const root = api.root,
      el = pop.current;
    if (!root || !el) return;
    const a = anchor.getBoundingClientRect(),
      r = root.getBoundingClientRect();
    const width = el.offsetWidth,
      height = el.offsetHeight;
    let left = a.right - r.left - width;
    left = Math.max(12, Math.min(left, r.width - width - 12));
    let top = a.bottom - r.top + 8;
    if (top + height > r.height - 12) top = Math.max(12, a.top - r.top - height - 8);
    setPlace({ left, top });
  }, [anchor, api.root]);
  if (!api.layer) return null;
  const notes = updateNotes(app);
  const next = versionLabel(app.entry, app.entry.next);
  return createPortal(
    <>
      <div className="ax-pop-scrim" onClick={onClose} />
      <div ref={pop} className="ax-pop" role="dialog" aria-label={t("chat.store.appUpdates.releaseNotesFor", { name: app.name })} style={place ? { left: place.left, top: place.top } : { left: 0, top: 0, visibility: "hidden" }}>
        <SafeMarkdown text={notes.text} />
        <div className="v">
          {t("chat.shared.version")} {next}
          {app.sizeBytes !== undefined ? ` • ${formatBytes(app.sizeBytes)}` : ""}
          {!notes.fromPackage ? t("chat.store.appUpdates.noNotesInThePackage") : ""}
        </div>
      </div>
    </>,
    api.layer,
  );
}

function UpdateCard({ app }: { app: StoreApp }) {
  const t = useT();
  const api = useStore();
  const [notesAt, setNotesAt] = useState<HTMLElement | null>(null);
  const entry = app.entry;
  const next = entry.versions?.find((version) => version.id === entry.next);
  const previous = previousOf(entry);
  const notes = updateNotes(app);
  return (
    <div className="ax-up-card">
      <div className="ax-up-top">
        <AppIcon app={app} size={44} />
        <span className="ax-up-copy">
          <button type="button" onClick={() => api.push({ name: "detail", id: app.id })}>{app.name}</button>
          <small>{next ? dayOf(next.createdAt) : ""}</small>
          <small>
            {entry.current ? `${versionLabel(entry, entry.current)} → ${versionLabel(entry, entry.next)}` : t("chat.store.appUpdates.firstVersion", { versionLabel: versionLabel(entry, entry.next) ?? "" })}
            {app.tier === "built" ? t("chat.store.appUpdates.builtByTheAgent") : ""}
          </small>
        </span>
        <span className="ax-up-cta">
          <CtaPill app={app} here />
        </span>
      </div>
      {!!entry.nextWidens?.length && (
        <div className="ax-warn" role="note">
          <Icon name="alert" />
          <div>
            <b>{t("chat.store.appUpdates.requestsMoreAccessThanTheCurrentVersion")}</b>
            <ul>
              {entry.nextWidens.slice(0, 4).map((line) => (
                <li key={line}>{line}</li>
              ))}
              {entry.nextWidens.length > 4 && <li>{t("chat.store.appUpdates.and")} {entry.nextWidens.length - 4} {t("chat.store.appUpdates.moreItems")}</li>}
            </ul>
          </div>
        </div>
      )}
      <div className="ax-up-body">
        <div className="ax-up-notes">{plainNotes(notes.text)}</div>
        <button type="button" className="ax-textbtn" aria-haspopup="dialog" onClick={(event) => setNotesAt(notesAt ? null : event.currentTarget)}>
          {t("chat.store.appUpdates.more")}
        </button>
      </div>
      {previous && (
        <div className="ax-up-more">
          <button
            type="button"
            className="ax-textbtn is-muted"
            onClick={() => void api.request({ method: "apps.rollback", id: app.id, version: previous.id }).then((done) => done && api.toast(t("chat.shared.isBackOnVersion", { name: app.name, versionLabel: versionLabel(entry, previous.id) ?? "" })))}
          >
            <Icon name="undo" /> {t("chat.shared.reset")} {versionLabel(entry, previous.id)}
          </button>
        </div>
      )}
      {notesAt && <NotesPopover app={app} anchor={notesAt} onClose={() => setNotesAt(null)} />}
    </div>
  );
}

/** Aggiornamenti (frame 15): the versions waiting, «Aggiorna tutto», «Controlla aggiornamenti». */
export function AppUpdates() {
  const t = useT();
  const api = useStore();
  const { catalog } = api;
  const [checking, setChecking] = useState(false);
  const [all, setAll] = useState(false);
  const updates = catalog.updates;
  const plain = updates.filter((app) => resolveAppCtaState({ entry: app.entry, opens: app.opens }).kind === "update");
  const recent = catalog.mine
    .filter((app) => !app.waiting && (app.entry.versions?.length ?? 0) > 1 && app.entry.current)
    .map((app) => ({ app, at: app.entry.versions?.find((version) => version.id === app.entry.current)?.createdAt ?? 0 }))
    .filter(({ at }) => Date.now() - at < 30 * 86_400_000)
    .sort((a, b) => b.at - a.at)
    .map(({ app }) => app);

  const check = async () => {
    const sources = catalog.installed;
    if (!sources.length) {
      api.toast(t("chat.store.appUpdates.noInstalledAppsToCheckIncludedApps"));
      return;
    }
    setChecking(true);
    let arrived = 0,
      failed = 0;
    for (const app of sources) {
      try {
        const result = await api.client.request<{ changed?: boolean }>({ method: "apps.update", id: app.id });
        if (result?.changed) arrived++;
      } catch {
        failed++;
      }
    }
    await appsStore(api.client).refresh().catch(() => {});
    setChecking(false);
    api.toast(
      [arrived ? (arrived === 1 ? t("chat.store.appUpdates.1NewVersionPending") : t("chat.store.appUpdates.newVersionsPending", { arrived })) : t("chat.store.appUpdates.noNewVersions"), failed ? t("chat.store.appUpdates.respond", { value: failed === 1 ? t("chat.store.appUpdates.1AppDidnt") : t("chat.store.appUpdates.appsDidnt", { failed }) }) : ""].filter(Boolean).join(" "),
    );
  };
  const updateAll = async () => {
    setAll(true);
    const widening = updates.length - plain.length;
    for (const [index, app] of plain.entries()) {
      if (index) await new Promise((resolve) => setTimeout(resolve, 220));
      await api.run(app, { kind: "update" }, true);
    }
    setAll(false);
    if (widening) api.toast(widening === 1 ? t("chat.store.appUpdates.oneAppRequestsMoreAccessApproveIt") : t("chat.store.appUpdates.appsRequestMoreAccessApproveThemIndividually", { widening }));
  };

  return (
    <>
      <StickyBar
        title={t("chat.shared.updates")}
        right={
          !!plain.length && (
            <button type="button" className="ax-btn is-solid" disabled={all} onClick={() => void updateAll()}>
              {t("chat.store.appUpdates.updateAll")}
            </button>
          )
        }
      />
      <div className="ax-page ax-view-in">
        <div className="ax-titlerow">
          <h1 className="ax-h1" data-setting="apps-updates">{t("chat.shared.updates")}</h1>
          <span style={{ display: "inline-flex", gap: 16 }}>
            <button type="button" className="ax-link" disabled={checking} onClick={() => void check()}>
              {checking ? t("chat.shared.checking") : t("chat.shared.checkForUpdates")}
            </button>
            {!!plain.length && (
              <button type="button" className="ax-link" disabled={all} onClick={() => void updateAll()}>
                {t("chat.store.appUpdates.updateAll")}
              </button>
            )}
          </span>
        </div>
        {updates.length ? (
          <>
            <h2 className="ax-up-h2">
              {t("chat.shared.waiting")}<span className="ax-count">{updates.length}</span>
            </h2>
            <div className="ax-up-grid">
              {updates.map((app) => (
                <UpdateCard key={app.id} app={app} />
              ))}
            </div>
            <p className="ax-note">{t("chat.store.appUpdates.versionsThatReachANewAddressServer")}</p>
          </>
        ) : (
          <div className="ax-empty">
            <Icon name="checkCircle" />
            <b>{t("chat.store.appUpdates.allAppsAreUpToDate")}</b>
            <span>{catalog.installed.length ? t("chat.store.appUpdates.checkAnytimeCadregaReadsEachAppAgain") : t("chat.store.appUpdates.includedAppsUpdateWithCadregaAppsYou")}</span>
          </div>
        )}
        {!!recent.length && (
          <>
            <h2 className="ax-up-h2" style={{ marginTop: 18 }}>{t("chat.store.appUpdates.recentlyUpdated")}</h2>
            <div className="ax-up-grid">
              {recent.map((app) => (
                <div key={app.id} className="ax-up-card">
                  <div className="ax-up-top">
                    <AppIcon app={app} size={44} />
                    <span className="ax-up-copy">
                      <button type="button" onClick={() => api.push({ name: "detail", id: app.id })}>{app.name}</button>
                      <small>{t("chat.shared.version")} {versionLabel(app.entry, app.entry.current)} {t("chat.store.appUpdates.inUse")}</small>
                    </span>
                    <span className="ax-up-cta">
                      <CtaPill app={app} />
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </>
  );
}

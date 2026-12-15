import { t, useT } from "../../i18n";
import { useState } from "react";
import type { AppPreview } from "@cadrega/contracts";
import { Switch } from "../../settings/controls";
import { appsStore } from "../../settings/appsStore";
import { Icon } from "../../ui";
import { INCLUDED_TABS, OPEN_MODE, SWITCHED_HERE, deriveAppPermissions, formatBytes, providerLabel, versionLabel, type StoreApp } from "./appsCatalog";
import { CtaPill } from "./CtaPill";
import { InstallRing, PrepSpinner } from "./InstallRing";
import { AppIcon, Deck, useEscape, useStore } from "./parts";

/** The included apps as rows: the turn plan's switch, the others «Inclusa» with where they open. */
export function IncludedList({ apps }: { apps: readonly StoreApp[] }) {
  const t = useT();
  const api = useStore();
  return (
    <div className="ax-my-inc">
      {apps.map((app) => {
        const switched = SWITCHED_HERE.has(app.id) && !!app.entry.off;
        const section = app.entry.managedIn ?? app.entry.surfaces.settings;
        const tab = INCLUDED_TABS[app.id];
        return (
          <div key={app.id} className="ax-inc" {...(SWITCHED_HERE.has(app.id) ? { "data-setting": `app-${app.id}` } : {})}>
            <AppIcon app={app} size={40} off={switched && !app.entry.enabled} />
            <span className="ax-inc-copy">
              <button type="button" onClick={() => api.push({ name: "detail", id: app.id })}>{app.name}</button>
              <small>{app.tagline}</small>
            </span>
            <span className="ax-inc-side">
              {switched ? (
                <Switch
                  checked={app.entry.enabled}
                  label={`${app.name}: ${app.entry.enabled ? t("chat.store.myApps.on") : t("chat.store.myApps.off")}`}
                  onChange={(next) => void appsStore(api.client).setEnabled(app.id, next).catch((error) => api.toast(error instanceof Error ? error.message : String(error)))}
                />
              ) : (
                <span className="ax-tag">{t("chat.shared.includedLabel")}</span>
              )}
              {tab ? (
                <button type="button" className="ax-textbtn" onClick={() => void api.run(app, { kind: "open" })}>{t("chat.shared.open")}</button>
              ) : section ? (
                <button type="button" className="ax-textbtn" onClick={() => api.openSection(section)}>{t("chat.shared.setUp")}</button>
              ) : null}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** An installed package's row: switch, Apri, Dettagli, Disinstalla. */
function InstalledRow({ app }: { app: StoreApp }) {
  const t = useT();
  const api = useStore();
  const [confirm, setConfirm] = useState(false);
  const entry = app.entry;
  const state = !entry.enabled ? t("chat.store.myApps.disabledNoAgentCanSeeIt") : app.waiting ? t("chat.shared.versionPending", { versionLabel: versionLabel(entry, entry.next) ?? "" }) : t("chat.shared.enabled");
  return (
    <div className={`ax-my-row${entry.enabled ? "" : " is-off"}`}>
      <AppIcon app={app} size={44} off={!entry.enabled} />
      <span className="ax-my-copy">
        <button type="button" onClick={() => api.push({ name: "detail", id: app.id })}>{app.name}</button>
        <small className="is-open">{OPEN_MODE[app.openMode].row}</small>
        {(app.versionLabel || app.sizeBytes !== undefined) && <small>{[app.versionLabel ? t("chat.shared.versionWithValue", { versionLabel: app.versionLabel }) : "", app.sizeBytes !== undefined ? formatBytes(app.sizeBytes) : ""].filter(Boolean).join(" · ")}</small>}
        <small className="is-state">{state}</small>
      </span>
      <span className="ax-my-actions">
        {confirm ? (
          <>
            <button
              type="button"
              className="ax-textbtn is-danger"
              onClick={async () => {
                setConfirm(false);
                const done = await api.request({ method: "apps.remove", id: app.id });
                if (done) api.toast(t("chat.shared.wasUninstalled", { name: app.name }));
              }}
            >
              {t("chat.shared.confirmUninstall")}
            </button>
            <button type="button" className="ax-textbtn is-muted" onClick={() => setConfirm(false)}>{t("chat.shared.cancel")}</button>
          </>
        ) : (
          <>
            {app.opens && entry.enabled && <button type="button" className="ax-textbtn" onClick={() => void api.run(app, { kind: "open" })}>{t("chat.shared.open")}</button>}
            <button type="button" className="ax-textbtn" onClick={() => api.push({ name: "detail", id: app.id })}>{t("chat.shared.details")}</button>
            <button type="button" className="ax-textbtn is-danger" onClick={() => setConfirm(true)}>{t("chat.shared.uninstall")}</button>
          </>
        )}
        <Switch
          checked={entry.enabled}
          label={`${app.name}: ${entry.enabled ? t("chat.shared.enabledLabel") : t("chat.shared.disabled")}`}
          onChange={(next) => void appsStore(api.client).setEnabled(app.id, next).catch((error) => api.toast(error instanceof Error ? error.message : String(error)))}
        />
      </span>
    </div>
  );
}

/** An agent-made app: its folder, the version in use and the one waiting, and the person's word on it. */
function BuiltRow({ app }: { app: StoreApp }) {
  const t = useT();
  const api = useStore();
  const entry = app.entry;
  const [busy, setBusy] = useState(false);
  const waiting = !!entry.next && entry.next !== entry.current;
  const previous = [...(entry.versions ?? [])].filter((version) => version.id !== entry.current && version.id !== entry.next).sort((a, b) => b.createdAt - a.createdAt)[0];
  const publish = async () => {
    if (!entry.next) return;
    setBusy(true);
    appsStore(api.client).mark(app.id, { phase: "updating", progress: 0.35 });
    const done = await api.request({ method: "apps.publish", id: app.id, version: entry.next });
    appsStore(api.client).mark(app.id, undefined);
    setBusy(false);
    if (done) api.toast(t("chat.shared.versionInUse", { name: app.name, versionLabel: versionLabel(entry, entry.next) ?? "" }));
  };
  const rollback = async () => {
    if (!previous) return;
    setBusy(true);
    const done = await api.request({ method: "apps.rollback", id: app.id, version: previous.id });
    setBusy(false);
    if (done) api.toast(t("chat.shared.isBackOnVersion", { name: app.name, versionLabel: versionLabel(entry, previous.id) ?? "" }));
  };
  return (
    <div className="ax-my-built">
      <div className="ax-my-built-top">
        <AppIcon app={app} size={44} off={!entry.enabled} />
        <span className="ax-my-copy">
          <button type="button" onClick={() => api.push({ name: "detail", id: app.id })}>{app.name}</button>
          <small>{app.tagline || t("chat.store.myApps.anAppBuiltInAChat")}</small>
          {entry.sourcePath && <span className="ax-my-built-path" title={entry.sourcePath}>{entry.sourcePath}</span>}
        </span>
        <span className="ax-my-actions">
          {app.opens && entry.current && entry.enabled && <button type="button" className="ax-textbtn" onClick={() => void api.run(app, { kind: "open" })}>{t("chat.shared.open")}</button>}
          <Switch
            checked={entry.enabled}
            label={`${app.name}: ${entry.enabled ? t("chat.shared.enabledLabel") : t("chat.shared.disabled")}`}
            onChange={(next) => void appsStore(api.client).setEnabled(app.id, next).catch((error) => api.toast(error instanceof Error ? error.message : String(error)))}
          />
        </span>
      </div>
      <div className="ax-my-versions">
        {entry.current ? <span className="ax-tag is-ok">{t("chat.store.myApps.inUse")} {versionLabel(entry, entry.current)}</span> : <span className="ax-tag">{t("chat.store.myApps.noVersionInUseYet")}</span>}
        {waiting && <span className="ax-tag is-warn">{t("chat.shared.waitingLabelAlt")} {versionLabel(entry, entry.next)}</span>}
        {!!entry.keptChecks?.length && <span className="ax-tag" title={entry.keptChecks.join(", ")}>{entry.keptChecks.length === 1 ? t("chat.store.myApps.1CheckToPass") : t("chat.store.myApps.checksToPass", { length: entry.keptChecks.length })}</span>}
      </div>
      {waiting && !!entry.nextWidens?.length && (
        <div className="ax-warn" role="note">
          <Icon name="alert" />
          <div>
            <b>{t("chat.store.myApps.thePendingVersionReachesSomethingNew")}</b> {t("chat.store.myApps.itOnlyGoesLiveWithYourApproval")}
            <ul>
              {entry.nextWidens.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        </div>
      )}
      {(waiting || previous) && (
        <div className="ax-dt-actions">
          {waiting && (
            <button type="button" className={`ax-btn${entry.nextWidens?.length ? " is-warn" : " is-solid"}`} disabled={busy} onClick={() => void publish()}>
              <Icon name="check" /> {t("chat.store.myApps.approveAndPublish")}
            </button>
          )}
          {previous && (
            <button type="button" className="ax-btn" disabled={busy} onClick={() => void rollback()}>
              <Icon name="undo" /> {t("chat.store.myApps.restorePreviousVersion")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** A new app and the folder its builder chat works in (`apps.create`). */
function CreateForm({ onDone }: { onDone: () => void }) {
  const t = useT();
  const api = useStore();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="ax-form ax-view-in"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!name.trim()) return;
        setBusy(true);
        const made = await api.request<{ id: string; source: string }>({ method: "apps.create", name: name.trim(), description: description.trim() });
        setBusy(false);
        if (!made) return;
        api.toast(t("chat.store.myApps.isReadyInOpenAChatIn", { trim: name.trim(), source: made.source }));
        onDone();
      }}
    >
      <input className="ax-field" placeholder={t("chat.store.myApps.appName")} aria-label={t("chat.store.myApps.appName")} value={name} maxLength={60} autoFocus onChange={(event) => setName(event.target.value)} />
      <textarea className="ax-field" placeholder={t("chat.store.myApps.whatItShouldDoOptional")} aria-label={t("chat.store.myApps.whatItShouldDo")} value={description} maxLength={400} onChange={(event) => setDescription(event.target.value)} />
      <div className="ax-form-row">
        <button type="button" className="ax-btn" onClick={onDone}>{t("chat.shared.cancel")}</button>
        <button type="submit" className="ax-btn is-solid" disabled={!name.trim() || busy}>{busy ? t("chat.store.myApps.creating") : t("chat.store.myApps.create")}</button>
      </div>
    </form>
  );
}

/** Le mie App: what the person installed, what agents built, and what comes with Cadrega. */
export function MyApps() {
  const t = useT();
  const api = useStore();
  const { catalog } = api;
  const [creating, setCreating] = useState(false);
  return (
    <>
      <div className="ax-page ax-view-in" style={{ paddingTop: 8 }} data-setting="apps-mine">
        <header className="ax-form">
          <h1 className="ax-h1" style={{ fontSize: 20, margin: 0 }}>{t("chat.store.myApps.buildTitle")}</h1>
          <p className="ax-lead" style={{ margin: 0 }}>{t("chat.store.myApps.buildBody")}</p>
        </header>
        <section>
          <div className="ax-sec-h is-first">
            <h2>
              {t("chat.store.myApps.installedApps")}<span className="ax-count">{catalog.installed.length}</span>
            </h2>
          </div>
          {catalog.installed.length ? (
            <div className="ax-my-list">
              {catalog.installed.map((app) => (
                <InstalledRow key={app.id} app={app} />
              ))}
            </div>
          ) : (
            <div className="ax-empty is-small">
              <b>{t("chat.store.myApps.noAppsInstalledYet")}</b>
              <span>{t("chat.store.myApps.anAppIsAFolderCadregaReads")}</span>
              <button type="button" className="ax-btn" style={{ marginTop: 10 }} onClick={api.openInstall}>
                <Icon name="folder" /> {t("chat.shared.installFromFolder")}
              </button>
            </div>
          )}
        </section>
        <section data-setting="apps-built">
          <div className="ax-sec-h">
            <h2>
              {t("chat.shared.agentBuiltApps")}<span className="ax-count">{catalog.built.length}</span>{" "}
              <span className="ax-tag is-exp" title={t("chat.store.myApps.experimentalVisualChecksForNativePagesAre")}>{t("chat.shared.experimental")}</span>
            </h2>
            {!creating && (
              <button type="button" className="ax-link" onClick={() => setCreating(true)}>
                {t("chat.store.myApps.newAppWithAgent")}
              </button>
            )}
          </div>
          <p className="ax-note" style={{ marginTop: 0 }}>{t("chat.store.myApps.anAgentBuildsTheAppInIts")}</p>
          {creating && <CreateForm onDone={() => setCreating(false)} />}
          {catalog.built.length ? (
            <div className="ax-my-list">
              {catalog.built.map((app) => (
                <BuiltRow key={app.id} app={app} />
              ))}
            </div>
          ) : (
            !creating && <p className="ax-note">{t("chat.store.myApps.noneYet")}</p>
          )}
        </section>
        <section>
          <div className="ax-sec-h">
            <h2>
              {t("chat.shared.includedInCadrega")}<span className="ax-count">{catalog.included.length}</span>
            </h2>
            <button type="button" className="ax-link" onClick={() => api.push({ name: "included" })}>
              {t("chat.shared.showAll")}
            </button>
          </div>
          <IncludedList apps={catalog.included} />
        </section>
        <button type="button" className="ax-my-connect" onClick={() => api.openConnect()}>
          <Deck />
          <span className="ax-my-connect-copy">
            <b>{t("chat.shared.servicesRequiringSignInOrAKey")}</b>
            <small>{t("chat.store.myApps.gitHubVercelGmailAndOtherServicesStay")}</small>
          </span>
          <Icon name="right" />
        </button>
      </div>
    </>
  );
}

const FORMAT_LABELS: Readonly<Record<AppPreview["format"], string>> = { "agent-plugins": "Agent Plugins 1.0", get codex() { return t("chat.store.myApps.codexPlugin"); }, get claude() { return t("chat.store.myApps.claudePlugin"); } };

/** What a package would bring, read as text before anything of it runs: plain facts first, the technical ones on request. */
export function PreviewFacts({ preview }: { preview: AppPreview }) {
  const t = useT();
  const facts = deriveAppPermissions(preview);
  const [technical, setTechnical] = useState(false);
  const local = facts.servers.filter((server) => server.local).length;
  const links = facts.servers.length
    ? `${facts.servers.length === 1 ? t("chat.store.myApps.one") : facts.servers.length}${local === facts.servers.length ? t("chat.store.myApps.onThisMac") : local ? t("chat.store.myApps.onThisMacWithValue", { local }) : facts.servers.length === 1 ? t("chat.store.myApps.toAnExternalService") : t("chat.store.myApps.toExternalServices")}`
    : t("chat.shared.noneLabel");
  const rows: [string, string, boolean][] = [
    [t("chat.shared.opens"), preview.page ? t("chat.store.myApps.inATab") : t("chat.store.myApps.visibleAfterInstallation"), true],
    [t("chat.shared.connections"), links, !!facts.servers.length],
    ["Skill", facts.skills.length ? facts.skills.join(", ") : t("chat.store.myApps.none"), !!facts.skills.length],
    [t("chat.shared.addressesTheTabCanReach"), facts.network.length ? facts.network.map((entry) => entry.domain).join(", ") : t("chat.shared.noneLabel"), true],
    [t("chat.shared.activityPanelLabel"), preview.activityTool ? t("chat.store.myApps.itsOwnSection") : t("chat.store.myApps.noSection"), !!preview.activityTool],
    [t("chat.shared.agents"), preview.providers?.length ? preview.providers.map(providerLabel).join(", ") : t("chat.store.myApps.all"), true],
    [t("chat.shared.size"), formatBytes(preview.sizeBytes), preview.sizeBytes !== undefined],
  ];
  if (preview.peerConnections) rows.push([t("chat.shared.peerConnections"), t("chat.store.myApps.requestedTheyStayOffUntilYouAllow"), false]);
  const details: [string, string][] = [
    [t("chat.store.myApps.format"), FORMAT_LABELS[preview.format]],
    ...facts.servers.map((server): [string, string] => [t("chat.store.myApps.connection", { name: server.name }), `${server.kind} · ${server.address}`]),
    ...(preview.page ? [[t("chat.store.myApps.page"), preview.page] as [string, string]] : []),
    ...(preview.activityTool ? [[t("chat.store.myApps.activitySection"), preview.activityTool] as [string, string]] : []),
    ...(facts.network.some((entry) => entry.scheme) ? [[t("chat.store.myApps.fullAddresses"), facts.network.map((entry) => (entry.scheme ? `${entry.scheme}://${entry.domain}` : entry.domain)).join(", ")] as [string, string]] : []),
  ];
  return (
    <>
      <div className="ax-pk-facts">
        {rows.map(([label, value, on]) => (
          <span key={label} className={on ? "" : "is-dim"}>
            <Icon name={on ? "check" : "minus"} />
            <span>
              <b>{label}:</b> {value}
            </span>
          </span>
        ))}
      </div>
      <button type="button" className="ax-link ax-pk-tech-t" aria-expanded={technical} onClick={() => setTechnical(!technical)}>
        {technical ? t("chat.shared.hideTechnicalDetails") : t("chat.shared.technicalDetails")}
      </button>
      {technical && (
        <div className="ax-pk-tech ax-view-in">
          {details.map(([label, value]) => (
            <span key={label}>
              <small>{label}</small>
              <code>{value}</code>
            </span>
          ))}
        </div>
      )}
    </>
  );
}

type Sheet =
  | { step: "pick" }
  | { step: "reading" }
  | { step: "preview"; preview: AppPreview }
  | { step: "installing"; preview: AppPreview }
  | { step: "done"; preview: AppPreview; id: string; waiting: boolean; failed: string[] };

/** «Installa da cartella…»: choose, read, look, install (spec §2, frames 13–14). */
export function InstallSheet({ onClose }: { onClose: () => void }) {
  const t = useT();
  const api = useStore();
  const [sheet, setSheet] = useState<Sheet>({ step: "pick" });
  const [source, setSource] = useState<"folder" | "git">("folder");
  const [path, setPath] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const picker = typeof window !== "undefined" ? window.cadregaDesktop?.chooseDirectory : undefined;
  useEscape(() => {
    if (sheet.step === "installing" || sheet.step === "reading") return;
    onClose();
  });
  const read = async (from: { kind: "folder"; path: string } | { kind: "git"; url: string }) => {
    setError("");
    setSheet({ step: "reading" });
    try {
      const preview = await api.client.request<AppPreview>({ method: "apps.preview", source: from });
      setSheet({ step: "preview", preview });
    } catch (failure) {
      setError(String(failure).replace(/^Error: /, ""));
      setSheet({ step: "pick" });
    }
  };
  const install = async (preview: AppPreview) => {
    setError("");
    setSheet({ step: "installing", preview });
    try {
      const result = await api.client.request<{ id: string; next?: string | null; failed?: string[] }>({ method: "apps.install", stagingId: preview.stagingId });
      await appsStore(api.client).refresh().catch(() => {});
      setSheet({ step: "done", preview, id: result.id, waiting: !!result.next, failed: result.failed ?? [] });
    } catch (failure) {
      setError(String(failure).replace(/^Error: /, ""));
      setSheet({ step: "preview", preview });
    }
  };
  const previewApp = (preview: AppPreview) => ({
    name: preview.name,
    color: "#5d6a80",
    glyph: "stApps",
    ...(preview.store?.icon?.startsWith("/app-store/") ? { iconUrl: api.asset(preview.store.icon) } : {}),
  });
  const installed = sheet.step === "done" ? api.catalog.byId.get(sheet.id) : undefined;
  const progress =
    sheet.step === "installing"
      ? sheet.preview.installed
        ? api.progress.get(sheet.preview.installed)
        : [...api.progress.values()].find((item) => item.phase === "installing" || item.phase === "preparing")
      : undefined;
  return (
    <div className="ax-pk-scrim" onClick={(event) => event.target === event.currentTarget && sheet.step !== "installing" && onClose()}>
      <div className="ax-pk" role="dialog" aria-modal="true" aria-label={t("chat.store.myApps.installAnApp")}>
        <div className="ax-pk-h">
          <b>{sheet.step === "done" ? (sheet.waiting ? t("chat.store.myApps.newVersionPending") : t("chat.shared.installed")) : sheet.step === "pick" || sheet.step === "reading" ? t("chat.store.myApps.installAnApp") : t("chat.store.myApps.packagePreview")}</b>
          <small>
            {sheet.step === "pick"
              ? t("chat.store.myApps.chooseAnAppFolderOrEnterA")
              : sheet.step === "reading"
                ? t("chat.store.myApps.cadregaReadsTheFolderAsTextNothing")
                : sheet.step === "done"
                  ? t("chat.store.myApps.cadregaCopiedItToThisMacAnd")
                  : t("chat.store.myApps.heresWhatItWouldAddNothingStarts")}
          </small>
        </div>
        <div className="ax-pk-b">
          {error && <p className="ax-error">{error}</p>}
          {sheet.step === "pick" && (
            <>
              <div className="ax-pk-tabs" role="tablist">
                <button type="button" role="tab" aria-selected={source === "folder"} className={source === "folder" ? "is-on" : ""} onClick={() => setSource("folder")}>{t("chat.shared.folder")}</button>
                <button type="button" role="tab" aria-selected={source === "git"} className={source === "git" ? "is-on" : ""} onClick={() => setSource("git")}>Git (HTTPS)</button>
              </div>
              {source === "folder" ? (
                <div className="ax-pk-pick">
                  <input className="ax-field is-mono" placeholder={t("chat.store.myApps.usersMyApp")} aria-label={t("chat.store.myApps.folderPath")} value={path} spellCheck={false} autoFocus onChange={(event) => setPath(event.target.value)} onKeyDown={(event) => event.key === "Enter" && path.trim() && void read({ kind: "folder", path: path.trim() })} />
                  {picker && (
                    <button
                      type="button"
                      className="ax-btn"
                      onClick={async () => {
                        const chosen = await picker().catch(() => null);
                        if (!chosen) return;
                        setPath(chosen);
                        void read({ kind: "folder", path: chosen });
                      }}
                    >
                      <Icon name="folder" /> {t("chat.shared.choose")}
                    </button>
                  )}
                </div>
              ) : (
                <div className="ax-pk-pick">
                  <input className="ax-field is-mono" placeholder="https://github.com/…/app.git" aria-label={t("chat.store.myApps.repositoryURL")} value={url} spellCheck={false} autoFocus onChange={(event) => setUrl(event.target.value)} onKeyDown={(event) => event.key === "Enter" && /^https:\/\//i.test(url.trim()) && void read({ kind: "git", url: url.trim() })} />
                </div>
              )}
              <p className="ax-note">{t("chat.store.myApps.youCanAlsoInstallAppsDesignedFor")}</p>
            </>
          )}
          {sheet.step === "reading" && (
            <div className="ax-pk-read">
              <PrepSpinner label={t("chat.store.myApps.readingPackage")} />
              <span>{t("chat.store.myApps.readingPackagePending")}</span>
            </div>
          )}
          {(sheet.step === "preview" || sheet.step === "installing") && (
            <>
              <div className="ax-pk-app">
                <AppIcon app={previewApp(sheet.preview)} size={56} />
                <span>
                  <b>{sheet.preview.name}</b>
                  <small>{sheet.preview.store?.tagline ?? sheet.preview.description}</small>
                  {sheet.preview.version && <small>{t("chat.shared.version")} {sheet.preview.version}</small>}
                </span>
              </div>
              {sheet.preview.installed && (
                <div className="ax-warn" role="note">
                  <Icon name="info" />
                  <div>{t("chat.store.myApps.alreadyInstalledThisBecomesItsNextVersion")}</div>
                </div>
              )}
              {sheet.preview.chatgptOnly && (
                <div className="ax-warn" role="note">
                  <Icon name="alert" />
                  <div>{t("chat.store.myApps.thisPackagePointsToAppsOnlyChatGPT")}</div>
                </div>
              )}
              <PreviewFacts preview={sheet.preview} />
              {!!sheet.preview.problems.length && (
                <div className="ax-warn ax-pk-problems" role="note">
                  <Icon name="alert" />
                  <div>
                    <b>{t("chat.store.myApps.packageIssues")}</b>
                    <ul>
                      {sheet.preview.problems.map((problem) => (
                        <li key={problem}>{problem}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
            </>
          )}
          {sheet.step === "done" && (
            <div className="ax-pk-app ax-view-in">
              {installed ? <AppIcon app={installed} size={56} /> : <AppIcon app={previewApp(sheet.preview)} size={56} />}
              <span>
                <b>{installed?.name ?? sheet.preview.name}</b>
                <small>{sheet.waiting ? t("chat.store.myApps.theNewVersionIsWaitingInUpdates") : installed ? OPEN_MODE[installed.openMode].done : t("chat.store.myApps.ready")}</small>
                {!!sheet.failed.length && <small style={{ color: "var(--warn)" }}>{t("chat.store.myApps.didntStart")} {sheet.failed.join(", ")}</small>}
              </span>
            </div>
          )}
        </div>
        <div className="ax-pk-f">
          <span className="grow">{sheet.step === "preview" ? t("chat.store.myApps.nothingRanDuringTheReview") : ""}</span>
          {sheet.step === "pick" && (
            <>
              <button type="button" className="ax-btn" onClick={onClose}>{t("chat.shared.cancel")}</button>
              <button
                type="button"
                className="ax-btn is-solid"
                disabled={source === "folder" ? !path.trim() : !/^https:\/\//i.test(url.trim())}
                onClick={() => void read(source === "folder" ? { kind: "folder", path: path.trim() } : { kind: "git", url: url.trim() })}
              >
                {t("chat.store.myApps.readPackage")}
              </button>
            </>
          )}
          {sheet.step === "preview" && (
            <>
              <button type="button" className="ax-btn" onClick={() => setSheet({ step: "pick" })}>{t("chat.shared.back")}</button>
              <button type="button" className="ax-btn is-solid" disabled={sheet.preview.chatgptOnly} onClick={() => void install(sheet.preview)}>
                {sheet.preview.installed ? t("chat.store.myApps.addVersion") : t("chat.store.myApps.install")}
              </button>
            </>
          )}
          {sheet.step === "installing" && (
            <span className="ax-cta is-primary">
              {progress?.progress !== undefined ? <InstallRing progress={progress.progress} label={t("chat.shared.installing")} /> : <PrepSpinner label={t("chat.shared.installing")} />}
            </span>
          )}
          {sheet.step === "done" && (
            <>
              <button type="button" className="ax-btn" onClick={onClose}>{t("chat.store.myApps.done")}</button>
              {installed && (
                <button
                  type="button"
                  className="ax-btn is-solid"
                  onClick={() => {
                    onClose();
                    api.push(sheet.waiting ? { name: "updates" } : { name: "detail", id: installed.id });
                  }}
                >
                  {sheet.waiting ? t("chat.shared.updates") : t("chat.shared.details")}
                </button>
              )}
              {installed && !sheet.waiting && installed.opens && <CtaPill app={installed} variant="primary" />}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

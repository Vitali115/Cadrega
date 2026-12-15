import { t, useT } from "../../i18n";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { APP_PROVIDERS } from "@cadrega/contracts";
import { Switch } from "../../settings/controls";
import { appsStore } from "../../settings/appsStore";
import { Icon } from "../../ui";
import { CATEGORY_ICONS, INCLUDED_TABS, OPEN_MODE, categoryLabel, deriveAppPermissions, formatBytes, providerLabel, splitBytes, versionLabel, type StoreApp, type StoreMedia } from "./appsCatalog";
import { CtaPill, resolveAppCtaState } from "./CtaPill";
import { AppRow } from "./StoreHome";
import { AppIcon, Carousel, StickyBar, dayOf, reducedMotion, useStore } from "./parts";
import { SafeMarkdown } from "./SafeMarkdown";

const ORIGIN: Readonly<Record<StoreApp["tier"], [string, string]>> = {
  get certified(): [string, string] { return ["cube", t("chat.shared.includedLabel")]; },
  get installed(): [string, string] { return ["folder", t("chat.shared.installed")]; },
  get built(): [string, string] { return ["star", t("chat.store.appDetail.agentBuilt")]; },
};

/** The glyph of «Si apre»: an included app's own place, else how the core says it opens. */
const openIcon = (app: StoreApp) =>
  app.tier === "certified" ? (app.entry.surfaces.tab || app.entry.surfaces.page ? "codexFullView" : app.entry.surfaces.activity ? "activity" : "chatBubble") : OPEN_MODE[app.openMode].icon;
/** «Come si apre», in a sentence. */
export function openSentence(app: StoreApp): string {
  if (app.tier !== "certified") return OPEN_MODE[app.openMode].sentence;
  return INCLUDED_TABS[app.id] ? t("chat.store.appDetail.opensInATabBesideTheChat") : t("chat.store.appDetail.findItHere", { openLabel: app.openLabel });
}

/** The 6-column strip under the header (frame 09). */
function MetaStrip({ app }: { app: StoreApp }) {
  const t = useT();
  const permissions = deriveAppPermissions(app.entry);
  const [size, unit] = app.sizeBytes !== undefined ? splitBytes(app.sizeBytes) : app.entry.tokens ? [`~${app.entry.tokens >= 1000 ? `${Math.round(app.entry.tokens / 100) / 10}k` : app.entry.tokens}`, "token"] : ["—", app.tier === "certified" ? "nell'app" : ""];
  const providers = app.entry.providers.length;
  const providerSub = providers === 0 ? t("chat.store.appDetail.noAgents") : `${app.entry.providers.slice(0, 3).map(providerLabel).join(", ")}${providers > 3 ? ` +${providers - 3}` : ""}`;
  const cells: [string, ReactNode, string][] = [
    [t("chat.shared.category"), <Icon name={app.category ? CATEGORY_ICONS[app.category] : "cube"} />, categoryLabel(app.category)],
    [app.sizeBytes !== undefined || !app.entry.tokens ? t("chat.shared.size") : t("chat.store.appDetail.context"), size, unit],
    [t("chat.shared.opens"), <Icon name={openIcon(app)} />, app.openLabel],
    ["Provider", providers === 0 ? "—" : permissions.allProviders || providers >= APP_PROVIDERS.length ? t("chat.store.appDetail.all") : String(providers), providerSub],
    [t("chat.store.appDetail.licenseTitle"), app.license ? <span style={{ fontSize: 15 }}>{app.license}</span> : "—", app.license ? t("chat.store.appDetail.license") : app.tier === "certified" ? t("chat.shared.withCadrega") : t("chat.store.appDetail.unspecified")],
    [t("chat.store.appDetail.source"), <Icon name={ORIGIN[app.tier][0]} />, ORIGIN[app.tier][1]],
  ];
  return (
    <div className="ax-dt-meta">
      {cells.map(([label, value, sub]) => (
        <div key={label}>
          <small>{label}</small>
          <b>{value}</b>
          <span>{sub}</span>
        </div>
      ))}
    </div>
  );
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

/** A video of the package (frame 12): muted and looped while in sight, with play/pause and sound. */
function VideoSlot({ item }: { item: StoreMedia }) {
  const t = useT();
  const video = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(true);
  const [duration, setDuration] = useState<number>();
  const [failed, setFailed] = useState(false);
  const wanted = useRef(!reducedMotion());
  useEffect(() => {
    const el = video.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting && wanted.current) void el.play().catch(() => {});
      else el.pause();
    }, { threshold: 0.5 });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  if (failed) {
    return (
      <div className="ax-dt-m">
        {item.posterUrl && <img src={item.posterUrl} alt={item.caption ?? ""} />}
        <span className="ax-vid-tag">{t("chat.store.appDetail.videoUnavailable")}</span>
      </div>
    );
  }
  return (
    <div className="ax-dt-m">
      <video
        ref={video}
        src={item.url}
        {...(item.posterUrl ? { poster: item.posterUrl } : {})}
        muted={muted}
        loop
        playsInline
        preload="metadata"
        aria-label={item.caption ?? t("chat.store.appDetail.videoPreview")}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onLoadedMetadata={(event) => Number.isFinite(event.currentTarget.duration) && setDuration(event.currentTarget.duration)}
        onError={() => setFailed(true)}
      />
      <span className="ax-vid-tag">{t("chat.shared.preview")}{duration ? ` · ${clock(duration)}` : ""}</span>
      <button
        type="button"
        className="ax-vid-btn is-l"
        aria-label={playing ? t("chat.store.appDetail.pause") : t("chat.store.appDetail.play")}
        onClick={() => {
          const el = video.current;
          if (!el) return;
          wanted.current = el.paused;
          if (el.paused) void el.play().catch(() => {});
          else el.pause();
        }}
      >
        {playing ? (
          <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
            <rect x="6.6" y="5.2" width="3.8" height="13.6" rx="1" fill="currentColor" />
            <rect x="13.6" y="5.2" width="3.8" height="13.6" rx="1" fill="currentColor" />
          </svg>
        ) : (
          <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M8 5.6v12.8L18.6 12z" fill="currentColor" />
          </svg>
        )}
      </button>
      <button type="button" className="ax-vid-btn is-r" aria-label={muted ? t("chat.store.appDetail.unmute") : t("chat.store.appDetail.mute")} onClick={() => setMuted(!muted)}>
        <Icon name={muted ? "speakerOff" : "speaker"} />
      </button>
    </div>
  );
}

function MediaCarousel({ app }: { app: StoreApp }) {
  const t = useT();
  const api = useStore();
  const images = app.media.filter((item) => item.kind === "image");
  return (
    <div className="ax-dt-media">
      <Carousel className="is-media" trackClassName="ax-dt-track" label={t("chat.store.appDetail.screenshotsAndVideos")}>
        {app.media.map((item, index) => (
          <figure key={`${item.src}:${index}`}>
            {item.kind === "video" ? (
              <VideoSlot item={item} />
            ) : (
              <button type="button" className="ax-dt-m is-image" aria-label={item.caption ? t("chat.store.appDetail.enlarge", { caption: item.caption }) : t("chat.store.appDetail.enlargeScreenshot")} onClick={() => api.openLightbox(images, images.indexOf(item))}>
                <img src={item.url} alt={item.caption ?? ""} loading="lazy" draggable={false} />
              </button>
            )}
            {item.caption && <figcaption className="ax-dt-cap">{item.caption}</figcaption>}
          </figure>
        ))}
      </Carousel>
    </div>
  );
}

/** «Permessi e sandbox» (frame 11): read from the package, never from what it says of itself. */
export function PermissionsCard({ app }: { app: StoreApp }) {
  const t = useT();
  const api = useStore();
  const facts = deriveAppPermissions(app.entry);
  const [open, setOpen] = useState(false);
  const hasMore = !!(facts.servers.length || facts.tools.length || facts.network.length || facts.skills.length || facts.walletCards.length || facts.mcp.length);
  return (
    <section className="ax-dt-sec" data-setting="app-permissions">
      <div className="ax-dt-sec-h">
        <h2>{t("chat.store.appDetail.permissionsAndSandbox")}</h2>
        {hasMore && (
          <button type="button" className="ax-link" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? t("chat.shared.hideTechnicalDetails") : t("chat.shared.technicalDetails")}
          </button>
        )}
      </div>
      <p className="ax-dt-small">
        {app.tier === "certified" ? (
          <>{t("chat.store.appDetail.partOfCadregaNoPackageToRead")}</>
        ) : (
          <>{t("chat.store.appDetail.basedOnWhatTheAppActuallyContains")}</>
        )}
      </p>
      {!!facts.widens.length && (
        <div className="ax-warn" role="note">
          <Icon name="alert" />
          <div>
            <b>{t("chat.store.appDetail.thePendingVersionRequestsMoreAccess")}</b> {t("chat.store.appDetail.beforeUpdatingReviewWhatItAdds")}
            <ul>
              {facts.widens.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        </div>
      )}
      <div className="ax-pm-grid">
        {facts.summary.map((card) => (
          <div key={card.id} className={`ax-pm-card${card.tone === "warn" ? " is-warn" : ""}`}>
            <Icon name={card.icon} />
            <b>{card.title}</b>
            <small>{card.text}</small>
          </div>
        ))}
      </div>
      {hasMore && (
        <div className={`ax-pm-more${open ? " is-open" : ""}`} aria-hidden={!open}>
          <div>
            <div className="ax-pm-cols">
              {(!!facts.servers.length || !!facts.mcp.length) && (
                <div className="ax-pm-box">
                  <h3>{t("chat.shared.connections")}</h3>
                  <div className="ax-pm-list">
                    {facts.mcp.map((name) => (
                      <span key={`mcp:${name}`}>
                        {name}
                        <em>{name.startsWith("wallet_") ? "Connect" : "app"}</em>
                      </span>
                    ))}
                    {facts.servers.map((server) => (
                      <span key={`server:${server.name}`} title={server.address}>
                        {server.name} · {server.address}
                        <em className={server.local ? "r" : "w"}>{server.kind === "stdio" ? "stdio" : server.local ? t("chat.store.appDetail.local") : "http"}</em>
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {!!facts.network.length && (
                <div className="ax-pm-box">
                  <h3>{t("chat.shared.addressesTheTabCanReach")}</h3>
                  <div className="ax-pm-list">
                    {facts.network.map((entry) => (
                      <span key={`${entry.kind}:${entry.scheme ?? ""}:${entry.domain}`}>
                        {entry.domain}
                        <em>{entry.kind === "connect" ? t("chat.store.appDetail.data") : t("chat.store.appDetail.resources")}{entry.scheme ? ` · ${entry.scheme}` : ""}</em>
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {!!facts.tools.length && (
                <div className="ax-pm-box is-wide">
                  <h3>
                    {t("chat.store.appDetail.tools")} {facts.readOnlyTools} {t("chat.store.appDetail.readOnly")} {facts.tools.length - facts.readOnlyTools} {t("chat.store.appDetail.thatMakeChanges")}
                  </h3>
                  <div className="ax-pm-list ax-pm-tools">
                    {facts.tools.map((tool) => (
                      <span key={tool.name} title={tool.text}>
                        {tool.name}
                        <em className={tool.readOnly ? "r" : "w"}>{tool.readOnly ? t("chat.store.appDetail.reads") : t("chat.store.appDetail.modifies")}</em>
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {!!facts.skills.length && (
                <div className="ax-pm-box">
                  <h3>Skill</h3>
                  <div className="ax-pm-list">
                    {facts.skills.map((skill) => (
                      <span key={skill}>
                        {skill}
                        <em>{facts.allProviders || facts.providers.length >= APP_PROVIDERS.length ? t("chat.store.appDetail.everyAgent") : facts.providers.map(providerLabel).join(", ")}</em>
                      </span>
                    ))}
                  </div>
                </div>
              )}
              <div className="ax-pm-box">
                <h3>{t("chat.store.appDetail.agentsAndData")}</h3>
                <div className="ax-pm-list">
                  <span>
                    Provider
                    <em>{facts.providers.length ? facts.providers.map(providerLabel).join(", ") : t("chat.shared.noneLabel")}</em>
                  </span>
                  <span>
                    {t("chat.store.appDetail.appData")}
                    <em className={facts.data ? "w" : "r"}>{facts.data ? t("chat.store.appDetail.itsOwnFolder") : t("chat.shared.noneLabel")}</em>
                  </span>
                  {facts.peers && (
                    <span>
                      {t("chat.shared.peerConnections")}
                      <em className={facts.peers.allowed ? "w" : "r"}>{facts.peers.allowed ? t("chat.store.appDetail.allowed") : t("chat.store.appDetail.off")}</em>
                    </span>
                  )}
                </div>
              </div>
              {!!facts.walletCards.length && (
                <div className="ax-pm-box is-wide">
                  <h3>{t("chat.store.appDetail.cardsInConnect")}</h3>
                  <div className="ax-pm-list">
                    {facts.walletCards.map((card) => (
                      <span key={card.id}>
                        {card.label}
                        <button type="button" className="ax-textbtn" tabIndex={open ? 0 : -1} onClick={() => api.openConnect({ connectionId: card.id })}>
                          {t("chat.store.appDetail.openInConnect")}
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {!!facts.walletCards.length && !open && (
        <p className="ax-note">
          {t("chat.store.appDetail.thisAppsKeysStayInConnect")}{" "}
          <button type="button" className="ax-textbtn" onClick={() => api.openConnect({ connectionId: facts.walletCards[0]!.id })}>
            {t("chat.store.appDetail.openInConnect")}
          </button>
        </p>
      )}
    </section>
  );
}

/** «Novità» and the versions before (frame 10). */
function WhatsNew({ app }: { app: StoreApp }) {
  const t = useT();
  const [all, setAll] = useState(false);
  const entries = app.changelog;
  const versions = [...(app.entry.versions ?? [])].sort((a, b) => b.createdAt - a.createdAt);
  if (!entries.length && !versions.length) return null;
  const latest = entries[0];
  return (
    <section className="ax-dt-sec">
      <div className="ax-dt-sec-h">
        <h2>{t("chat.store.appDetail.whatsNew")}</h2>
        {(entries.length > 1 || (!entries.length && versions.length > 1)) && (
          <button type="button" className="ax-link" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? t("chat.shared.hide") : t("chat.store.appDetail.versionHistory")}
          </button>
        )}
      </div>
      {latest ? (
        <>
          <div className="ax-dt-ver">
            <span>{dayOf(latest.date)}</span>
            <span>{t("chat.shared.version")} {latest.version}</span>
          </div>
          <SafeMarkdown className="ax-dt-notes" text={latest.notes} />
        </>
      ) : (
        <div className="ax-dt-ver">
          <span>{dayOf(versions[0]!.createdAt)}</span>
          <span>{t("chat.shared.version")} {versions[0]!.version ?? versions[0]!.id.slice(0, 7)}{versions[0]!.id === app.entry.current ? t("chat.store.appDetail.inUse") : ""}</span>
        </div>
      )}
      {all && (
        <div className="ax-dt-history ax-view-in">
          {entries.length
            ? entries.slice(1).map((entry) => (
                <div key={entry.version}>
                  <div className="ax-dt-ver">
                    <span>{dayOf(entry.date)}</span>
                    <span>{t("chat.shared.version")} {entry.version}</span>
                  </div>
                  <SafeMarkdown className="ax-dt-notes" text={entry.notes} />
                </div>
              ))
            : versions.slice(1).map((version) => (
                <div key={version.id}>
                  <div className="ax-dt-ver">
                    <span>{dayOf(version.createdAt)}</span>
                    <span>
                      {t("chat.shared.version")} {version.version ?? version.id.slice(0, 7)}
                      {version.id === app.entry.current ? t("chat.store.appDetail.inUse") : version.id === app.entry.next ? t("chat.store.appDetail.pending") : ""}
                    </span>
                  </div>
                  {version.note && <p className="ax-dt-notes">{version.note}</p>}
                </div>
              ))}
        </div>
      )}
    </section>
  );
}

function Information({ app }: { app: StoreApp }) {
  const t = useT();
  const rows: { label: string; value: ReactNode }[] = [
    { label: t("chat.shared.author"), value: app.author },
    { label: t("chat.shared.size"), value: app.sizeBytes !== undefined ? formatBytes(app.sizeBytes) : app.tier === "certified" ? t("chat.shared.partOfCadrega") : "—" },
    { label: t("chat.shared.category"), value: categoryLabel(app.category) },
    { label: t("chat.store.appDetail.howItOpens"), value: openSentence(app) },
    { label: t("chat.store.appDetail.compatibility"), value: app.platforms.length ? app.platforms.join(", ") : app.entry.needs.host === "desktop" ? t("chat.store.appDetail.macApp") : t("chat.shared.thisMacLabel") },
    { label: t("chat.store.appDetail.licenseTitle"), value: app.license ?? (app.tier === "certified" ? t("chat.store.appDetail.sameAsCadrega") : t("chat.store.appDetail.unspecifiedLabel")) },
    { label: t("chat.shared.version"), value: app.tier === "certified" ? t("chat.store.appDetail.withCadrega") : (app.versionLabel ?? "—") },
  ];
  if (app.tier !== "certified" && app.entry.source) rows.push({ label: t("chat.store.appDetail.source"), value: app.entry.source });
  if (app.links.repository) rows.push({ label: "Repository", value: <a href={app.links.repository} target="_blank" rel="noopener noreferrer">{app.links.repository.replace(/^https:\/\//, "")}</a> });
  if (app.links.homepage) rows.push({ label: t("chat.store.appDetail.website"), value: <a href={app.links.homepage} target="_blank" rel="noopener noreferrer">{app.links.homepage.replace(/^https:\/\//, "")}</a> });
  if (app.links.docs) rows.push({ label: t("chat.store.appDetail.documentation"), value: <a href={app.links.docs} target="_blank" rel="noopener noreferrer">{app.links.docs.replace(/^https:\/\//, "")}</a> });
  if (app.entry.sourcePath) rows.push({ label: t("chat.shared.folder"), value: <span title={app.entry.sourcePath}>{app.entry.sourcePath}</span> });
  return (
    <section className="ax-dt-sec">
      <h2>{t("chat.store.appDetail.information")}</h2>
      <div className="ax-inf">
        {rows.map((row) => (
          <div key={row.label} className={`ax-inf-i${row.label === t("chat.store.appDetail.howItOpens") ? " is-wrap" : ""}`}>
            <small>{row.label}</small>
            <div>{row.value}</div>
          </div>
        ))}
      </div>
    </section>
  );
}

/** Switch, check for a version, uninstall: what a package of the person's can have done to it. */
function Manage({ app }: { app: StoreApp }) {
  const t = useT();
  const api = useStore();
  const [confirm, setConfirm] = useState(false);
  const [checking, setChecking] = useState(false);
  const entry = app.entry;
  const previous = [...(entry.versions ?? [])].filter((version) => version.id !== entry.current && version.id !== entry.next).sort((a, b) => b.createdAt - a.createdAt)[0];
  return (
    <section className="ax-dt-sec" data-setting={`app-${app.id}`}>
      <h2>{t("chat.store.appDetail.manage")}</h2>
      <div className="ax-my-row">
        <span className="ax-my-copy">
          <b>{entry.enabled ? t("chat.shared.enabled") : t("chat.store.appDetail.disabled")}</b>
          <small>
            {entry.enabled
              ? app.openMode === "tab"
                ? t("chat.store.appDetail.agentsHaveItsToolsAndItsTab")
                : app.openMode === "chat"
                  ? t("chat.store.appDetail.agentsHaveItsToolsAndItsPage")
                  : t("chat.store.appDetail.agentsHaveItsTools")
              : app.openMode === "tab"
                ? t("chat.store.appDetail.noAgentCanSeeItAndIts")
                : t("chat.store.appDetail.noAgentCanSeeIt")}
          </small>
        </span>
        <Switch checked={entry.enabled} label={`${app.name}: ${entry.enabled ? t("chat.shared.enabledLabel") : t("chat.shared.disabled")}`} onChange={(next) => void api.request({ method: "apps.setEnabled", id: app.id, enabled: next }).then(() => appsStore(api.client).refresh().catch(() => {}))} />
      </div>
      <div className="ax-dt-actions" style={{ marginTop: 12 }}>
        {app.tier === "installed" && (
          <button
            type="button"
            className="ax-btn"
            disabled={checking}
            onClick={async () => {
              setChecking(true);
              const result = await api.request<{ changed?: boolean; next?: string | null }>({ method: "apps.update", id: app.id });
              setChecking(false);
              if (result) api.toast(result.changed === false ? t("chat.store.appDetail.isAlreadyUpToDate", { name: app.name }) : t("chat.store.appDetail.aNewVersionOfIsWaitingIn", { name: app.name }));
            }}
          >
            <Icon name="refresh" /> {checking ? t("chat.shared.checking") : t("chat.shared.checkForUpdates")}
          </button>
        )}
        {previous && (
          <button type="button" className="ax-btn" onClick={() => void api.request({ method: "apps.rollback", id: app.id, version: previous.id }).then((done) => done && api.toast(t("chat.shared.isBackOnVersion", { name: app.name, versionLabel: versionLabel(entry, previous.id) ?? "" })))}>
            <Icon name="undo" /> {t("chat.shared.reset")} {versionLabel(entry, previous.id)}
          </button>
        )}
        {confirm ? (
          <>
            <button
              type="button"
              className="ax-btn is-danger"
              onClick={async () => {
                const done = await api.request({ method: "apps.remove", id: app.id });
                if (!done) return;
                api.toast(t("chat.shared.wasUninstalled", { name: app.name }));
                api.back();
              }}
            >
              <Icon name="trash" /> {t("chat.shared.confirmUninstall")}
            </button>
            <button type="button" className="ax-btn" onClick={() => setConfirm(false)}>{t("chat.shared.cancel")}</button>
          </>
        ) : (
          <button type="button" className="ax-btn is-danger" onClick={() => setConfirm(true)}>
            <Icon name="trash" /> {t("chat.shared.uninstall")}
          </button>
        )}
      </div>
      {confirm && <p className="ax-note">{t("chat.store.appDetail.removesTheAppItsVersionsAndIts")}</p>}
    </section>
  );
}

/** One app's page (frames 09–12). */
export function AppDetail({ id }: { id: string }) {
  const t = useT();
  const api = useStore();
  const app = api.catalog.byId.get(id);
  const [more, setMore] = useState(false);
  const state = resolveAppCtaState({ entry: app?.entry, progress: api.progress.get(id), ...(app ? { opens: app.opens } : {}) });
  if (!app) {
    return (
      <>
        <StickyBar />
        <div className="ax-page ax-view-in">
          <div className="ax-empty">
            <Icon name="info" />
            <b>{t("chat.store.appDetail.thisAppIsGone")}</b>
            <span>{t("chat.store.appDetail.itWasUninstalledOrNeverArrivedOn")}</span>
          </div>
        </div>
      </>
    );
  }
  const entry = app.entry;
  const sameAuthor = api.catalog.all.filter((other) => other.id !== app.id && other.author === app.author).slice(0, 12);
  const hint =
    state.kind === "approve"
      ? t("chat.store.appDetail.thePendingVersionRequestsMoreAccessReview")
      : state.kind === "update"
        ? t("chat.shared.versionPending", { versionLabel: versionLabel(entry, entry.next) ?? "" })
        : state.kind === "managed"
          ? t("chat.store.appDetail.configureItOnItsSettingsPage")
          : state.kind === "installed" && app.openMode === "chat"
            ? t("chat.shared.opensInChatWhenYouAskThe")
            : state.kind === "installed" && app.openMode === "agents"
              ? t("chat.shared.enableForAgents")
          : app.tier === "certified"
            ? t("chat.store.appDetail.includedInCadrega")
            : app.versionLabel
              ? t("chat.shared.versionWithValue", { versionLabel: app.versionLabel })
              : "";
  return (
    <>
      <StickyBar
        title={app.name}
        icon={<AppIcon app={app} size={22} />}
        right={<CtaPill app={app} here />}
      />
      <div className="ax-page ax-view-in">
        <header className="ax-dt-head">
          <AppIcon app={app} size={108} off={!entry.enabled && app.tier !== "certified"} />
          <div className="ax-dt-copy">
            <h1 className="ax-dt-title">{app.name}</h1>
            <div className="ax-dt-author">{app.tagline}</div>
            <div className="ax-dt-tags">
              <span className="ax-tag">{app.author}</span>
              {app.tier === "built" && <span className="ax-tag is-exp" title={t("chat.store.appDetail.agentBuiltAppsAreExperimentalVisualChecks")}>{t("chat.shared.experimental")}</span>}
              {app.tier !== "certified" && !entry.enabled && <span className="ax-tag is-warn">{t("chat.store.appDetail.disabled")}</span>}
              {app.waiting && <span className="ax-tag is-ok">{t("chat.shared.update")}</span>}
            </div>
            <div className="ax-dt-cta">
              <CtaPill app={app} variant="primary" here />
              {hint && <span className="ax-dt-hint">{hint}</span>}
            </div>
          </div>
        </header>
        <MetaStrip app={app} />
        {!!app.media.length && <MediaCarousel app={app} />}
        {!!entry.problems?.length && (
          <div className="ax-warn" role="note">
            <Icon name="alert" />
            <div>
              <b>{t("chat.store.appDetail.cadregaFoundSomethingInThePackage")}</b>
              <ul>
                {entry.problems.map((problem) => (
                  <li key={problem}>{problem}</li>
                ))}
              </ul>
            </div>
          </div>
        )}
        <section className="ax-dt-sec">
          <div className="ax-dt-desc">
            {(() => {
              const collapsible = app.description.length > 180 || app.description.includes("\n");
              return (
                <div className={`ax-dt-text${!collapsible || more ? " is-open" : ""}`}>
                  <SafeMarkdown text={app.description || t("chat.store.appDetail.thePackageHasNoDescription")} />
                  {collapsible && (
                    <button type="button" className="ax-more" onClick={() => setMore(!more)}>
                      {more ? t("chat.shared.showLess") : t("chat.store.appDetail.showMore")}
                    </button>
                  )}
                </div>
              );
            })()}
            <div className="ax-dt-links">
              <span style={{ color: "var(--accent)" }}>{app.author}</span>
              {app.links.homepage && (
                <a href={app.links.homepage} target="_blank" rel="noopener noreferrer">
                  {t("chat.store.appDetail.website")} <Icon name="external" />
                </a>
              )}
              {app.links.repository && (
                <a href={app.links.repository} target="_blank" rel="noopener noreferrer">
                  Repository <Icon name="repo" />
                </a>
              )}
              {app.links.docs && (
                <a href={app.links.docs} target="_blank" rel="noopener noreferrer">
                  {t("chat.store.appDetail.documentation")} <Icon name="info" />
                </a>
              )}
            </div>
          </div>
        </section>
        <WhatsNew app={app} />
        <PermissionsCard app={app} />
        <Information app={app} />
        {app.tier !== "certified" && <Manage app={app} />}
        {!!sameAuthor.length && (
          <section className="ax-dt-sec">
            <div className="ax-dt-sec-h">
              <h2>{t("chat.store.appDetail.moreFrom")} {app.author}</h2>
            </div>
            <Carousel trackClassName="ax-shelf-track" label={t("chat.store.appDetail.moreFromWithValue", { author: app.author })}>
              {sameAuthor.map((other) => (
                <AppRow key={other.id} app={other} />
              ))}
            </Carousel>
          </section>
        )}
      </div>
    </>
  );
}

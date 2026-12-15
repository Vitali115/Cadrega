import { useT } from "../../i18n";
import { useRef, type CSSProperties } from "react";
import { Icon } from "../../ui";
import { WALLET_LOGOS } from "../../wallet/logos";
import { CATEGORY_LABELS, OPEN_MODE, STORE_PICKS, categoryLabel, homeStories, inCategory, searchApps, tryApps, type StoreApp, type StoreCategory, type StorePick, type StoreStory } from "./appsCatalog";
import { CtaPill } from "./CtaPill";
import { IncludedList } from "./MyApps";
import { AppIcon, Carousel, StickyBar, StoryArt, useStore } from "./parts";

/** One app in a shelf or a grid: icon, name, one line, its CTA. */
export function AppRow({ app }: { app: StoreApp }) {
  const api = useStore();
  const open = () => api.push({ name: "detail", id: app.id });
  return (
    <div
      className="ax-row"
      role="button"
      tabIndex={0}
      aria-label={app.name}
      onClick={open}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          open();
        }
      }}
    >
      <AppIcon app={app} size={64} off={!app.entry.enabled && app.tier !== "certified"} />
      <span className="ax-row-copy">
        <b>{app.name}</b>
        <small>{app.tagline || categoryLabel(app.category)}</small>
        <span className="ax-row-cta">
          <CtaPill app={app} />
        </span>
      </span>
    </div>
  );
}

/** A story's card in the hero: eyebrow, title, subtitle over a 16:10 picture. */
function HeroItem({ story, apps }: { story: StoreStory; apps?: readonly StoreApp[] }) {
  const api = useStore();
  const art = useRef<HTMLDivElement>(null);
  return (
    <button type="button" className="ax-hero-i" onClick={() => api.openStory(story, art.current)}>
      <div className="ax-eyebrow">{story.eyebrow}</div>
      <div className="ax-hero-t">{story.title}</div>
      {story.subtitle && <div className="ax-hero-s">{story.subtitle}</div>}
      <div ref={art} className="ax-art">
        <StoryArt story={story} {...(apps ? { apps } : {})} />
      </div>
    </button>
  );
}

/** A tall editorial card (frame 03): the picture, a scrim, the words at the bottom. */
function EditorialCard({ story }: { story: StoreStory }) {
  const api = useStore();
  const art = useRef<HTMLDivElement>(null);
  return (
    <button type="button" className="ax-ed" onClick={() => api.openStory(story, art.current)}>
      <div ref={art} className="ax-art">
        <StoryArt story={story} />
        <div className="ax-scrim" />
        <div className="ax-ed-copy">
          <div className="ax-eyebrow is-light">{story.eyebrow}</div>
          <b>{story.title}</b>
          {story.subtitle && <small>{story.subtitle}</small>}
        </div>
      </div>
    </button>
  );
}

/** Two rows of three that page sideways, under a title with «Mostra tutto». */
function Shelf({ title, apps, onAll, first }: { title: string; apps: readonly StoreApp[]; onAll?: () => void; first?: boolean }) {
  const t = useT();
  if (!apps.length) return null;
  return (
    <section>
      <div className={`ax-sec-h${first ? " is-first" : ""}`}>
        <h2>
          {title}
          <span className="ax-count">{apps.length}</span>
        </h2>
        {onAll && (
          <button type="button" className="ax-link" onClick={onAll}>
            {t("chat.shared.showAll")}
          </button>
        )}
      </div>
      <Carousel trackClassName="ax-shelf-track" label={title}>
        {apps.map((app) => (
          <AppRow key={app.id} app={app} />
        ))}
      </Carousel>
    </section>
  );
}

/** A service of Connect's catalog, as Scopri points to it: its mark on its colour (Connect's own), else its initial. */
function PickCard({ pick }: { pick: StorePick }) {
  const t = useT();
  const api = useStore();
  const { entry } = pick;
  const logo = WALLET_LOGOS[entry.id];
  const connection = api.connections.find((item) => item.catalogId === entry.id);
  const label = connection ? t("chat.store.storeHome.openInConnect") : t("chat.store.storeHome.connectInConnect");
  return (
    <div className="ax-pick">
      <span className="ax-pick-mark" style={{ "--c": entry.color } as CSSProperties} aria-hidden="true">
        {logo ? (
          <svg viewBox={logo.viewBox} width="1em" height="1em" fill="currentColor">
            {logo.paths.map((d, index) => <path key={index} d={d} />)}
          </svg>
        ) : (
          [...entry.label][0]?.toUpperCase()
        )}
      </span>
      <span className="ax-pick-copy">
        <b>{entry.label}</b>
        <small>{pick.blurb}</small>
        <span className="ax-row-cta">
          <button
            type="button"
            className="ax-pill"
            aria-label={`${label}: ${entry.label}`}
            onClick={() => api.openConnect(connection ? { connectionId: connection.id } : { catalogId: entry.id })}
          >
            {label}
          </button>
        </span>
      </span>
    </div>
  );
}

/**
 * «Da provare»: the installed apps that open in a tab, those that open in the chat, then a few services that
 * live in Connect. A group with nothing in it is not drawn; nothing here is offered that is not on this Mac.
 */
function TryShelf() {
  const t = useT();
  const api = useStore();
  const { tab, chat } = tryApps(api.catalog);
  const groups: { id: string; title: string; icon: string; apps: StoreApp[] }[] = [
    { id: "tab", title: OPEN_MODE.tab.label, icon: OPEN_MODE.tab.icon, apps: tab },
    { id: "chat", title: OPEN_MODE.chat.label, icon: OPEN_MODE.chat.icon, apps: chat },
  ].filter((group) => group.apps.length);
  return (
    <section className="ax-try" aria-label={t("chat.store.storeHome.tryThese")}>
      <div className="ax-sec-h">
        <h2>{t("chat.store.storeHome.tryThese")}</h2>
      </div>
      {groups.map((group) => (
        <div key={group.id} className="ax-try-g">
          <h3>
            <Icon name={group.icon} /> {group.title}
          </h3>
          <div className="ax-grid">
            {group.apps.map((app) => (
              <AppRow key={app.id} app={app} />
            ))}
          </div>
        </div>
      ))}
      {!!STORE_PICKS.length && (
        <div className="ax-try-g">
          <h3>
            <Icon name="link" /> {t("chat.store.storeHome.servicesInConnect")}
          </h3>
          <p className="ax-try-note">{t("chat.store.storeHome.signInOnceInConnectSoEvery")}</p>
          <div className="ax-grid ax-picks">
            {STORE_PICKS.map((pick) => (
              <PickCard key={pick.entry.id} pick={pick} />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

/** Scopri: what is new and what there is, from the apps this Cadrega has. */
export function StoreHome() {
  const t = useT();
  const api = useStore();
  const { catalog } = api;
  const stories = homeStories(catalog, api.asset);
  const appsOf = (story: StoreStory): readonly StoreApp[] | undefined => {
    if (story.id === "incluse") return catalog.included;
    const app = story.cta?.kind === "app" ? catalog.byId.get(story.cta.appId) : undefined;
    return app ? [app] : undefined;
  };
  const creative = inCategory(catalog, "creativity");
  const development = inCategory(catalog, "development");
  const productivity = inCategory(catalog, "productivity");
  return (
    <>
      <StickyBar title={t("chat.shared.discover")} />
      <div className="ax-page ax-view-in">
        <h1 className="ax-h1" data-setting="apps-store">{t("chat.shared.discover")}</h1>
        <Carousel className="is-hero" trackClassName="ax-hero-track" label={t("chat.store.storeHome.featured")}>
          {stories.hero.map((story) => {
            const apps = appsOf(story);
            return <HeroItem key={story.id} story={story} {...(apps ? { apps } : {})} />;
          })}
        </Carousel>
        <TryShelf />
        <Shelf title={t("chat.store.storeHome.yourApps")} apps={catalog.mine} onAll={() => api.push({ name: "mine" })} />
        <Shelf title={t("chat.shared.creativity")} apps={creative} onAll={() => api.push({ name: "category", category: "creativity" })} />
        <Shelf title={t("chat.shared.development")} apps={development} onAll={() => api.push({ name: "category", category: "development" })} />
        <section>
          <div className="ax-sec-h">
            <h2>{t("chat.shared.behindTheApps")}</h2>
          </div>
          <Carousel trackClassName="ax-ed-track" label={t("chat.shared.behindTheApps")}>
            {stories.editorial.map((story) => (
              <EditorialCard key={story.id} story={story} />
            ))}
          </Carousel>
        </section>
        <Shelf title={t("chat.shared.productivity")} apps={productivity} onAll={() => api.push({ name: "category", category: "productivity" })} />
        <Shelf title={t("chat.shared.includedInCadrega")} apps={catalog.included} onAll={() => api.push({ name: "included" })} />
        <div className="ax-foot">
          <span>{t("chat.store.storeHome.cadregaReadsEachAppBeforeInstallingIt")}</span>
          <button type="button" className="ax-textbtn" onClick={api.openInstall}>
            <Icon name="folder" /> {t("chat.shared.installFromFolder")}
          </button>
        </div>
      </div>
    </>
  );
}

/** Creatività, Sviluppo…: every app of that category, installed and included. */
export function CategoryView({ category }: { category: StoreCategory }) {
  const t = useT();
  const api = useStore();
  const apps = inCategory(api.catalog, category);
  const label = CATEGORY_LABELS[category];
  const stories = apps.flatMap((app) => {
    const story = homeStories(api.catalog, api.asset).hero.find((item) => item.cta?.kind === "app" && item.cta.appId === app.id);
    return story ? [{ story, app }] : [];
  });
  return (
    <>
      <StickyBar title={label} />
      <div className="ax-page ax-view-in">
        <h1 className="ax-h1">{label}</h1>
        {!!stories.length && (
          <Carousel className="is-hero" trackClassName="ax-hero-track" label={t("chat.store.storeHome.featuredWithValue", { label })}>
            {stories.map(({ story, app }) => (
              <HeroItem key={story.id} story={story} apps={[app]} />
            ))}
          </Carousel>
        )}
        <div className={`ax-sec-h${stories.length ? "" : " is-first"}`}>
          <h2>
            {t("chat.store.storeHome.allApps")}
            <span className="ax-count">{apps.length}</span>
          </h2>
        </div>
        {apps.length ? (
          <div className="ax-grid">
            {apps.map((app) => (
              <AppRow key={app.id} app={app} />
            ))}
          </div>
        ) : (
          <div className="ax-empty">
            <b>{t("chat.store.storeHome.noAppsHereYet")}</b>
            <span>{t("chat.store.storeHome.whenYouInstallAnAppFrom")} {label.toLowerCase()}{t("chat.store.storeHome.itAppearsHere")}</span>
          </div>
        )}
      </div>
    </>
  );
}

/** Incluse: the twelve that come with Cadrega, with the one switch this section has. */
export function IncludedView() {
  const t = useT();
  const api = useStore();
  return (
    <>
      <StickyBar title={t("chat.shared.includedInCadrega")} />
      <div className="ax-page ax-view-in">
        <h1 className="ax-h1" data-setting="apps-included">{t("chat.shared.includedInCadrega")}</h1>
        <p className="ax-lead">{t("chat.store.storeHome.theseAppsComeWithCadregaRequireNo")}</p>
        <IncludedList apps={api.catalog.included} />
      </div>
    </>
  );
}

/** What the rail's search found. */
export function SearchView({ query }: { query: string }) {
  const t = useT();
  const api = useStore();
  const found = searchApps(api.catalog, query);
  return (
    <>
      <StickyBar title={`«${query}»`} />
      <div className="ax-page ax-view-in">
        <h1 className="ax-h1">{t("chat.store.storeHome.resultsFor", { query })}</h1>
        {found.length ? (
          <div className="ax-grid">
            {found.map((app) => (
              <AppRow key={app.id} app={app} />
            ))}
          </div>
        ) : (
          <div className="ax-empty">
            <Icon name="search" />
            <b>{t("chat.store.storeHome.noAppsFound")}</b>
            <span>{t("chat.store.storeHome.tryADifferentNameOrInstallAn")}</span>
            <button type="button" className="ax-btn" style={{ marginTop: 10 }} onClick={api.openInstall}>
              <Icon name="folder" /> {t("chat.shared.installFromFolder")}
            </button>
          </div>
        )}
      </div>
    </>
  );
}

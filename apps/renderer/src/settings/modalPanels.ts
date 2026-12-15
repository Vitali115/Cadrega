import type { ModalSection } from "./sections";

/**
 * THE PANEL MOUNT CONTRACT: which panel draws each tab of each section of the modal, today.
 *
 * Settings.tsx mounts the panel of the tab in front inside `SettingsNavContext` (controls.tsx): a
 * panel reads `activeTab`, `subView` and the rest from `useSettingsNav()`. Two kinds of panel:
 *
 * - One that has not been brought to the modal yet (all of them, as this is written). Settings draws
 *   the section's tabs over it (`SectionTabs provisional`). Tabs that name the same `panel` are one
 *   page: choosing one scrolls to the row it begins at (`anchor`, a `data-setting`), and scrolling the
 *   page moves the pill. An inner view Settings draws itself (`VIEWS`) takes the panel's place.
 * - One brought to the modal: it draws `<ModalHero/>`, then `<SectionTabs/>`, then the pane of
 *   `activeTab`, and `<SubViewHeader/>` over its own views (`subView`). The moment a panel renders
 *   `SectionTabs`, Settings stops drawing its own bar, its anchors and its views for that section.
 *   A section whose tabs are several panels today becomes one panel: name it on every tab here
 *   (and drop the anchors), so the hero stays as the tabs change.
 *
 * `full` panels lay themselves out in the whole pane and scroll on their own (the App pages).
 * The search goes to a row's tab (sections.ts `SEARCH[].at`) and looks for its `data-setting`
 * there: a row moved to another tab moves in `ROW_TABS` too (modalRouting.test.ts holds the two together).
 */
export type PanelId =
  | "appearance"
  | "styles"
  | "voice"
  | "moveset"
  | "notifications"
  | "history"
  | "archived-chats"
  | "import"
  | "bots"
  | "providers"
  | "models"
  | "orchestra"
  | "connect"
  | "apps-included"
  | "apps"
  | "computer"
  | "device";

export interface Mount {
  panel: PanelId;
  /** The row the tab begins at, in a page it shares with other tabs or borrows from another section. */
  anchor?: string;
  full?: true;
}

/** A section that is one page has the one tab "". */
export const PANELS: Readonly<Record<ModalSection, Readonly<Record<string, Mount>>>> = {
  appearance: { tema: { panel: "appearance" }, stile: { panel: "appearance" }, interfaccia: { panel: "appearance" } },
  voice: { voce: { panel: "voice" }, dettatura: { panel: "voice" }, pill: { panel: "voice" } },
  moveset: { gesti: { panel: "moveset" }, panoramica: { panel: "moveset" } },
  notifications: { categorie: { panel: "notifications" }, limiti: { panel: "notifications" }, quiete: { panel: "notifications" } },
  history: { memoria: { panel: "history" }, titoli: { panel: "history" }, archivio: { panel: "history" } },
  bots: { "": { panel: "bots" } },
  providers: { account: { panel: "providers" }, modelli: { panel: "providers" }, versioni: { panel: "providers" } },
  orchestra: { grandezza: { panel: "orchestra" }, lavoro: { panel: "orchestra" }, account: { panel: "orchestra" } },
  "connect-apps": { connect: { panel: "connect" }, incluse: { panel: "connect" }, app: { panel: "connect" } },
  computer: { "questo-mac": { panel: "computer" }, "altri-computer": { panel: "computer" }, dispositivo: { panel: "computer" } },
};

/** The inner views Settings draws itself, over panels that have not their own yet: the panel in each. */
export const VIEWS: Readonly<Partial<Record<ModalSection, Readonly<Record<string, PanelId>>>>> = {
  history: { import: "import" },
};

export const mountOf = (section: ModalSection, tab: string): Mount => PANELS[section][tab] ?? Object.values(PANELS[section])[0]!;
/** The panel an inner view of Settings' own is drawn by, if it is one. */
export const viewPanel = (section: ModalSection, view: string | null): PanelId | undefined => (view ? VIEWS[section]?.[view] : undefined);
/** The tabs one panel draws as one page, the one in front among them: more than one are places of that page. */
export const peersOf = (section: ModalSection, tab: string) => {
  const { panel } = mountOf(section, tab);
  return Object.entries(PANELS[section])
    .filter(([, mount]) => mount.panel === panel)
    .map(([id, mount]) => ({ id, anchor: mount.anchor }));
};

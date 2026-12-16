import type { ReactNode } from "react";
import type { ArtifactReference } from "@cadrega/contracts";
import type { CxItem } from "../CxMenu";

/**
 * The gallery (docs/galleria.md): one way to show many things as pictures, modelled on Photos for
 * macOS. A grid of square cells whose size steps with «−» and «+» and with a pinch, a toolbar of
 * capsules floating over it, and a detail that an item grows into inside the same pane. The Media
 * tab and the Widget tab are its first two panels; the artefacts panel will be the third.
 *
 * A panel gives its items and says how each is drawn; the gallery owns the arrangement, the
 * motion, the selection, the keyboard and what it keeps of the view by tab.
 */
export interface GalleryItem {
  /** Unique among the items, and the same from one read of the list to the next. */
  id: string;
  /** What it is called: the tile's accessible name, the first caption line's fallback. */
  title: string;
  /** Its natural size, where known: its proportions in a fitted cell and in the detail. */
  width?: number;
  height?: number;
  /** When it was made, in ms: the toolbar's dates and the detail's heading. */
  createdAt?: number;
}

/** How a picture sits in its square cell: whole at its own proportions, or cropped to fill it. */
export type Proportions = "fit" | "square";

/** Something a person can do with an item: in the toolbar's capsule, and in the tile's menu. */
export interface GalleryAction {
  id: string;
  label: string;
  /** An `Icon` name (ui.tsx). */
  icon: string;
  onSelect: () => void;
  /** Optional preparation when the pointer or keyboard reaches this action. */
  onIntent?: () => void;
  disabled?: boolean;
  /** Also an icon button in the toolbar's capsule (three at most); the others only in the menu. */
  primary?: boolean;
  /** Its group in the menus (the tile's, «⋯»): a hairline between two groups. */
  group?: string;
}

/** Rows of an item's actions as a menu: in their order, a hairline where their group changes. */
export function actionRows(actions: readonly GalleryAction[], keyPrefix = ""): import("../CxMenu").CxItem[] {
  const rows: import("../CxMenu").CxItem[] = [];
  let group: string | undefined;
  actions.forEach((a, i) => {
    if (i > 0 && (a.group ?? "") !== (group ?? "")) rows.push({ kind: "separator", key: `${keyPrefix}sep-${i}` });
    group = a.group;
    rows.push({ key: `${keyPrefix}${a.id}`, label: a.label, icon: a.icon, disabled: a.disabled, onSelect: a.onSelect });
  });
  return rows;
}

/** What the info panel says of an item (GalleryInfoPanel.tsx). */
export interface GalleryInfo {
  /** Its name: a file's name, a widget's title. */
  name: string;
  /** What kind of thing it is, in the card: «Screenshot», «Generata dall'agente», «Widget». */
  kind: string;
  /** A second line in the card: where it comes from. */
  detail?: ReactNode;
  when?: number;
  /** Short facts on one line of the card: «5 MP», «2980 × 1682», «330 KB». */
  facts?: string[];
  /** A small badge at the facts' end: «PNG». */
  badge?: string;
  /** Further rows under the card: how it was made, the chat it belongs to. */
  rows?: { label: string; value: ReactNode }[];
}

export interface GallerySegment {
  value: string;
  label: string;
  /** Shown after the label, fainter. */
  count?: number;
}

/** What an opened item shows, and how the detail treats it. */
export interface GalleryDetailSpec<T extends GalleryItem> {
  /**
   * The content, drawn in a box of the item's proportions fitted in the pane. While the item
   * flies in or out (`settled` false) only what a still can show: a live page mounts once settled.
   */
  render: (item: T, state: { settled: boolean }) => ReactNode;
  /**
   * Whether the detail zooms and pans its content (a picture). False for content with gestures of
   * its own (a live page): it stays fitted, and the zoom slider is not shown.
   */
  zoom?: boolean;
  /**
   * What only the opened item can do, after its own actions in the toolbar's capsule (its
   * `primary` ones count toward the three): «Ricarica» for a live page.
   */
  actions?: (item: T) => GalleryAction[];
  /** The heading over the detail; absent, the item's date and time, or its title with no date. */
  heading?: (item: T) => { title: string; subtitle?: string };
}

export interface GalleryProps<T extends GalleryItem> {
  /** The pane's accessible name: «Media», «Widget». */
  label: string;
  /** The toolbar's title. */
  title: string;
  /** Under the title, in place of the dates of what is in view (a canvas's album: its pages and boards). */
  subtitle?: string;
  /** Where the view is kept by tab (tabView.ts): cell size, proportions, captions, scroll, the item open. */
  keep?: string;
  /** What is shown, in order; null until the first read. */
  items: readonly T[] | null;
  /** A tile's picture. It fills the box it is given; `size` is the cell's side in CSS px. */
  thumb: (item: T, tile: { size: number }) => ReactNode;
  /** Expensive thumbnail work, only after these rows have stayed in view. */
  onVisible?: (items: readonly T[]) => void;
  /** The lines under a tile when captions are on («Mostra metadati»); absent, the item's title. */
  caption?: (item: T) => { primary: ReactNode; secondary?: ReactNode };
  /** The segmented control: the panel's own filter. */
  segments?: {
    label: string;
    options: GallerySegment[];
    value: string;
    onChange: (value: string) => void;
    /**
     * Below this pane width the segments are one capsule with a menu, whatever the room (`Infinity`:
     * always, for labels that would not read side by side). Absent, the toolbar folds them by its own measure.
     */
    menuBelow?: number;
  };
  /** The search field; absent, no field. */
  search?: { value: string; onChange: (value: string) => void; placeholder: string };
  /** The filter button's menu; `active` marks it when something is filtered. Absent, no button. */
  filter?: { label: string; items: CxItem[]; active?: boolean };
  /** Items of the panel in the «…» menu, after the gallery's own. */
  more?: CxItem[];
  /** What can be done with an item. */
  actions?: (item: T) => GalleryAction[];
  /** What the info panel says of it; absent, no info button. */
  info?: (item: T) => GalleryInfo;
  /** The detail; absent, tiles open nothing and are still pictures. */
  detail?: GalleryDetailSpec<T>;
  /** Said when there is nothing: `filtered` is the title when a filter or search hides everything. */
  empty: { icon: string; title: string; filtered?: string; text: string };
  /** Whether a filter or search is narrowing the list (chooses the empty title). */
  narrowed?: boolean;
  /** The count at the grid's end: «16 immagini». */
  count?: (shown: number) => string;
  /** A list that comes a page at a time: `more` is called as the grid's end nears, until `done`. */
  paging?: { done: boolean; more: () => void; loading: string };
  /**
   * Artefatti v3. A level up (a canvas's album back to every artifact): the back capsule before the
   * toolbar's title, and Escape on the grid when nothing is selected or open. Absent, neither.
   */
  onBack?: { label?: string; onSelect: () => void };
  /** One action of the whole view, a capsule with its words in the grid's toolbar («Apri nel canvas»). */
  primaryAction?: { label: string; icon?: string; onSelect: () => void; disabled?: boolean };
  /**
   * An item that can be dragged out as a pointer to it (a composer attaches it): the whole tile's
   * picture travels, smaller. Absent, or undefined for an item, tiles do not drag.
   */
  drag?: (item: T) => { ref: ArtifactReference } | undefined;
  /** Opening an item: true when the panel took it (a canvas drills into its album), no detail then. */
  onOpenItem?: (item: T) => boolean | void;
  /** Artefatti v3: a tile drawn as pinned (a quiet pin in its corner). */
  pinned?: (item: T) => boolean;
}

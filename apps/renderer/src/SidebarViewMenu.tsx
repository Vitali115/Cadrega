import { t } from "./i18n";
import type { SidebarView } from "@cadrega/contracts";
import type { CxItem } from "./CxMenu";
import { shownView, type SidebarStore } from "./sidebarState";
import { GROUP_LABELS, SORT_LABELS, FILTER_LABELS } from "./sidebarView";

export function sidebarViewMenu(
  store: SidebarStore,
  showAll: () => void,
  /**
   * «Per computer», where the window lists other Computers (the standalone one window): whether it
   * is on. Undefined everywhere else: the menu is as it always was.
   */
  byComputer?: boolean,
): CxItem[] {
  // What the window shows: on another Computer, the grouping under that Computer's «Per dopo».
  const view = shownView(store.state.get().view);
  // In «Per dopo» no grouping is shown: choosing one leaves it (the reducer's `view.set`).
  const shown = (key: keyof SidebarView, value: string) => view[key] === value && !(key === "groupBy" && view.later);
  const choices = <K extends keyof SidebarView>(
    key: K,
    labels: Record<string, string>,
  ): CxItem[] =>
    Object.entries(labels).map(([value, label]) => ({
      label,
      checked: shown(key, value),
      radio: true,
      onSelect: () => store.setView({ [key]: value }),
    }));
  return [
    {
      label: t("sidebar.sidebarViewMenu.groupBy"),
      shortcut: view.later ? undefined : GROUP_LABELS[view.groupBy],
      submenu: choices("groupBy", GROUP_LABELS),
    },
    ...(byComputer === undefined
      ? []
      : [
          {
            label: t("sidebar.sidebarViewMenu.byComputer"),
            checked: byComputer,
            onSelect: () => store.setView({ byComputer: !byComputer }),
          },
        ]),
    {
      label: t("sidebar.sidebarViewMenu.sortBy"),
      shortcut: SORT_LABELS[view.sortBy],
      submenu: [
        ...choices("sortBy", SORT_LABELS),
        { kind: "separator" },
        ...choices("direction", { desc: t("sidebar.sidebarViewMenu.descending"), asc: t("sidebar.sidebarViewMenu.ascending") }),
      ],
    },
    {
      label: t("sidebar.sidebarViewMenu.filter"),
      shortcut: view.filter === "all" ? undefined : FILTER_LABELS[view.filter],
      submenu: choices("filter", FILTER_LABELS),
    },
    {
      label: t("chat.shared.show"),
      submenu: [
        {
          label: t("sidebar.sidebarViewMenu.metadata"),
          checked: view.metadata,
          onSelect: () => store.setView({ metadata: !view.metadata }),
        },
        {
          label: t("sidebar.sidebarViewMenu.emptyGroups"),
          checked: view.emptyGroups,
          onSelect: () => store.setView({ emptyGroups: !view.emptyGroups }),
        },
      ],
    },
    { kind: "separator" },
    {
      label: t("sidebar.sidebarViewMenu.restoreDefaultSettings"),
      onSelect: () => store.resetView(),
    },
    { label: t("sidebar.sidebarViewMenu.viewAll"), onSelect: showAll },
  ];
}

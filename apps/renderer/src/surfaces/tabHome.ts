import type { WorkspaceTab } from "../workspaceState";

/**
 * A tab page that shows a Browser or Launcher home: the new tab, with no page yet ("launcher" is
 * what older saves called it; one that is really the Widget or Dispositivo tab is read back as
 * `widgets` or `device`). The
 * page says it to its helper (TabSurface.tsx), and the shell's close that replaces such a home by a
 * site (`surface.close` with `replaceHome`) is honoured at once only for a page that said so
 * (shell-host.ts `replaceHome`). The home holds nothing typed: its body has no field.
 */
export const isTabHome = (tab: WorkspaceTab | undefined) =>
  !!tab && (tab.type === "browser" || (tab.type === "launcher" && !tab.tool && !tab.device)) && !tab.browser?.tabId;

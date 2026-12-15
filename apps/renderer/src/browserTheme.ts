import type { Client } from "@cadrega/client";
import { styleMaterials, type StyleDoc } from "@cadrega/contracts";
import { appearanceStore } from "./appearance";
import { styleStore } from "./styles/store";

/** What the browser host draws Cadrega's own page for a failed load in (contracts shell.ts
 *  `appThemeSchema`): the window's light or dark and the style's page, well and raised in it. */
export function browserTheme(doc: StyleDoc, mode: "light" | "dark") {
  const m = styleMaterials(doc, mode);
  return { dark: mode === "dark", page: m.page, well: m.well, raised: m.raised };
}

/** The web build says it to the host as it starts and whenever the mode or the style changes. */
export function followBrowserTheme(client: Client) {
  const bridge = window.cadregaDesktop?.browser;
  if (!bridge?.theme) return () => {};
  const appearance = appearanceStore(client).theme,
    style = styleStore(client).active;
  let said = "";
  const say = () => {
    const theme = browserTheme(style.get(), appearance.get());
    const line = JSON.stringify(theme);
    if (line === said) return;
    said = line;
    void bridge.theme!(theme).catch(() => {});
  };
  const offs = [appearance.subscribe(say), style.subscribe(say)];
  say();
  return () => offs.forEach((off) => off());
}

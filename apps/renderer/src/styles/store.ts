import { Cell, type Client } from "@cadrega/client";
import { CERTIFIED_STYLES, FUME_STYLE_ID, certifiedStyle, flatStyle, styleDocSchema, styleSheet, type StyleDoc, type StyleSummary } from "@cadrega/contracts";
import { inOtherWindow } from "../inWindow";

const ELEMENT_ID = "cadrega-style";
/**
 * The core puts the style in use in the page (server.ts), so this starts from what it wrote: read
 * at the first put, when nothing else has touched the element yet (a module that imports this one
 * loads without a page, in the tests).
 */
let shown: string | undefined;

/**
 * Puts a style's sheet (contracts `styleSheet`) on this window. A new element each time, because
 * chromeTheme.ts paints the palette on what is added to head; Flat has no element at all, so the
 * stylesheets' own values stand. The same sheet twice changes nothing. This Mac's pages put their
 * core's style through `StyleStore`; a page of another Computer puts this window's
 * (surfaces/windowLook.ts), and never through a store.
 */
export function putStyleSheet(css: string) {
  shown ??= document.getElementById(ELEMENT_ID)?.textContent ?? "";
  if (css === shown) return;
  shown = css;
  document.getElementById(ELEMENT_ID)?.remove();
  if (!css) return;
  const element = document.createElement("style");
  element.id = ELEMENT_ID;
  element.textContent = css;
  document.head.append(element);
}
/**
 * The styles as a window holds them (docs/stili.md): the list and the one in use,
 * kept current by `style` pushes, so an agent's change shows at once everywhere.
 *
 * A page of another Computer hosted in this window (inWindow.ts: the one window's embedded view,
 * a helper's page) takes this window's style (surfaces/windowLook.ts): its store neither asks that
 * Computer's style, nor puts it on the page (not on a push, not on a reconnection's reset), nor
 * writes to it.
 */
export class StyleStore {
  readonly styles = new Cell<StyleSummary[]>(CERTIFIED_STYLES.map((s) => s));
  readonly activeId = new Cell<string>(FUME_STYLE_ID);
  /** The style on the window, whole: what is not CSS, the Bots' light, reads it. */
  readonly active = new Cell<StyleDoc>(certifiedStyle(FUME_STYLE_ID)!);
  /** The Bots' light, on or off: the person's, whatever the style. */
  readonly botLight = new Cell<boolean>(false);
  private loaded = false;
  private serial = 0;
  /** While the person drags a slider the window follows them, not the core's answers. */
  private held: StyleDoc | null = null;
  private readonly hosted = inOtherWindow();
  constructor(private client: Client) {
    if (this.hosted) return;
    client.pushes.add((push) => {
      if (push.type === "reset" || push.type === "style") void this.refresh();
    });
  }
  load() {
    if (this.loaded || this.hosted) return;
    this.loaded = true;
    void this.refresh();
  }
  async refresh() {
    if (this.hosted) return;
    const serial = ++this.serial;
    try {
      const { active, botLight, styles } = await this.client.request<{ active: string; botLight: boolean; styles: StyleSummary[] }>({ method: "style.list" });
      // A style from the core is data until its schema says it is a style: an invalid one is refused
      // whole (styles.ts styleSheet checks again where the CSS is made).
      const asked = await this.client.request<unknown>({ method: "style.get", id: active });
      const checked = asked === null ? null : styleDocSchema.safeParse(asked);
      const doc: StyleDoc | null = checked?.success ? checked.data : null;
      if (serial !== this.serial) return;
      this.styles.set(styles);
      this.activeId.set(active);
      this.botLight.set(botLight);
      if (!this.held) {
        this.active.set(doc ?? flatStyle());
        putStyleSheet(styleSheet(doc ?? flatStyle()));
      }
    } catch {
      // A core older than the renderer has no styles: the stylesheets' values stand.
    }
  }
  /** The style being edited, on the window as it changes. */
  hold(doc: StyleDoc) {
    if (this.hosted) return;
    this.held = doc;
    this.active.set(doc);
    putStyleSheet(styleSheet(doc));
  }
  release() {
    this.held = null;
    void this.refresh();
  }
  async activate(id: string) {
    if (this.hosted) return;
    this.activeId.set(id);
    await this.client.request({ method: "style.activate", id });
  }
  async setBotLight(on: boolean) {
    if (this.hosted) return;
    this.botLight.set(on);
    await this.client.request({ method: "style.botLight", on });
  }
}
const stores = new WeakMap<Client, StyleStore>();
export function styleStore(client: Client) {
  let store = stores.get(client);
  if (!store) stores.set(client, (store = new StyleStore(client)));
  return store;
}

import { useEffect, useRef } from "react";
import { Cell, Client } from "@cadrega/client";
import { applyStylePatch, type BotsSettings, type StyleBotLight } from "@cadrega/contracts";
import { styleStore } from "../styles/store";
import { Icon, useCell } from "../ui";
import { Advanced, Group, PageHead, Row, Slider, Switch, useSettingsNav } from "../settings/controls";
import { tPlural, useT } from "../i18n";

/** The Bots' part of the app's settings, read once and written on change. */
class BotsSettingsStore {
  readonly state = new Cell<BotsSettings>({ chatMessages: false, botColor: true });
  private loaded = false;
  constructor(private client: Client) {}
  async load() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      this.state.set(await this.client.request<BotsSettings>({ method: "bots.settings.get" }));
    } catch (error) {
      this.loaded = false;
      this.client.error.set(String(error));
    }
  }
  async update(change: Partial<BotsSettings>) {
    const previous = this.state.get();
    const settings = { ...previous, ...change };
    this.state.set(settings);
    try {
      await this.client.request({ method: "bots.settings.save", settings });
    } catch (error) {
      this.state.set(previous);
      this.client.error.set(String(error));
    }
  }
}
const stores = new WeakMap<Client, BotsSettingsStore>();
export function botsSettingsStore(client: Client) {
  let store = stores.get(client);
  if (!store) stores.set(client, (store = new BotsSettingsStore(client)));
  return store;
}

/** How saturated the light is, 1 to 2.6 (contracts `styleBotLightSchema`), as a share of the way across. */
const COLOUR_MIN = 1,
  COLOUR_SPAN = 1.6;
const colourShare = (colour: number) => Math.round(((colour - COLOUR_MIN) / COLOUR_SPAN) * 100);

/**
 * The Bots' light (docs/features/styles.md, "Bot light"), as Settings › Stili set it. On or off is
 * the person's, whatever the style (`style.botLight`). How it looks when on (how strong, how far it
 * spreads, how saturated) is the style's: a certified style's values are read only, a custom one's
 * change on the window at once and in the core a moment later (`style.update`), as on Stili.
 */
function useBotLight(client: Client) {
  const store = styleStore(client),
    on = useCell(store.botLight),
    doc = useCell(store.active);
  /** Changes not written yet, and the writes on their way: while there are any, the window is ahead of the core. */
  const pending = useRef<{ id: string; patch: Partial<StyleBotLight>; timer?: ReturnType<typeof setTimeout>; writing: number }>({ id: "", patch: {}, writing: 0 });
  const flush = () => {
    const state = pending.current;
    clearTimeout(state.timer);
    state.timer = undefined;
    const { id, patch } = state;
    if (!Object.keys(patch).length) return;
    state.patch = {};
    state.writing++;
    void client
      .request({ method: "style.update", id, patch: { botLight: patch } })
      .catch((error) => client.error.set(String(error)))
      .finally(() => {
        state.writing--;
        // All written: the window goes back to following the core (a restore, an agent).
        if (!state.writing && !state.timer) store.release();
      });
  };
  const change = (patch: Partial<StyleBotLight>) => {
    const current = store.active.get();
    if (current.kind !== "custom") return;
    store.hold(applyStylePatch(current, { botLight: patch }));
    const state = pending.current;
    if (state.id !== current.id) flush();
    state.id = current.id;
    state.patch = { ...state.patch, ...patch };
    clearTimeout(state.timer);
    state.timer = setTimeout(flush, 350);
  };
  useEffect(() => {
    store.load();
    void store.refresh();
  }, [store]);
  // Leaving with a slider just moved: write it.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => () => flush(), []);
  return {
    on,
    doc,
    certified: doc.kind !== "custom",
    setOn: (next: boolean) => void store.setBotLight(next).catch((error) => client.error.set(String(error))),
    change,
  };
}

/**
 * Bot: how the chats talk to the Bots, the colour a Bot gives to the person's messages, and the
 * light the Bots make in the sidebar. A page of plain settings: its name, how many Bots there are,
 * and its groups; what the light looks like is seen in the sidebar itself, not in a scene here.
 * The Bots deleted are the page's last group (DeletedBotsSettings.tsx), which Settings draws after this.
 */
export function BotsSettingsPanel({ client }: { client: Client }) {
  const t = useT();
  const nav = useSettingsNav();
  const store = botsSettingsStore(client),
    settings = useCell(store.state);
  useEffect(() => void store.load(), [store]);
  const count = useCell(client.conversations).filter((c) => c.bot && !c.botDeletedAt).length;
  const light = useBotLight(client);
  const { blur, colour } = light.doc.botLight,
    level = Math.round(light.doc.botLight.light * 100);
  // What the light looks like is the style's: read only while the light is off or the style is certified.
  const locked = !light.on || light.certified;
  return (
    <>
      <PageHead
        title={t("bots.sectionTitle")}
        description={t("bots.settings.description")}
        actions={
          <span className="st-bt-count" aria-live="polite">
            {count ? (
              <>
                <b>{count}</b> {tPlural("bots.settings.botCountLabel", count)}
              </>
            ) : (
              t("bots.settings.noBots")
            )}
          </span>
        }
      />
      <Group title={t("bots.settings.conversations.title")} description={t("bots.settings.conversations.description")}>
        <Row
          id="chat-messages"
          title={t("bots.settings.chatMessages.title")}
          description={t("bots.settings.chatMessages.description")}
          control={<Switch label={t("bots.settings.chatMessages.title")} checked={settings.chatMessages} onChange={(chatMessages) => void store.update({ chatMessages })} />}
        />
        <Row
          id="bot-color"
          title={t("bots.settings.botColor.title")}
          description={t("bots.settings.botColor.description")}
          control={<Switch label={t("bots.settings.botColor.title")} checked={settings.botColor} onChange={(botColor) => void store.update({ botColor })} />}
        />
      </Group>
      {/* One card: the switch, what it turns on under it, what the light is made of folded in its own line, and the style it belongs to. */}
      <Group title={t("bots.settings.light.title")} description={t("bots.settings.light.description")}>
        <Row
          id="bot-light"
          title={t("bots.settings.light.sidebarTitle")}
          description={t("bots.settings.light.sidebarDescription")}
          control={<Switch label={t("bots.settings.light.title")} checked={light.on} onChange={light.setOn} />}
        />
        <Row
          sub
          id="bot-light-level"
          title={t("bots.settings.light.levelTitle")}
          description={t("bots.settings.light.levelDescription")}
          disabled={locked}
          control={
            <div className="st-bt-slider">
              <Slider label={t("bots.settings.light.levelAria")} value={level} disabled={locked} onChange={(n) => light.change({ light: n / 100 })} />
            </div>
          }
        />
        {/* It opens also while locked: its values can be read. */}
        <Advanced variant="row" id="bot-light-look" className="st-bt-adv" title={t("bots.settings.light.lookTitle")} hint={t("bots.settings.light.lookHint", { blur, colour: colourShare(colour) })} disabled={!light.on}>
          <Row
            sub
            id="bot-light-blur"
            title={t("bots.settings.light.blurTitle")}
            description={t("bots.settings.light.blurDescription")}
            disabled={locked}
            control={
              <div className="st-bt-slider">
                <Slider label={t("bots.settings.light.blurAria")} value={blur} min={10} max={70} unit=" px" disabled={locked} onChange={(n) => light.change({ blur: n })} />
              </div>
            }
          />
          <Row
            sub
            id="bot-light-colour"
            title={t("bots.settings.light.colourTitle")}
            description={t("bots.settings.light.colourDescription")}
            disabled={locked}
            control={
              <div className="st-bt-slider">
                <Slider label={t("bots.settings.light.colourAria")} value={colourShare(colour)} disabled={locked} onChange={(n) => light.change({ colour: COLOUR_MIN + (n / 100) * COLOUR_SPAN })} />
              </div>
            }
          />
        </Advanced>
        <Row
          id="bot-light-style"
          className="st-bt-style"
          title={t("bots.settings.light.styleTitle", { name: light.doc.name })}
          description={
            light.certified
              ? t("bots.settings.light.styleCertified")
              : t("bots.settings.light.styleCustom")
          }
          onClick={() => nav.navigate("appearance/stile")}
          control={<Icon name="stChevronRight" />}
        />
      </Group>
    </>
  );
}

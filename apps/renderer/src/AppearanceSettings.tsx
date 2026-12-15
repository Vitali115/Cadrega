import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { Client } from "@cadrega/client";
import { flatStyle, type Appearance, type ChromeTheme, type UiFont } from "@cadrega/contracts";
import { appearanceStore, canShowGlass, type GlassRegion } from "./appearance";
import { PRESETS, themeColor } from "./chromeTheme";
import { useCell } from "./ui";
import { Choices, Group, ModalHero, Row, SectionTabs, Segmented, Select, Slider, SubViewHeader, Switch, useSettingsNav, type SelectOption } from "./settings/controls";
import { BACKDROP, STYLE_PARTS, StyleWindow } from "./settings/StylePreview";
import { STYLE_MAKEUP_VIEW, StyleDialogs, StyleMakeup, StylePane, StylePartFields, useStyleEditor, type StyleEditor } from "./settings/StyleSettings";
import { LanguageRow } from "./settings/LanguageRow";
import { useHolding } from "./settings/holding";
import { t, useT } from "./i18n";
import "./settings/appearance.css";

type Mode = "dark" | "light";
/** A part of the window the preview lets you pick and change. */
type Part = GlassRegion | "menus";
type Update = (change: Partial<Appearance>) => void;

/** As the picker shows them: the two looks, then the Mac's own. */
const THEMES: Appearance["theme"][] = ["light", "dark", "system"];
/** A part's name and line, in the words of the moment. */
const partWords = (part: Part) => ({ title: t(`settings.appearance.part.${part}.title`), description: t(`settings.appearance.part.${part}.description`) });
const REGIONS: GlassRegion[] = ["sidebar", "center", "panels"];
/** The preview's parts as ← → walk them: across the window, the menu between the chat and the panels it floats over. */
const PART_ORDER: Part[] = ["sidebar", "center", "menus", "panels"];
const FONTS: [UiFont, string][] = [
  ["inter", "Inter"],
  ["system", "SF Pro"],
];
/** macOS's accent colours, each in its dark and light shade. */
const ACCENTS = [
  { id: "blue", dark: "#0a84ff", light: "#007aff" },
  { id: "purple", dark: "#bf5af2", light: "#af52de" },
  { id: "pink", dark: "#ff375f", light: "#ff2d55" },
  { id: "red", dark: "#ff453a", light: "#ff3b30" },
  { id: "orange", dark: "#ff9f0a", light: "#ff9500" },
  { id: "yellow", dark: "#ffd60a", light: "#ffcc00" },
  { id: "green", dark: "#30d158", light: "#34c759" },
  { id: "graphite", dark: "#98989d", light: "#8e8e93" },
] as const;
/** Any other colour: the wheel, until one is picked from it. */
const RAINBOW =
  "conic-gradient(from 200deg, #ff453a, #ff9f0a, #ffd60a, #30d158, #64d2ff, #0a84ff, #bf5af2, #ff375f, #ff453a)";
const COLOURS: (keyof Pick<ChromeTheme, "accent" | "surface" | "ink">)[] = ["accent", "surface", "ink"];

/** Cadrega's own greys in each mode, as the stylesheets write them. */
const GREYS: Record<Mode, Record<string, string>> = {
  dark: {
    bg: "#141414",
    side: "#161616",
    raised: "#1d1d1d",
    hover: "#292929",
    line: "#303030",
    text: "#dedede",
    muted: "#969696",
    faint: "#656565",
    tint: "#1d1d1d",
  },
  light: {
    bg: "#f9f9f9",
    side: "#f7f7f7",
    raised: "#f0f0f0",
    hover: "#e4e4e4",
    line: "#dddddd",
    text: "#212121",
    muted: "#696969",
    faint: "#9a9a9a",
    tint: "#f0f0f0",
  },
};
const glassable = (part: Part) => part === "menus" || canShowGlass();
/**
 * A part of the preview as the window would paint it: its own colour, or, blurred, that colour at
 * the share `applyAppearance` gives the app and the desktop behind it blurred. The window's own
 * blur is macOS's, far stronger than the CSS one: here it is imitated.
 */
function glassOf(appearance: Appearance, part: Part, fill: string): CSSProperties {
  const g = appearance[part];
  if (!g.enabled || !glassable(part)) return { background: fill };
  const t = g.intensity / 100,
    opacity = part === "menus" ? 96 - 24 * t : 95 - 60 * t,
    blur = `blur(${Math.round((part === "menus" ? 8 + 32 * t : 10 + 22 * t) / 2)}px) saturate(130%)`;
  return { background: `color-mix(in srgb, ${fill} ${Math.round(opacity)}%, transparent)`, WebkitBackdropFilter: blur, backdropFilter: blur };
}
/**
 * The same for the window of «Stile», whose pieces are the app's own: the classes and the
 * variables appearance.css reads there, at the miniature's scale.
 */
function glassLook(appearance: Appearance) {
  const classes: string[] = [],
    vars: Record<string, string> = {};
  for (const part of [...REGIONS, "menus" as const]) {
    const g = appearance[part];
    if (!g.enabled || !glassable(part)) continue;
    const t = g.intensity / 100;
    classes.push(`is-glass-${part}`);
    vars[`--ap-${part}-fill`] = `${Math.round(part === "menus" ? 96 - 24 * t : 95 - 60 * t)}%`;
    vars[`--ap-${part}-blur`] = `${Math.round(part === "menus" ? 8 + 32 * t : 10 + 22 * t)}px`;
  }
  return { className: classes.join(" "), style: vars as CSSProperties };
}

/** A mode's greys in its theme, and the previews' colour variables. */
export function paletteOf(appearance: Appearance, mode: Mode) {
  const theme = appearance.themes[mode],
    c = Object.fromEntries(
      Object.entries(GREYS[mode]).map(([k, v]) => [k, themeColor(v, mode, theme)]),
    ) as Record<string, string>;
  const vars = {
    "--pv-bg": c.bg,
    "--pv-raised": c.raised,
    "--pv-hover": c.hover,
    "--pv-line": c.line,
    "--pv-text": c.text,
    "--pv-muted": c.muted,
    "--pv-faint": c.faint,
    "--pv-accent": theme.accent,
    "--pv-del": mode === "dark" ? "#3a2222" : "#fbe7e6",
    "--pv-del-ink": mode === "dark" ? "#e8807a" : "#c4372f",
    "--pv-add": mode === "dark" ? "#1f2a22" : "#e3f3e6",
    "--pv-add-ink": mode === "dark" ? "#7cc28a" : "#1f8a3c",
    colorScheme: mode,
  } as CSSProperties;
  return { c, vars };
}

/**
 * A small Cadrega in a mode's theme, with its font and each part's blur: the window of «Tema» and
 * «Interfaccia». Its sidebar, conversation, panels and menu are buttons: the one picked is ringed,
 * and the bar in the dock sets its blur. It is one layer of the banner's window (appearance.css).
 */
export function Preview({ appearance, mode, part, onPart }: { appearance: Appearance; mode: Mode; part: Part; onPart: (part: Part) => void }) {
  const { c } = paletteOf(appearance, mode);
  const pick = (p: Part, base: string) => ({
    role: "radio" as const,
    "aria-checked": part === p,
    "aria-label": partWords(p).title,
    tabIndex: part === p ? 0 : -1,
    "data-part": p,
    className: `${base} st-pv-part${part === p ? " is-picked" : ""}`,
    onClick: () => onPart(p),
    onKeyDown: (e: KeyboardEvent) => {
      const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
      if (step) {
        e.preventDefault();
        // ← → are the modal's tabs too (Settings.tsx): here they walk the parts.
        e.stopPropagation();
        const next = PART_ORDER[(PART_ORDER.indexOf(p) + step + PART_ORDER.length) % PART_ORDER.length]!;
        onPart(next);
        (e.currentTarget.closest(".st-ap-layer") as HTMLElement | null)?.querySelector<HTMLElement>(`[data-part="${next}"]`)?.focus();
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onPart(p);
      }
    },
  });
  const chip = (p: Part) => <span className="st-pv-chip">{partWords(p).title}</span>;
  return (
    <div className="st-ap-layer is-tema" role="radiogroup" aria-label={t("settings.appearance.preview.parts")}>
      <div {...pick("sidebar", "st-pv-side")} style={glassOf(appearance, "sidebar", c.side!)}>
        {chip("sidebar")}
        <i className="st-pv-lights" />
        <span className="st-pv-nav is-current">{t("settings.appearance.preview.nav.appearance")}</span>
        <span className="st-pv-nav">{t("settings.appearance.preview.nav.glass")}</span>
        <span className="st-pv-nav">{t("settings.appearance.preview.nav.quote")}</span>
        <span className="st-pv-nav is-faint">{t("settings.appearance.preview.nav.yesterday")}</span>
        <span className="st-pv-nav">Release 3.1</span>
      </div>
      <div {...pick("center", "st-pv-chat")} style={glassOf(appearance, "center", c.bg!)}>
        {chip("center")}
        <div className="st-pv-bubble">{t("settings.appearance.preview.bubble")}</div>
        <p className="st-pv-heading">{t("settings.appearance.preview.heading")}</p>
        <p className="st-pv-text">{t("settings.appearance.preview.text")}</p>
        <div className="st-pv-composer">
          <span>{t("settings.appearance.preview.composer")}</span>
          <i className="st-pv-send" />
        </div>
      </div>
      <div {...pick("panels", "st-pv-panels")} style={glassOf(appearance, "panels", c.bg!)}>
        {chip("panels")}
        <div className="st-pv-tabs">
          <span className="is-current">Canvas</span>
          <span>Diff</span>
        </div>
        <span className="st-pv-line" />
        <span className="st-pv-line is-short" />
        <span className="st-pv-line" />
      </div>
      <div {...pick("menus", "st-pv-menu")} style={glassOf(appearance, "menus", c.tint!)}>
        {chip("menus")}
        <span className="is-hover">{t("settings.appearance.preview.menu.rename")}</span>
        <span>{t("settings.appearance.preview.menu.pin")}</span>
        <span>{t("settings.appearance.preview.menu.archive")}</span>
      </div>
    </div>
  );
}

/** The bar in the banner's dock on «Tema» and «Interfaccia»: the picked part, and its blur. */
export function PartBar({ appearance, part, update }: { appearance: Appearance; part: Part; update: Update }) {
  const value = appearance[part],
    { title } = partWords(part),
    set = (next: Partial<typeof value>) => update({ [part]: { ...value, ...next } });
  return (
    <div className="st-ap-bar" role="group" aria-label={t("settings.appearance.blur.of", { part: title })}>
      <span className="st-partbar-name">{title}</span>
      <span className="st-partbar-rule" />
      {glassable(part) ? (
        <>
          <span className="st-partbar-label">{t("settings.appearance.blur.label")}</span>
          <Switch label={t("settings.appearance.blur.switch", { part: title })} checked={value.enabled} onChange={(enabled) => set({ enabled })} />
          <div className={`st-partbar-slider${value.enabled ? "" : " is-off"}`}>
            <Slider label={t("settings.appearance.blur.intensityOf", { part: title })} value={value.intensity} disabled={!value.enabled} onChange={(intensity) => set({ intensity })} />
          </div>
        </>
      ) : (
        <span className="st-partbar-note">{t("settings.appearance.blur.needsMac")}</span>
      )}
    </div>
  );
}

/** The bar on «Stile»: the piece picked, and what it is made of (the person's own style changes there). */
function StyleBar({ editor }: { editor: StyleEditor }) {
  const part = editor.part;
  return (
    <div className="st-ap-bar" role="group" aria-label={STYLE_PARTS[part]}>
      <span className="st-partbar-name">{STYLE_PARTS[part]}</span>
      {editor.doc && (
        <>
          <span className="st-partbar-rule" />
          <StylePartFields doc={editor.doc} part={part} certified={editor.certified} onChange={editor.change} />
        </>
      )}
    </div>
  );
}

/**
 * Chiaro, Scuro, Sistema, for the banner's pill of glass: before each word a window as small as
 * a letter, in its mode's theme (the Mac's own: half each).
 */
export function ModeSegments({ appearance, update }: { appearance: Appearance; update: Update }) {
  return (
    <Segmented
      label={t("settings.appearance.title")}
      value={appearance.theme}
      options={THEMES.map(
        (value) =>
          [
            value,
            t(`settings.appearance.mode.${value}`),
            <span key={value} className="st-ap-win" aria-hidden="true">
              {(value === "system" ? (["light", "dark"] as const) : [value]).map((mode) => (
                <i key={mode} style={cardColours(appearance, mode)} />
              ))}
            </span>,
          ] as const,
      )}
      onChange={(theme) => update({ theme })}
    />
  );
}

/** The accent as macOS offers it: dots, the theme's own first, a wheel for any other. */
function AccentDots({
  appearance,
  mode,
  update,
}: {
  appearance: Appearance;
  mode: Mode;
  update: Update;
}) {
  const themes = appearance.themes,
    current = themes[mode].accent.toLowerCase();
  const own = (m: Mode) => PRESETS.find((p) => p.id === themes[m].preset)?.[m]?.accent ?? themes[m].accent;
  const setBoth = (dark: string, light: string) =>
    update({ themes: { dark: { ...themes.dark, accent: dark }, light: { ...themes.light, accent: light } } });
  const dots = [
    { id: "theme", label: t("settings.appearance.accent.theme"), dark: own("dark"), light: own("light") },
    ...ACCENTS.map((a) => ({ ...a, label: t(`settings.appearance.accent.${a.id}`) })),
  ];
  // The first dot of this shade: the theme's own when a named one is the same.
  const picked = dots.find((d) => d[mode].toLowerCase() === current);
  return (
    <div className="st-accents" role="radiogroup" aria-label={t("settings.appearance.colour.accent.title")}>
      {dots.map((d) => {
        const on = d === picked;
        return (
          <button
            key={d.id}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={d.label}
            title={d.label}
            className={`st-accent${d.id === "theme" ? " is-theme" : ""}`}
            style={{ "--dot": d[mode] } as CSSProperties}
            onClick={() => setBoth(d.dark, d.light)}
          />
        );
      })}
      <label
        className={`st-accent is-custom${picked ? "" : " is-on"}`}
        title={t("settings.appearance.accent.other")}
        style={{ "--dot": picked ? RAINBOW : themes[mode].accent } as CSSProperties}
      >
        <input
          type="color"
          aria-label={t("settings.appearance.accent.otherLabel")}
          value={themes[mode].accent}
          onChange={(e) => setBoth(e.target.value, e.target.value)}
        />
      </label>
      <span className="st-accent-name">
        {picked?.label ?? themes[mode].accent}
      </span>
    </div>
  );
}

/** The interface font as two specimens. */
function FontPicker({ font, update }: { font: UiFont; update: Update }) {
  return (
    <div className="st-fonts" role="radiogroup" aria-label={t("settings.appearance.font.label")}>
      {FONTS.map(([value, label]) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={font === value}
          className={`st-font is-${value}`}
          onClick={() => update({ font: value })}
        >
          <span className="st-font-specimen">Aa</span>
          <span className="st-font-label">{label}</span>
        </button>
      ))}
    </div>
  );
}

const presetOptions = (mode?: Mode): SelectOption<string>[] =>
  PRESETS.filter((p) => !mode || p[mode]).map((p) => {
    const look = p[mode ?? "dark"] ?? p.light!;
    return {
      value: p.id,
      label: p.label,
      glyph: (
        <span
          className="st-preset-dot"
          style={{ "--s": look.surface, "--a": look.accent, "--i": look.ink } as CSSProperties}
        />
      ),
    };
  });

/** A canvas toolbar as the canvas itself draws it: its markup and styles in a
 * shadow root of their own, loaded when the preview first shows. Its tools
 * press like the real ones. */
function ToolbarArt({ kind, mode }: { kind: "fancy" | "simple"; mode: Mode }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    void import("./canvas/canvasApp").then(({ toolbarPreview }) => {
      const el = host.current;
      if (!live || !el) return;
      const bars = toolbarPreview(mode),
        root = el.shadowRoot ?? el.attachShadow({ mode: "open" });
      root.innerHTML = `<style>${bars.css}${TOOLBAR_FRAME}</style>${bars[kind]}`;
      root.querySelectorAll<HTMLElement>("button, [tabindex]").forEach((b) => (b.tabIndex = -1));
      root.addEventListener("click", (e) => {
        const tool = (e.target as Element).closest<HTMLElement>("[data-tool]");
        if (!tool) return;
        root.querySelectorAll("[data-tool]").forEach((t) => {
          t.setAttribute("aria-pressed", String(t === tool));
          t.classList.toggle("active", t === tool);
        });
      });
    });
    return () => {
      live = false;
    };
  }, [kind, mode]);
  return <div className="st-toolbar-art" ref={host} />;
}
/** The canvas's #app without its window: the toolbar alone on a dotted page. */
const TOOLBAR_FRAME = `
:host{display:block;height:100%}
#toolbars{display:flex!important;align-items:center;justify-content:center;width:100%;height:100%}
#app{position:relative!important;inset:auto!important;transform:none!important;--ui-scale:1;width:100%;height:100%;display:grid;place-items:center;background-color:var(--canvas);background-image:radial-gradient(circle,var(--edge) 1px,transparent 1.3px);background-size:14px 14px}
#toolbars{position:static!important;inset:auto!important;pointer-events:auto!important}
#fancy-toolbar,#simple-toolbar{position:relative!important;left:auto!important;top:auto!important;transform:none!important;zoom:.82}
`;

/** A swatch that opens the Mac's colour panel, and the hex beside it. */
function ColorField({
  value,
  label,
  onChange,
}: {
  value: string;
  label: string;
  onChange: (hex: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  // A hex half typed is not saved (a whole one is, at once): Settings is not closed meanwhile.
  useHolding({ kind: "colour", typed: draft, saved: value });
  return (
    <div className="st-color">
      <label className="st-color-swatch" style={{ background: value }}>
        <input type="color" value={value} aria-label={label} onChange={(e) => onChange(e.target.value)} />
      </label>
      <input
        className="st-color-hex"
        value={draft}
        spellCheck={false}
        maxLength={7}
        aria-label={t("settings.appearance.colour.hex", { label })}
        onChange={(e) => {
          const next = e.target.value.trim();
          setDraft(next);
          if (/^#[0-9a-fA-F]{6}$/.test(next)) onChange(next.toLowerCase());
        }}
        onBlur={() => setDraft(value)}
      />
    </div>
  );
}

function ThemeGroup({
  appearance,
  mode,
  shown,
  update,
}: {
  appearance: Appearance;
  mode: Mode;
  /** The mode on screen now. */
  shown: boolean;
  update: (mode: Mode, theme: ChromeTheme) => void;
}) {
  const theme = appearance.themes[mode],
    title = t(`settings.appearance.themeGroup.${mode}`),
    /** A control's name for this mode's theme: «Accento del tema scuro». */
    of = (name: string) => t(`settings.appearance.themeGroup.${mode}.field`, { name });
  const options = presetOptions(mode);
  if (!PRESETS.some((p) => p.id === theme.preset)) options.push({ value: theme.preset, label: t("settings.appearance.custom"), disabled: true });
  return (
    <div data-setting={`${mode}-theme`} className="st-group st-group-anchor">
      <Group
        title={shown ? t("settings.appearance.themeGroup.inUse", { title }) : title}
        description={t(`settings.appearance.themeGroup.${mode}.description`)}
        actions={
          <Select
            label={of(t("settings.appearance.themeGroup.preset"))}
            value={theme.preset}
            width={220}
            options={options}
            onChange={(id) => {
              const preset = PRESETS.find((p) => p.id === id)?.[mode];
              if (preset) update(mode, { preset: id, ...preset });
            }}
          />
        }
      >
        {COLOURS.map((key) => (
          <Row
            key={key}
            id={`${mode}-${key}`}
            title={t(`settings.appearance.colour.${key}.title`)}
            description={t(`settings.appearance.colour.${key}.description`)}
            control={
              <ColorField
                label={of(t(`settings.appearance.colour.${key}.title`))}
                value={theme[key]}
                onChange={(hex) => update(mode, { ...theme, [key]: hex, preset: "custom" })}
              />
            }
          />
        ))}
        <Row
          id={`${mode}-contrast`}
          title={t("settings.appearance.contrast.title")}
          description={t("settings.appearance.contrast.description")}
          control={
            <Slider
              label={of(t("settings.appearance.contrast.title"))}
              value={theme.contrast}
              unit=""
              onChange={(contrast) => update(mode, { ...theme, contrast, preset: "custom" })}
            />
          }
        />
      </Group>
    </div>
  );
}

const TABS = ["tema", "stile", "interfaccia"] as const;
/** The window of «Stile» in the banner has no Bots of the person's in its sidebar. */
const NO_BOTS: never[] = [];

/**
 * Aspetto: the theme, the style and the interface, under one banner. The banner is a neutral
 * desktop the whole card wide and on it the app's window in small: on «Tema» and «Interfaccia»
 * the preview that shows the look, its colours, the font and each part's blur (`Preview`; the
 * part picked has its blur in the dock, `PartBar`); on «Stile» the app's real pieces under the
 * style in use (StylePreview.tsx, without Bots or their light), the piece picked saying what it
 * is made of. The look itself, Chiaro · Scuro · Sistema, is the pill of glass at the top right.
 *
 * «Titoli automatici», «Titoli scritti da» and «Vista della trascrizione» are about the chats, not
 * the look: they are in Chat e memoria › Titoli e trascrizione (settings/ChatTitles.tsx).
 */
export function AppearanceSettings({ client, onAskAgent }: { client: Client; onAskAgent?: (request: string) => void }) {
  const t = useT();
  const nav = useSettingsNav(),
    tab = (TABS as readonly string[]).includes(nav.activeTab) ? nav.activeTab : "tema";
  const store = appearanceStore(client),
    appearance = useCell(store.state),
    shown = useCell(store.theme),
    glass = canShowGlass(),
    update: Update = (change) => store.update(change);
  const editor = useStyleEditor(client);
  // The part of the preview whose blur the dock sets.
  const [part, setPart] = useState<Part>("sidebar");
  const updateTheme = (mode: Mode, theme: ChromeTheme) => store.update({ themes: { ...appearance.themes, [mode]: theme } });
  const themes = appearance.themes;
  // The mode on screen first: that is the one being looked at.
  const modes: Mode[] = shown === "light" ? ["light", "dark"] : ["dark", "light"];
  const makeup = nav.subView === STYLE_MAKEUP_VIEW && !!editor.doc && !editor.certified;
  // The view shows a custom style's making: it closes when the style in use is no longer one.
  const stray = nav.subView === STYLE_MAKEUP_VIEW && !!editor.doc && editor.certified;
  useEffect(() => {
    if (stray) nav.setSubView(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stray]);

  if (makeup)
    return (
      <>
        <SubViewHeader title={t("settings.style.makeup.title")} />
        <StyleMakeup editor={editor} />
      </>
    );

  const preset = themes[shown].preset;
  const presets = presetOptions();
  if (!PRESETS.some((p) => p.id === preset)) presets.push({ value: preset, label: t("settings.appearance.custom"), disabled: true });
  const look = glassLook(appearance);
  const styleTab = tab === "stile";
  return (
    <>
      <ModalHero
        className="st-ap-hero"
        banner
        height={320}
        title={t("settings.appearance.title")}
        tools={
          <span className="st-glass st-ap-modes st-found-target" data-setting="theme">
            <ModeSegments appearance={appearance} update={update} />
          </span>
        }
        stage={
          <div className="st-ap-stage" data-mode={shown} style={{ ...paletteOf(appearance, shown).vars, background: BACKDROP[shown] }}>
            {/* One window, its two contents always there, so a tab dissolves into the other and nothing else moves. */}
            <div className="st-pv-window" data-layer={styleTab ? "stile" : "tema"}>
              <Preview appearance={appearance} mode={shown} part={part} onPart={setPart} />
              <div className={`st-ap-layer is-stile ${look.className}`.trim()} style={look.style}>
                <StyleWindow bare doc={editor.doc ?? flatStyle()} mode={shown} conversations={NO_BOTS} botLight={false} part={editor.part} onPart={editor.setPart} />
              </div>
            </div>
          </div>
        }
        dock={styleTab ? <StyleBar editor={editor} /> : <PartBar appearance={appearance} part={part} update={update} />}
        dockFit
      />
      <SectionTabs counts={{ stile: editor.styles.length }} />

      {tab === "tema" && (
        <>
          <Group title={t("settings.appearance.colors.title")} description={t("settings.appearance.colors.description")}>
            <Row
              id="preset"
              title={t("settings.appearance.preset.title")}
              description={t("settings.appearance.preset.description")}
              control={
                <Select
                  label={t("settings.appearance.preset.title")}
                  value={preset}
                  width={220}
                  options={presets}
                  onChange={(id) => {
                    const p = PRESETS.find((x) => x.id === id);
                    if (!p) return;
                    update({
                      themes: {
                        dark: p.dark ? { preset: id, ...p.dark } : themes.dark,
                        light: p.light ? { preset: id, ...p.light } : themes.light,
                      },
                    });
                  }}
                />
              }
            />
            <Row id="accent" title={t("settings.appearance.colour.accent.title")} description={t("settings.appearance.colour.accent.description")} control={<AccentDots appearance={appearance} mode={shown} update={update} />} />
          </Group>
          {modes.map((mode) => (
            <ThemeGroup key={mode} appearance={appearance} mode={mode} shown={mode === shown} update={updateTheme} />
          ))}
        </>
      )}

      {tab === "stile" && <StylePane editor={editor} onAskAgent={onAskAgent} onOpenEditor={() => nav.setSubView(STYLE_MAKEUP_VIEW)} />}

      {tab === "interfaccia" && (
        <>
          <Group title={t("settings.appearance.reading.title")} description={t("settings.appearance.reading.description")}>
            <LanguageRow store={store} />
            <Row id="font" title={t("settings.appearance.font.label")} description={t("settings.appearance.font.description")} control={<FontPicker font={appearance.font} update={update} />} />
            <Row
              id="timeline-icons"
              title={t("settings.appearance.timelineIcons.title")}
              description={t("settings.appearance.timelineIcons.description")}
              control={<Switch label={t("settings.appearance.timelineIcons.title")} checked={appearance.timelineIcons} onChange={(timelineIcons) => store.update({ timelineIcons })} />}
            />
          </Group>
          <Group
            title={t("settings.appearance.glass.title")}
            description={t(glass ? "settings.appearance.glass.description" : "settings.appearance.glass.descriptionWeb")}
          >
            {[...REGIONS, "menus" as const].map((part) => {
              const value = appearance[part],
                can = glassable(part),
                { title, description } = partWords(part);
              return (
                <Row
                  key={part}
                  id={`glass-${part}`}
                  title={title}
                  description={description}
                  disabled={!can}
                  control={
                    <Switch
                      label={t("settings.appearance.blur.switch", { part: title })}
                      checked={value.enabled}
                      disabled={!can}
                      onChange={(enabled) => {
                        // The banner's window shows it at once: the part is picked there too.
                        setPart(part);
                        store.update({ [part]: { ...value, enabled } });
                      }}
                    />
                  }
                >
                  {can && value.enabled && (
                    <div className="st-inline-field">
                      <span>{t("settings.appearance.blur.intensity")}</span>
                      <Slider
                        label={t("settings.appearance.blur.intensityOf", { part: title })}
                        value={value.intensity}
                        onChange={(intensity) => {
                          setPart(part);
                          store.update({ [part]: { ...value, intensity } });
                        }}
                      />
                    </div>
                  )}
                </Row>
              );
            })}
          </Group>
          <Group title="Canvas" description={t("settings.appearance.canvas.description")}>
            <div className="st-row st-choices-row" data-setting="canvas-toolbar">
              <Choices
                label={t("settings.appearance.canvas.toolbar")}
                className="is-two"
                value={appearance.canvasToolbar}
                options={[
                  { id: "fancy", label: t("settings.appearance.canvas.fancy.label"), hint: t("settings.appearance.canvas.fancy.hint"), art: <ToolbarArt kind="fancy" mode={shown} /> },
                  { id: "simple", label: t("settings.appearance.canvas.simple.label"), hint: t("settings.appearance.canvas.simple.hint"), art: <ToolbarArt kind="simple" mode={shown} /> },
                ]}
                onChange={(canvasToolbar) => store.update({ canvasToolbar })}
              />
            </div>
          </Group>
        </>
      )}
      <StyleDialogs editor={editor} />
    </>
  );
}

/** The mode cards' small windows, each half in its mode's theme. */
function cardColours(appearance: Appearance, mode: Mode) {
  const theme = appearance.themes[mode],
    paint = (value: string) => themeColor(value, mode, theme);
  return (
    mode === "dark"
      ? {
          "--p-bg": paint("#141414"),
          "--p-side": paint("#0e0e0e"),
          "--p-ink": paint("rgba(255, 255, 255, 0.16)"),
          "--p-bubble": paint("#262626"),
        }
      : {
          "--p-bg": paint("#ffffff"),
          "--p-side": paint("#f1f1f1"),
          "--p-ink": paint("rgba(26, 28, 31, 0.16)"),
          "--p-bubble": paint("#eeeeee"),
        }
  ) as CSSProperties;
}

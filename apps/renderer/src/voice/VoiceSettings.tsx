import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { Client } from "@cadrega/client";
import { REALTIME_VOICES, type RealtimeEngine, type VoiceEngineStatus, type VoiceSettings } from "@cadrega/contracts";
import { CxMenu, type CxItem } from "../CxMenu";
import { t, useT } from "../i18n";
import { Icon, useCell } from "../ui";
import { modelStore } from "../models";
import { ProviderMark } from "../ModelPicker";
import type { SettingsSection } from "../settings/sections";
import { surfaceContext } from "../surfaces/context";
import { voiceSettings } from "./settings";
import { voiceEngines } from "./engines";
import { DictationSettings } from "./DictationSettings";
import { DEFAULT_VOICES, previewLevels } from "./looks";
import { voiceEngineState, type LineState } from "./voiceState";
import { effortSaid, pillSaid, said } from "./voiceWords";
import { Button, Dialog, Field, Group, Keys, PageHead, Row, SectionTabs, Select, Status, Switch, useSettingsNav } from "../settings/controls";
import { useHolding } from "../settings/holding";
import "./voice-settings.css";

/** The section's tabs (settings/sections.ts `MODAL_SECTIONS`). */
type VoiceTab = "voce" | "dettatura" | "pill";
const TABS: readonly VoiceTab[] = ["voce", "dettatura", "pill"];

/** Codex's own words for its nine voices (Impostazioni → Chat vocale). */
const voiceWord = (v: (typeof REALTIME_VOICES)[number]): string => {
  switch (v) {
    case "arbor":
      return t("voice.codex.arbor");
    case "breeze":
      return t("voice.codex.breeze");
    case "cove":
      return t("voice.codex.cove");
    case "ember":
      return t("voice.codex.ember");
    case "juniper":
      return t("voice.codex.juniper");
    case "maple":
      return t("voice.codex.maple");
    case "sol":
      return t("voice.codex.sol");
    case "spruce":
      return t("voice.codex.spruce");
    case "vale":
      return t("voice.codex.vale");
  }
};
/** xAI's own words for its first five voices; the others are said as the core lists them. */
const grokWord = (id: string): string | undefined => {
  switch (id) {
    case "eve":
      return t("voice.grok.eve");
    case "ara":
      return t("voice.grok.ara");
    case "rex":
      return t("voice.grok.rex");
    case "sal":
      return t("voice.grok.sal");
    case "leo":
      return t("voice.grok.leo");
    default:
      return undefined;
  }
};
const ENGINE_NAMES: Record<RealtimeEngine, string> = { codex: "Codex", grok: "Grok", gemini: "Gemini" };
const ENGINE_MARKS: Record<RealtimeEngine, string> = { codex: "codex", grok: "grok", gemini: "antigravity" };
/** The engines whose voices a service lists (Codex's nine are the contract's), in the selector's order. */
const LISTED: readonly Exclude<RealtimeEngine, "codex">[] = ["grok", "gemini"];
/** The engines with no voice on any Mac yet (the core says why): while they list none, they cannot be chosen. */
const NOT_YET: ReadonlySet<RealtimeEngine> = new Set<RealtimeEngine>(["gemini"]);
/**
 * An engine that is ready, in one line. What the core says of it whole (what leaves the Mac, how
 * it is billed, what is not known) is the line's tooltip, in its own words.
 */
const readySays = (engine: RealtimeEngine): string | undefined => (engine === "grok" ? t("voice.settings.readyGrok") : undefined);
const languageOptions = (): Array<[VoiceSettings["language"], string]> => [
  ["auto", t("voice.language.auto")],
  ["it", t("voice.language.it")],
  ["en", t("voice.language.en")],
  ["es", t("voice.language.es")],
  ["fr", t("voice.language.fr")],
  ["de", t("voice.language.de")],
  ["pt", t("voice.language.pt")],
];
const styleOptions = (): Array<[VoiceSettings["style"], string]> => [
  ["natural", t("voice.style.natural")],
  ["concise", t("voice.style.concise")],
  ["warm", t("voice.style.warm")],
  ["professional", t("voice.style.professional")],
];

const title = (s: string) => s[0]!.toUpperCase() + s.slice(1);
/** A shortcut's keys as a Mac writes them, one cap each: "Alt+Shift+Space" is ⌥ ⇧ Spazio. */
const CAPS: Record<string, string> = {
  Alt: "⌥",
  Option: "⌥",
  Shift: "⇧",
  Command: "⌘",
  Cmd: "⌘",
  CommandOrControl: "⌘",
  Control: "⌃",
  Ctrl: "⌃",
  Return: "↩",
  Up: "↑",
  Down: "↓",
  Left: "←",
  Right: "→",
};
const keys = (accelerator: string) => accelerator.split("+").map((k) => (k === "Space" ? t("voice.shortcut.space") : (CAPS[k] ?? k)));

/** The pill's shortcut when none was chosen (contracts `voiceSettingsSchema`). */
const DEFAULT_PILL_SHORTCUT = "Alt+Shift+Space";
/** How long «Ascolta» makes the head's wave speak: the answer of looks.ts' made-up conversation. */
const LISTEN_MS = 4000;
const ANSWER_AT = 4.6;
/** How far each of the wave's five bars follows the voice: the middle one whole. */
const WAVE_SHAPE = [0.62, 0.86, 1, 0.86, 0.62];
/** A row whose control is a select: one width for the page's (voice-settings.css). */
const ROW = "st-vo-row";

/** A voice as the selector lists it: its name, and a line on its character where anyone gives one. */
export interface PickVoice {
  id: string;
  name: string;
  words?: string;
  gender?: "f" | "m";
}
/** One heading of the selector's menu and the voices under it. */
export interface PickGroup {
  key: string;
  engine: RealtimeEngine;
  label: string;
  voices: PickVoice[];
  /** A hairline over the heading: another engine begins. */
  rule: boolean;
  /** No voice to choose: what the one row under the heading says, and why. */
  none?: string;
}

/** The voice an engine speaks with: the one chosen for it, or its default, the one the core speaks with. */
const voiceOf = (settings: VoiceSettings, engine: RealtimeEngine) => (engine === "codex" ? settings.voice : settings.realtime.voices[engine] || DEFAULT_VOICES[engine]);

/**
 * Every engine's voices as the selector lists them, each with the words that describe it: Codex's
 * nine (the contract's), then a service's as it lists them («Ara · female»: the name and whose
 * voice it is), women's and men's under a heading each, then an engine with none on this Mac.
 * `engines` is the core's `voice.engines`, null while it has not been read.
 */
export function voiceGroups(settings: VoiceSettings, engines: VoiceEngineStatus[] | null): PickGroup[] {
  const groups: PickGroup[] = [{ key: "codex", engine: "codex", label: "Codex", voices: REALTIME_VOICES.map((v) => ({ id: v, name: title(v), words: voiceWord(v) })), rule: false }];
  for (const id of LISTED) {
    const name = ENGINE_NAMES[id],
      known = engines?.find((e) => e.engine === id);
    const voices = (known?.voices ?? []).map((v): PickVoice => {
      const [said, whose] = v.label.split(" · ");
      const gender = v.gender ?? (whose === "female" ? "f" : whose === "male" ? "m" : undefined);
      const words = (id === "grok" ? grokWord(v.id.toLowerCase()) : undefined) ?? v.description;
      return { id: v.id, name: said!, ...(words ? { words } : {}), ...(gender ? { gender } : {}) };
    });
    const women = voices.filter((v) => v.gender === "f"),
      men = voices.filter((v) => v.gender === "m"),
      others = voices.filter((v) => !v.gender);
    if (women.length) groups.push({ key: `${id}-f`, engine: id, label: t("voice.settings.groupFemale", { engine: name }), voices: women, rule: true });
    if (men.length) groups.push({ key: `${id}-m`, engine: id, label: t("voice.settings.groupMale", { engine: name }), voices: men, rule: !women.length });
    if (others.length) groups.push({ key: `${id}-x`, engine: id, label: women.length || men.length ? t("voice.settings.groupOther", { engine: name }) : name, voices: others, rule: !women.length && !men.length });
    if (voices.length) continue;
    // No list to choose from. An engine that could talk here (not read yet, or its login is
    // missing), and the one already chosen, keep one row, their voice: it can still be chosen,
    // and the row beside the selector says why it cannot work. One with no voice on this Mac
    // yet says so and cannot be chosen.
    const voice = voiceOf(settings, id);
    if (!NOT_YET.has(id) || settings.realtime.engine === id)
      groups.push({ key: id, engine: id, label: name, voices: [{ id: voice, name: title(voice), ...(!engines ? { words: t("voice.settings.checking") } : known?.available ? {} : { words: t("voice.core.notAvailable") }) }], rule: true });
    else groups.push({ key: id, engine: id, label: name, voices: [], rule: true, none: t("voice.settings.notYetOnMac") });
  }
  return groups;
}

/**
 * Settings › Voce. No hero and no orb: the page's name, who talks now at its right (a small wave,
 * the engine and the voice, a dot for whether it can work here) and «Ascolta», which makes the
 * wave move as it does while the voice speaks (there is no sound to play: no engine gives a
 * preview of its voices). Then the three tabs: who talks and how («Chat vocale»), who transcribes
 * and cleans what is dictated («Dettatura»), and the Pill with its shortcuts. The engine and the
 * voice are one choice, in one selector. A state is told beside the control it concerns, never in
 * a banner. The orb stays in the calls, always in its voice's own look (looks.ts).
 */
export function VoiceSettingsPanel({ client, onSection }: { client: Client; onSection?: (section: SettingsSection) => void }) {
  const t = useT();
  const store = voiceSettings(client),
    settings = useCell(store.state),
    catalog = useCell(modelStore(client).catalog),
    engines = useCell(voiceEngines(client).state),
    nav = useSettingsNav();
  useEffect(() => void store.load(), [store]);
  // Read again each time the page opens: a login may have come or gone meanwhile.
  useEffect(() => void voiceEngines(client).load(true), [client]);
  /** The sub-modal open over the section: the personality's words, or a shortcut being chosen. */
  const [sheet, setSheet] = useState<"personality" | "pill-shortcut" | "voice-shortcut" | null>(null);
  const engine = settings.realtime.engine;
  const codexReady = !!catalog.voice || Object.values(catalog.voiceAccounts ?? {}).some(Boolean);
  const status = engines?.find((e) => e.engine === engine);
  const state = voiceEngineState(engine, status, !!engines, codexReady);
  const voice = voiceOf(settings, engine);
  // The engine and the voice are chosen together: one save, so a call never starts on half of it.
  const pickVoice = (to: RealtimeEngine, id: string) =>
    void store.save(
      to === "codex"
        ? { voice: id as VoiceSettings["voice"], realtime: { ...settings.realtime, engine: to } }
        : { realtime: { ...settings.realtime, engine: to, voices: { ...settings.realtime.voices, [to]: id } } },
    );
  const groups = voiceGroups(settings, engines);
  const current = groups.flatMap((g) => (g.engine === engine ? g.voices : [])).find((v) => v.id === voice);
  const name = current?.name ?? title(voice);
  const engineName = ENGINE_NAMES[engine];
  const words =
    current?.words ??
    (current?.gender
      ? current.gender === "f"
        ? t("voice.settings.femaleVoiceOf", { engine: engineName })
        : t("voice.settings.maleVoiceOf", { engine: engineName })
      : t("voice.settings.voiceOf", { engine: engineName }));
  // What the row says of the engine: one line of the page's where it is ready, the core's whole note behind it.
  const short = state.tone === "on" && status?.note ? readySays(engine) : undefined;
  const tab = TABS.find((item) => item === nav.activeTab) ?? "voce";
  // Outside the modal (drawn alone) there are no tabs to choose with: every pane.
  const shows = (pane: VoiceTab) => !nav.section || tab === pane;
  const saveShortcuts = (patch: Partial<Pick<VoiceSettings, "pill" | "pillShortcut" | "voiceShortcut">>) => {
    void store.save(patch);
    // The shortcuts are the desktop's: it takes the new ones now, not when the pill next reads the settings.
    const next = { ...settings, ...patch };
    void window.cadregaDesktop?.pill?.shortcuts({ pill: next.pill ? next.pillShortcut : "", voice: next.voiceShortcut });
  };
  return (
    <>
      <PageHead title={t("voice.label")} description={t("voice.settings.pageDescription")} actions={<HeadState engine={engineName} voice={name} tone={state.tone} word={said(state.word) ?? ""} />} />
      <SectionTabs />
      {shows("voce") && (
        <>
          <Group title={t("voice.settings.whoSpeaks.title")} description={t("voice.settings.whoSpeaks.description")}>
            {/* No account choice: no realtime engine uses one yet (Grok has one login), and a
                choice that changes nothing must not be shown. */}
            <Row
              id="voice-engine"
              className={ROW}
              title={
                <>
                  {t("voice.label")}
                  {state.tone === "off" && <Status tone="off">{said(state.word)}</Status>}
                </>
              }
              description={
                state.say ? (
                  <span className={state.warn ? "st-vo-warn" : undefined} {...(short ? { "data-tip": said(state.say), "data-tip-place": "above" } : {})}>
                    {short ?? said(state.say)}
                  </span>
                ) : (
                  said(state.word)
                )
              }
              control={
                <>
                  {state.tone === "off" && engine !== "gemini" && onSection && (
                    <Button variant="secondary" onClick={() => onSection("providers")}>
                      {t("voice.settings.openProviders")}
                    </Button>
                  )}
                  {/* The engine and its voice, one choice: what the search's «Voce» lands on. */}
                  <span className="st-found-target" data-setting="voice">
                    <VoicePick engine={engine} voice={voice} name={name} words={words} groups={groups} onPick={pickVoice} />
                  </span>
                </>
              }
            />
            <Row
              id="language"
              className={ROW}
              title={t("voice.dictation.languageTitle")}
              description={t("voice.settings.languageDescription")}
              control={
                <Select<VoiceSettings["language"]>
                  label={t("voice.settings.languageAria")}
                  value={settings.language}
                  width={232}
                  options={languageOptions().map(([value, label]) => ({ value, label }))}
                  onChange={(language) => void store.save({ language })}
                />
              }
            />
            <Row
              id="style"
              className={ROW}
              title={t("voice.settings.styleTitle")}
              description={t("voice.settings.styleDescription")}
              control={
                <Select<VoiceSettings["style"]>
                  label={t("voice.settings.styleAria")}
                  value={settings.style}
                  width={232}
                  options={styleOptions().map(([value, label]) => ({ value, label }))}
                  onChange={(style) => void store.save({ style })}
                />
              }
            />
          </Group>
          <Group title={t("voice.settings.inCall.title")} description={t("voice.settings.inCall.description")}>
            <Row
              id="personality"
              className={ROW}
              title={t("voice.settings.personality.title")}
              description={t("voice.settings.personality.description")}
              control={
                <Button variant="secondary" onClick={() => setSheet("personality")}>
                  {settings.instructions.trim() ? t("common.edit") : t("voice.settings.personality.write")}
                </Button>
              }
            >
              {settings.instructions.trim() && <q className="st-vo-quote">{settings.instructions.trim()}</q>}
            </Row>
            <Row
              id="effort-notice"
              className={ROW}
              title={t("voice.settings.effortNotice.title")}
              description={effortSaid(settings.effortNotice, settings.effortNoticeDismissed)}
              control={
                <>
                  {settings.effortNotice && settings.effortNoticeDismissed && (
                    <Button variant="ghost" onClick={() => void store.save({ effortNoticeDismissed: false })}>
                      {t("voice.settings.effortNotice.showAgain")}
                    </Button>
                  )}
                  <Switch label={t("voice.settings.effortNotice.title")} checked={settings.effortNotice} onChange={(effortNotice) => void store.save({ effortNotice })} />
                </>
              }
            />
          </Group>
        </>
      )}
      {shows("dettatura") && <DictationSettings client={client} />}
      {shows("pill") && (
        <>
          <Group title={t("voice.settings.pill.title")} description={t("voice.settings.pill.description")}>
            <Row
              id="pill"
              className="st-vo-pill"
              title={t("voice.settings.pill.showTitle")}
              description={pillSaid(settings.pill)}
              leading={
                // The Pill as it is drawn over the apps (voice.css `voice-pill-art`), small.
                <span className={`voice-pill-art${settings.pill ? "" : " is-off"}`} aria-hidden="true">
                  <span>
                    <Icon name="compose" />
                  </span>
                  <i />
                  <span>
                    <Icon name="wave" />
                  </span>
                </span>
              }
              control={
                <Switch
                  label={t("voice.settings.pill.showAria")}
                  checked={settings.pill}
                  onChange={(pill) => {
                    saveShortcuts({ pill });
                    // The pill is another window: it shows or hides now, not at the next start.
                    void window.cadregaDesktop?.pill?.setVisible(pill);
                  }}
                />
              }
            />
          </Group>
          <Group title={t("voice.settings.shortcuts.title")} description={t("voice.settings.shortcuts.description")}>
            <Row
              id="shortcuts"
              title={t("voice.settings.shortcuts.pillRowTitle")}
              control={
                <>
                  <Keys keys={keys(settings.pillShortcut)} />
                  <Button variant="secondary" aria-label={t("voice.settings.shortcuts.pillChangeAria")} onClick={() => setSheet("pill-shortcut")}>
                    {t("voice.settings.shortcuts.change")}
                  </Button>
                </>
              }
            />
            <Row
              title={t("voice.settings.shortcuts.voiceRowTitle")}
              control={
                <>
                  {settings.voiceShortcut ? <Keys keys={keys(settings.voiceShortcut)} /> : <span className="st-tag">{t("voice.settings.shortcuts.none")}</span>}
                  <Button variant="secondary" aria-label={t("voice.settings.shortcuts.voiceChangeAria")} onClick={() => setSheet("voice-shortcut")}>
                    {settings.voiceShortcut ? t("voice.settings.shortcuts.change") : t("voice.settings.shortcuts.set")}
                  </Button>
                </>
              }
            />
          </Group>
        </>
      )}
      {sheet === "personality" && (
        <PersonalitySheet
          saved={settings.instructions}
          onCancel={() => setSheet(null)}
          onSave={(instructions) => {
            if (instructions !== settings.instructions) void store.save({ instructions });
            setSheet(null);
          }}
        />
      )}
      {sheet === "pill-shortcut" && (
        <ShortcutSheet
          title={t("voice.settings.shortcuts.pillSheetTitle")}
          does={t("voice.settings.shortcuts.pillDoes")}
          saved={settings.pillShortcut}
          other={{ accelerator: settings.voiceShortcut, does: t("voice.settings.shortcuts.voiceDoesShort") }}
          fallback={{ label: t("voice.settings.shortcuts.default"), accelerator: DEFAULT_PILL_SHORTCUT }}
          onCancel={() => setSheet(null)}
          onSave={(pillShortcut) => {
            saveShortcuts({ pillShortcut });
            setSheet(null);
          }}
        />
      )}
      {sheet === "voice-shortcut" && (
        <ShortcutSheet
          title={t("voice.settings.shortcuts.voiceSheetTitle")}
          does={t("voice.settings.shortcuts.voiceDoesLong")}
          saved={settings.voiceShortcut}
          other={{ accelerator: settings.pillShortcut, does: t("voice.settings.shortcuts.pillDoes") }}
          fallback={{ label: t("voice.settings.shortcuts.none"), accelerator: "" }}
          onCancel={() => setSheet(null)}
          onSave={(voiceShortcut) => {
            saveShortcuts({ voiceShortcut });
            setSheet(null);
          }}
        />
      )}
    </>
  );
}

/* ── The head's state: who talks now, and «Ascolta» ───────────────────────────────────────── */

/**
 * At the right of the page's name: a wave of five bars, the engine and the voice, a dot for
 * whether it can work here, and «Ascolta». Pressed, the wave moves for a few seconds as it does
 * while the voice speaks (looks.ts `previewLevels`, the answer of its made-up conversation), in
 * the accent: each bar's height is written on the bar, 30 times a second at most, with no render.
 * With reduced motion the bars only take the accent. Nothing is played: no engine gives a sample
 * of its voices, and the button's tooltip says so. Out of sight it is quiet.
 */
function HeadState({ engine, voice, tone, word }: { engine: string; voice: string; tone: LineState["tone"]; word: string }) {
  const t = useT();
  const [talking, setTalking] = useState(false);
  const wave = useRef<HTMLSpanElement>(null);
  const shown = useCell(surfaceContext).visible ?? true;
  useEffect(() => {
    if (!shown) setTalking(false);
  }, [shown]);
  useEffect(() => {
    if (!talking) return;
    const bars = [...(wave.current?.children ?? [])] as HTMLElement[];
    const levels = { mic: 0, out: 0 },
      from = performance.now();
    let frame = 0,
      last = 0;
    const quiet = () => setTalking(false);
    // Its few seconds end on a clock of their own: a page whose frames have stopped is quiet on time too.
    const timer = setTimeout(quiet, LISTEN_MS);
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      if (now - last < 33) return;
      last = now;
      const seconds = Math.max(0, (now - from) / 1000),
        out = previewLevels(ANSWER_AT + seconds, levels).out;
      bars.forEach((bar, i) => {
        const jitter = 0.55 + 0.45 * Math.sin(seconds * (8.2 + i * 2.3) + i * 1.7);
        bar.style.setProperty("--s", Math.max(0.18, Math.min(1, 0.18 + 0.95 * out * WAVE_SHAPE[i]! * jitter)).toFixed(3));
      });
    };
    const still = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!still) frame = requestAnimationFrame(draw);
    const hidden = () => {
      if (document.hidden) quiet();
    };
    document.addEventListener("visibilitychange", hidden);
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", hidden);
      // Back to the wave's shape at rest (voice-settings.css).
      for (const bar of bars) bar.style.removeProperty("--s");
    };
  }, [talking]);
  return (
    <>
      <span className={`st-vo-now${talking ? " is-talking" : ""}`}>
        <span ref={wave} className="st-vo-wave" aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
          <i />
        </span>
        <span>
          <b>{engine}</b>
          <span className="st-vo-sep"> · </span>
          {voice}
        </span>
        <i className={`st-vo-dot is-${tone}`} role="img" aria-label={word} data-tip={word} />
      </span>
      <Button
        variant="ghost"
        className="st-vo-listen"
        icon={talking ? "stop" : "play"}
        aria-pressed={talking}
        data-tip={t("voice.settings.listenTip")}
        onClick={() => setTalking((on) => !on)}
      >
        {talking ? t("voice.settings.stop") : t("voice.settings.listen")}
      </Button>
    </>
  );
}

/* ── The voice's selector: the engine and its voice, one choice ───────────────────────────── */

/**
 * The button reads the voice chosen (the engine's mark, the voice's name, a line on its
 * character) and opens every engine's voices in one menu, under a heading each: Codex's, then a
 * service's by whose voice it is, then an engine with none on this Mac, which says so. A voice is
 * chosen with its engine. The menu opens on the voice chosen, in the middle of it.
 */
function VoicePick({
  engine,
  voice,
  name,
  words,
  groups,
  onPick,
}: {
  engine: RealtimeEngine;
  voice: string;
  name: string;
  words: string;
  groups: PickGroup[];
  onPick: (engine: RealtimeEngine, voice: string) => void;
}) {
  const t = useT();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  // The list is longer than its menu: it opens scrolled to the voice chosen, which then takes
  // the keys (a frame later: the menu is placed, and shown, after this).
  useLayoutEffect(() => {
    if (!anchor) return;
    const chosen = document.querySelector<HTMLElement>('.st-vo-menu [aria-checked="true"]'),
      menu = chosen?.closest<HTMLElement>(".st-vo-menu");
    if (!chosen || !menu) return;
    menu.scrollTop = chosen.offsetTop - (menu.clientHeight - chosen.offsetHeight) / 2;
    const frame = requestAnimationFrame(() => chosen.isConnected && chosen.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [anchor]);
  const items: CxItem[] = [];
  for (const group of groups) {
    if (group.rule) items.push({ kind: "separator", key: `rule-${group.key}` });
    items.push({ kind: "heading", key: `head-${group.key}`, label: group.label });
    for (const v of group.voices)
      items.push({
        key: `${group.engine}:${v.id}`,
        label: v.name,
        trailing: v.words ? <span className="cx-item-value">{v.words}</span> : undefined,
        checked: group.engine === engine && v.id === voice,
        radio: true,
        onSelect: () => {
          onPick(group.engine, v.id);
          anchor?.focus({ preventScroll: true });
        },
      });
    if (group.none) items.push({ key: `none-${group.key}`, label: t("voice.settings.noVoice"), trailing: <span className="cx-item-value">{group.none}</span>, checked: false, radio: true, disabled: true });
  }
  return (
    <>
      <button
        type="button"
        className="st-vo-pick"
        aria-label={t("voice.settings.pickAria", { engine: ENGINE_NAMES[engine], name })}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        onClick={(e) => {
          const el = e.currentTarget;
          setAnchor((open) => (open ? null : el));
        }}
      >
        <ProviderMark provider={ENGINE_MARKS[engine]} brand />
        <span className="st-vo-pick-copy">
          <span className="st-vo-pick-name">{name}</span>
          <span className="st-vo-pick-words">{words}</span>
        </span>
        <Icon name="stChevronDown" />
      </button>
      {anchor && <CxMenu anchor={anchor} label={t("voice.label")} align="end" offset={4} width={272} className="st-vo-menu" onClose={() => setAnchor(null)} items={items} />}
    </>
  );
}

/* ── The sub-modals ───────────────────────────────────────────────────────────────────────── */

const PERSONALITY_MAX = 4000;

/** The personality's words, written at ease: kept on «Salva», and Settings is not closed while they are not. */
function PersonalitySheet({ saved, onCancel, onSave }: { saved: string; onCancel: () => void; onSave: (instructions: string) => void }) {
  const t = useT();
  const [draft, setDraft] = useState(saved);
  useHolding({ kind: "personality", typed: draft, saved });
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  return (
    <Dialog
      title={t("voice.settings.personality.title")}
      description={t("voice.settings.personality.dialogDescription")}
      className="st-vo-dialog"
      onCancel={onCancel}
      onSubmit={() => onSave(draft)}
      actions={
        <>
          <Button variant="ghost" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" type="submit" disabled={draft === saved}>
            {t("common.save")}
          </Button>
        </>
      }
    >
      <Field label={t("voice.settings.personality.instructionsLabel")} hint={t("voice.settings.personality.instructionsHint")}>
        <textarea
          ref={field}
          className="st-input st-textarea st-vo-personality"
          rows={7}
          maxLength={PERSONALITY_MAX}
          aria-label={t("voice.settings.personality.title")}
          placeholder={t("voice.settings.personality.placeholder")}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <div className="st-vo-count">
          {draft.length} / {PERSONALITY_MAX}
        </div>
      </Field>
    </Dialog>
  );
}

/** A key by the name the desktop's shortcuts take it by (Electron's accelerators), from the key's place on the keyboard. */
const NAMED_KEYS: Record<string, string> = {
  Space: "Space",
  Enter: "Return",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
};
const keyName = (code: string) => (/^Key[A-Z]$/.test(code) ? code.slice(3) : /^Digit\d$/.test(code) ? code.slice(5) : /^F([1-9]|1\d|2[0-4])$/.test(code) ? code : (NAMED_KEYS[code] ?? null));

/** What was pressed, as a shortcut: its modifiers in the Mac's order (⌃ ⌥ ⇧ ⌘), then its key if it has one yet. */
function pressedShortcut(e: Pick<KeyboardEvent, "ctrlKey" | "altKey" | "shiftKey" | "metaKey" | "code">): { accelerator: string; whole: boolean } {
  const mods = [e.ctrlKey && "Control", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Command"].filter(Boolean) as string[];
  const key = keyName(e.code);
  return { accelerator: [...mods, ...(key ? [key] : [])].join("+"), whole: !!key };
}

/**
 * Why a shortcut cannot be kept, or nothing. It is taken from every app while Cadrega runs, so it
 * must not be one an app uses: ⌃ or ⌥ has to be in it (⌘ and ⇧ alone are the apps' own), and it
 * cannot be the other shortcut of this page.
 */
function shortcutProblem(accelerator: string, other: { accelerator: string; does: string }): string | null {
  if (!accelerator) return null;
  const parts = accelerator.split("+");
  if (!parts.includes("Control") && !parts.includes("Alt")) return t("voice.settings.shortcutNeedMod");
  if (other.accelerator && accelerator === other.accelerator) return t("voice.settings.shortcutConflict", { does: other.does });
  return null;
}

/**
 * A shortcut chosen by pressing it: the keys held show as they come, a whole combination is the
 * choice, and «Salva» (or Return alone) keeps it. Every key pressed here is the recorder's, but
 * Tab (to reach the buttons) and Escape (to leave).
 */
function ShortcutSheet({
  title,
  does,
  saved,
  other,
  fallback,
  onCancel,
  onSave,
}: {
  title: string;
  /** What the shortcut does, to end «Premi i tasti per la scorciatoia che…». */
  does: string;
  saved: string;
  /** The page's other shortcut: the two cannot be the same. */
  other: { accelerator: string; does: string };
  /** The way back: the shortcut it had from the start, or none. */
  fallback: { label: string; accelerator: string };
  onCancel: () => void;
  onSave: (accelerator: string) => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState(saved);
  /** The modifiers held now, before a key completes them. */
  const [held, setHeld] = useState("");
  const well = useRef<HTMLDivElement>(null);
  useEffect(() => well.current?.focus(), []);
  const problem = shortcutProblem(draft, other);
  const record = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Tab" || e.key === "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    const { accelerator, whole } = pressedShortcut(e);
    // Return alone keeps what was pressed, as «Salva» does.
    if (accelerator === "Return") {
      if (!problem && draft !== saved) onSave(draft);
      return;
    }
    // A key alone is no shortcut: nothing is taken until a modifier is held with it.
    if (!whole) setHeld(accelerator);
    else if (accelerator.includes("+")) {
      setDraft(accelerator);
      setHeld("");
    }
  };
  const shown = held || draft;
  return (
    <Dialog
      title={title}
      description={t("voice.settings.shortcutSheetDesc", { does })}
      onCancel={onCancel}
      onSubmit={() => !problem && onSave(draft)}
      actions={
        <>
          <Button variant="ghost" className="st-vo-fallback" disabled={draft === fallback.accelerator} onClick={() => setDraft(fallback.accelerator)}>
            {fallback.label}
          </Button>
          <Button variant="ghost" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" type="submit" disabled={!!problem || draft === saved}>
            {t("common.save")}
          </Button>
        </>
      }
    >
      <div ref={well} className={`st-vo-rec${held ? " is-held" : ""}`} tabIndex={0} role="group" aria-label={t("voice.settings.shortcutRecAria", { title })} onKeyDown={record} onKeyUp={() => setHeld("")} onBlur={() => setHeld("")}>
        {shown ? <Keys keys={keys(shown)} /> : <span className="st-vo-rec-none">{t("voice.settings.shortcutNone")}</span>}
      </div>
      <p className={`st-vo-rec-hint${problem ? " is-warn" : ""}`}>{problem ?? (draft ? t("voice.settings.shortcutHintChange") : t("voice.settings.shortcutHintSet"))}</p>
    </Dialog>
  );
}

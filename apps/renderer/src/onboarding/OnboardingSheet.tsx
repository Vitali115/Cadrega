import "../settings/settings.css";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Client } from "@cadrega/client";
import type { DictationEngine, ModelCatalog, OnboardingStatus, RealtimeEngine, VersionedProvider, VoiceSettings } from "@cadrega/contracts";
import cliArt from "../assets/providers/cli.svg";
import transcriptionArt from "../assets/providers/trascrizione.svg";
import voiceArt from "../assets/providers/voce.svg";
import { BrandMark } from "../BrandName";
import { t as translate, useT } from "../i18n";
import { modelStore, selectionFor } from "../models";
import { providerUpdates } from "../notch/updates";
import { PermissionIcon } from "../PermissionIcon";
import { ProviderRelief } from "../ProviderRelief";
import { Icon, useCell } from "../ui";
import { ENGINE_SHORT, dictationEngines, voiceEngines } from "../voice/engines";
import { voiceSettings } from "../voice/settings";
import { PLAN_NAMES, SIGN_IN, cliUsable, deviceName, isRealProvider, modelNames, providerName, realProvidersReady, rowState, useProviderSetup } from "../settings/cliParts";
import { DICTATION_PROVIDERS, VOICE_ENGINE_NAMES, VOICE_PROVIDERS, adoptAudio, audioFacts, saveDictation, saveVoice, type AudioFacts } from "./audio";
import { DEFAULT_PERMISSION_LEVELS, defaultPermissionLevel, levelFor, saveDefaultPermissionLevel, type DefaultPermissionLevel } from "./defaultPermissions";
import { Planet } from "./Planet";
import { Check, ORDER, OTHERS, ProviderConnect, ProviderPick, builtIn } from "./providerSteps";

/**
 * The welcome of Cadrega 3.5: one sheet over the app, in two columns. On the left, four steps that
 * start from what is already on this computer; on the right, the planet of the trailer
 * (Planet.tsx). Everything it says is the core's own: the providers' commands and their versions
 * (`provider.versions`), the models each lists (`models.list`), the accounts, who can speak and
 * who can transcribe (`voice.engines`, `dictation.engines`, `voice.settings.get`).
 *
 * 1. «Benvenuto»: what was found (a provider, voice, transcription) and the one press that starts.
 * 2. «Scegli un provider»: Codex, Claude, Gemini and the others, each connected from here by the
 *    engine Settings shares (providerSteps.tsx): installed, signed in, its code or its key taken.
 * 3. «Voce e trascrizione»: who speaks and who transcribes, saved as Settings › Voce saves them.
 * 4. «Permessi»: the level a new chat starts at (defaultPermissions.ts).
 *
 * Shown by itself on a first run (`onboarding.status`), where «Inizia…» ends it and × or «Salta per
 * ora» put it off (`onboarding.complete`); asked for later (`manual`: Settings' «Benvenuto», the
 * new chat's «Collega un provider»), it closes with ×, Escape or a press beside it, and closing
 * writes nothing.
 */

type Pid = VersionedProvider;
export { modelNames, rowState };
/** The providers the catalog lists models of: «demo» is Cadrega's own stand-in, never one of them. */
export const readyProviders = (catalog: Pick<ModelCatalog, "models">): Pid[] => realProvidersReady(catalog);

/** The steps, by number. */
const WELCOME = 0,
  PROVIDERS = 1,
  AUDIO = 2,
  PERMISSIONS = 3;

/**
 * Which provider the welcome starts with: the one the person pressed, else the one new chats
 * already start on, else the first that works, in the order the welcome lists them.
 */
export function startingProvider(ready: readonly Pid[], picked: Pid | null | undefined, saved: string | undefined): Pid | undefined {
  if (picked && ready.includes(picked)) return picked;
  if (saved && isRealProvider(saved) && ready.includes(saved)) return saved;
  return ORDER.find((id) => ready.includes(id));
}

const Locked = ({ label, why }: { label: string; why?: string }) => (
  <span className="wel-locked" role="img" aria-label={label} title={why}>
    <Icon name="lock" />
  </span>
);

export function OnboardingSheet({
  client,
  initialProvider,
  manual = false,
  onClose,
}: {
  client: Client;
  /** The provider the person named on the way here: the welcome opens on the providers, on it. */
  initialProvider?: string;
  /** Asked for, not the first run's own. */
  manual?: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const store = providerUpdates(client),
    models = modelStore(client),
    voice = voiceSettings(client);
  const versions = useCell(store.versions),
    catalog = useCell(models.catalog),
    loadout = useCell(models.loadout),
    settings = useCell(voice.state),
    speakers = useCell(voiceEngines(client).state),
    writers = useCell(dictationEngines(client).state),
    level = useCell(defaultPermissionLevel);
  const { setup } = useProviderSetup(client);
  const device = deviceName(t);
  const named = initialProvider && isRealProvider(initialProvider) ? initialProvider : undefined;

  /* ── The look at the computer ───────────────────────────────────────────── */
  // What this page already knew as the sheet opened (asked for after a while of use) is shown at
  // once and looked at again under it. A first run knows nothing, and waits for the look.
  const [known] = useState(() => store.versions.get() !== null && models.readState.get() === "read");
  const [looked, setLooked] = useState(known);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const look = (force: boolean, quiet = false) => {
    if (!quiet) setLooked(false);
    void Promise.allSettled([
      store.check(force),
      models.load(force),
      // The accounts, and the sign-ins the core still holds from before this sheet.
      force ? setup.listAccounts(true) : setup.resume(),
      voice.load(force),
      voiceEngines(client).load(true),
      dictationEngines(client).load(true),
    ]).then(() => alive.current && setLooked(true));
  };
  // Once, as the sheet opens.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => look(false, known), [client]);
  /** Nothing can be said of this computer yet: the rows wait. */
  const waiting = !looked;
  const scanning = waiting || !!versions?.checking;

  const all = versions?.versions ?? [];
  const version = (id: Pid) => all.find((v) => v.provider === id);
  const ready = useMemo(() => readyProviders(catalog), [catalog]);
  const audio = useMemo(() => audioFacts(settings, catalog, speakers, writers), [settings, catalog, speakers, writers]);

  /* ── Where the sheet is ─────────────────────────────────────────────────── */
  const [step, setStep] = useState(named ? PROVIDERS : WELCOME);
  /** The provider pressed among those that work: new chats start with it. */
  const [picked, setPicked] = useState<Pid | null>(named ?? null);
  /** The provider being connected, in the list's place. */
  const [detail, setDetail] = useState<Pid | null>(null);
  /** Where the view of a provider goes back to: the list, or the step that asked for it. */
  const [after, setAfter] = useState(PROVIDERS);
  const [others, setOthers] = useState(!!named && OTHERS.includes(named));
  const saved = loadout.slots[loadout.defaultSlot]?.provider;
  const who = startingProvider(ready, picked, saved);
  /** A command found on this computer that only needs its sign-in (never Cadrega's own runtime). */
  const found = who ?? ORDER.find((id) => rowState(id, version(id), catalog) === "auth" && !builtIn(version(id)) && !!version(id) && cliUsable(version(id)!));

  const go = (to: number) => {
    setDetail(null);
    setStep(Math.max(WELCOME, Math.min(PERMISSIONS, to)));
  };
  const open = (provider: Pid, back = PROVIDERS) => {
    setAfter(back);
    setStep(PROVIDERS);
    setDetail(provider);
  };
  const leaveDetail = () => {
    setDetail(null);
    setStep(after);
    setAfter(PROVIDERS);
  };
  // Connected under the person's hands: it is the one chosen, and the sheet goes back to where it was asked from.
  useEffect(() => {
    if (!detail || !ready.includes(detail)) return;
    setPicked(detail);
    leaveDetail();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail, ready]);

  /* ── Ending it ──────────────────────────────────────────────────────────── */
  const [ending, setEnding] = useState(false);
  /** New chats start with the provider chosen: its slot, or its own model in the first free one. */
  const startWith = (provider: Pid | undefined) => {
    // A loadout not read yet is not the person's: nothing is written over it.
    if (!provider || !models.isLoaded()) return;
    const now = models.loadout.get();
    if (now.slots[now.defaultSlot]?.provider === provider) return;
    const at = now.slots.findIndex((slot) => slot?.provider === provider);
    if (at >= 0) return models.save({ ...now, defaultSlot: at });
    const own = models.catalog.get().models.filter((m) => m.provider === provider);
    const model = own.find((m) => m.isDefault) ?? own[0];
    const free = now.slots.indexOf(null);
    if (!model || free < 0) return;
    const slots = [...now.slots];
    slots[free] = selectionFor(model);
    models.save({ ...now, slots, defaultSlot: free });
  };
  const end = async (dismissed: boolean) => {
    if (ending) return;
    setEnding(true);
    if (!dismissed) {
      startWith(who);
      await adoptAudio(client, audio).catch(() => {});
    }
    // Written when it can be: a core that does not know the welcome is no reason to keep it open.
    await client.request<OnboardingStatus>({ method: "onboarding.complete", dismissed }).catch(() => {});
    onClose();
  };
  /** × and «Salta per ora»: asked for, it only closes; a first run is put off, and said so to the core. */
  const leave = () => (manual ? onClose() : void end(true));
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // From a provider's view, back to the list; from the list, out (never by mistake on a first run).
      if (detail) {
        event.preventDefault();
        leaveDetail();
      } else if (manual) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manual, onClose, detail, after]);
  const sheet = useRef<HTMLElement>(null);
  useEffect(() => sheet.current?.focus({ preventScroll: true }), []);
  // Another step: its heading is where a reader starts from.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else sheet.current?.querySelector<HTMLElement>("#wel-title")?.focus({ preventScroll: true });
  }, [step, detail]);

  /* ── The head: where we are, and the look again ─────────────────────────── */
  const names = [t("settings.welcome.step.detect"), t("settings.welcome.step.providers"), t("settings.welcome.step.audio"), t("settings.welcome.step.permissions")];
  const head = (
    <header className="wel-head">
      {detail ? (
        <button type="button" className="wel-plain wel-up" data-wel-act="providers" onClick={leaveDetail}>
          <Icon name="back" />
          {after === AUDIO ? t("settings.welcome.audio.title") : t("settings.welcome.detail.back")}
        </button>
      ) : (
        <div className="wel-nav">
          <nav aria-label={t("settings.welcome.steps")}>
            {names.map((name, i) => (
              <button key={i} type="button" className={`wel-dot${i < step ? " is-done" : ""}`} data-wel-step={i + 1} title={name} aria-label={name} aria-current={i === step ? "step" : undefined} onClick={() => go(i)} />
            ))}
          </nav>
          <span data-wel-progress>{t("settings.welcome.progress", { step: step + 1, count: names.length })}</span>
        </div>
      )}
      <div className="wel-tools">
        {!detail &&
          step <= PROVIDERS &&
          (scanning ? (
            <span className="wel-plain" role="status" data-wel-scan="checking">
              <span className="cli-spin" />
              {t("settings.welcome.scanning", { device })}
            </span>
          ) : (
            <button type="button" className="wel-plain" data-wel-act="rescan" data-wel-scan="done" onClick={() => look(true)}>
              <Icon name="refresh" />
              {t("settings.welcome.rescan")}
            </button>
          ))}
      </div>
    </header>
  );
  const forward = <Icon name="forward" className="wel-arrow" />;
  const twin = (label: string, act: string, onNext: () => void, disabled = false) => (
    <footer className="wel-actions">
      <div className="wel-twin">
        <button type="button" className="wel-button is-smoked wel-back" title={t("common.back")} aria-label={t("common.back")} data-wel-act="back" onClick={() => go(step - 1)}>
          <Icon name="back" />
        </button>
        <button type="button" className="wel-button is-pearl" disabled={disabled || ending} data-wel-act={act} onClick={onNext}>
          {label}
          {forward}
        </button>
      </div>
    </footer>
  );

  /* ── 1 · Benvenuto ──────────────────────────────────────────────────────── */
  const overview = () => {
    const name = found ? providerName(found) : "";
    const account = who ? catalog.accounts?.find((a) => (a.provider ?? "codex") === who && a.enabled && a.state === "connected") : undefined;
    const row = (key: string, art: ReactNode, title: string, sub: string, status: ReactNode) => (
      <div className="wel-row" data-wel-row={key}>
        <span className="wel-art" aria-hidden="true">
          {art}
        </span>
        <span className="wel-info">
          <b>{title}</b>
          <small>{waiting ? t("settings.setup.phase.checking") : sub}</small>
        </span>
        <span className="wel-end">{waiting ? <span className="cli-spin" /> : status}</span>
      </div>
    );
    const ok = <Check label={t("settings.welcome.state.ready")} />;
    const needs = t("settings.welcome.row.needsProvider");
    // What a command that is there but signed out would bring once it is signed in.
    const waitsFor = !who && found ? found : undefined;
    const voiceSub = audio.voice
      ? `${audio.voice.name} · ${VOICE_ENGINE_NAMES[audio.voice.engine]}`
      : waitsFor && VOICE_PROVIDERS.includes(waitsFor)
        ? t("settings.welcome.row.afterSignIn")
        : needs;
    const dictationSub = audio.dictation
      ? `${ENGINE_SHORT[audio.dictation]} · ${audio.language === "auto" ? t("settings.welcome.row.languageAuto") : languageName(audio.language, t)}`
      : waitsFor && DICTATION_PROVIDERS.includes(waitsFor)
        ? t("settings.welcome.row.withPlan", { plan: PLAN_NAMES[waitsFor] ?? name })
        : needs;
    const intro: ReactNode = waiting ? (
      t("settings.welcome.overview.scanning", { device })
    ) : who ? (
      audio.voice && audio.dictation ? (
        <>
          {t("settings.welcome.overview.found", { name, device })}
          <br />
          {t("settings.welcome.overview.audioReady")}
        </>
      ) : (
        t("settings.welcome.overview.write", { name })
      )
    ) : found ? (
      <>
        {t("settings.welcome.overview.cliOnly", { name })}
        <br />
        {t("settings.welcome.overview.cliOnlyNext")}
      </>
    ) : (
      t("settings.welcome.overview.none")
    );
    const cliSub = who
      ? account?.provider === "claude" && account.kind === "apiKey"
        ? t("settings.welcome.row.apiKey")
        : SIGN_IN.includes(who)
          ? t("settings.welcome.row.signedIn", { plan: PLAN_NAMES[who] ?? name })
          : t("settings.welcome.row.linked")
      : found
        ? t("settings.welcome.row.needsSignIn")
        : t("settings.welcome.row.noCli");
    return (
      <>
        <div className="wel-step">
          <section key="welcome" className="wel-page" data-wel-page="welcome">
            <h1 id="wel-title" tabIndex={-1}>
              {t("settings.welcome.title")}
            </h1>
            <p className="wel-deck" data-wel-deck>
              {intro}
            </p>
            <div className="wel-stack wel-readout">
              {row(
                "cli",
                found && !waiting ? <ProviderRelief provider={found} size={43} /> : <img src={cliArt} alt="" draggable={false} />,
                found && !waiting ? (builtIn(version(found)) ? name : t("settings.welcome.row.cli", { name })) : t("settings.welcome.row.providers"),
                cliSub,
                found ? ok : <Locked label={t("settings.welcome.state.locked")} />,
              )}
              {row("voice", <img src={voiceArt} alt="" draggable={false} />, t("settings.welcome.row.voice"), voiceSub, audio.voice ? ok : <Locked label={t("settings.welcome.state.locked")} why={audio.voiceWhy} />)}
              {row(
                "transcription",
                <img src={transcriptionArt} alt="" draggable={false} />,
                t("settings.welcome.row.transcription"),
                dictationSub,
                audio.dictation ? ok : <Locked label={t("settings.welcome.state.locked")} why={audio.dictationWhy} />,
              )}
            </div>
          </section>
        </div>
        <footer className="wel-actions">
          {waiting ? (
            <button type="button" className="wel-button is-pearl" disabled data-wel-act="start">
              {t("settings.welcome.act.checking")}
            </button>
          ) : who ? (
            <>
              <button type="button" className="wel-button is-pearl" disabled={ending} data-wel-act="start" onClick={() => void end(false)}>
                {t("settings.welcome.act.start", { name: providerName(who) })}
                {forward}
              </button>
              <button type="button" className="wel-button is-smoked" data-wel-act="customize" onClick={() => go(PROVIDERS)}>
                {t("settings.welcome.act.customize")}
              </button>
            </>
          ) : (
            <button type="button" className="wel-button is-pearl" data-wel-act="choose" onClick={() => go(PROVIDERS)}>
              {t("settings.welcome.act.choose")}
              {forward}
            </button>
          )}
          {/* With nothing to start with, the way on is to leave it for later: said as that, never as the main action. */}
          {(waiting || !who) && (
            <button type="button" className="wel-quiet" disabled={ending} data-wel-act="skip" onClick={leave}>
              {manual ? t("common.close") : t("settings.welcome.act.skip")}
            </button>
          )}
        </footer>
      </>
    );
  };

  /* ── 2 · Scegli un provider ─────────────────────────────────────────────── */
  const providers = () => (
    <>
      <div className="wel-step">
        <section key="providers" className={`wel-page${others ? " is-expanded" : ""}`} data-wel-page="providers">
          <h1 id="wel-title" tabIndex={-1}>
            {t("settings.welcome.pick.title")}
          </h1>
          <p className="wel-deck" data-wel-deck>
            {who ? t("settings.welcome.pick.sayChosen", { name: providerName(who) }) : t("settings.welcome.pick.sayNone")}
          </p>
          <ProviderPick client={client} versions={all} catalog={catalog} chosen={who} named={named} expanded={others} waiting={waiting} onExpanded={setOthers} onPick={setPicked} onOpen={open} />
        </section>
      </div>
      {twin(who ? t("settings.welcome.act.continueWith", { name: providerName(who) }) : t("settings.welcome.act.next"), "next", () => go(AUDIO), waiting)}
    </>
  );

  /* ── 3 · Voce e trascrizione ────────────────────────────────────────────── */
  const audioStep = () => <AudioStep client={client} audio={audio} settings={settings} codexReady={ready.includes("codex")} onConnect={() => open("codex", AUDIO)} actions={twin(t("settings.welcome.act.continue"), "next", () => void adoptAudio(client, audio).finally(() => alive.current && go(PERMISSIONS)))} />;

  /* ── 4 · Permessi ───────────────────────────────────────────────────────── */
  const permissions = () => {
    const move = (event: ReactKeyboardEvent<HTMLButtonElement>, mode: DefaultPermissionLevel) => {
      const by = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 0;
      if (!by) return;
      event.preventDefault();
      const next = DEFAULT_PERMISSION_LEVELS[(DEFAULT_PERMISSION_LEVELS.indexOf(mode) + by + DEFAULT_PERMISSION_LEVELS.length) % DEFAULT_PERMISSION_LEVELS.length]!;
      saveDefaultPermissionLevel(next);
      event.currentTarget.parentElement?.querySelector<HTMLElement>(`[data-wel-perm="${next}"]`)?.focus();
    };
    // What the level becomes on the provider chosen when it has no mode of that name.
    const without = level === "ask" ? [] : ready.filter((id) => levelFor(id, level) !== level);
    return (
      <>
        <div className="wel-step">
          <section key="permissions" className="wel-page" data-wel-page="permissions">
            <h1 id="wel-title" tabIndex={-1}>
              {t("settings.welcome.perm.title")}
            </h1>
            <p className="wel-deck">{t("settings.welcome.perm.say")}</p>
            <div className="wel-stack wel-opt" role="radiogroup" aria-label={t("settings.welcome.perm.aria")}>
              {DEFAULT_PERMISSION_LEVELS.map((mode) => (
                <button key={mode} type="button" role="radio" className="wel-row" aria-checked={level === mode} tabIndex={level === mode ? 0 : -1} data-wel-perm={mode} onClick={() => saveDefaultPermissionLevel(mode)} onKeyDown={(event) => move(event, mode)}>
                  <PermissionIcon mode={mode} />
                  <span className="wel-info">
                    <b>{permissionWord(mode, "label", t)}</b>
                    <small>{permissionWord(mode, "say", t)}</small>
                  </span>
                  <span className="wel-radio" aria-hidden="true" />
                </button>
              ))}
            </div>
            {without.length > 0 && (
              <p className="wel-footnote" data-wel-perm-note>
                {t("settings.welcome.perm.fallback", { names: without.map(providerName).join(", ") })}
              </p>
            )}
          </section>
        </div>
        {twin(t("settings.welcome.act.finish"), "finish", () => void end(false))}
      </>
    );
  };

  const body = detail ? (
    <ProviderConnect key={detail} client={client} provider={detail} v={version(detail)} catalog={catalog} onBack={leaveDetail} />
  ) : step === WELCOME ? (
    overview()
  ) : step === PROVIDERS ? (
    providers()
  ) : step === AUDIO ? (
    audioStep()
  ) : (
    permissions()
  );

  const content = (
    <div className="runtime-catalog st wel-veil" data-onboarding={manual ? "manual" : "first-run"}>
      <div
        className="st-backdrop"
        onPointerDown={(event) => {
          if (manual && event.button === 0 && event.target === event.currentTarget) onClose();
        }}
      />
      <section ref={sheet} className="wel" role="dialog" aria-modal="true" aria-labelledby="wel-title" tabIndex={-1} data-wel-at={step + 1} data-wel-view={detail ? "connect" : "step"}>
        <div className="wel-panel">
          {head}
          {body}
        </div>
        <Planet step={step} label={t("settings.welcome.dawn")}>
          <span className="wel-wordmark">
            <BrandMark className="wel-brand" />
            Cadrega 3.5
          </span>
        </Planet>
        <button type="button" className="wel-close" aria-label={t("settings.welcome.close")} title={t("common.close")} data-wel-act="close" disabled={ending} onClick={leave}>
          <Icon name="close" />
        </button>
      </section>
    </div>
  );
  return typeof document === "undefined" ? content : createPortal(content, document.body);
}

/** The level's name and what it does, as the welcome says them. */
function permissionWord(mode: DefaultPermissionLevel, part: "label" | "say", t: typeof translate) {
  if (mode === "ask") return part === "label" ? t("settings.welcome.perm.ask.label") : t("settings.welcome.perm.ask.say");
  if (mode === "acceptEdits") return part === "label" ? t("settings.welcome.perm.acceptEdits.label") : t("settings.welcome.perm.acceptEdits.say");
  return part === "label" ? t("settings.welcome.perm.fullAccess.label") : t("settings.welcome.perm.fullAccess.say");
}

type Language = VoiceSettings["dictation"]["language"];
const LANGUAGES: readonly Language[] = ["auto", "it", "en", "es", "fr", "de", "pt"];
function languageName(language: Language, t: typeof translate) {
  switch (language) {
    case "it":
      return t("voice.language.it");
    case "en":
      return t("voice.language.en");
    case "es":
      return t("voice.language.es");
    case "fr":
      return t("voice.language.fr");
    case "de":
      return t("voice.language.de");
    case "pt":
      return t("voice.language.pt");
    default:
      return t("voice.language.auto");
  }
}

/**
 * «Voce e trascrizione»: who speaks in a voice chat and with which voice, who turns a dictation
 * into text and in which language. Only what works on this computer now can be chosen, and each
 * choice is saved as it is made (`voice.settings.save`); with nobody to choose from, the row says
 * what it needs, in the core's own words when it gives them.
 */
function AudioStep({ client, audio, settings, codexReady, onConnect, actions }: { client: Client; audio: AudioFacts; settings: VoiceSettings; codexReady: boolean; onConnect: () => void; actions: ReactNode }) {
  const t = useT();
  const needs = t("settings.welcome.row.needsProvider");
  const say =
    audio.voice && audio.dictation
      ? t("settings.welcome.audio.say.ready")
      : audio.voice
        ? t("settings.welcome.audio.say.voiceOnly")
        : audio.dictation
          ? t("settings.welcome.audio.say.dictationOnly")
          : t("settings.welcome.audio.say.none");
  const select = (label: string, value: string, options: ReadonlyArray<readonly [string, string]>, onChange: (value: string) => void, name: string) =>
    options.length > 1 ? (
      <label className="wel-select">
        <select aria-label={label} value={value} data-wel-select={name} onChange={(event) => onChange(event.target.value)}>
          {options.map(([id, text]) => (
            <option key={id} value={id}>
              {text}
            </option>
          ))}
        </select>
        <Icon name="down" />
      </label>
    ) : (
      <small data-wel-select={name}>{options[0]?.[1]}</small>
    );
  const voices = audio.voices.flatMap(({ engine, voices }) => voices.map((v) => [`${engine}:${v.id}`, `${VOICE_ENGINE_NAMES[engine]} · ${v.name}`] as const));
  const writers = audio.dictations.map((engine) => [engine, ENGINE_SHORT[engine]] as const);
  const languages = LANGUAGES.map((language) => [language, language === "auto" ? t("settings.welcome.row.languageAuto") : languageName(language, t)] as const);
  return (
    <>
      <div className="wel-step">
        <section key="audio" className="wel-page" data-wel-page="audio">
          <h1 id="wel-title" tabIndex={-1}>
            {t("settings.welcome.audio.title")}
          </h1>
          <p className="wel-deck" data-wel-deck>
            {say}
          </p>
          <div className="wel-stack wel-audio">
            <div className="wel-row" data-wel-row="voice" data-state={audio.voice ? "ready" : "locked"}>
              <span className="wel-art" aria-hidden="true">
                <img src={voiceArt} alt="" draggable={false} />
              </span>
              <div className="wel-info">
                <b>{t("settings.welcome.row.voice")}</b>
                {audio.voice ? (
                  select(t("settings.welcome.audio.voiceAria"), `${audio.voice.engine}:${audio.voice.id}`, voices, (value) => void saveVoice(client, value.slice(0, value.indexOf(":")) as RealtimeEngine, value.slice(value.indexOf(":") + 1)), "voice")
                ) : (
                  <small>{audio.voiceWhy || needs}</small>
                )}
              </div>
              {!audio.voice && <Locked label={t("settings.welcome.state.locked")} />}
            </div>
            <div className="wel-row" data-wel-row="transcription" data-state={audio.dictation ? "ready" : "locked"}>
              <span className="wel-art" aria-hidden="true">
                <img src={transcriptionArt} alt="" draggable={false} />
              </span>
              <div className="wel-info">
                <b>{t("settings.welcome.row.transcription")}</b>
                {audio.dictation ? (
                  <span className="wel-selects">
                    {select(t("settings.welcome.audio.engineAria"), audio.dictation, writers, (engine) => void saveDictation(client, { engine: engine as DictationEngine }), "engine")}
                    <span className="wel-sep" aria-hidden="true">
                      ·
                    </span>
                    {select(t("voice.dictation.languageAria"), settings.dictation.language, languages, (language) => void saveDictation(client, { language: language as Language }), "language")}
                  </span>
                ) : (
                  <small>{audio.dictationWhy || needs}</small>
                )}
              </div>
              {!audio.dictation && <Locked label={t("settings.welcome.state.locked")} />}
            </div>
          </div>
          {audio.voice || audio.dictation || codexReady ? (
            <p className="wel-footnote">{t("settings.welcome.audio.footnote")}</p>
          ) : (
            <div className="wel-jump">
              <button type="button" className="wel-plain" data-wel-act="connect-codex" onClick={onConnect}>
                <ProviderRelief provider="codex" size={21} />
                {t("settings.welcome.audio.connect", { name: providerName("codex") })}
                <Icon name="right" />
              </button>
            </div>
          )}
        </section>
      </div>
      {actions}
    </>
  );
}

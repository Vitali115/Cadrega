import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { Client } from "@cadrega/client";
import {
  BOT_PROVIDERS,
  defaultBotLook,
  instanceId,
  modelMatches,
  sameInstance,
  type BotColor,
  type BotCreateDraft,
  type BotHomeChoice,
  type BotHomesContext,
  type BotShape,
  type Conversation,
  type ModelDescriptor,
  type ModelSelection,
} from "@cadrega/contracts";
import { catalogModelLabel, modelStore, selectionFor, thinkingLabel } from "../models";
import { ProviderMark } from "../ModelPicker";
import { providerEntries, type ProviderEntry } from "../providers";
import { armAnchor, armControl, armingGate, onArmRefused } from "../surfaces/arming";
import { providerLabel, useCell } from "../ui";
import { botVoiceValue } from "../voice/BotVoiceSection";
import { ENGINE_NAMES, cap } from "../voice/callFormat";
import { useMixerEngines, voiceName } from "../voice/callParts";
import { voiceSettings } from "../voice/settings";
import { BotMark } from "./BotMark";
import { colorChoices, faceChoices } from "./CharacterPicker";
import { BOT_INK, COLOR_NAMES, isLight, originalSwatch } from "./palette";
import {
  INITIAL_BOT_CREATE_ATTEMPT,
  botCreateNotReachableWords,
  buildBotCreatePayload,
  carryOverDraft,
  clearVisitAttempt,
  defaultRemoteBotSelection,
  loadVisitAttempt,
  runBotCreateAttempt,
  type BotCreateAttempt,
  type BotCreateVoice,
} from "./botCreateAttempt";
import { useT } from "../i18n";

const OUT_MS = 200;
const BOT_PROVIDER_SET = new Set<string>(BOT_PROVIDERS);
const NO_PREFS = { order: [], colors: {}, hidden: [], subagentTint: false };

/** «Nuovo Bot · Compatta»'s line glyphs (24-unit box, the reference's strokes). */
const GLYPHS = {
  laptop: "M4 16.5V6.8Q4 5 5.8 5h12.4Q20 5 20 6.8v9.7M1.5 17h21l-1.6 2H3.2z",
  mini: "M5 4h14q2 0 2.4 2l1.1 8.4v2.9q0 2.7-2.7 2.7H4.2q-2.7 0-2.7-2.7v-2.9L2.6 6Q3 4 5 4ZM1.6 14h20.8m-4.1 3h.25",
  pencil: "m4 15 11.7-11.7a2.1 2.1 0 0 1 3 0l2 2a2.1 2.1 0 0 1 0 3L9 20l-6 1zm10-10 5 5",
  down: "M6 9l6 6 6-6",
  check: "M4.5 12l5 5L20 6.5",
  cross: "M5 5l14 14M19 5L5 19",
} as const;
function Glyph({ name, className, size = 16 }: { name: keyof typeof GLYPHS; className?: string; size?: number }) {
  return (
    <svg
      className={className}
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={GLYPHS[name]} />
    </svg>
  );
}

/** The three faces' expressions as compact glyphs: pills, rectangles, a prompt. */
function FaceGlyph({ volto }: { volto: string }) {
  return (
    <svg aria-hidden="true" width="22" height="20" viewBox="0 0 22 20" fill="currentColor">
      {volto === "pillole" ? (
        <>
          <rect x="4" y="4" width="4.3" height="12" rx="2.15" />
          <rect x="13.7" y="4" width="4.3" height="12" rx="2.15" />
        </>
      ) : volto === "rettangoli" ? (
        <>
          <rect x="3" y="5" width="5.6" height="10" rx="1" />
          <rect x="13.4" y="5" width="5.6" height="10" rx="1" />
        </>
      ) : (
        <path
          d="m3.3 5.3 5 4.7-5 4.7M12.4 14.8h6.2"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

/** Reasoning as four rising bars: `level` 1–4 lit, 0 (automatic) all lit. */
function EffortBars({ level }: { level: number }) {
  return (
    <svg className="cb-bars" aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
      {[1, 2, 3, 4].map((v) => (
        <rect key={v} x={v * 3.7 - 3.1} width="2.35" rx="1" height={v * 3.1} y={14.2 - v * 3.1} opacity={level === 0 || v <= level ? 1 : 0.3} />
      ))}
    </svg>
  );
}

/** Arrow keys, Home and End move between a group's buttons (faces, colours, Computers). */
function roveGroup(e: ReactKeyboardEvent<HTMLElement>) {
  const step = ({ ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as Record<string, number>)[e.key];
  if (!step && e.key !== "Home" && e.key !== "End") return;
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
  const at = items.indexOf(document.activeElement as HTMLButtonElement);
  if (at < 0 || !items.length) return;
  e.preventDefault();
  const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : (at + step! + items.length) % items.length;
  items[next]?.focus();
}

/** One row of «Provider e modello»: a model of a provider's account, or that account's own default. */
interface ModelOption {
  value: string;
  entry: ProviderEntry;
  model: ModelDescriptor | null;
}

/**
 * «Nuovo Bot» (the approved «Compatta»): what every "+" opens, one dialog for this Mac and for
 * each paired Computer, the same in form. Nothing exists until Crea; every opening starts from a
 * random character, never black. Escape and a click outside cancel.
 *
 * - Header: the title, «Vive su» as a row of Computers (`botHomes.choices`; unreachable ones
 *   disabled with their reason; a single «Questo Mac» as a plain badge) and a round close.
 * - Profile: the live 3D Bot, its name inline with the colours under it, the three faces' glyphs.
 * - Composer: the instructions, then provider + model and reasoning inline, read from the Computer
 *   the Bot will live on (this Mac's store here; that Computer's own catalog and default afar).
 * - Footer: the voice (this Mac: chosen from the voices its engine lists and saved in the Bot's
 *   profile at creation; afar it stays that Computer's to set, `BOT_HOME_ONLY.voice`), Annulla, Crea.
 *
 * Delivery 4 («Vive su», t4-incarico-pagine-bot.md §1–§2):
 * - Switching «Vive su» carries ONLY name, instructions and appearance (`shape`, `color`) in
 *   memory through the shell; provider, model and effort are read afresh on the destination.
 * - On a paired Computer (`remote`), «Crea» is an idempotent named attempt (`createId`) going
 *   `editing → submitting → created | refused | unknown`, armed by delivery 1's arming rule; a lost
 *   answer enters `unknown` («Creazione da verificare su …») with an explicit retry of the same
 *   `createId` (also recovered across document reload of the same visit), and never auto-sends.
 */
export function CreateBotDialog({
  client,
  onClose,
  onCreated,
  botHomes,
  currentHome: currentHomeProp,
  computerName: computerNameProp,
  remote = false,
  shown = true,
  onSelectHome,
  onCreatedVisit,
}: {
  client: Client;
  onClose(): void;
  onCreated(id: string): void;
  botHomes?: BotHomesContext | null;
  currentHome?: string | null;
  computerName?: string;
  remote?: boolean;
  shown?: boolean;
  onSelectHome?: (computer: string | null, draft: BotCreateDraft) => void;
  onCreatedVisit?: (info: { visit: number; createId: string; chatId: string }) => void;
}) {
  const t = useT();
  const computerName = computerNameProp ?? t("bots.thisMac");
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const visit = botHomes?.visit ?? null;
  const currentHome = currentHomeProp !== undefined ? currentHomeProp : (botHomes?.on ?? null);
  const restored = useMemo(
    () => (remote ? loadVisitAttempt(visit, currentHome, computerName) : null),
    [remote, visit, currentHome, computerName],
  );
  const initialDraft = restored?.pending?.profile ?? botHomes?.draft ?? null;

  const [look, setLook] = useState<{ shape: BotShape; color: BotColor }>(() =>
    initialDraft ? { shape: initialDraft.shape, color: initialDraft.color } : defaultBotLook(crypto.randomUUID()),
  );
  const [name, setName] = useState(() => initialDraft?.name ?? "");
  const [description, setDescription] = useState(() => initialDraft?.description ?? "");
  const [attempt, setAttempt] = useState<BotCreateAttempt>(() => restored ?? INITIAL_BOT_CREATE_ATTEMPT);
  const attemptRef = useRef<BotCreateAttempt>(attempt);
  const setAttemptSync = (next: BotCreateAttempt) => {
    attemptRef.current = next;
    setAttempt(next);
  };
  const [leaving, setLeaving] = useState(false);
  const [armMoved, setArmMoved] = useState(0);
  const [armHint, setArmHint] = useState(false);
  /** This Mac's Bot only: the voice picked here, saved in its profile at creation. */
  const [voice, setVoice] = useState<BotCreateVoice | null>(null);
  const [voicesOpen, setVoicesOpen] = useState(false);
  const voiceButton = useRef<HTMLButtonElement>(null);
  const appliedDraftKey = useRef<string | null>(
    botHomes?.draft ? `${botHomes.visit}:${currentHome ?? "here"}` : null,
  );

  // If `botHomes.draft` arrives after initial mount (first surface.context push), apply it once for this visit+home.
  useEffect(() => {
    if (!botHomes?.draft || restored) return;
    const key = `${botHomes.visit}:${currentHome ?? "here"}`;
    if (appliedDraftKey.current === key) return;
    appliedDraftKey.current = key;
    setName(botHomes.draft.name);
    setDescription(botHomes.draft.description ?? "");
    setLook({ shape: botHomes.draft.shape, color: botHomes.draft.color });
  }, [botHomes?.visit, botHomes?.draft, currentHome, restored]);

  const store = modelStore(client);
  const catalog = useCell(store.catalog);
  const loadout = useCell(store.loadout);
  const modelsRead = useCell(store.readState);
  const connected = useCell(client.connected);
  useEffect(() => void store.load(), [store]);

  /**
   * This Mac's saved default, as Crea always took it (the diagnostic provider makes no Bot); a
   * default without a model shows, and sends, that same account's default model of the catalog.
   */
  const localDefault = (): ModelSelection => {
    const saved = store.defaultSelection();
    const choice: ModelSelection = saved.provider === "demo" ? { provider: "codex", model: "", effort: "", fast: false } : saved;
    if (choice.model) return choice;
    const own = store.catalog.get().models.filter((m) => sameInstance(m, choice));
    const model = own.find((m) => m.isDefault) ?? own[0];
    return model ? selectionFor(model) : choice;
  };
  // A remote Computer's selection is read from THAT Computer's own catalog and saved default
  // (never carried from another Computer); this Mac's starts from its own saved default.
  const [selection, setSelection] = useState<ModelSelection>(() =>
    restored?.pending?.selection
      ? { ...restored.pending.selection, fast: restored.pending.selection.fast ?? false }
      : remote
        ? defaultRemoteBotSelection(store.catalog.get(), store.defaultSelection())
        : localDefault(),
  );
  const selectionTouched = useRef(!!restored?.pending?.selection);
  useEffect(() => {
    if (selectionTouched.current) return;
    setSelection(remote ? defaultRemoteBotSelection(catalog, store.defaultSelection()) : localDefault());
  }, [remote, catalog, loadout, modelsRead, store]);

  const input = useRef<HTMLInputElement>(null);
  const previousFocus = useRef(typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null);
  useEffect(() => {
    input.current?.focus();
    const shellEl = document.getElementById("shell");
    if (shellEl) shellEl.inert = true;
    return () => {
      if (shellEl) shellEl.inert = false;
      previousFocus.current?.focus?.();
    };
  }, []);

  // Track arming refusals on the remote form for feedback and check readers.
  const submitAnchorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!remote) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onArmRefused(submitAnchorRef.current, () => {
      setArmMoved((n) => n + 1);
      setArmHint(true);
      clearTimeout(timer);
      timer = setTimeout(() => setArmHint(false), 2600);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [remote]);

  const choices: readonly BotHomeChoice[] = botHomes?.choices?.length
    ? botHomes.choices
    : [{ computer: null, name: t("bots.thisMac"), available: true }];
  const activeChoice = choices.find((c) => c.computer === currentHome) ?? choices[0]!;
  const activeComputerName = activeChoice?.name || computerName;
  const remoteAway = remote && (!connected || activeChoice?.available === false);
  const busy = attempt.state === "submitting";
  const locked = busy || attempt.state === "created";
  const fieldsLocked = locked || attempt.state === "unknown";
  const homeLocked = locked || attempt.state === "unknown";

  const close = () => {
    if (attemptRef.current.state === "submitting" || leaving) return;
    clearVisitAttempt(visit);
    if (remote) {
      onClose();
      return;
    }
    setLeaving(true);
    setTimeout(onClose, OUT_MS);
  };

  const abandonAttempt = () => {
    if (attemptRef.current.state !== "unknown") return;
    clearVisitAttempt(visit);
    setAttemptSync(INITIAL_BOT_CREATE_ATTEMPT);
  };

  const switchHome = (choice: BotHomeChoice) => {
    const state = attemptRef.current.state;
    if (state === "submitting" || state === "unknown" || state === "created") return;
    if (!choice.available || choice.computer === currentHome || !onSelectHome) return;
    onSelectHome(choice.computer, carryOverDraft({ name, description, shape: look.shape, color: look.color }));
  };

  /** A change after a refusal starts a fresh attempt. */
  const edited = () => {
    if (attemptRef.current.state === "refused") setAttemptSync(INITIAL_BOT_CREATE_ATTEMPT);
  };

  /** The voice saved with the Bot: this Mac only, and only while its engine still speaks for the chosen provider. */
  const voiceToSave = (): BotCreateVoice | null =>
    remote || !voice || (voice.engine === "codex" && selection.provider !== "codex") ? null : voice;

  const submitAttempt = async (retryPending = false) => {
    const current = attemptRef.current;
    if (current.state === "submitting" || current.state === "created") return;
    if (retryPending ? !current.pending : current.state === "unknown") return;
    if (remote && !shownRef.current) return;
    if (remoteAway) return;
    if (remote && !retryPending && store.readState.get() !== "read") {
      if (store.readState.get() === "failed") void store.retry();
      return;
    }
    if (remote) {
      const gate = armingGate();
      if (gate && (!submitAnchorRef.current || !gate.armed(submitAnchorRef.current))) {
        setArmMoved((n) => n + 1);
        setArmHint(true);
        return;
      }
    }
    const trimmed = name.trim();
    if (!retryPending && !trimmed) return;

    const payload =
      retryPending && current.pending
        ? current.pending
        : buildBotCreatePayload({
            createId: crypto.randomUUID(),
            name: trimmed,
            description,
            shape: look.shape,
            color: look.color,
            selection: remote || selectionTouched.current ? selection : localDefault(),
            voice: voiceToSave(),
          });

    setVoicesOpen(false);
    setAttemptSync({
      state: "submitting",
      createId: payload.createId,
      chatId: null,
      refusalCode: null,
      message: "",
      pending: payload,
      offeredModels: undefined,
    });

    const outcome = await runBotCreateAttempt({
      request: (cmd) => client.request<Conversation>(cmd as never),
      payload,
      computer: currentHome,
      computerName: activeComputerName,
      remote,
      visit,
      retryingUnknown: retryPending,
    });

    setAttemptSync(outcome);
    if (outcome.state === "created" && outcome.chatId) {
      if (!remote) await client.refresh().catch(() => {});
      if (visit !== null && onCreatedVisit && outcome.createId) {
        onCreatedVisit({ visit, createId: outcome.createId, chatId: outcome.chatId });
      } else {
        onCreated(outcome.chatId);
        onClose();
      }
    } else if (outcome.state === "refused" && outcome.refusalCode === "model") {
      // Reread catalog options offered by that Computer even when the first catalog already loaded.
      void store.reread();
    }
  };

  // Provider + model, as the Computer the Bot will live on offers them (one list, a group per account).
  const providerChoices = useMemo(
    () =>
      providerEntries(catalog, NO_PREFS).filter(
        (e) =>
          BOT_PROVIDER_SET.has(e.provider) &&
          (e.id === instanceId(selection) || (e.ready && !e.hidden && !e.disabled)),
      ),
    [catalog, selection],
  );
  const modelGroups = useMemo(
    () =>
      providerChoices.map((entry, g) => {
        const own = catalog.models.filter((m) => instanceId(m) === entry.id);
        const options: ModelOption[] = own.length
          ? own.map((model, i) => ({ value: `${g}:${i}`, entry, model }))
          : [{ value: `${g}:default`, entry, model: null }];
        return { entry, options };
      }),
    [providerChoices, catalog],
  );
  const models = useMemo(
    () => catalog.models.filter((m) => BOT_PROVIDER_SET.has(m.provider) && sameInstance(m, selection)),
    [catalog, selection],
  );
  const currentModel = models.find((m) => modelMatches(m, selection));
  const currentEntry = providerChoices.find((e) => e.id === instanceId(selection));
  const selectedOption = modelGroups
    .flatMap((g) => g.options)
    .find((o) => o.entry.id === instanceId(selection) && (o.model ? !!currentModel && o.model === currentModel : !selection.model));
  const providerName = currentEntry?.name || providerLabel(selection.provider);
  const modelText = currentModel ? catalogModelLabel(currentModel) : selection.model || providerName;
  const efforts = currentModel?.efforts.filter(Boolean) ?? [];
  const effortAt = selection.effort ? efforts.indexOf(selection.effort) : -1;
  const effortLevel = effortAt < 0 ? 0 : Math.max(1, Math.ceil(((effortAt + 1) / efforts.length) * 4));
  const catalogReady = !remote || modelsRead === "read";
  const modelLocked = fieldsLocked || remoteAway || (remote ? !catalogReady : modelsRead !== "read");
  const submitDisabled =
    locked ||
    (remote && !shown) ||
    remoteAway ||
    (attempt.state === "unknown" ? !attempt.pending : !name.trim() || !catalogReady);

  const choose = (value: string) => {
    const option = modelGroups.flatMap((g) => g.options).find((o) => o.value === value);
    if (!option) return;
    selectionTouched.current = true;
    const { entry, model } = option;
    setSelection(
      model
        ? selectionFor(model, sameInstance(model, selection) ? selection : undefined)
        : {
            provider: entry.provider,
            ...(entry.id === `${entry.provider}:default` ? {} : { providerInstanceId: entry.id }),
            model: "",
            effort: "",
            fast: false,
          },
    );
    edited();
  };

  const armProps = remote && shown ? armAnchor(`bot-create:${visit ?? 0}:${currentHome ?? "here"}:${attempt.state}`) : {};
  const controlProps = remote ? armControl : {};

  const theme = isLight() ? "light" : "dark";
  const ink = BOT_INK[theme];
  const faces = faceChoices(look.shape, look.color);
  const colors = colorChoices(look.shape);
  const namePlaceholder = t("bots.create.namePlaceholder");

  const dialog = (
    <div
      className={`cb-backdrop ${leaving ? "is-leaving" : ""}`}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <form
        className="cb-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cb-title"
        data-bot-create=""
        data-bot-create-visit={visit !== null ? String(visit) : ""}
        data-bot-create-computer={currentHome ?? "here"}
        data-bot-create-state={attempt.state}
        data-bot-create-attempt-id={attempt.createId ?? ""}
        data-bot-create-refusal={attempt.refusalCode ?? ""}
        data-bot-create-models={modelsRead}
        data-bot-create-away={remoteAway ? "1" : "0"}
        data-arm-moved={String(armMoved)}
        onSubmit={(e) => {
          e.preventDefault();
          void submitAttempt(attempt.state === "unknown");
        }}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          e.stopPropagation();
          // The voices' list goes first, back to its button; then the dialog.
          if (voicesOpen) {
            setVoicesOpen(false);
            voiceButton.current?.focus();
            return;
          }
          close();
        }}
      >
        <header className="cb-head">
          <h2 id="cb-title">{t("bots.create.title")}</h2>
          <div
            className={`cb-devices${choices.length === 1 ? " is-single" : ""}`}
            role="group"
            aria-label={t("bots.livesOn")}
            data-bot-homes=""
            onKeyDown={roveGroup}
          >
            {choices.length === 1 ? (
              <span
                className={`cb-device is-static${activeChoice.available ? "" : " is-unavailable"}`}
                title={!activeChoice.available && activeChoice.reason ? activeChoice.reason : undefined}
                data-bot-home={activeChoice.computer ?? "here"}
                data-bot-home-available={activeChoice.available ? "1" : "0"}
                data-bot-home-selected="1"
                data-bot-home-reason={activeChoice.reason ? "1" : "0"}
              >
                <Glyph name={activeChoice.computer === null ? "laptop" : "mini"} size={17} />
                {activeChoice.name}
              </span>
            ) : (
              choices.map((choice) => {
                const selected = choice.computer === currentHome;
                const disabled = homeLocked || !choice.available || !onSelectHome;
                const lockedTitle =
                  attempt.state === "unknown" && !selected
                    ? t("bots.create.attemptOpenLock", { computer: activeComputerName })
                    : !choice.available && choice.reason
                      ? choice.reason
                      : undefined;
                return (
                  <button
                    key={choice.computer ?? "here"}
                    type="button"
                    className={`cb-device${!choice.available ? " is-unavailable" : ""}`}
                    aria-pressed={selected}
                    disabled={disabled && !selected}
                    aria-disabled={!choice.available || (homeLocked && !selected) ? "true" : undefined}
                    title={lockedTitle}
                    data-bot-home={choice.computer ?? "here"}
                    data-bot-home-available={choice.available ? "1" : "0"}
                    data-bot-home-selected={selected ? "1" : "0"}
                    data-bot-home-reason={choice.reason ? "1" : "0"}
                    onClick={() => switchHome(choice)}
                  >
                    <Glyph name={choice.computer === null ? "laptop" : "mini"} size={17} />
                    <span className="cb-device-name">{choice.name}</span>
                    {!choice.available && choice.reason && <span className="cb-sr">{` · ${choice.reason}`}</span>}
                  </button>
                );
              })
            )}
          </div>
          <button
            type="button"
            className="cb-close"
            aria-label={t("bots.create.closeDialogAria")}
            title={t("bots.create.closeDialogAria")}
            data-bot-create-close=""
            disabled={busy}
            onClick={close}
          >
            <Glyph name="cross" size={18} />
          </button>
        </header>
        <div className="cb-body">
          <div className="cb-profile">
            <span className="cb-art" aria-hidden="true">
              <BotMark look={look} size={81} live />
            </span>
            <label className="cb-identity">
              <span className="cb-measure" aria-hidden="true">
                {name || namePlaceholder}
              </span>
              <input
                ref={input}
                className="cb-identity-input"
                type="text"
                size={1}
                aria-label={t("bots.nameLabel")}
                placeholder={namePlaceholder}
                maxLength={160}
                autoComplete="off"
                value={name}
                disabled={fieldsLocked}
                data-bot-field="name"
                onChange={(e) => {
                  setName(e.target.value);
                  edited();
                }}
              />
              <Glyph name="pencil" className="cb-pencil" size={13} />
            </label>
            {colors.length > 0 && (
              <div className="cb-colors" role="group" aria-label={t("bots.character.colorGroupAria")} onKeyDown={roveGroup}>
                {colors.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className="cb-color"
                    aria-label={t("bots.character.colorItemAria", { name: COLOR_NAMES[c].toLocaleLowerCase() })}
                    aria-pressed={c === look.color}
                    title={COLOR_NAMES[c]}
                    disabled={fieldsLocked}
                    onClick={() => {
                      setLook((l) => ({ ...l, color: c }));
                      edited();
                    }}
                  >
                    <span style={{ background: c === "original" ? originalSwatch(look.shape, theme) : ink[c] }} />
                  </button>
                ))}
              </div>
            )}
            <div className="cb-express" role="group" aria-label={t("bots.character.faceGroupAria")} onKeyDown={roveGroup}>
              {faces.map((face) => (
                <button
                  key={face.volto}
                  type="button"
                  className="cb-expression"
                  aria-label={t("bots.character.faceItemAria", { name: face.name.toLocaleLowerCase() })}
                  aria-pressed={face.own}
                  title={face.name}
                  disabled={fieldsLocked}
                  onClick={() => {
                    const { pick } = face;
                    setLook((l) => ({ shape: pick.shape, color: ("color" in pick && pick.color) || l.color }));
                    edited();
                  }}
                >
                  <FaceGlyph volto={face.volto} />
                </button>
              ))}
            </div>
          </div>
          <div className="cb-composer">
            <textarea
              className="cb-composer-text"
              rows={3}
              aria-label={t("bots.create.instructionsAria")}
              placeholder={t("bots.create.instructionsPlaceholder")}
              maxLength={12_000}
              value={description}
              disabled={fieldsLocked}
              data-bot-field="description"
              onChange={(e) => {
                setDescription(e.target.value);
                edited();
              }}
            />
            <div className="cb-toolbar" data-bot-model-fields="">
              <label
                className={`cb-inline cb-model${modelLocked ? " is-disabled" : ""}`}
                title={t("bots.create.modelTitle", { provider: providerName })}
                data-bot-provider={instanceId(selection)}
              >
                <ProviderMark provider={selection.provider} />
                <span className="cb-inline-text">{modelText}</span>
                <Glyph name="down" className="cb-chev" size={13} />
                <select
                  aria-label={t("bots.create.modelAria")}
                  value={selectedOption?.value ?? "current"}
                  disabled={modelLocked}
                  data-bot-field="model"
                  onChange={(e) => choose(e.target.value)}
                >
                  {!selectedOption && (
                    <option value="current">
                      {selection.model ? modelText : `${providerName} · ${t("bots.details.providerDefault")}`}
                    </option>
                  )}
                  {modelGroups.map(({ entry, options }) => (
                    <optgroup key={entry.id} label={entry.name}>
                      {options.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.model ? o.model.label : t("bots.details.providerDefault")}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
              {efforts.length > 0 && (
                <label className={`cb-inline cb-effort${modelLocked ? " is-disabled" : ""}`} title={t("bots.details.reasoning")}>
                  <EffortBars level={effortLevel} />
                  <span className="cb-inline-text">{selection.effort ? thinkingLabel(selection.effort) : t("bots.details.automatic")}</span>
                  <Glyph name="down" className="cb-chev" size={13} />
                  <select
                    aria-label={t("bots.details.reasoning")}
                    value={selection.effort}
                    disabled={modelLocked}
                    data-bot-field="effort"
                    onChange={(e) => {
                      selectionTouched.current = true;
                      const effort = e.target.value;
                      setSelection((s) => ({ ...s, effort }));
                      edited();
                    }}
                  >
                    <option value="">{t("bots.details.automatic")}</option>
                    {efforts.map((eff) => (
                      <option key={eff} value={eff}>
                        {thinkingLabel(eff)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          </div>
          <div className="cb-notices">
            {remote && !remoteAway && !catalogReady && attempt.state !== "unknown" && (
              <div className="cb-notice" role="status" data-bot-create-catalog-notice="">
                {modelsRead === "failed" ? (
                  <p>
                    {t("bots.create.modelsFailed", { computer: activeComputerName })}{" "}
                    <button type="button" className="cb-link-button" onClick={() => void store.retry()}>
                      {t("bots.create.retryModels")}
                    </button>
                  </p>
                ) : (
                  <p>{t("bots.create.readingModels", { computer: activeComputerName })}</p>
                )}
              </div>
            )}
            {remoteAway && (
              <p className="cb-notice" role="status" data-bot-create-away-notice="">
                {!connected || !activeChoice?.reason || /raggiungibile/i.test(activeChoice.reason)
                  ? botCreateNotReachableWords(activeComputerName)
                  : activeChoice.reason}
              </p>
            )}
            {attempt.state === "unknown" && (
              <div className="cb-notice is-unknown" role="status" data-bot-create-unknown="">
                <p>{attempt.message}</p>
                <p className="cb-abandon-row">
                  <span>{t("bots.create.abandonHint", { computer: activeComputerName })}</span>{" "}
                  <button type="button" className="cb-link-button" data-bot-create-abandon="" onClick={abandonAttempt}>
                    {t("bots.create.abandon")}
                  </button>
                </p>
              </div>
            )}
            {attempt.state === "refused" && attempt.message && (
              <p className="cb-error" role="alert" data-bot-create-error="">
                {attempt.message}
              </p>
            )}
            {armHint && (
              <p className="cb-notice" role="status">
                {t("bots.armHint.confirm")}
              </p>
            )}
          </div>
        </div>
        <footer className="cb-foot">
          <div className="cb-speech">
            {remote ? (
              <span
                className="cb-voice is-static"
                title={t("voice.bot.remoteTitle", { engine: ENGINE_NAMES.grok, computer: activeComputerName })}
                data-bot-create-voice="remote"
              >
                <span>{t("voice.label")}</span>
                <b>{t("voice.bot.remoteValue", { engine: ENGINE_NAMES.grok })}</b>
              </span>
            ) : (
              <LocalVoice
                client={client}
                provider={selection.provider}
                chosen={voice}
                open={voicesOpen}
                disabled={fieldsLocked}
                buttonRef={voiceButton}
                onOpen={setVoicesOpen}
                onChoose={(next) => {
                  setVoice(next);
                  setVoicesOpen(false);
                  voiceButton.current?.focus();
                }}
              />
            )}
          </div>
          <button type="button" className="cb-pill" data-bot-create-cancel="" disabled={busy} onClick={close}>
            {t("common.cancel")}
          </button>
          <div ref={submitAnchorRef} className="cb-submit-anchor" {...armProps}>
            {attempt.state === "unknown" ? (
              <button type="submit" className="cb-pill is-primary" data-bot-create-retry="" disabled={submitDisabled} {...controlProps}>
                {t("common.retry")}
              </button>
            ) : (
              <button type="submit" className="cb-pill is-primary" data-bot-create-submit="" disabled={submitDisabled} {...controlProps}>
                {busy ? t("bots.create.creating") : attempt.state === "created" ? t("bots.create.created") : t("bots.create.submit")}
              </button>
            )}
          </div>
        </footer>
      </form>
    </div>
  );

  return typeof document !== "undefined" && document.body ? createPortal(dialog, document.body) : dialog;
}

/**
 * This Mac's Bot voice («Voce · Cove ⌄»): the voices the engine that will speak for it lists
 * (Settings › Voce's engine; Codex's own only for a Codex Bot), the one in use marked. Nothing
 * plays here: the engines give no preview, a voice is heard on the first call. Unpicked, the Bot
 * follows Settings › Voce, as `BotVoiceSection` says.
 */
function LocalVoice({
  client,
  provider,
  chosen,
  open,
  disabled,
  buttonRef,
  onOpen,
  onChoose,
}: {
  client: Client;
  provider: ModelSelection["provider"];
  chosen: BotCreateVoice | null;
  open: boolean;
  disabled: boolean;
  buttonRef: RefObject<HTMLButtonElement | null>;
  onOpen(open: boolean): void;
  onChoose(voice: BotCreateVoice): void;
}) {
  const t = useT();
  const settingsStore = voiceSettings(client);
  const settings = useCell(settingsStore.state);
  useEffect(() => void settingsStore.load(), [settingsStore]);
  const catalog = useCell(modelStore(client).catalog);
  const engines = useMixerEngines(client, { provider } as Conversation, !!catalog?.voice);
  const value = botVoiceValue(chosen ?? undefined, settings, provider);
  const engine = engines.find((e) => e.engine === value.engine);
  const voices = engine?.voices ?? [];
  const active = value.voice.toLowerCase();
  const shown = voices.find((v) => v.id.toLowerCase() === active);
  const label = (shown ? voiceName(shown) : cap(value.voice)) || t("voice.defaultVoice");
  const engineName = ENGINE_NAMES[value.engine] ?? cap(value.engine);

  const list = useRef<HTMLDivElement>(null);
  // Open: the voice in use has the focus; a press outside the list and its button closes it.
  useLayoutEffect(() => {
    if (!open) return;
    const box = list.current;
    const on = box?.querySelector<HTMLElement>('[aria-selected="true"]') ?? box?.querySelector<HTMLElement>("[role=option]");
    on?.focus();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!buttonRef.current?.contains(target) && !list.current?.parentElement?.contains(target)) onOpen(false);
    };
    window.addEventListener("pointerdown", down, true);
    return () => window.removeEventListener("pointerdown", down, true);
  }, [open]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="cb-voice"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t("bots.create.voiceChoose", { voice: label })}
        title={`${label} · ${engineName}`}
        disabled={disabled}
        data-bot-create-voice={chosen ? "chosen" : "settings"}
        onClick={() => onOpen(!open)}
      >
        <span>{t("voice.label")}</span>
        <b>{label}</b>
        <Glyph name="down" className="cb-chev" size={13} />
      </button>
      {open && (
        <section className="cb-voices" aria-label={t("bots.create.voicesOf", { engine: engineName })}>
          <div className="cb-voices-top">
            <span>{t("bots.create.voicesOf", { engine: engineName })}</span>
            <button
              type="button"
              className="cb-voices-close"
              aria-label={t("bots.create.voicesClose")}
              title={t("bots.create.voicesClose")}
              onClick={() => {
                onOpen(false);
                buttonRef.current?.focus();
              }}
            >
              <Glyph name="cross" size={14} />
            </button>
          </div>
          {engine && !engine.ready && !engine.pending && engine.reason && <p className="cb-voices-note">{engine.reason}</p>}
          <div
            ref={list}
            className="cb-voices-list"
            role="listbox"
            aria-label={t("voice.label")}
            onKeyDown={(e) => {
              const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("[role=option]"));
              const at = items.indexOf(document.activeElement as HTMLElement);
              const next =
                e.key === "ArrowDown" ? at + 1 : e.key === "ArrowUp" ? at - 1 : e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : null;
              if (next === null || !items.length) return;
              e.preventDefault();
              items[(next + items.length) % items.length]?.focus();
            }}
          >
            {voices.map((v) => {
              const on = v.id.toLowerCase() === active;
              return (
                <button
                  key={v.id}
                  type="button"
                  role="option"
                  aria-selected={on}
                  className="cb-voice-option"
                  onClick={() => onChoose({ engine: value.engine, voice: v.id })}
                >
                  <span className="cb-voice-mark">{on && <Glyph name="check" size={15} />}</span>
                  <b>{voiceName(v)}</b>
                  <span className="cb-voice-say">
                    {v.description ??
                      (v.gender === "f"
                        ? t("voice.mixer.femaleVoice")
                        : v.gender === "m"
                          ? t("voice.mixer.maleVoice")
                          : t("voice.mixer.serviceVoice"))}
                  </span>
                </button>
              );
            })}
            {!voices.length && (
              <p className="cb-voices-note">{engine?.pending ? t("voice.mixer.loadingVoices") : t("voice.mixer.noVoicesListed")}</p>
            )}
          </div>
        </section>
      )}
    </>
  );
}

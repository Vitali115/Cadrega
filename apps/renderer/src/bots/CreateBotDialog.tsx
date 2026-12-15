import { useEffect, useMemo, useRef, useState } from "react";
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
  type ModelSelection,
} from "@cadrega/contracts";
import { modelStore, selectionFor, thinkingLabel } from "../models";
import { providerEntries } from "../providers";
import { armAnchor, armControl, armingGate, onArmRefused } from "../surfaces/arming";
import { Icon, useCell } from "../ui";
import { BotMark } from "./BotMark";
import { CharacterPicker } from "./CharacterPicker";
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
} from "./botCreateAttempt";
import { useT } from "../i18n";

const OUT_MS = 200;
const BOT_PROVIDER_SET = new Set<string>(BOT_PROVIDERS);

/**
 * "Crea nuovo Bot" (Grok Bot's `tLt`): what "+" opens. Nothing exists until Crea; every opening
 * starts from a random character, never black. Escape and a click outside cancel.
 *
 * Delivery 4 («Vive su», t4-incarico-pagine-bot.md §1–§2):
 * - Always names where the Bot will live («Vive su: Questo Mac» on this Mac; the shell's
 *   `botHomes.choices` when the visit lists paired Computers, unreachable ones disabled with their
 *   reason).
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

  // Selection on a remote Computer is read from THAT Computer's own catalog and saved default
  // (never carried from another Computer).
  const [selection, setSelection] = useState<ModelSelection>(() =>
    restored?.pending?.selection
      ? { ...restored.pending.selection, fast: restored.pending.selection.fast ?? false }
      : defaultRemoteBotSelection(store.catalog.get(), store.defaultSelection()),
  );
  const selectionTouched = useRef(!!restored?.pending?.selection);
  useEffect(() => {
    if (!remote || selectionTouched.current) return;
    setSelection(defaultRemoteBotSelection(catalog, store.defaultSelection()));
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
  const hasPairedHome = choices.some((c) => c.computer !== null);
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
            selection: remote
              ? selection
              : (() => {
                  const choice = store.defaultSelection();
                  return choice.provider === "demo"
                    ? { provider: "codex" as const, model: "", effort: "", fast: false }
                    : choice;
                })(),
          });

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

  const providerChoices = useMemo(() => {
    if (!remote) return [];
    const entries = providerEntries(catalog, { order: [], colors: {}, hidden: [], subagentTint: false });
    return entries.filter(
      (e) =>
        BOT_PROVIDER_SET.has(e.provider) &&
        (e.id === instanceId(selection) || (e.ready && !e.hidden && !e.disabled)),
    );
  }, [remote, catalog, selection]);
  const models = useMemo(
    () => (remote ? catalog.models.filter((m) => BOT_PROVIDER_SET.has(m.provider) && sameInstance(m, selection)) : []),
    [remote, catalog, selection],
  );
  const currentModel = models.find((m) => modelMatches(m, selection));
  const catalogReady = !remote || modelsRead === "read";
  const submitDisabled =
    locked ||
    (remote && !shown) ||
    remoteAway ||
    (attempt.state === "unknown" ? !attempt.pending : !name.trim() || !catalogReady);

  const armProps = remote && shown ? armAnchor(`bot-create:${visit ?? 0}:${currentHome ?? "here"}:${attempt.state}`) : {};
  const controlProps = remote ? armControl : {};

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
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            close();
          }
        }}
      >
        <header className="cb-head">
          <h2 id="cb-title">{t("bots.create.title")}</h2>
          <button
            type="button"
            className="cb-close"
            aria-label={t("bots.create.closeDialogAria")}
            data-bot-create-close=""
            disabled={busy}
            onClick={close}
          >
            <Icon name="close" />
          </button>
        </header>
        <div className="cb-body">
          <div className="cb-home" role="group" aria-label={t("bots.livesOn")} data-bot-homes="">
            <span className="cb-home-label">{t("bots.livesOn")}</span>
            {choices.length === 1 && !onSelectHome ? (
              <span
                className="cb-home-static"
                data-bot-home={activeChoice.computer ?? "here"}
                data-bot-home-available={activeChoice.available ? "1" : "0"}
                data-bot-home-selected="1"
              >
                {activeChoice.name}
              </span>
            ) : (
              <div className="cb-home-list">
                {choices.map((choice) => {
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
                      className={`cb-home-chip${selected ? " is-selected" : ""}${!choice.available ? " is-unavailable" : ""}`}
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
                      <span className="cb-home-name">{choice.name}</span>
                      {!choice.available && choice.reason && <span className="cb-home-reason">{choice.reason}</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <span className="cb-preview">
            <BotMark look={look} size={96} live />
          </span>
          <input
            ref={input}
            className="cb-name"
            type="text"
            aria-label={t("bots.nameLabel")}
            placeholder={t("bots.create.namePlaceholder")}
            maxLength={160}
            value={name}
            disabled={fieldsLocked}
            data-bot-field="name"
            onChange={(e) => {
              setName(e.target.value);
              if (attempt.state === "refused") setAttemptSync(INITIAL_BOT_CREATE_ATTEMPT);
            }}
          />
          {(remote || hasPairedHome) && (
            <textarea
              className="bp-textarea cb-instructions"
              rows={3}
              aria-label={t("bots.create.instructionsAria")}
              placeholder={t("bots.create.instructionsPlaceholder")}
              maxLength={12_000}
              value={description}
              disabled={fieldsLocked}
              data-bot-field="description"
              onChange={(e) => {
                setDescription(e.target.value);
                if (attempt.state === "refused") setAttemptSync(INITIAL_BOT_CREATE_ATTEMPT);
              }}
            />
          )}
          <CharacterPicker
            shape={look.shape}
            color={look.color}
            onShape={(shape, color) => {
              if (fieldsLocked) return;
              setLook((l) => ({ shape, color: color ?? l.color }));
              if (attempt.state === "refused") setAttemptSync(INITIAL_BOT_CREATE_ATTEMPT);
            }}
            onColor={(color) => {
              if (fieldsLocked) return;
              setLook((l) => ({ ...l, color }));
              if (attempt.state === "refused") setAttemptSync(INITIAL_BOT_CREATE_ATTEMPT);
            }}
          />
          {remote && (
            <div className="bp-field-grid cb-model-grid" data-bot-model-fields="">
              <label className="bp-field">
                <span>{t("bots.details.provider")}</span>
                <select
                  value={instanceId(selection)}
                  disabled={fieldsLocked || remoteAway || !catalogReady}
                  data-bot-field="provider"
                  onChange={(e) => {
                    const entry = providerChoices.find((x) => x.id === e.target.value);
                    if (!entry) return;
                    selectionTouched.current = true;
                    const own = catalog.models.filter((m) => instanceId(m) === entry.id);
                    const next = own.find((m) => m.isDefault) ?? own[0];
                    setSelection(
                      next
                        ? selectionFor(next)
                        : {
                            provider: entry.provider,
                            ...(entry.id === `${entry.provider}:default` ? {} : { providerInstanceId: entry.id }),
                            model: "",
                            effort: "",
                            fast: false,
                          },
                    );
                    if (attempt.state === "refused") setAttemptSync(INITIAL_BOT_CREATE_ATTEMPT);
                  }}
                >
                  {!providerChoices.some((x) => x.id === instanceId(selection)) && (
                    <option value={instanceId(selection)}>{selection.provider}</option>
                  )}
                  {providerChoices.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="bp-field">
                <span>{t("bots.details.model")}</span>
                <select
                  value={currentModel?.model ?? selection.model}
                  disabled={fieldsLocked || remoteAway || !catalogReady}
                  data-bot-field="model"
                  onChange={(e) => {
                    selectionTouched.current = true;
                    const next = models.find((m) => m.model === e.target.value);
                    setSelection(next ? selectionFor(next, selection) : { ...selection, model: e.target.value, effort: "", fast: false });
                    if (attempt.state === "refused") setAttemptSync(INITIAL_BOT_CREATE_ATTEMPT);
                  }}
                >
                  <option value="">{t("bots.details.providerDefault")}</option>
                  {!currentModel && selection.model && (
                    <option value={selection.model}>{selection.model}</option>
                  )}
                  {models.map((m) => (
                    <option key={m.model} value={m.model}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </label>
              {!!currentModel?.efforts.length && (
                <label className="bp-field">
                  <span>{t("bots.details.reasoning")}</span>
                  <select
                    value={selection.effort}
                    disabled={fieldsLocked || remoteAway || !catalogReady}
                    data-bot-field="effort"
                    onChange={(e) => {
                      selectionTouched.current = true;
                      setSelection((s) => ({ ...s, effort: e.target.value }));
                      if (attempt.state === "refused") setAttemptSync(INITIAL_BOT_CREATE_ATTEMPT);
                    }}
                  >
                    <option value="">{t("bots.details.automatic")}</option>
                    {currentModel.efforts.filter(Boolean).map((eff) => (
                      <option key={eff} value={eff}>
                        {thinkingLabel(eff)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}
          {remote && !remoteAway && !catalogReady && attempt.state !== "unknown" && (
            <div className="cb-notice" role="status" data-bot-create-catalog-notice="">
              {modelsRead === "failed" ? (
                <p>
                  {t("bots.create.modelsFailed", { computer: activeComputerName })}{" "}
                  <button
                    type="button"
                    className="cb-link-button"
                    onClick={() => void store.retry()}
                  >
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
                <span>
                  {t("bots.create.abandonHint", { computer: activeComputerName })}
                </span>{" "}
                <button
                  type="button"
                  className="cb-link-button"
                  data-bot-create-abandon=""
                  onClick={abandonAttempt}
                >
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
        <footer className="cb-foot">
          <button
            type="button"
            className="cb-button"
            data-bot-create-cancel=""
            disabled={busy}
            onClick={close}
          >
            {t("common.cancel")}
          </button>
          <div ref={submitAnchorRef} className="cb-submit-anchor" {...armProps}>
            {attempt.state === "unknown" ? (
              <button
                type="submit"
                className="cb-button is-primary"
                data-bot-create-retry=""
                disabled={submitDisabled}
                {...controlProps}
              >
                {t("common.retry")}
              </button>
            ) : (
              <button
                type="submit"
                className="cb-button is-primary"
                data-bot-create-submit=""
                disabled={submitDisabled}
                {...controlProps}
              >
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

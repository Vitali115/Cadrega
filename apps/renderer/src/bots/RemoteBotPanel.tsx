import { useEffect, useMemo, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import {
  BOT_PHOTO_MAX_BYTES,
  BOT_PHOTO_WORDS,
  BOT_PROVIDERS,
  instanceId,
  modelMatches,
  sameInstance,
  type BotColor,
  type BotReadsChatsConsent,
  type BotShape,
  type Conversation,
  type ModelSelection,
} from "@cadrega/contracts";
import { otherComputerPin } from "../inWindow";
import { modelStore, selectionFor, thinkingLabel } from "../models";
import { providerEntries } from "../providers";
import { armAnchor, armControl, armingGate, onArmRefused } from "../surfaces/arming";
import { useCell } from "../ui";
import { BotMark } from "./BotMark";
import { CharacterPicker } from "./CharacterPicker";
import { PhotoCrop } from "./PhotoCrop";
import { ReadsChatsRemote } from "./ReadsChatsRemote";
import { BotVoiceSection } from "../voice/BotVoiceSection";
import {
  BOT_DISPLAY_OPTIONS,
  IDLE_OUTCOME,
  REMOTE_BOT_HOME_ONLY_LINES,
  buildRemoteBotUpdate,
  classifyRemoteBotUpdateError,
  normalizeBotDisplay,
  snapshotFromConversation,
  type RemoteBotDisplay,
  type RemoteBotSaveOutcome,
  type RemoteBotSnapshot,
} from "./remoteBotPanelModel";
import { useT } from "../i18n";

const BOT_PROVIDER_SET = new Set<string>(BOT_PROVIDERS);
const MAX_PICK_BYTES = 25 * 1024 * 1024;

/**
 * A Bot of another Computer, managed from this Mac's window: the settings page of its panel
 * (BotPanel.tsx `BotPanelBody` in its paired mode, the wheel; `TabSurface` → `ComputerBotSurface`),
 * opened at the field the person pointed at in the panel (`focus`).
 *
 * - Always says «Vive su <Computer>».
 * - Edits profile fields admitted by `botRemotePatchSchema` (`name`, `label`, `description`,
 *   `shape`, `color`, `display`, `photo`) and THAT Computer's provider/model/effort (`selection`).
 * - Sends ONE explicit armed `Salva` (`bot.update` with `expectedRevision`) for profile/model edits.
 * - Photo uses the same crop+re-encode 256×256 PNG + `client.transport.upload` + `bot.update`
 *   gesture as at home, armed and carrying `expectedRevision`.
 * - «Legge le chat» (`readsChats`) NEVER renders a plain checkbox: turning ON opens an armed
 *   confirmation dialog (`botReadsChatsConsentWords`) carrying `{ computerPin, scope: "all-chats" }`;
 *   turning OFF is one armed press with `expectedRevision` and no consent.
 * - Handles `stale` conflicts with «Rileggi profilo», never overwriting silently.
 * - Shows folder read-only and lists every `BOT_HOME_ONLY` item (`folder`, `permissions`, `delete`,
 *   `restore`) with ZERO dead controls.
 */
export function RemoteBotPanel({
  client,
  conversation,
  computerName,
  computerPin,
  shown = true,
  focus,
}: {
  client: Client;
  conversation: Conversation;
  computerName: string;
  computerPin?: string | null;
  shown?: boolean;
  /** Where the panel's gesture opened it: the name or label field takes the caret, the face its section. */
  focus?: "name" | "label" | "look";
}) {
  const t = useT();
  const pin = computerPin !== undefined ? computerPin : otherComputerPin();
  const store = modelStore(client);
  const catalog = useCell(store.catalog);
  const modelsRead = useCell(store.readState);
  const connected = useCell(client.connected);

  useEffect(() => {
    if (connected) void store.load();
  }, [store, connected]);

  const initial = useMemo(() => snapshotFromConversation(conversation), [conversation.id]);
  const [baseline, setBaseline] = useState<RemoteBotSnapshot>(initial);
  const [name, setName] = useState(initial.name);
  const [label, setLabel] = useState(initial.label);
  const [description, setDescription] = useState(initial.description);
  const [shape, setShape] = useState<BotShape>(initial.shape);
  const [color, setColor] = useState<BotColor>(initial.color);
  const [display, setDisplay] = useState<RemoteBotDisplay>(initial.display);
  const [photo, setPhoto] = useState(initial.photo);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPickError, setPhotoPickError] = useState("");
  const [selection, setSelection] = useState<ModelSelection>({
    ...initial.selection,
    fast: initial.selection.fast ?? false,
  });
  const [outcome, setOutcome] = useState<RemoteBotSaveOutcome>(IDLE_OUTCOME);
  const [armHint, setArmHint] = useState(false);
  const [armMoved, setArmMoved] = useState(0);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!focus || !root) return;
    if (focus === "look") root.querySelector("[data-bot-panel-look]")?.scrollIntoView?.({ block: "start" });
    else root.querySelector<HTMLInputElement>(`[data-bot-field="${focus}"]`)?.focus();
  }, []);
  const saveAnchorRef = useRef<HTMLDivElement>(null);
  const savingRef = useRef(false);
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const chatIdRef = useRef(conversation.id);
  const editVersionRef = useRef(0);
  const reloadSeqRef = useRef(0);
  const baselineRef = useRef(baseline);
  baselineRef.current = baseline;

  const pendingUpdate = useMemo(
    () =>
      buildRemoteBotUpdate(conversation.id, baseline, {
        name,
        label,
        description,
        shape,
        color,
        display,
        photo,
        selection,
      }),
    [conversation.id, baseline, name, label, description, shape, color, display, photo, selection],
  );
  const dirty = pendingUpdate !== null;

  const markEdited = () => {
    editVersionRef.current += 1;
    setArmHint(false);
    if (outcome.state === "saved" || outcome.state === "refused") setOutcome(IDLE_OUTCOME);
  };

  // Follow live pushes only when the Bot revision strictly advances beyond what this panel already
  // holds (from a successful Save or an authoritative conflict.current) and the user has no unsaved
  // edits or unresolved outcome.
  useEffect(() => {
    const live = snapshotFromConversation(conversation);
    if (chatIdRef.current !== conversation.id) {
      chatIdRef.current = conversation.id;
      editVersionRef.current = 0;
      reloadSeqRef.current += 1;
      setBaseline(live);
      setName(live.name);
      setLabel(live.label);
      setDescription(live.description);
      setShape(live.shape);
      setColor(live.color);
      setDisplay(live.display);
      setPhoto(live.photo);
      setPhotoFile(null);
      setPhotoPickError("");
      setSelection({ ...live.selection, fast: live.selection.fast ?? false });
      setOutcome(IDLE_OUTCOME);
      return;
    }
    if (
      live.revision > baseline.revision &&
      !dirty &&
      outcome.state !== "conflict" &&
      outcome.state !== "saving" &&
      outcome.state !== "unknown"
    ) {
      setBaseline(live);
      setName(live.name);
      setLabel(live.label);
      setDescription(live.description);
      setShape(live.shape);
      setColor(live.color);
      setDisplay(live.display);
      setPhoto(live.photo);
      setSelection({ ...live.selection, fast: live.selection.fast ?? false });
    }
  }, [
    conversation.id,
    conversation.botRevision,
    conversation.bot?.name,
    conversation.bot?.label,
    conversation.bot?.description,
    conversation.bot?.shape,
    conversation.bot?.color,
    conversation.bot?.display,
    conversation.bot?.photo,
    conversation.bot?.readsChats,
    conversation.provider,
    conversation.providerInstanceId,
    conversation.model,
    conversation.effort,
    conversation.fast,
    baseline.revision,
    dirty,
    outcome.state,
  ]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onArmRefused(saveAnchorRef.current, () => {
      setArmMoved((n) => n + 1);
      setArmHint(true);
      clearTimeout(timer);
      timer = setTimeout(() => setArmHint(false), 3000);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, []);

  const providerChoices = useMemo(() => {
    const entries = providerEntries(catalog, { order: [], colors: {}, hidden: [], subagentTint: false });
    return entries.filter(
      (e) =>
        BOT_PROVIDER_SET.has(e.provider) &&
        (e.id === instanceId(selection) || (e.ready && !e.hidden && !e.disabled)),
    );
  }, [catalog, selection]);
  const models = useMemo(
    () => catalog.models.filter((m) => BOT_PROVIDER_SET.has(m.provider) && sameInstance(m, selection)),
    [catalog, selection],
  );
  const currentModel = models.find((m) => modelMatches(m, selection));

  const applySnapshot = (next: RemoteBotSnapshot) => {
    setBaseline(next);
    setName(next.name);
    setLabel(next.label);
    setDescription(next.description);
    setShape(next.shape);
    setColor(next.color);
    setDisplay(next.display);
    setPhoto(next.photo);
    setPhotoFile(null);
    setPhotoPickError("");
    setSelection({ ...next.selection, fast: next.selection.fast ?? false });
    setOutcome(IDLE_OUTCOME);
  };

  const reloadProfile = async () => {
    if (outcome.current) {
      applySnapshot({
        revision: outcome.current.botRevision,
        name: outcome.current.profile.name,
        label: outcome.current.profile.label ?? baseline.label,
        description: outcome.current.profile.description,
        shape: outcome.current.profile.shape,
        color: outcome.current.profile.color,
        display: outcome.current.profile.display ?? baseline.display,
        photo: outcome.current.profile.photo ?? baseline.photo,
        readsChats:
          outcome.current.profile.readsChats !== undefined
            ? outcome.current.profile.readsChats
            : baseline.readsChats,
        selection: outcome.current.selection,
      });
      void client.refresh().catch(() => {});
      return;
    }
    const editVersionAtStart = editVersionRef.current;
    const reloadSeq = ++reloadSeqRef.current;
    let bootstrapRead = false;
    const offBootstrap = client.bootstrap.subscribe(() => {
      bootstrapRead = true;
    });
    try {
      await client.refresh();
    } catch {
      // Failed reread must preserve both the typed draft and the unresolved outcome.
      return;
    } finally {
      offBootstrap();
    }
    if (reloadSeq !== reloadSeqRef.current) return;
    if (!client.connected.get() || !bootstrapRead) return;
    const latest = client.conversations.get().find((c) => c.id === conversation.id);
    if (!latest?.bot) return;
    const next = snapshotFromConversation(latest);
    if (next.revision < baselineRef.current.revision) return;
    if (editVersionRef.current !== editVersionAtStart) {
      setBaseline(next);
      setOutcome({
        state: "conflict",
        code: "stale",
        message: t("bots.remote.reloadConflict", { computer: computerName }),
        current: {
          botRevision: next.revision,
          profile: {
            name: next.name,
            label: next.label,
            description: next.description,
            shape: next.shape,
            color: next.color,
            display: next.display,
            photo: next.photo,
            ...(next.readsChats !== undefined ? { readsChats: next.readsChats } : {}),
          },
          selection: next.selection,
        },
      });
      return;
    }
    applySnapshot(next);
  };

  const save = async () => {
    if (savingRef.current) return;
    if (!shownRef.current) return;
    const gate = armingGate();
    if (gate && (!saveAnchorRef.current || !gate.armed(saveAnchorRef.current))) {
      setArmMoved((n) => n + 1);
      setArmHint(true);
      return;
    }
    if (
      !pendingUpdate ||
      !connected ||
      outcome.state === "saving" ||
      outcome.state === "conflict" ||
      outcome.state === "unknown"
    ) {
      return;
    }
    if (!name.trim()) return;
    savingRef.current = true;
    setOutcome({ state: "saving", code: null, message: "", current: null });
    try {
      const updated = await client.request<Conversation>(pendingUpdate as never);
      const next: RemoteBotSnapshot = updated?.bot
        ? snapshotFromConversation(updated)
        : {
            revision: baseline.revision + 1,
            name: name.trim(),
            label: label.trim(),
            description: description.trim(),
            shape,
            color,
            display,
            photo: photo.trim(),
            readsChats: baseline.readsChats,
            selection: pendingUpdate.selection ?? baseline.selection,
          };
      applySnapshot(next);
      setOutcome({ state: "saved", code: null, message: t("bots.remote.saved"), current: null });
      void client.refresh().catch(() => {});
    } catch (error) {
      const next = classifyRemoteBotUpdateError(error, computerName);
      setOutcome(next);
      if (next.code === "model") void store.reread();
    } finally {
      savingRef.current = false;
    }
  };

  const pickPhotoFile = (file: File | undefined | null) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setPhotoPickError(t("bots.avatar.pickImage"));
      return;
    }
    if (file.size > MAX_PICK_BYTES) {
      setPhotoPickError(t("bots.avatar.imageTooLarge"));
      return;
    }
    setPhotoPickError("");
    setPhotoFile(file);
  };

  const saveCroppedPhoto = async (png: Blob) => {
    if (savingRef.current || !shownRef.current || !connected) return;
    if (outcome.state === "conflict" || outcome.state === "unknown") return;
    if (png.size > BOT_PHOTO_MAX_BYTES) {
      setOutcome({ state: "refused", code: "photo", message: BOT_PHOTO_WORDS, current: null });
      return;
    }
    if (!client.transport.upload) {
      setOutcome({
        state: "refused",
        code: "photo",
        message: t("bots.remote.photoUploadUnsupported"),
        current: null,
      });
      return;
    }
    savingRef.current = true;
    setOutcome({ state: "saving", code: null, message: "", current: null });
    try {
      const uploaded = await client.transport.upload(new File([png], "avatar.png", { type: "image/png" }));
      const updated = await client.request<Conversation>({
        method: "bot.update",
        conversationId: conversation.id,
        expectedRevision: baseline.revision,
        patch: { photo: uploaded.id },
      } as never);
      const nextRev = updated?.bot ? snapshotFromConversation(updated).revision : baseline.revision + 1;
      const nextPhoto = updated?.bot ? snapshotFromConversation(updated).photo : uploaded.id;
      setBaseline((b) => ({ ...b, revision: nextRev, photo: nextPhoto }));
      setPhoto(nextPhoto);
      setPhotoFile(null);
      setPhotoPickError("");
      setOutcome({ state: "saved", code: null, message: t("bots.remote.photoUpdated"), current: null });
      void client.refresh().catch(() => {});
    } catch (error) {
      setOutcome(classifyRemoteBotUpdateError(error, computerName));
    } finally {
      savingRef.current = false;
    }
  };

  const commitReadsChats = async (enable: boolean, consent?: BotReadsChatsConsent) => {
    if (savingRef.current || !shownRef.current || !connected) return;
    if (outcome.state === "conflict" || outcome.state === "unknown") return;
    savingRef.current = true;
    setOutcome({ state: "saving", code: null, message: "", current: null });
    try {
      const updated = await client.request<Conversation>({
        method: "bot.update",
        conversationId: conversation.id,
        expectedRevision: baseline.revision,
        patch: { readsChats: enable },
        ...(enable && consent ? { consent } : {}),
      } as never);
      const nextRev = updated?.bot ? snapshotFromConversation(updated).revision : baseline.revision + 1;
      const nextReads = updated?.bot ? snapshotFromConversation(updated).readsChats : enable;
      setBaseline((b) => ({ ...b, revision: nextRev, readsChats: nextReads }));
      setOutcome({
        state: "saved",
        code: null,
        message: enable
          ? t("bots.remote.readsChatsEnabled", { computer: computerName })
          : t("bots.remote.readsChatsDisabled"),
        current: null,
      });
      void client.refresh().catch(() => {});
    } catch (error) {
      setOutcome(classifyRemoteBotUpdateError(error, computerName));
    } finally {
      savingRef.current = false;
    }
  };

  const saving = outcome.state === "saving";
  const blocked = !connected || saving || outcome.state === "conflict" || outcome.state === "unknown";
  const saveDisabled = !shown || !dirty || blocked || !name.trim();
  const photoSrc = photo ? client.transport.attachmentURL?.(photo) : undefined;

  return (
    <div
      ref={rootRef}
      className="bp-remote"
      data-bot-panel=""
      data-bot-panel-chat={conversation.id}
      data-bot-panel-revision={String(baseline.revision)}
      data-bot-panel-dirty={dirty ? "1" : "0"}
      data-bot-panel-state={outcome.state}
      data-bot-panel-refusal={outcome.code ?? ""}
      data-bot-panel-models={modelsRead}
      data-bot-panel-away={connected ? "0" : "1"}
      data-bot-panel-shape={shape}
      data-bot-panel-color={color}
      data-arm-moved={String(armMoved)}
    >
      <div className="bp-remote-home" data-bot-panel-home="">
        {t("bots.livesOn")} <strong>{computerName}</strong>
      </div>

      <div className="bp-remote-head">
        <span className="bp-remote-face">
          <BotMark look={{ shape, color, photo }} photoSrc={photoSrc} size={64} live />
        </span>
        <div className="bp-remote-head-fields">
          <label className="bp-field bp-remote-name-field">
            <span>{t("bots.panel.namePlaceholder")}</span>
            <input
              type="text"
              className="cb-name bp-remote-name"
              aria-label={t("bots.nameLabel")}
              maxLength={160}
              value={name}
              disabled={saving}
              data-bot-field="name"
              onChange={(e) => {
                setName(e.target.value);
                markEdited();
              }}
            />
          </label>
          <label className="bp-field">
            <span>{t("bots.remote.labelField")}</span>
            <input
              type="text"
              className="cb-name bp-remote-label"
              aria-label={t("bots.labelFieldAria")}
              maxLength={160}
              value={label}
              disabled={saving}
              placeholder={t("bots.remote.labelPlaceholder")}
              data-bot-field="label"
              onChange={(e) => {
                setLabel(e.target.value);
                markEdited();
              }}
            />
          </label>
        </div>
      </div>

      <section className="bp-section" data-bot-panel-look="">
        <h3 className="bp-section-title">{t("bots.remote.appearance")}</h3>
        <CharacterPicker
          shape={shape}
          color={color}
          showRings={!photo}
          onShape={(nextShape, nextColor) => {
            if (saving) return;
            setShape(nextShape);
            if (nextColor) setColor(nextColor);
            if (photo) setPhoto("");
            markEdited();
          }}
          onColor={(nextColor) => {
            if (saving) return;
            setColor(nextColor);
            if (photo) setPhoto("");
            markEdited();
          }}
        />
        <div className="bp-remote-photo-row">
          <button
            type="button"
            className="bp-button"
            data-bot-photo-upload=""
            disabled={blocked || !client.transport.upload}
            onClick={() => fileInputRef.current?.click()}
          >
            {photo ? t("bots.remote.changePhoto") : t("bots.remote.uploadPhoto")}
          </button>
          {photo && (
            <button
              type="button"
              className="bp-button"
              data-bot-photo-clear=""
              disabled={saving}
              onClick={() => {
                setPhoto("");
                setPhotoFile(null);
                markEdited();
              }}
            >
              {t("bots.remote.backToCharacter")}
            </button>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              pickPhotoFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </div>
        {photoPickError && (
          <p className="bp-error" role="alert">
            {photoPickError}
          </p>
        )}
        {photoFile && (
          <PhotoCrop
            file={photoFile}
            busy={saving}
            armSubject={shown ? `bot-photo:${conversation.id}:${baseline.revision}` : undefined}
            onRestart={() => setPhotoFile(null)}
            onSave={(png) => void saveCroppedPhoto(png)}
          />
        )}
      </section>

      <section className="bp-section">
        <h3 className="bp-section-title">{t("bots.details.instructions")}</h3>
        <textarea
          className="bp-textarea"
          rows={5}
          value={description}
          maxLength={12_000}
          disabled={saving}
          placeholder={t("bots.details.instructionsPlaceholder")}
          data-bot-field="description"
          onChange={(e) => {
            setDescription(e.target.value);
            markEdited();
          }}
        />
      </section>

      <section className="bp-section">
        <h3 className="bp-section-title">{t("bots.remote.modelOn", { computer: computerName })}</h3>
        <div className="bp-field-grid">
          <label className="bp-field">
            <span>{t("bots.details.provider")}</span>
            <select
              value={instanceId(selection)}
              disabled={saving || !connected}
              data-bot-field="provider"
              onChange={(e) => {
                const entry = providerChoices.find((x) => x.id === e.target.value);
                if (!entry) return;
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
                markEdited();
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
              disabled={saving || !connected}
              data-bot-field="model"
              onChange={(e) => {
                const next = models.find((m) => m.model === e.target.value);
                setSelection(next ? selectionFor(next, selection) : { ...selection, model: e.target.value, effort: "", fast: false });
                markEdited();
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
                disabled={saving || !connected}
                data-bot-field="effort"
                onChange={(e) => {
                  setSelection((s) => ({ ...s, effort: e.target.value }));
                  markEdited();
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
          <label className="bp-field">
            <span>{t("bots.details.duringResponse")}</span>
            <select
              value={display}
              disabled={saving}
              data-bot-field="display"
              onChange={(e) => {
                setDisplay(normalizeBotDisplay(e.target.value));
                markEdited();
              }}
            >
              {BOT_DISPLAY_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </section>

      <ReadsChatsRemote
        botName={name || conversation.title}
        computerName={computerName}
        computerPin={pin}
        conversationId={conversation.id}
        revision={baseline.revision}
        readsChats={baseline.readsChats}
        disabled={blocked}
        busy={saving}
        shown={shown}
        onCommit={commitReadsChats}
        onRefused={(message) =>
          setOutcome({ state: "refused", code: "home-only", message, current: null })
        }
      />

      {conversation.cwd && (
        <section className="bp-section" data-bot-panel-folder="">
          <h3 className="bp-section-title">{t("bots.remote.folderOn", { computer: computerName })}</h3>
          <p className="bp-remote-folder">{conversation.cwd}</p>
        </section>
      )}

      {!connected && (
        <p className="cb-notice" role="status" data-bot-panel-away-notice="">
          {t("bots.remote.awayNotice", { computer: computerName })}
        </p>
      )}

      {outcome.state === "conflict" && (
        <div className="bp-remote-conflict" role="alert" data-bot-panel-conflict="">
          <p>{outcome.message}</p>
          <button
            type="button"
            className="cb-button"
            data-bot-panel-reload=""
            onClick={() => void reloadProfile()}
          >
            {t("bots.remote.reloadProfile")}
          </button>
        </div>
      )}

      {(outcome.state === "refused" || outcome.state === "unknown") && outcome.message && (
        <div className={outcome.state === "unknown" ? "cb-notice is-unknown" : "cb-error"} role="alert" data-bot-panel-error="">
          <p>{outcome.message}</p>
          {outcome.state === "unknown" && (
            <button
              type="button"
              className="cb-button"
              data-bot-panel-reload=""
              onClick={() => void reloadProfile()}
            >
              {t("bots.remote.reloadProfile")}
            </button>
          )}
        </div>
      )}

      {outcome.state === "saved" && outcome.message && (
        <p className="bp-remote-saved" role="status" data-bot-panel-saved="">
          {outcome.message}
        </p>
      )}

      {armHint && (
        <p className="cb-notice" role="status">
          {t("bots.remote.armHintSave")}
        </p>
      )}

      <div className="bp-remote-actions">
        <div
          ref={saveAnchorRef}
          className="cb-submit-anchor"
          {...(shown ? armAnchor(`bot-panel:${conversation.id}:${baseline.revision}`) : {})}
        >
          <button
            type="button"
            className="cb-button is-primary"
            data-bot-panel-save=""
            disabled={saveDisabled}
            onClick={() => void save()}
            {...armControl}
          >
            {saving ? t("bots.saving") : t("common.save")}
          </button>
        </div>
      </div>

      {/* A call to this Bot starts on this Mac: its voice stands in front of the Bot there (voice/BotVoiceSection.tsx). */}
      {pin && (
        <div className="bp-section" data-bot-panel-voice="">
          <BotVoiceSection client={client} conversation={conversation} remote={{ pin, name: computerName }} />
        </div>
      )}

      <section className="bp-section bp-remote-home-only" data-bot-panel-home-only="">
        <h3 className="bp-section-title">{t("bots.remote.staysOn", { computer: computerName })}</h3>
        <ul className="bp-remote-home-only-list">
          {REMOTE_BOT_HOME_ONLY_LINES.map(({ key, text }) => (
            <li key={key} data-bot-home-only={key}>
              {text}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

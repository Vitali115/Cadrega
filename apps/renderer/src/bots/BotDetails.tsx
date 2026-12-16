import { useEffect, useState } from "react";
import type { Client } from "@cadrega/client";
import {
  BOT_HOME_ONLY,
  instanceId,
  modelMatches,
  sameInstance,
  type BotProfile,
  type BotReadsChatsConsent,
  type Conversation,
  type ModelSelection,
} from "@cadrega/contracts";
import { otherComputer, otherComputerPin, servesOtherComputer } from "../inWindow";
import { modelStore, selectionFor, thinkingLabel } from "../models";
import { useProviders } from "../providerState";
import { useArming } from "../surfaces/arming";
import { useCell } from "../ui";
import { historySettingsStore } from "../settings/historyStore";
import { Confirm } from "./BotPanel";
import { ReadsChatsRemote } from "./ReadsChatsRemote";
import {
  IDLE_OUTCOME,
  classifyRemoteBotUpdateError,
  type RemoteBotSaveOutcome,
} from "./remoteBotPanelModel";
import { useT } from "../i18n";

/*
 * Dettagli. Grok Bot keeps a Bot's configuration in its chat; a Cadrega Bot
 * has instructions, a provider and a model, so they live here, saved as soon
 * as they change, as Grok Bot saves everything in its panel.
 *
 * When rendered in an «Apri» window on another Computer (`servesOtherComputer()`),
 * the same remote Bot door applies: every `bot.update` carries `expectedRevision`,
 * «Legge le chat» NEVER renders a plain toggle (explicit armed confirmation + consent),
 * and home-only controls (delete, folder edits) stay at home.
 */
export function BotDetails({
  client,
  conversation: c,
  computerPin,
}: {
  client: Client;
  conversation: Conversation;
  computerPin?: string | null;
}) {
  const t = useT();
  const remote = servesOtherComputer();
  const computerName = remote ? otherComputer() : "";
  const pin = computerPin !== undefined ? computerPin : otherComputerPin();
  useArming();

  const store = modelStore(client),
    catalog = useCell(store.catalog),
    loading = useCell(store.loading);
  useEffect(() => void store.load(), [store]);
  // Until this Bot has its own answer it follows the setting for all agents.
  const history = historySettingsStore(client),
    allAgents = useCell(history.state);
  useEffect(() => {
    if (!remote) void history.load();
  }, [history, remote]);
  const { entries } = useProviders(client);
  const selection: ModelSelection = {
    provider: c.provider,
    providerInstanceId: c.providerInstanceId,
    model: c.model,
    effort: c.effort ?? "",
    fast: c.fast ?? false,
  };
  const [remoteOutcome, setRemoteOutcome] = useState<RemoteBotSaveOutcome>(IDLE_OUTCOME);
  const [remoteBusy, setRemoteBusy] = useState(false);

  const save = async (
    patch: Partial<BotProfile>,
    next?: ModelSelection,
    consent?: BotReadsChatsConsent,
  ) => {
    if (remote) {
      setRemoteBusy(true);
      setRemoteOutcome({ state: "saving", code: null, message: "", current: null });
    }
    try {
      await client.request({
        method: "bot.update",
        conversationId: c.id,
        ...(remote ? { expectedRevision: c.botRevision ?? 0 } : {}),
        patch,
        ...(next ? { selection: { ...next, provider: next.provider === "demo" ? "codex" : next.provider } } : {}),
        ...(remote && consent ? { consent } : {}),
      } as never);
      await client.refresh();
      if (remote) {
        setRemoteOutcome({ state: "saved", code: null, message: t("bots.remote.saved"), current: null });
      }
    } catch (error) {
      if (remote) {
        setRemoteOutcome(classifyRemoteBotUpdateError(error, computerName));
      } else {
        client.error.set(String(error));
      }
    } finally {
      if (remote) setRemoteBusy(false);
    }
  };
  const models = catalog.models.filter((m) => sameInstance(m, selection));
  const choices = entries.filter((e) => e.id === instanceId(selection) || (e.ready && !e.hidden && !e.disabled && e.provider !== "demo"));
  const model = models.find((m) => modelMatches(m, selection));
  const [description, setDescription] = useState(c.bot!.description);
  useEffect(() => setDescription(c.bot!.description), [c.bot!.description]);
  const [copied, setCopied] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <div className="bp-details">
      <section className="bp-section">
        <h3 className="bp-section-title">{t("bots.details.instructions")}</h3>
        <textarea
          className="bp-textarea"
          rows={5}
          value={description}
          maxLength={12_000}
          placeholder={t("bots.details.instructionsPlaceholder")}
          onChange={(e) => setDescription(e.target.value)}
          onBlur={() => description !== c.bot!.description && void save({ description })}
        />
        <p className="bp-hint">{t("bots.details.instructionsHint")}</p>
      </section>
      <section className="bp-section">
        <h3 className="bp-section-title">{t("bots.details.model")}</h3>
        <div className="bp-field-grid">
          <label className="bp-field">
            <span>{t("bots.details.provider")}</span>
            <select
              value={instanceId(selection)}
              onChange={(e) => {
                const entry = choices.find((x) => x.id === e.target.value);
                if (!entry) return;
                const own = catalog.models.filter((m) => instanceId(m) === entry.id);
                const next = own.find((m) => m.isDefault) ?? own[0];
                void save(
                  {},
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
              }}
            >
              {!choices.some((x) => x.id === instanceId(selection)) && (
                <option value={instanceId(selection)}>{t("bots.details.accountUnavailable")}</option>
              )}
              {choices.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          </label>
          <label className="bp-field">
            <span>{t("bots.details.model")}</span>
            <select
              value={model?.model ?? selection.model}
              onChange={(e) => {
                const next = models.find((m) => m.model === e.target.value);
                void save({}, next ? selectionFor(next, selection) : { ...selection, model: "", effort: "", fast: false });
              }}
            >
              <option value="">{t("bots.details.providerDefault")}</option>
              {!model && selection.model && (
                <option value={selection.model} disabled>{t("bots.details.modelUnavailable", { model: selection.model })}</option>
              )}
              {models.map((m) => (
                <option key={m.model} value={m.model}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
          {!!model?.efforts.length && (
            <label className="bp-field">
              <span>{t("bots.details.reasoning")}</span>
              <select value={selection.effort} onChange={(e) => void save({}, { ...selection, effort: e.target.value })}>
                <option value="">{t("bots.details.automatic")}</option>
                {model.efforts.filter(Boolean).map((e) => (
                  <option key={e} value={e}>
                    {thinkingLabel(e)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="bp-field">
            <span>{t("bots.details.duringResponse")}</span>
            <select
              value={c.bot!.display}
              onChange={(e) =>
                void save({ display: e.target.value === "full" ? "full" : e.target.value === "final" ? "final" : "messages" })
              }
            >
              <option value="messages">{t("bots.details.display.messages")}</option>
              <option value="final">{t("bots.details.display.final")}</option>
              <option value="full">{t("bots.details.display.full")}</option>
            </select>
          </label>
        </div>
        {model?.fastTier && (
          <label className="bp-check">
            <input type="checkbox" checked={selection.fast} onChange={(e) => void save({}, { ...selection, fast: e.target.checked })} />
            {t("bots.details.fastMode")}
          </label>
        )}
        {!remote && (
          <>
            <label className="bp-check">
              <input
                type="checkbox"
                checked={allAgents.enabled && (c.bot!.readsChats ?? allAgents.acrossChats)}
                disabled={!allAgents.enabled}
                onChange={(e) => void save({ readsChats: e.target.checked })}
              />
              {t("bots.details.readsChats")}
            </label>
            <p className="bp-hint">
              {allAgents.enabled
                ? t("bots.details.readsChatsHintOn")
                : t("bots.details.readsChatsHintDisabled")}
            </p>
          </>
        )}
        {catalog.errors[selection.provider] && (
          <p className="bp-hint" role="status">
            {catalog.errors[selection.provider]}
          </p>
        )}
        <button type="button" className="bp-link" disabled={loading} onClick={() => void store.load(true)}>
          {loading ? t("bots.details.loadingModels") : t("bots.details.refreshModels")}
        </button>
        {c.runId && <p className="bp-hint">{t("bots.details.nextTurnHint")}</p>}
      </section>
      {remote && (
        <ReadsChatsRemote
          botName={c.bot!.name || c.title}
          computerName={computerName}
          computerPin={pin}
          conversationId={c.id}
          revision={c.botRevision ?? 0}
          readsChats={c.bot!.readsChats}
          busy={remoteBusy}
          disabled={remoteBusy || remoteOutcome.state === "conflict" || remoteOutcome.state === "unknown"}
          onCommit={async (enable, consent) => {
            await save({ readsChats: enable }, undefined, consent);
          }}
          onRefused={(message) =>
            setRemoteOutcome({ state: "refused", code: "home-only", message, current: null })
          }
        />
      )}
      {remote && (remoteOutcome.state === "conflict" || remoteOutcome.state === "refused" || remoteOutcome.state === "unknown") && remoteOutcome.message && (
        <div
          className={remoteOutcome.state === "conflict" ? "bp-remote-conflict" : remoteOutcome.state === "unknown" ? "cb-notice is-unknown" : "cb-error"}
          role="alert"
          data-bot-panel-error=""
        >
          <p>{remoteOutcome.message}</p>
          {(remoteOutcome.state === "conflict" || remoteOutcome.state === "unknown") && (
            <button
              type="button"
              className="cb-button"
              data-bot-panel-reload=""
              onClick={() => {
                setRemoteOutcome(IDLE_OUTCOME);
                void client.refresh().catch(() => {});
              }}
            >
              {t("bots.remote.reloadProfile")}
            </button>
          )}
        </div>
      )}
      <section className="bp-section">
        <h3 className="bp-section-title">{t("bots.details.folder")}</h3>
        <div className="bp-folder">
          <code title={c.cwd}>{c.cwd}</code>
          <button
            type="button"
            className="bp-small-button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(c.cwd);
                setCopied(true);
              } catch (e) {
                client.error.set(String(e));
              }
            }}
          >
            {copied ? t("bots.details.copied") : t("bots.details.copyPath")}
          </button>
        </div>
        <p className="bp-hint">
          {remote
            ? BOT_HOME_ONLY.folder
            : t("bots.details.folderHint")}
        </p>
      </section>
      <section className="bp-section bp-section-end">
        {remote ? (
          <p className="bp-hint" data-bot-home-only="delete">
            {BOT_HOME_ONLY.delete}
          </p>
        ) : (
          <>
            <button type="button" className="bp-danger-pill is-large" disabled={!!c.runId} onClick={() => setDeleting(true)}>
              {t("bots.details.deleteBot")}
            </button>
            {c.runId && <p className="bp-hint">{t("bots.details.stopBeforeDelete")}</p>}
          </>
        )}
      </section>
      {!remote && deleting && (
        <Confirm
          icon="trash"
          title={t("bots.delete.title", { name: c.bot!.name || c.title })}
          body={t("bots.delete.botBody")}
          action={busy ? t("bots.delete.deleting") : t("common.delete")}
          busy={busy}
          onCancel={() => setDeleting(false)}
          onConfirm={async () => {
            setBusy(true);
            try {
              await client.request({ method: "bot.delete", conversationId: c.id });
              await client.refresh();
            } catch (e) {
              client.error.set(String(e));
              setBusy(false);
              setDeleting(false);
            }
          }}
        />
      )}
    </div>
  );
}

/** A group's Dettagli: what it is for, sent to every member with each message. */
export function GroupDetails({ client, conversation: c }: { client: Client; conversation: Conversation }) {
  const t = useT();
  const [description, setDescription] = useState(c.bot!.description);
  useEffect(() => setDescription(c.bot!.description), [c.bot!.description]);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <div className="bp-details">
      <section className="bp-section">
        <h3 className="bp-section-title">{t("bots.group.description")}</h3>
        <textarea
          className="bp-textarea"
          rows={4}
          value={description}
          maxLength={12_000}
          placeholder={t("bots.group.descriptionPlaceholder")}
          onChange={(e) => setDescription(e.target.value)}
          onBlur={() =>
            description !== c.bot!.description &&
            void client
              .request({ method: "bot.update", conversationId: c.id, patch: { description } })
              .catch((e) => client.error.set(String(e)))
          }
        />
        <p className="bp-hint">{t("bots.group.descriptionHint")}</p>
      </section>
      <section className="bp-section bp-section-end">
        <button type="button" className="bp-danger-pill is-large" onClick={() => setDeleting(true)}>
          {t("bots.group.deleteGroup")}
        </button>
      </section>
      {deleting && (
        <Confirm
          icon="trash"
          title={t("bots.delete.title", { name: c.bot!.name || c.title })}
          body={t("bots.delete.groupBody")}
          action={busy ? t("bots.delete.deleting") : t("common.delete")}
          busy={busy}
          onCancel={() => setDeleting(false)}
          onConfirm={async () => {
            setBusy(true);
            try {
              await client.request({ method: "bot.delete", conversationId: c.id });
              await client.refresh();
            } catch (e) {
              client.error.set(String(e));
              setBusy(false);
              setDeleting(false);
            }
          }}
        />
      )}
    </div>
  );
}

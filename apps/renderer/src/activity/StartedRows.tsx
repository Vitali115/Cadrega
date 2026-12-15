import { useT } from "../i18n";
/**
 * «Orchestra» as the native card draws it (card.rs `orchestra`): the chats its agent started, a row
 * each in the tree's order, each mark in its account's colour (the preset the person chose for it,
 * else its provider's own: OpenCode's graphite until one is chosen). No word and no pill at rest says
 * where one stands: its mark breathes while it works, dims once done, its title is red when it ended
 * badly and amber when it asks; its words are its tooltip. With the pointer (or the keyboard) one at
 * work offers its stop at the right: `orchestra.stop` with the subject its row was drawn with, every
 * value exactly as the core published it. A row opens its chat beside this one (with ⌘ in front).
 */
import { useState } from "react";
import type { Client } from "@cadrega/client";
import { instanceId, type Conversation } from "@cadrega/contracts";
import { ProviderMark } from "../ModelPicker";
import { cardPreset, NATIVE_PRESETS, presetById, providerEntries, type ProviderPreset } from "../providers";
import { appearanceStore } from "../appearance";
import { modelStore } from "../models";
import { useCell } from "../ui";
import { armAnchor, armControl } from "../surfaces/arming";
import { stopRequest, type StartedRow } from "./data";
import { SectionTitle, StopButton } from "./Section";

/** The colour of an account's mark: its preset, by the chat's account (or the provider's default). */
export type PresetOf = (chatId: string, provider: string | undefined) => ProviderPreset | undefined;

/** The accounts' colours for the started chats' marks (marks.rs `account_preset`). */
export function useAccountPresets(client: Client): PresetOf {
  const prefs = useCell(appearanceStore(client).state).providers;
  const catalog = useCell(modelStore(client).catalog);
  const conversations = useCell(client.conversations);
  const byAccount = new Map(providerEntries(catalog, prefs).map((e) => [e.id, cardPreset(e)]));
  return (chatId, provider) => {
    const chat = conversations.find((c) => c.id === chatId);
    const kind = chat?.provider ?? provider;
    if (!kind) return undefined;
    const account = chat ? instanceId(chat as Pick<Conversation, "provider" | "providerInstanceId">) : `${kind}:default`;
    return byAccount.get(account) ?? presetById(prefs.colors[account]) ?? presetById(NATIVE_PRESETS[kind]);
  };
}

export function StartedRows({
  client,
  rows,
  presetOf,
  rests = false,
  onOpen,
}: {
  client: Pick<Client, "request" | "error">;
  rows: readonly StartedRow[];
  presetOf: PresetOf;
  /** The chat rests (says nothing, or waits for the person): its marks stand still. */
  rests?: boolean;
  onOpen: (id: string, title: string, front: boolean) => void;
}) {
  const t = useT();
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  const stop = async (row: StartedRow) => {
    const request = stopRequest(row);
    if (!request || stopping.has(row.id)) return;
    setStopping((s) => new Set(s).add(row.id));
    try {
      await client.request(request);
    } catch (error) {
      client.error.set(error instanceof Error ? error.message : String(error));
    } finally {
      setStopping((s) => {
        const next = new Set(s);
        next.delete(row.id);
        return next;
      });
    }
  };
  return (
    <>
      {rows.map((row) => {
        const preset = row.provider ? presetOf(row.id, row.provider) : undefined;
        const tone = row.red ? "failed" : row.done ? "done" : row.amber ? "asks" : undefined;
        return (
          <div
            key={row.id}
            className="activity-row is-action act-started"
            data-row-id={row.id}
            data-row-nature="chat"
            data-tone={tone}
            data-working={row.working ? "" : undefined}
            data-breathing={row.working && !rests ? "" : undefined}
            data-done={row.done ? "" : undefined}
            style={row.depth ? { paddingLeft: 16 * Math.min(row.depth, 4) } : undefined}
            {...armAnchor(`job:${row.id}:${JSON.stringify(row.stop)}`)}
          >
            <button type="button" className="activity-row-body" data-row-open="" title={row.word || undefined} onClick={(e) => onOpen(row.id, row.title, e.metaKey)}>
              <span className="act-started-mark" data-account={preset?.id}>
                <span className="orchestra-mark" aria-hidden="true">
                  {row.provider ? <ProviderMark provider={row.provider} tint={preset} /> : null}
                </span>
              </span>
              <span className="activity-label">{row.title}</span>
            </button>
            {row.stop && <StopButton label={t("chat.shared.stopWithValue", { title: row.title })} disabled={stopping.has(row.id)} onClick={() => void stop(row)} data-row-stop="" {...(armControl as Record<`data-${string}`, string>)} />}
          </div>
        );
      })}
    </>
  );
}

/** The section: its title (the counts in its tooltip), the fold, the rows. */
export function StartedSection({
  counts,
  folded,
  onToggleFold,
  children,
}: {
  counts: string;
  folded: boolean;
  onToggleFold: () => void;
  children: React.ReactNode;
}) {
  return (
    <>
      <SectionTitle label="Orchestra" folded={folded} onToggle={onToggleFold} tip={counts || undefined} />
      {!folded && children}
    </>
  );
}

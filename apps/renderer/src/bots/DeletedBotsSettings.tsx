import { useState } from "react";
import type { Client } from "@cadrega/client";
import type { Conversation } from "@cadrega/contracts";
import { useCell } from "../ui";
import { BotMark, lookOf } from "./BotMark";
import { GroupAvatar } from "./GroupAvatar";
import { Button, Group, Row, useSettingsToast } from "../settings/controls";
// The Bot section's sheet comes with this file, which Settings alone loads. BotsSettings.tsx is
// also the Bots' settings store, which every Bot's chat reads (BotTranscript.tsx): a sheet
// imported there would join the first page's (styles/prelude.ts).
import "../settings/bots-settings.css";
import { intlLocale, useT } from "../i18n";

const day = (at: number) => new Date(at).toLocaleDateString(intlLocale(), { day: "numeric", month: "short", year: "numeric" });
/** How long a restored row takes to close (bots-settings.css `st-bt-gone`). */
const CLOSE_MS = 320;
const still = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Deleted Bots and groups, in Settings rather than at the foot of the sidebar's
 * list: newest first, each restored with its chat, folder and sessions. The last
 * group of Settings › Bot, under what BotsSettings.tsx draws.
 */
export function DeletedBotsSettingsPanel({ client }: { client: Client }) {
  const t = useT();
  const toast = useSettingsToast();
  const conversations = useCell(client.conversations);
  const deleted = conversations
    .filter((c) => c.bot && c.botDeletedAt)
    .sort((a, b) => b.botDeletedAt! - a.botDeletedAt!);
  const [restoring, setRestoring] = useState<string | null>(null);
  /** The row of the Bot just restored, closing before the list is read again. */
  const [gone, setGone] = useState<string | null>(null);
  const restore = async (c: Conversation) => {
    setRestoring(c.id);
    try {
      await client.request({ method: "bot.restore", conversationId: c.id });
      if (!still()) {
        setGone(c.id);
        await new Promise((done) => setTimeout(done, CLOSE_MS));
      }
      await client.refresh();
      toast(t("bots.deleted.restoredToast", { name: c.bot!.name || c.title }));
    } catch (error) {
      client.error.set(String(error));
    } finally {
      setRestoring(null);
      setGone(null);
    }
  };
  return (
    <Group title={t("bots.deleted.title")} description={t("bots.deleted.description")}>
      <div data-setting="deleted-bots" className="st-bt-deleted">
        {deleted.length ? (
          deleted.map((c) => {
            const name = c.bot!.name || c.title;
            return (
              <Row
                key={c.id}
                className={gone === c.id ? "is-gone" : undefined}
                leading={c.group ? <GroupAvatar conversations={conversations} members={c.group.members} size={32} /> : <BotMark look={lookOf(c.bot!)} size={32} />}
                title={name}
                description={t("bots.deleted.deletedOn", { kind: c.group ? t("bots.deleted.groupKind") : c.bot!.label || t("bots.deleted.botKind"), date: day(c.botDeletedAt!) })}
                control={
                  <Button variant="secondary" disabled={restoring === c.id} aria-label={t("bots.deleted.restoreAria", { name })} onClick={() => void restore(c)}>
                    {restoring === c.id ? t("bots.deleted.restoring") : t("bots.deleted.restore")}
                  </Button>
                }
              />
            );
          })
        ) : (
          <div className="st-bt-empty">
            <b>{t("bots.deleted.emptyTitle")}</b>
            <span>{t("bots.deleted.emptyBody")}</span>
          </div>
        )}
      </div>
    </Group>
  );
}

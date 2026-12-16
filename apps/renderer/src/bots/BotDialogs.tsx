import { useEffect, useRef, useState } from "react";
import { Cell, type Client } from "@cadrega/client";
import type { Conversation } from "@cadrega/contracts";
import { useCell } from "../ui";
import { Confirm } from "./BotPanel";
import { useT } from "../i18n";

/** The row menu's "Rinomina Bot" and "Elimina": one dialog at a time, over the app. */
export const botRename = new Cell<string | null>(null);
export const botDelete = new Cell<string | null>(null);

export function BotDialogs({ client, conversations }: { client: Client; conversations: Conversation[] }) {
  const renameId = useCell(botRename),
    deleteId = useCell(botDelete);
  const renaming = conversations.find((c) => c.id === renameId);
  const deleting = conversations.find((c) => c.id === deleteId);
  return (
    <>
      {renaming?.bot && <RenameBot key={renaming.id} client={client} conversation={renaming} />}
      {deleting?.bot && <DeleteBot key={deleting.id} client={client} conversation={deleting} />}
    </>
  );
}

function RenameBot({ client, conversation: c }: { client: Client; conversation: Conversation }) {
  const t = useT();
  const [name, setName] = useState(c.bot!.name || c.title);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    requestAnimationFrame(() => input.current?.select());
  }, []);
  const close = () => botRename.set(null);
  const save = async () => {
    const value = name.trim();
    if (!value || value === c.bot!.name) return close();
    setBusy(true);
    try {
      await client.request({ method: "bot.update", conversationId: c.id, patch: { name: value } });
      await client.refresh();
      close();
    } catch (e) {
      client.error.set(String(e));
      setBusy(false);
    }
  };
  const label = c.group ? t("bots.rename.chatTitle") : t("bots.rename.botTitle");
  return (
    <div
      className="cx-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <form
        className="cx-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={label}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            close();
          }
        }}
      >
        <h2>{label}</h2>
        <input
          ref={input}
          type="text"
          aria-label={c.group ? t("bots.group.nameLabel") : t("bots.nameLabel")}
          value={name}
          maxLength={160}
          autoFocus
          onChange={(e) => setName(e.target.value)}
        />
        <div className="cx-dialog-actions">
          <button type="button" onClick={close}>
            {t("common.cancel")}
          </button>
          <button type="submit" className="is-primary" disabled={busy || !name.trim()}>
            {t("common.save")}
          </button>
        </div>
      </form>
    </div>
  );
}

function DeleteBot({ client, conversation: c }: { client: Client; conversation: Conversation }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const close = () => botDelete.set(null);
  return (
    <Confirm
      icon="trash"
      title={t("bots.delete.title", { name: c.bot!.name || c.title })}
      body={
        c.group
          ? t("bots.delete.groupBody")
          : t("bots.delete.botBody")
      }
      action={busy ? t("bots.delete.deleting") : t("common.delete")}
      busy={busy}
      onCancel={close}
      onConfirm={async () => {
        setBusy(true);
        try {
          await client.request({ method: "bot.delete", conversationId: c.id });
          await client.refresh();
          close();
        } catch (e) {
          client.error.set(String(e));
          setBusy(false);
          close();
        }
      }}
    />
  );
}

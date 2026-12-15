import { useT } from "./i18n";
import { useEffect, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import type { Conversation } from "@cadrega/contracts";
import { renameRequest, titleRename, useChatMenuItems } from "./ChatMenu";
import { CxMenu } from "./CxMenu";
import { retitleRequest } from "./retitleState";
import { retitleChat } from "./retitleRequest";
import { Icon, useCell } from "./ui";

// Its own module, apart from ChatMenu.tsx: the sidebar's row menu (Sidebar.tsx) imports
// ChatMenu.tsx and only sets `renameRequest`; the request that renames lives here, mounted by the
// app and by the overlay page, never in the code a paired Computer's composer page reaches
// (packages/connect/src/helper-table.test.ts). The header's title is here for the same reason: it
// is where the chat in front is renamed in place (`titleRename`).

/** "Rinomina": the chat's title in a field, saved on Invio. */
export function RenameDialog({
  client,
  conversations,
}: {
  client: Client;
  conversations: Conversation[];
}) {
  const t = useT();
  const id = useCell(renameRequest);
  const conversation = conversations.find((c) => c.id === id);
  // «Rigenera titolo» from a menu: sent from here, with the rename's request (retitleState.ts).
  const retitle = useCell(retitleRequest);
  useEffect(() => {
    if (!retitle) return;
    retitleRequest.set(null);
    void retitleChat(client, retitle);
  }, [retitle, client]);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!conversation) return;
    setTitle(conversation.title);
    requestAnimationFrame(() => input.current?.select());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation?.id]);
  useEffect(() => {
    if (id && !conversation) renameRequest.set(null);
  }, [id, conversation]);
  if (!conversation) return null;
  const close = () => renameRequest.set(null);
  const save = async () => {
    const value = title.trim();
    if (!value || value === conversation.title) return close();
    setBusy(true);
    try {
      await client.request({
        method: "conversation.rename",
        conversationId: conversation.id,
        title: value,
      });
      await client.refresh();
      close();
    } catch (error) {
      client.error.set(String(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className="cx-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <form
        className="cx-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t("chat.renameDialog.renameChat")}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close();
          }
        }}
      >
        <h2>{t("chat.renameDialog.renameChat")}</h2>
        <input
          ref={input}
          type="text"
          aria-label={t("chat.renameDialog.chatTitle")}
          value={title}
          maxLength={200}
          autoFocus
          onChange={(event) => setTitle(event.target.value)}
        />
        <div className="cx-dialog-actions">
          <button type="button" onClick={close}>
            {t("chat.shared.cancel")}
          </button>
          <button
            type="submit"
            className="is-primary"
            disabled={busy || !title.trim()}
          >
            {t("chat.shared.save")}
          </button>
        </div>
      </form>
    </div>
  );
}

/**
 * The chat's title in its header: a pill as wide as its text and its chevron, so the row beside it
 * still moves the window. A press opens the chat's menu under its left edge, like Codex's on the
 * press, not the release; «Rinomina» there, or ⌥⌘R, puts the title in a field in the pill's place
 * (`titleRename`).
 */
export function ChatTitle({
  client,
  conversation,
  onSelect,
}: {
  client: Client;
  conversation: Conversation;
  onSelect: (id: string) => void;
}) {
  const t = useT();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const renaming = useCell(titleRename) === conversation.id;
  const items = useChatMenuItems(client, conversation, onSelect, !!anchor, () => titleRename.set(conversation.id));
  // Another chat in front: the title that was being renamed is left as it was.
  useEffect(() => () => {
    if (titleRename.get() === conversation.id) titleRename.set(null);
  }, [conversation.id]);
  if (renaming) return <TitleField client={client} conversation={conversation} />;
  return (
    <>
      <button
        type="button"
        className={`pane-title-pill ${anchor ? "is-open" : ""}`}
        aria-label={t("chat.renameDialog.chatActions", { title: conversation.title })}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        onPointerDown={(event) => {
          if (event.button !== 0 || event.ctrlKey) return;
          event.stopPropagation();
          const el = event.currentTarget;
          setAnchor((a) => (a ? null : el));
        }}
        onClick={(event) => {
          event.stopPropagation();
          // A click from the keyboard: the pointer already opened it otherwise.
          if (event.detail === 0) setAnchor(anchor ? null : event.currentTarget);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setAnchor(event.currentTarget);
          }
        }}
      >
        <span className="pane-title-text">{conversation.title}</span>
        <Icon name="down" className="pane-title-chevron" />
      </button>
      {anchor && (
        <CxMenu
          anchor={anchor}
          items={items}
          width={280}
          align="start"
          offset={5.5}
          label={t("chat.shared.chatActions")}
          onClose={() => setAnchor(null)}
        />
      )}
    </>
  );
}

/**
 * The title in a field, in its pill's place, selected whole: Invio saves it when it says a title,
 * and another than the chat had (RenameDialog's `save`); Esc, or the focus going elsewhere, leaves
 * the title as it was.
 */
function TitleField({ client, conversation }: { client: Client; conversation: Conversation }) {
  const t = useT();
  const [title, setTitle] = useState(conversation.title);
  const input = useRef<HTMLInputElement>(null);
  // Closed once: Invio blurs the field too, and must not be read as leaving it.
  const done = useRef(false);
  useEffect(() => {
    // After the menu that asked for it has given the focus back to its trigger.
    const frame = requestAnimationFrame(() => {
      input.current?.focus({ preventScroll: true });
      input.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const close = () => {
    if (done.current) return;
    done.current = true;
    if (titleRename.get() === conversation.id) titleRename.set(null);
  };
  const save = () => {
    const value = title.trim();
    if (done.current) return;
    close();
    if (!value || value === conversation.title) return;
    void client
      .request({ method: "conversation.rename", conversationId: conversation.id, title: value })
      .then(() => client.refresh())
      .catch((error) => client.error.set(String(error)));
  };
  return (
    <input
      ref={input}
      type="text"
      className="pane-title-rename"
      aria-label={t("chat.renameDialog.chatTitle")}
      value={title}
      maxLength={200}
      // As wide as what it says and room to type more (runtime.css keeps it between 240 and 640,
      // and inside the column).
      style={{ width: `calc(${Math.max(title.length, 1)}ch + 92px)` }}
      onChange={(event) => setTitle(event.target.value)}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        // The field's keys are its own: none is a shortcut of the window's while it is typed in.
        if (!event.metaKey && !event.ctrlKey) event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") {
          event.preventDefault();
          save();
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
      onBlur={close}
    />
  );
}

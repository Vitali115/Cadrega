import { useT } from "./i18n";
import { useEffect, useId, useRef, useState, type ClipboardEvent, type ReactNode } from "react";
import type { Cell, Client } from "@cadrega/client";
import { laterOf, SIDEBAR_LATER_NOTE, SIDEBAR_REFUSAL_WORDS, type Conversation } from "@cadrega/contracts";
import { noteRequest, remindRequest } from "./laterMenu";
import { sidebarStore } from "./sidebarState";
import { laterCustom, laterPresets } from "./sidebarView";
import { useCell } from "./ui";

// Its own module, as RenameDialog.tsx: the menus (ChatMenu.tsx) only set the requests; the forms
// are mounted by the app and by the overlay page.

/** «Scegli…»'s day as the field shows it: «gg/mm». */
const dayWords = (at: number) => {
  const d = new Date(at);
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
};
/** «Scegli…»'s time as the field shows it: «9:00», «18:30». */
const timeWords = (at: number) => {
  const d = new Date(at);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
};
/** The preset «Scegli…» starts from when the chat has no reminder to come: the menu's «Domani». */
const START_PRESET = "at:tomorrow:09:00";
/** What «Scegli…» starts from: the reminder still to come, or the menu's «Domani». */
export function remindStart(until: number | undefined, now: number) {
  const presets = laterPresets(now);
  const at = until !== undefined && until > now ? until : (presets.find((p) => p.id === START_PRESET) ?? presets[0]!).until;
  return { day: dayWords(at), time: timeWords(at) };
}

/** Lines pasted into a note, as one line: each break and the spaces round it become one space. */
export const oneLine = (text: string) => text.replace(/\s*[\r\n\u2028\u2029]+\s*/g, " ");

/**
 * A note is one line (`laterNote`), and a text field would glue pasted lines together («riga
 * unoriga due»): what is pasted with breaks goes in as one line, where the selection was.
 */
function pasteOneLine(event: ClipboardEvent<HTMLInputElement>, set: (value: string) => void) {
  const text = event.clipboardData.getData("text/plain");
  if (!/[\r\n\u2028\u2029]/.test(text)) return;
  event.preventDefault();
  const field = event.currentTarget;
  field.setRangeText(oneLine(text), field.selectionStart ?? field.value.length, field.selectionEnd ?? field.value.length, "end");
  set(field.value.slice(0, SIDEBAR_LATER_NOTE));
}

/**
 * The chat a request names, while it is listed, once the sidebar's arrangement is in this page (the
 * overlay's page reads it when a form first opens there); a request for a chat that is gone lets go.
 */
function useRequested(client: Client, cell: Cell<string | null>, conversations: readonly Conversation[]) {
  const id = useCell(cell);
  const store = sidebarStore(client),
    ready = useCell(store.ready);
  const conversation = conversations.find((c) => c.id === id);
  useEffect(() => {
    if (id) void store.load();
  }, [store, id]);
  useEffect(() => {
    if (id && !conversation) cell.set(null);
  }, [cell, id, conversation]);
  return ready ? conversation : undefined;
}

/** The app's dialog (RenameDialog's): closed by Annulla, Esc or a press beside it; sent with Invio. */
function Dialog({ label, onClose, onSubmit, children }: { label: string; onClose: () => void; onSubmit: () => void; children: ReactNode }) {
  const t = useT();
  return (
    <div
      className="cx-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <form
        className="cx-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={label}
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <h2>{label}</h2>
        {children}
        <div className="cx-dialog-actions">
          <button type="button" onClick={onClose}>
            {t("chat.shared.cancel")}
          </button>
          <button type="submit" className="is-primary">
            {t("chat.shared.save")}
          </button>
        </div>
      </form>
    </div>
  );
}

/**
 * «Ricordamelo › Scegli…»: a day («gg/mm») and a time («hh:mm») the person writes, and the note.
 * Checked on Invio by the shared logic (`laterCustom`): a day that does not exist, or a moment
 * already past, is said beside its field, which takes the focus again; nothing is sent. Sent, the
 * chat is saved with its reminder (`chat.remind`) and its note (`chat.later.note`).
 */
export function RemindDialog({ client, conversations }: { client: Client; conversations: Conversation[] }) {
  const t = useT();
  const conversation = useRequested(client, remindRequest, conversations);
  const store = sidebarStore(client);
  const [day, setDay] = useState("");
  const [time, setTime] = useState("");
  const [note, setNote] = useState("");
  // What is wrong: a field the person wrote, or the save itself, refused (no field).
  const [problem, setProblem] = useState<{ field?: "day" | "time"; error: string } | null>(null);
  const dayField = useRef<HTMLInputElement>(null),
    timeField = useRef<HTMLInputElement>(null);
  const said = useId();
  useEffect(() => {
    if (!conversation) return;
    const saved = laterOf(store.state.get(), conversation.id);
    const start = remindStart(saved?.until, Date.now());
    setDay(start.day);
    setTime(start.time);
    setNote(saved?.note ?? "");
    setProblem(null);
    requestAnimationFrame(() => dayField.current?.select());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation?.id]);
  if (!conversation) return null;
  const close = () => remindRequest.set(null);
  const save = () => {
    const answer = laterCustom(day, time, Date.now());
    if ("error" in answer) {
      setProblem(answer);
      (answer.field === "day" ? dayField : timeField).current?.focus();
      return;
    }
    // Refused (the chat archived meanwhile, 500 already saved): said here, in the core's words, and
    // the form stays as written.
    const refused = store.remind(conversation.id, answer.until, false);
    if (refused) {
      setProblem({ error: SIDEBAR_REFUSAL_WORDS[refused] });
      return;
    }
    // Saved by now: its note as written (a note unchanged changes nothing and sends nothing).
    store.setLaterNote(conversation.id, note);
    close();
  };
  const field = (which: "day" | "time") =>
    problem?.field === which ? { "aria-invalid": true as const, "aria-describedby": said } : {};
  return (
    <Dialog label={t("chat.shared.remindMe")} onClose={close} onSubmit={save}>
      <p className="cx-later-chat">{conversation.title}</p>
      <div className="cx-later-when">
        <label className="cx-field">
          <span>{t("sidebar.laterDialog.day")}</span>
          <input
            ref={dayField}
            type="text"
            inputMode="numeric"
            placeholder={t("sidebar.laterDialog.dayFormat")}
            autoComplete="off"
            spellCheck={false}
            value={day}
            autoFocus
            {...field("day")}
            onChange={(event) => {
              setDay(event.target.value);
              if (problem?.field === "day") setProblem(null);
            }}
          />
        </label>
        <label className="cx-field">
          <span>{t("chat.shared.time")}</span>
          <input
            ref={timeField}
            type="text"
            inputMode="numeric"
            placeholder="hh:mm"
            autoComplete="off"
            spellCheck={false}
            value={time}
            {...field("time")}
            onChange={(event) => {
              setTime(event.target.value);
              if (problem?.field === "time") setProblem(null);
            }}
          />
        </label>
      </div>
      {problem && (
        <p id={said} className="cx-field-error" role="alert">
          {problem.error}
        </p>
      )}
      <label className="cx-field">
        <span>{t("sidebar.laterDialog.note")}</span>
        <input type="text" placeholder={t("sidebar.laterDialog.whyYoureComingBackToThis")} maxLength={SIDEBAR_LATER_NOTE} value={note} onChange={(event) => setNote(event.target.value)} onPaste={(event) => pasteOneLine(event, setNote)} />
      </label>
    </Dialog>
  );
}

/** «Nota…»: a saved chat's one line on why it was saved; empty takes it away (`chat.later.note`). */
export function NoteDialog({ client, conversations }: { client: Client; conversations: Conversation[] }) {
  const t = useT();
  const conversation = useRequested(client, noteRequest, conversations);
  const store = sidebarStore(client);
  const [note, setNote] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!conversation) return;
    setNote(laterOf(store.state.get(), conversation.id)?.note ?? "");
    requestAnimationFrame(() => input.current?.select());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation?.id]);
  if (!conversation) return null;
  const close = () => noteRequest.set(null);
  const save = () => {
    store.setLaterNote(conversation.id, note);
    close();
  };
  return (
    <Dialog label={t("sidebar.laterDialog.note")} onClose={close} onSubmit={save}>
      <p className="cx-later-chat">{conversation.title}</p>
      <input ref={input} type="text" aria-label={t("sidebar.laterDialog.chatNote")} placeholder={t("sidebar.laterDialog.whyYoureComingBackToThis")} maxLength={SIDEBAR_LATER_NOTE} value={note} autoFocus onChange={(event) => setNote(event.target.value)} onPaste={(event) => pasteOneLine(event, setNote)} />
    </Dialog>
  );
}

/** Both forms, where the app mounts its dialogs. */
export function LaterDialogs({ client, conversations }: { client: Client; conversations: Conversation[] }) {
  return (
    <>
      <RemindDialog client={client} conversations={conversations} />
      <NoteDialog client={client} conversations={conversations} />
    </>
  );
}

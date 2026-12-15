/**
 * One file, read-only or editable in place: a single file item in the shared
 * viewer (ReviewCodeView), so a file shows with the same rows, colours and
 * worker cache as a diff of it. Editing loads Pierre's editor on first use; the
 * edited file is highlighted on the main thread (Pierre's design), the rest of
 * the app keeps using the workers.
 */
import { useCallback, useMemo, useRef, useState, type CSSProperties, type Ref } from "react";
import type { CodeViewItem, FileContents } from "@pierre/diffs";
import type { CodeViewHandle, CodeViewItemEditCompleteHandler } from "@pierre/diffs/react";
import type {
  Editor,
  EditorChangeEvent,
  EditorType,
  EditCompletionDecision,
  FileEditCompleteEvent,
} from "@pierre/diffs/edit";
import { useT } from "../i18n";
import { ReviewCodeView } from "./ReviewCodeView";
import { settleFileEdit, toFileItem } from "./pierre";

export { EditBoundary, clearEditState, loadEditModule, useEditState } from "./EditBoundary";

export interface FileSurfaceProps {
  /** Name (for the language), contents and a content cache key (pierre.ts codeFile). */
  file: FileContents;
  /** Edit in place. Ignored while the file is read-only. */
  editable?: boolean;
  /** The read stopped early: editing would save a cut file. */
  truncated?: boolean;
  /** Not text: nothing to show or edit. */
  binary?: boolean;
  /** Read-only for another reason (the core said so). */
  readOnly?: boolean;
  /** Keeps the draft, undo history and selections across edit sessions. */
  editStateKey?: string;
  /** Every change while editing; for dirty state and drafts, never fed back as `file`. */
  onEditChange?(event: EditorChangeEvent<"file", undefined, undefined>): void;
  /**
   * An edit session ended (editing turned off, another file, or the surface
   * went away). Accept to keep the text (the default), reject to go back to
   * `file`. A session that left the text as it was always settles as a reject.
   */
  onEditComplete?(event: FileEditCompleteEvent<undefined, undefined>): EditCompletionDecision | void;
  /** The editor instance of a session, for save shortcuts and undo buttons. */
  onEditorAttach?(editor: Editor<"file", undefined, undefined>): void;
  /** A file header above the code (the File tab has its own). */
  header?: boolean;
  wrap?: boolean;
  /** Text size and row pitch instead of the shared ones (ReviewCodeView surface.metrics). */
  metrics?: { fontSize: number; lineHeight: number };
  onReady?(timing: { poolMs: number; primedMs: number; readyMs: number }): void;
  className?: string;
  style?: CSSProperties;
  ref?: Ref<CodeViewHandle<undefined, undefined>>;
}

export function FileSurface({
  file,
  editable = false,
  truncated = false,
  binary = false,
  readOnly = false,
  editStateKey,
  onEditChange,
  onEditComplete,
  onEditorAttach,
  header = false,
  wrap = false,
  metrics,
  onReady,
  className,
  style,
  ref,
}: FileSurfaceProps) {
  const t = useT();
  // Accepted edits live here until the owner passes a new file (a save, a reload).
  const [accepted, setAccepted] = useState<{ from: FileContents; file: FileContents }>();
  const current = accepted?.from === file ? accepted.file : file;
  const canEdit = editable && !readOnly && !truncated && !binary;
  // Each file shows read-only first, highlighted by the workers; the edit
  // session starts on top of those rows once they are painted, instead of
  // highlighting the whole file on the main thread before anything shows. The
  // viewer below is keyed by the name, so another file starts over (skeleton,
  // priming, then editing) and `shownFor` still names the previous one.
  const [shownFor, setShownFor] = useState<string>();
  const items = useMemo(
    () => [toFileItem(current, { id: "file", edit: canEdit && shownFor === current.name })],
    [current, canEdit, shownFor],
  );
  // The owner's file each item file came from: a session can end after the
  // owner has moved on (the old viewer unmounts after the new render), and its
  // text must not be installed over the new file.
  const ownerOf = useRef(new WeakMap<FileContents, FileContents>());
  ownerOf.current.set(current, file);

  const latest = useRef({ onEditChange, onEditComplete, onEditorAttach, editStateKey, file });
  latest.current = { onEditChange, onEditComplete, onEditorAttach, editStateKey, file };
  // Created once: the editor reads its options when a session starts, and a new
  // object would not reach it anyway.
  const editorOptions = useMemo(
    () => ({
      // Electron's clipboard, which the editor's own paste path cannot read.
      clipboard: { readText: () => navigator.clipboard.readText() },
      onAttach: (editor: Editor<EditorType, undefined, undefined>) =>
        latest.current.onEditorAttach?.(editor as Editor<"file", undefined, undefined>),
    }),
    [],
  );
  const getEditStateKey = useCallback(() => latest.current.editStateKey, []);
  const onItemEditChange = useCallback(
    (event: EditorChangeEvent<"file" | "file-diff", undefined, undefined>) =>
      latest.current.onEditChange?.(event as EditorChangeEvent<"file", undefined, undefined>),
    [],
  );
  const onItemEditComplete = useCallback<CodeViewItemEditCompleteHandler<undefined, undefined>>(
    (event, item, nextItem) => {
      const done = event as FileEditCompleteEvent<undefined, undefined>;
      const asked = latest.current.onEditComplete?.(done) ?? "accept";
      // nextItem.file is the event's file, the object Pierre installs on accept.
      const next = (nextItem as CodeViewItem<undefined>).type === "file" ? (nextItem as { file: FileContents }).file : done.file;
      const decision = settleFileEdit(next, done.originalFile, asked);
      const from = item.type === "file" ? ownerOf.current.get(item.file) : undefined;
      if (decision === "accept" && from === latest.current.file) setAccepted({ from, file: next });
      return decision;
    },
    [],
  );

  if (binary)
    return (
      <div className={`code-surface${className ? ` ${className}` : ""}`} style={style}>
        <div className="code-notice">{t("code.surface.binaryNotice")}</div>
      </div>
    );
  return (
    <div className={`code-surface${className ? ` ${className}` : ""}`} style={style}>
      {truncated && (
        <div className="code-notice">{t("code.surface.truncatedNotice")}</div>
      )}
      <ReviewCodeView
        key={current.name}
        ref={ref}
        items={items}
        surface={{ header, wrap, separators: "simple", metrics }}
        editable={canEdit}
        editorOptions={editorOptions}
        getEditStateKey={getEditStateKey}
        onItemEditChange={onItemEditChange}
        onItemEditComplete={onItemEditComplete}
        onReady={(timing) => {
          setShownFor(current.name);
          onReady?.(timing);
        }}
      />
    </div>
  );
}

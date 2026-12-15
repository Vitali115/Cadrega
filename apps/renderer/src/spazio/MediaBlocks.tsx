import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { Client } from "@cadrega/client";
import { formatBytes, type Attachment, type SpazioBlock, type SpazioImage, type SpazioOp } from "@cadrega/contracts";
import { Composer } from "../Composer";
import { useT } from "../i18n";
import { useCell } from "../ui";
import { imagineStore } from "../imagine/store";
import { fullURL } from "../imagine/media";
import { Making, useImagineComposer, useProgress } from "../imagine/ImaginePage";
import { SpIcon } from "./SpazioUI";

type Update = Omit<Extract<SpazioOp, { op: "update" }>, "op" | "id">;

/**
 * An Immagine block: its photos side by side, and below them Immagini's own
 * composer, the chat input that makes images (imagine/ImaginePage.tsx). Empty,
 * the block is that composer: a prompt makes photos in Immagini, the «+»
 * attaches them. Made, «Modifica» opens it again on the photos, to go on as
 * Immagini's viewer does. The photos made stay in Immagini's library too.
 */
export function ImageBlock({
  client,
  block,
  caption,
  onUpdate,
}: {
  client: Client;
  block: SpazioBlock;
  /** The caption, edited as the page's text is (PageView's Editable). */
  caption: ReactNode;
  onUpdate: (change: Update) => void;
}) {
  const t = useT();
  const store = imagineStore(client);
  const generations = useCell(store.generations);
  useEffect(() => void store.load(), [store]);
  const images = block.images ?? [];
  const pending = block.generationId ? generations.find((g) => g.id === block.generationId) : undefined;
  const progress = useProgress(pending);
  const [editing, setEditing] = useState(false);
  const [failed, setFailed] = useState<{ kind: "cancelled" | "failed" } | { kind: "custom"; message: string } | null>(null);
  // A generation that ends puts its photos in the block, once.
  const settled = useRef<string | null>(null);
  useEffect(() => {
    if (!pending || pending.status === "running" || settled.current === pending.id) return;
    settled.current = pending.id;
    if (pending.status === "done" && pending.outputs.length) {
      setFailed(null);
      onUpdate({ images: pending.outputs.slice(0, 8).map((o) => ({ id: o.id, kind: "output" as const, name: o.name })), generationId: "" });
    } else {
      setFailed(
        pending.status === "cancelled"
          ? { kind: "cancelled" }
          : pending.error
            ? { kind: "custom", message: pending.error }
            : { kind: "failed" },
      );
      onUpdate({ generationId: "" });
    }
  }, [pending?.id, pending?.status]);

  const imagine = useImagineComposer(client, {
    draftKey: `spazio:${block.id}`,
    placeholder: images.length ? t("spazio.image.editPlaceholder") : t("spazio.image.createPlaceholder"),
    variant: images.length ? "edit" : "page",
    compact: true,
    onGenerate: async (prompt: string, files: Attachment[]) => {
      setFailed(null);
      // Photos without words are placed as they are; words make new ones in Immagini.
      if (!prompt.trim()) {
        if (files.length) onUpdate({ images: files.slice(0, 8).map(fromAttachment) });
        setEditing(false);
        return;
      }
      const sources = files.length ? files.map((f) => f.id) : editing ? images.map((m) => m.id) : [];
      const g = await store.generate({ prompt, settings: store.settings.get(), sources });
      onUpdate({ generationId: g.id, prompt });
      setEditing(false);
    },
  });

  const generating = !!block.generationId;
  const composing = (!images.length && !generating) || editing;
  // The side handles: the photos narrower or wider, centred, from 120 px to the
  // whole column. The width is saved once, when the handle is let go.
  const frame = useRef<HTMLDivElement>(null);
  const [dragged, setDragged] = useState<number | null>(null);
  const width = dragged ?? block.width ?? 1;
  const resize = (side: -1 | 1) => (e: ReactPointerEvent<HTMLSpanElement>) => {
    const column = frame.current?.parentElement?.getBoundingClientRect().width;
    if (!column || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX,
      startWidth = width * column;
    let latest = width;
    const move = (ev: PointerEvent) => {
      latest = Math.max(120, Math.min(column, startWidth + side * (ev.clientX - startX) * 2)) / column;
      setDragged(latest);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("spz-resizing");
      setDragged(null);
      const value = Math.round(latest * 1000) / 1000;
      if (Math.abs(value - (block.width ?? 1)) > 0.002) onUpdate({ width: value });
    };
    document.body.classList.add("spz-resizing");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return (
    <div className={`spz-image ${images.length ? "has-images" : ""}`}>
      {images.length > 0 && (
        <div
          ref={frame}
          className={`spz-image-grid n-${Math.min(images.length, 4)} ${dragged !== null ? "is-resizing" : ""}`}
          style={width < 1 ? { width: `${width * 100}%` } : undefined}
        >
          <span className="spz-image-handle is-left" aria-hidden="true" onPointerDown={resize(-1)} />
          <span className="spz-image-handle is-right" aria-hidden="true" onPointerDown={resize(1)} />
          {images.map((m) => (
            <figure key={m.id} className="spz-image-frame">
              <img src={fullURL(client, m.id)} alt={block.text || m.name || ""} draggable={false} decoding="async" />
              {generating && <Making progress={progress} />}
            </figure>
          ))}
          <div className="spz-image-tools">
            <button type="button" className="spz-image-tool" onClick={() => setEditing((v) => !v)}>
              <SpIcon name="pencil" size={15} />
              {editing ? t("common.close") : t("common.edit")}
            </button>
            {images.length === 1 && (
              <a className="spz-image-tool" href={fullURL(client, images[0]!.id)} download={images[0]!.name || t("spazio.image.defaultFilename")}>
                <SpIcon name="download" size={15} />
                {t("spazio.action.download")}
              </a>
            )}
          </div>
        </div>
      )}
      {!images.length && generating && (
        <div className="spz-image-making">
          <Making progress={progress} />
        </div>
      )}
      {failed && (
        <div className="spz-image-error">
          {failed.kind === "custom" ? failed.message : failed.kind === "cancelled" ? t("spazio.image.cancelled") : t("spazio.image.failed")}
        </div>
      )}
      {composing && (
        <div className="spz-image-compose" onKeyDown={(e) => e.stopPropagation()}>
          <Composer client={client} cwd="" onCreated={async () => {}} imagine={imagine} />
        </div>
      )}
      {images.length > 0 && <div className="spz-image-caption">{caption}</div>}
    </div>
  );
}

const fromAttachment = (a: Attachment): SpazioImage => ({ id: a.id, kind: "attachment", name: a.name });

/** A File block: the attachment's name and size; a click downloads it. */
export function FileBlock({ client, block }: { client: Client; block: SpazioBlock }) {
  const t = useT();
  const file = block.file;
  if (!file) return <div className="spz-file is-missing">{t("spazio.file.unavailable")}</div>;
  return (
    <a className="spz-file" href={fullURL(client, file.id)} download={file.name} data-tip={t("spazio.action.download")}>
      <span className="spz-file-icon">
        <SpIcon name="attach" size={17} />
      </span>
      <span className="spz-file-name">{file.name}</span>
      <span className="spz-file-size">{formatBytes(file.size)}</span>
    </a>
  );
}

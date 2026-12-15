import { useT } from "./i18n";
import { useEffect, useState, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Attachment } from "@cadrega/contracts";
import { Client } from "@cadrega/client";
import { Icon } from "./ui";
import { openImage } from "./media/viewer";
import { inOtherWindow } from "./inWindow";
import { useFrontOnly } from "./composerSession";
export type DraftAttachment = Attachment & {
  loading?: boolean;
  fingerprint?: string;
  /** Known for the images agents read and make: their space is kept before they load. */
  width?: number;
  height?: number;
};
const isViewable = (type: string) => /^image\/(png|jpeg|gif|webp)$/.test(type);
export const fileSize = (size: number) =>
  size >= 1048576
    ? `${(size / 1048576).toFixed(1)} MB`
    : `${Math.max(1, Math.round(size / 1024))} KB`;
export function Attachments({
  files,
  client,
  onRemove,
  after,
}: {
  files: DraftAttachment[];
  client: Client;
  onRemove?: (id: string) => void;
  /** In the same row after the files (Artefatti v3: the artifacts, ArtifactTile.tsx). */
  after?: ReactNode;
}) {
  const t = useT();
  const [preview, setPreview] = useState<Attachment | null>(null),
    [content, setContent] = useState<string | null>(null),
    [missing, setMissing] = useState<ReadonlySet<string>>(new Set());
  const dialog = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLElement | null>(null);
  // The preview is portalled over the page: a composer footer's closes when the footer leaves
  // the front, and shows nothing out of it (composerSession.ts).
  const front = useFrontOnly(() => setPreview(null));
  const open = (file: Attachment) => {
    trigger.current = document.activeElement as HTMLElement;
    setPreview(file);
  };
  useEffect(() => {
    setContent(null);
    if (!preview) return;
    const controller = new AbortController();
    const text =
      /^(text\/|application\/(json|xml))/.test(preview.type) ||
      /\.(md|txt|ts|tsx|js|jsx|py|rs|css|html|csv|log|yaml|yml|json)$/i.test(
        preview.name,
      );
    if (text && preview.size <= 1024 * 1024)
      void fetch(client.transport.attachmentURL!(preview.id), {
        signal: controller.signal,
      })
        .then((r) => {
          if (!r.ok) throw new Error(t("composer.attachments.previewUnavailable"));
          return r.text();
        })
        .then(setContent)
        .catch((e) => {
          if (!controller.signal.aborted) setContent(String(e));
        });
    const key = (e: KeyboardEvent) => {
      if (e.key === "Tab" && dialog.current) {
        const controls = [
          ...dialog.current.querySelectorAll<HTMLElement>("button,a[href]"),
        ];
        if (e.shiftKey && document.activeElement === controls[0]) {
          e.preventDefault();
          controls.at(-1)?.focus();
        } else if (!e.shiftKey && document.activeElement === controls.at(-1)) {
          e.preventDefault();
          controls[0]?.focus();
        }
      }
      if (e.key === "Escape") {
        e.stopImmediatePropagation();
        setPreview(null);
      }
    };
    document.addEventListener("keydown", key, true);
    return () => {
      controller.abort();
      trigger.current?.focus({ preventScroll: true });
      document.removeEventListener("keydown", key, true);
    };
  }, [preview, client]);
  return (
    <>
      <div className="attachment-list">
        {files.map((file) => {
          const image = /^image\/(png|jpeg|gif|webp)$/.test(file.type),
            url = !file.loading
              ? client.transport.attachmentURL?.(file.id)
              : undefined;
          return (
            <div
              key={file.id}
              className={`attachment-card ${file.loading ? "is-loading" : ""}`}
            >
              {image && url && missing.has(file.id) ? (
                <div
                  className="attachment-preview is-missing"
                  style={
                    file.width && file.height
                      ? { aspectRatio: `${file.width} / ${file.height}` }
                      : undefined
                  }
                  title={file.name}
                >
                  {t("composer.attachments.imageUnavailable")}
                </div>
              ) : image && url ? (
                <button
                  type="button"
                  className="attachment-preview"
                  aria-label={t("composer.attachments.preview", { name: file.name })}
                  style={
                    file.width && file.height
                      ? { aspectRatio: `${file.width} / ${file.height}` }
                      : undefined
                  }
                  onClick={(event) => {
                    // Another Computer's page inside this Mac's window: the window's viewer is
                    // not opened for it (`overlay.open` is not served there); the page's own
                    // preview shows the image, read by `attachments.file` as the chip itself.
                    if (inOtherWindow()) return open(file);
                    // Images open Codex's viewer, among the other images of the list.
                    const images = files.filter(
                      (f) =>
                        !f.loading && isViewable(f.type) && !missing.has(f.id),
                    );
                    openImage({
                      images,
                      index: images.indexOf(file),
                      from: event.currentTarget.querySelector("img"),
                    });
                  }}
                >
                  <img
                    src={url}
                    alt={file.name}
                    data-media-id={file.id}
                    draggable={false}
                    decoding="async"
                    onError={() =>
                      setMissing((ids) => new Set(ids).add(file.id))
                    }
                  />
                </button>
              ) : (
                <button
                  type="button"
                  className="attachment-file"
                  aria-label={t("composer.attachments.preview", { name: file.name })}
                  disabled={file.loading}
                  onClick={() => open(file)}
                >
                  <Icon name="file" />
                  <span className="file-meta">
                    <span>{file.name}</span>
                    <small>
                      {file.loading
                        ? t("composer.attachments.adding")
                        : `${file.name.split(".").at(-1)?.toUpperCase()} · ${fileSize(file.size)}`}
                    </small>
                  </span>
                </button>
              )}
              {onRemove && (
                <button
                  type="button"
                  className="attachment-remove"
                  aria-label={t("composer.attachments.remove", { name: file.name })}
                  onClick={() => onRemove(file.id)}
                >
                  <Icon name="close" />
                </button>
              )}
            </div>
          );
        })}
        {after}
      </div>
      {preview &&
        front &&
        createPortal(
          <div
            ref={dialog}
            className="attachment-lightbox"
            role="dialog"
            aria-modal="true"
            aria-label={t("composer.attachments.preview", { name: preview.name })}
            onClick={(e) => {
              if (e.target === e.currentTarget) setPreview(null);
            }}
          >
            <div className="attachment-lightbox-panel">
              <header>
                <h2>{preview.name}</h2>
                <a
                  href={client.transport.attachmentURL?.(preview.id)}
                  download={preview.name}
                >
                  {t("composer.attachments.download")}
                </a>
                <button
                  autoFocus
                  className="icon-button"
                  aria-label={t("composer.attachments.closeAttachmentPreview")}
                  onClick={() => setPreview(null)}
                >
                  <Icon name="close" />
                </button>
              </header>
              {/^image\/(png|jpeg|gif|webp)$/.test(preview.type) ? (
                <img
                  src={client.transport.attachmentURL?.(preview.id)}
                  alt={preview.name}
                />
              ) : content !== null ? (
                <pre>{content}</pre>
              ) : (
                <div className="attachment-preview-empty">
                  <Icon name="file" />
                  <p>
                    {fileSize(preview.size)} · {preview.type}
                  </p>
                  <p>{t("composer.attachments.downloadToOpenThisFile")}</p>
                </div>
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

import { useEffect, useRef, useState } from "react";
import { Icon } from "../ui";
import { armAnchor, armControl, armingGate, onArmRefused } from "../surfaces/arming";
import { useT } from "../i18n";

const VIEW = 96,
  OUT = 256,
  MAX_ZOOM = 5;

/**
 * Carica's second step (Grok Bot): the picture in a 96 px circle, dragged to
 * place and zoomed 1–5×; saved as a 256 × 256 PNG.
 */
export function PhotoCrop({
  file,
  busy,
  onRestart,
  onSave,
  armSubject,
}: {
  file: File;
  busy: boolean;
  onRestart(): void;
  onSave(png: Blob): void;
  armSubject?: string;
}) {
  const t = useT();
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [at, setAt] = useState({ x: 0, y: 0 });
  const [armHint, setArmHint] = useState(false);
  const saveAnchorRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; from: { x: number; y: number } } | null>(null);
  useEffect(() => {
    if (!armSubject) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onArmRefused(saveAnchorRef.current, () => {
      setArmHint(true);
      clearTimeout(timer);
      timer = setTimeout(() => setArmHint(false), 3000);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [armSubject, image]);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => setImage(img);
    img.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  if (!image) return null;
  const cover = VIEW / Math.min(image.naturalWidth, image.naturalHeight);
  const w = image.naturalWidth * cover * zoom,
    h = image.naturalHeight * cover * zoom;
  // The picture always covers the circle.
  const clamp = (p: { x: number; y: number }, z = zoom) => {
    const mx = (image.naturalWidth * cover * z - VIEW) / 2,
      my = (image.naturalHeight * cover * z - VIEW) / 2;
    return { x: Math.max(-mx, Math.min(mx, p.x)), y: Math.max(-my, Math.min(my, p.y)) };
  };
  const zoomTo = (z: number) => {
    const next = Math.max(1, Math.min(MAX_ZOOM, z));
    setZoom(next);
    setAt((p) => clamp({ x: (p.x * next) / zoom, y: (p.y * next) / zoom }, next));
  };
  const save = () => {
    if (armSubject) {
      const gate = armingGate();
      if (gate && (!saveAnchorRef.current || !gate.armed(saveAnchorRef.current))) {
        setArmHint(true);
        return;
      }
    }
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = OUT;
    const k = OUT / VIEW;
    const ctx = canvas.getContext("2d")!;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, (VIEW / 2 + at.x - w / 2) * k, (VIEW / 2 + at.y - h / 2) * k, w * k, h * k);
    canvas.toBlob((png) => png && onSave(png), "image/png");
  };
  return (
    <div className="bp-crop">
      <div
        className="bp-crop-view"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY, from: at };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (d) setAt(clamp({ x: d.from.x + e.clientX - d.x, y: d.from.y + e.clientY - d.y }));
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      >
        <img
          src={image.src}
          alt=""
          draggable={false}
          style={{ width: w, height: h, left: VIEW / 2 + at.x - w / 2, top: VIEW / 2 + at.y - h / 2 }}
        />
      </div>
      <div className="bp-crop-caption">
        <span>
          {file.name} · {image.naturalWidth}×{image.naturalHeight}
        </span>
        <span className="is-faint">{t("bots.photo.dragHint")}</span>
      </div>
      <div className="bp-crop-zoom">
        <button type="button" aria-label={t("bots.photo.zoomOutAria")} onClick={() => zoomTo(zoom - 0.5)}>
          <Icon name="minus" />
        </button>
        <input
          type="range"
          aria-label={t("bots.photo.zoomAria")}
          min={1}
          max={MAX_ZOOM}
          step={0.01}
          value={zoom}
          onChange={(e) => zoomTo(Number(e.target.value))}
        />
        <button type="button" aria-label={t("bots.photo.zoomInAria")} onClick={() => zoomTo(zoom + 0.5)}>
          <Icon name="plus" />
        </button>
      </div>
      {armHint && (
        <p className="cb-notice" role="status">
          {t("bots.photo.armHint")}
        </p>
      )}
      <div className="bp-crop-actions">
        <button type="button" className="bp-button" disabled={busy} onClick={onRestart}>
          {t("bots.photo.restart")}
        </button>
        {armSubject ? (
          <div ref={saveAnchorRef} className="cb-submit-anchor" {...armAnchor(armSubject)}>
            <button type="button" className="bp-button is-primary" disabled={busy} onClick={save} {...armControl}>
              {busy ? t("bots.saving") : t("bots.photo.setAvatar")}
            </button>
          </div>
        ) : (
          <button type="button" className="bp-button is-primary" disabled={busy} onClick={save}>
            {busy ? t("bots.saving") : t("bots.photo.setAvatar")}
          </button>
        )}
      </div>
    </div>
  );
}

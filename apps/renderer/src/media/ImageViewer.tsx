import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { Client } from "@cadrega/client";
import { Icon, useCell } from "../ui";
import { zoomCommand } from "../appZoom";
import { CxMenu, type CxItem } from "../CxMenu";
import { useT } from "../i18n";
import { mediaActions, type MediaApp } from "./mediaActions";
import { closeImage, viewer, type ViewerRequest } from "./viewer";
import "./image-viewer.css";

/*
 * Codex's image viewer, 1:1 from the 2026-10-23 11-46-18 recording and its
 * bundle (overlay, image-side-panel, image-tools-toolbar, artifact-preview-
 * header): the live app under a 50 % scrim, the bar with «Immagine ⌄», the
 * zoom, «Apri ⌄», download and close, the image fitted between the bar and the
 * tool bar, the tool bar and the composer below. Codex measures × 1.112, the
 * scale of Cadrega's chrome against Codex's (sidebar 311 px).
 *
 * Open and close are View Transitions as in Codex: the thumbnail and the big
 * image share a name, the box morphs in 150 ms on Codex's spring-snappy curve
 * (image-viewer.css, timed on the recording). The tool bar and the composer are
 * stand-ins for now: the tool bar's buttons do nothing, the composer is a
 * copy of the chat's that sends nothing.
 */

/** Codex's zoom stage constants (image-tools-toolbar `$e`). */
const MAX_SCALE = 5,
  MIN_PERCENT = 10,
  PAN_SLACK = 24,
  ARROW_PAN = 40;
const PRESETS = [25, 50, 100, 150, 200];
const STEPS = [
  25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500,
];

export function ImageViewerLayer({ client }: { client: Client }) {
  const request = useCell(viewer);
  useEffect(() => {
    window.cadregaDesktop?.imageViewer?.setOpen(!!request);
  }, [!!request]);
  return request ? <ImageViewer client={client} request={request} /> : null;
}

type Zoom = { scale: number; x: number; y: number; manual: boolean };
const FIT: Zoom = { scale: 1, x: 0, y: 0, manual: false };

function ImageViewer({
  client,
  request,
}: {
  client: Client;
  request: ViewerRequest;
}) {
  const t = useT();
  const [index, setIndex] = useState(request.index);
  const image = request.images[index] ?? request.images[0]!;
  const many = request.images.length > 1;
  const [zoom, setZoom] = useState<Zoom>(FIT);
  const [animate, setAnimate] = useState(false);
  const [fitPercent, setFitPercent] = useState<number | null>(null);
  const [menu, setMenu] = useState<null | {
    kind: "title" | "zoom" | "open";
    anchor: HTMLElement;
  }>(null);
  const [apps, setApps] = useState<MediaApp[] | null>(null);
  const [failed, setFailed] = useState(false);
  const img = useRef<HTMLImageElement>(null),
    stage = useRef<HTMLDivElement>(null),
    composer = useRef<HTMLDivElement>(null),
    drag = useRef<{
      id: number;
      x: number;
      y: number;
      zx: number;
      zy: number;
    } | null>(null),
    press = useRef<{ x: number; y: number } | null>(null);
  const close = useCallback(
    () => closeImage(image, index === request.index ? request.from : null),
    [image, index, request],
  );
  const url = client.transport.attachmentURL?.(image.id);

  // A new image starts fitted.
  useEffect(() => {
    setZoom(FIT);
    setFailed(false);
    setFitPercent(null);
  }, [image.id]);
  const measure = useCallback(() => {
    const el = img.current;
    if (!el?.naturalWidth) return;
    setFitPercent(
      Math.min(
        el.clientWidth / el.naturalWidth,
        el.clientHeight / el.naturalHeight,
      ) * 100,
    );
  }, []);
  useEffect(() => {
    addEventListener("resize", measure);
    return () => removeEventListener("resize", measure);
  }, [measure]);

  // The apps for «Apri», read once per image: the primary half shows the default.
  useEffect(() => {
    let live = true;
    setApps(null);
    if (mediaActions.available())
      void mediaActions.apps(image).then((list) => live && setApps(list));
    return () => {
      live = false;
    };
  }, [image.id]);
  const preferred = apps?.find((a) => a.default) ?? apps?.[0];

  // The chat's composer, as a stand-in: same look, same width, sends nothing.
  useLayoutEffect(() => {
    const host = composer.current,
      live = document.querySelector<HTMLElement>(
        ".followup-wrap .composer-form",
      );
    if (!host || !live) return;
    const box = live.getBoundingClientRect();
    const copy = live.cloneNode(true) as HTMLElement;
    copy.querySelectorAll("textarea").forEach((el) => {
      el.value = "";
      el.tabIndex = -1;
    });
    copy
      .querySelectorAll("button, input")
      .forEach((b) => b.setAttribute("tabindex", "-1"));
    copy.setAttribute("aria-hidden", "true");
    copy.setAttribute("inert", "");
    host.style.width = `${box.width}px`;
    host.style.bottom = `${Math.max(0, innerHeight - box.bottom)}px`;
    // The chat's compact composer is laid out under `.leaf` (runtime.css).
    const leaf = document.createElement("div");
    leaf.className = "leaf iv-leaf";
    leaf.append(copy);
    host.replaceChildren(leaf);
    document.documentElement.style.setProperty(
      "--iv-footer",
      `${innerHeight - box.top}px`,
    );
    // Codex moves the composer into the viewer: the chat's own is not seen twice.
    live.style.visibility = "hidden";
    return () => {
      live.style.visibility = "";
    };
  }, []);

  const scaleLimits = (fit: number) =>
    [Math.min(1, MIN_PERCENT / fit), MAX_SCALE] as const;
  const clampPan = (z: Zoom) => {
    const el = img.current,
      area = stage.current;
    if (!el || !area) return z;
    const sw = el.clientWidth * z.scale,
      sh = el.clientHeight * z.scale;
    const mx = Math.max(0, (sw - area.clientWidth) / 2 + PAN_SLACK),
      my = Math.max(0, (sh - area.clientHeight) / 2 + PAN_SLACK);
    return {
      ...z,
      x: Math.max(-mx, Math.min(mx, z.x)),
      y: Math.max(-my, Math.min(my, z.y)),
    };
  };
  /** A preset, «Adatta allo spazio» or a step: around the centre, in 150 ms. */
  const zoomTo = (percent: number | null) => {
    if (!fitPercent) return;
    setAnimate(true);
    if (percent === null) return setZoom(FIT);
    const [min, max] = scaleLimits(fitPercent);
    setZoom((z) => {
      const scale = Math.max(min, Math.min(max, percent / fitPercent));
      const ratio = scale / z.scale;
      return clampPan({ scale, x: z.x * ratio, y: z.y * ratio, manual: true });
    });
  };
  const step = (direction: 1 | -1) => {
    if (!fitPercent) return;
    const now = Math.round(fitPercent * zoom.scale);
    const next =
      direction > 0
        ? STEPS.find((s) => s > now)
        : [...STEPS].reverse().find((s) => s < now);
    zoomTo(next ?? (direction > 0 ? STEPS.at(-1)! : STEPS[0]!));
  };
  // Cmd+= / Cmd+− / Cmd+0, which the main process hands over while the viewer is open.
  useEffect(
    () =>
      window.cadregaDesktop?.imageViewer?.onZoom((command) =>
        command === 0 ? zoomTo(null) : step(command),
      ),
    [fitPercent, zoom.scale],
  );

  // Pinch and Ctrl+wheel zoom at the pointer; a plain wheel pans a zoomed image.
  useEffect(() => {
    const area = stage.current;
    if (!area) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const el = img.current;
      if (!el || !fitPercent) return;
      setAnimate(false);
      if (event.ctrlKey) {
        const r = el.getBoundingClientRect();
        const cx = r.left + r.width / 2,
          cy = r.top + r.height / 2;
        setZoom((z) => {
          const [min, max] = scaleLimits(fitPercent);
          const scale = Math.max(
            min,
            Math.min(max, z.scale * Math.exp(-event.deltaY * 0.01)),
          );
          const ratio = scale / z.scale;
          return clampPan({
            scale,
            x: z.x + (1 - ratio) * (event.clientX - cx),
            y: z.y + (1 - ratio) * (event.clientY - cy),
            manual: true,
          });
        });
        return;
      }
      if (zoom.scale <= 1) return;
      const unit =
        event.deltaMode === 1
          ? 16
          : event.deltaMode === 2
            ? area.clientHeight
            : 1;
      setZoom((z) =>
        clampPan({
          ...z,
          x: z.x - event.deltaX * unit,
          y: z.y - event.deltaY * unit,
        }),
      );
    };
    area.addEventListener("wheel", wheel, { passive: false });
    return () => area.removeEventListener("wheel", wheel);
  }, [fitPercent, zoom.scale]);

  // Escape closes; ← → move between the images; arrows pan a zoomed image.
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || menu) return;
      const command = zoomCommand(event.key);
      if ((!window.cadregaDesktop || window.cadregaDesktop.embeddedComputer) &&
        command !== null && (event.metaKey || event.ctrlKey) && !event.altKey) {
        event.preventDefault();
        command === 0 ? zoomTo(null) : step(command);
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        close();
      } else if (zoom.scale > 1 && event.key.startsWith("Arrow")) {
        event.preventDefault();
        const dx =
            event.key === "ArrowLeft"
              ? ARROW_PAN
              : event.key === "ArrowRight"
                ? -ARROW_PAN
                : 0,
          dy =
            event.key === "ArrowUp"
              ? ARROW_PAN
              : event.key === "ArrowDown"
                ? -ARROW_PAN
                : 0;
        setAnimate(false);
        setZoom((z) => clampPan({ ...z, x: z.x + dx, y: z.y + dy }));
      } else if (
        many &&
        (event.key === "ArrowLeft" || event.key === "ArrowRight")
      ) {
        event.preventDefault();
        const n = request.images.length;
        setIndex((i) => (i + (event.key === "ArrowRight" ? 1 : n - 1)) % n);
      }
    };
    document.addEventListener("keydown", key, true);
    return () => document.removeEventListener("keydown", key, true);
  }, [close, zoom.scale, fitPercent, many, menu]);

  const percent = fitPercent ? Math.round(fitPercent * zoom.scale) : null;
  // Codex titles the person's image «Allegato dell'utente»; an agent's goes by its name.
  const title =
    (image.origin ?? image.media?.origin) === "agent"
      ? image.name
      : t("media.viewer.userAttachment");
  const zoomed = zoom.manual && zoom.scale !== 1;
  const items: CxItem[] =
    menu?.kind === "zoom"
      ? [
          ...PRESETS.map((p) => ({
            label: `${p}%`,
            trailing: (
              <Icon
                name="check"
                className={`iv-check${percent === p ? "" : " is-hidden"}`}
              />
            ),
            onSelect: () => zoomTo(p),
          })),
          { kind: "separator" as const },
          {
            label: t("media.viewer.zoomFit"),
            trailing: (
              <Icon
                name="check"
                className={`iv-check${zoom.manual ? " is-hidden" : ""}`}
              />
            ),
            onSelect: () => zoomTo(null),
          },
        ]
      : menu?.kind === "open"
        ? [
            ...(apps === null
              ? [
                  {
                    label: t("media.viewer.loadingApps"),
                    disabled: true,
                  },
                ]
              : apps.map((a) => ({
                  key: a.id,
                  label: a.name,
                  image: a.icon,
                  onSelect: () => void mediaActions.open(client, image, a.id),
                }))),
            ...(apps?.length ? [{ kind: "separator" as const }] : []),
            {
              label: t("media.viewer.openInFolder"),
              onSelect: () => void mediaActions.reveal(client, image),
            },
            {
              label: t("media.viewer.saveAs"),
              onSelect: () => void mediaActions.saveAs(client, image),
            },
          ]
        : [];

  return createPortal(
    <div
      className="iv"
      role="dialog"
      aria-modal="true"
      aria-label={t("media.viewer.dialogLabel", { name: image.name })}
      onPointerDown={(event) => {
        // A press that closes an open menu does not close the viewer too.
        press.current = menu ? null : { x: event.clientX, y: event.clientY };
      }}
      onPointerUp={(event) => {
        // A click on empty space closes: under 5 px of travel, off the image and the controls.
        const start = press.current;
        press.current = null;
        if (
          !start ||
          Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 5
        )
          return;
        const target = event.target as HTMLElement;
        if (
          target.closest(
            ".iv-bar, .iv-tools, .iv-composer, .iv-nav, button, .menu, .cx-menu",
          )
        )
          return;
        const r = img.current?.getBoundingClientRect();
        if (
          r &&
          event.clientX >= r.left &&
          event.clientX <= r.right &&
          event.clientY >= r.top &&
          event.clientY <= r.bottom
        )
          return;
        close();
      }}
    >
      <div className="iv-scrim" />
      <div className={`iv-stage${zoomed ? " is-zoomed" : ""}`} ref={stage}>
        <div className="iv-fit">
          {failed ? (
            <div className="iv-missing">{t("media.viewer.unavailable")}</div>
          ) : (
            <img
              ref={img}
              className={`iv-image${animate ? " is-animated" : ""}${zoom.scale > 1 ? " can-pan" : ""}${drag.current ? " is-dragging" : ""}`}
              src={url}
              alt={image.name}
              draggable={false}
              tabIndex={-1}
              style={{
                transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})`,
              }}
              onLoad={measure}
              onError={() => setFailed(true)}
              onPointerDown={(event) => {
                if (
                  zoom.scale <= 1 ||
                  (event.button !== 0 && event.button !== 1)
                )
                  return;
                event.currentTarget.setPointerCapture(event.pointerId);
                drag.current = {
                  id: event.pointerId,
                  x: event.clientX,
                  y: event.clientY,
                  zx: zoom.x,
                  zy: zoom.y,
                };
                setAnimate(false);
              }}
              onPointerMove={(event) => {
                const d = drag.current;
                if (!d || d.id !== event.pointerId) return;
                setZoom((z) =>
                  clampPan({
                    ...z,
                    x: d.zx + event.clientX - d.x,
                    y: d.zy + event.clientY - d.y,
                  }),
                );
              }}
              onPointerUp={() => {
                drag.current = null;
              }}
            />
          )}
        </div>
      </div>
      {many && (
        <>
          <div className="iv-nav is-prev">
            <button
              type="button"
              className="iv-control iv-circle"
              aria-label={t("media.viewer.previousImage")}
              data-tip={t("media.viewer.previousImage")}
              onClick={() =>
                setIndex(
                  (i) =>
                    (i + request.images.length - 1) % request.images.length,
                )
              }
            >
              <Icon name="left" />
            </button>
          </div>
          <div className="iv-nav is-next">
            <button
              type="button"
              className="iv-control iv-circle"
              aria-label={t("media.viewer.nextImage")}
              data-tip={t("media.viewer.nextImage")}
              onClick={() => setIndex((i) => (i + 1) % request.images.length)}
            >
              <Icon name="right" />
            </button>
          </div>
        </>
      )}
      <header className="iv-bar" data-viewer-density="surface">
        <button
          type="button"
          className="iv-control iv-pill is-dropdown"
          aria-haspopup="menu"
          aria-expanded={menu?.kind === "title"}
          data-tip={title}
          onClick={(event) =>
            setMenu({ kind: "title", anchor: event.currentTarget })
          }
        >
          <span className="iv-pill-label">
            <ImageGlyph />
            <span className="iv-truncate">{t("media.viewer.image")}</span>
          </span>
          <Icon name="down" className="iv-chevron" />
        </button>
        <div className="iv-trailing">
          <button
            type="button"
            className="iv-control iv-pill is-zoom"
            aria-haspopup="menu"
            aria-expanded={menu?.kind === "zoom"}
            data-tip={t("media.viewer.zoom")}
            disabled={!percent}
            onClick={(event) =>
              setMenu({ kind: "zoom", anchor: event.currentTarget })
            }
          >
            <span className="iv-percent">{percent ? `${percent}%` : "—"}</span>
            <Icon name="down" className="iv-chevron" />
          </button>
          <div className="iv-actions">
            <div className="iv-control iv-split">
              <button
                type="button"
                className="iv-split-main"
                data-tip={preferred ? t("media.viewer.openInApp", { app: preferred.name }) : t("common.open")}
                onClick={() =>
                  void mediaActions.open(client, image, preferred?.id)
                }
              >
                {preferred?.icon && (
                  <img className="iv-app-icon" src={preferred.icon} alt="" />
                )}
                <span>{t("common.open")}</span>
              </button>
              <button
                type="button"
                className="iv-split-more"
                aria-label={t("media.viewer.openOptions")}
                aria-haspopup="menu"
                aria-expanded={menu?.kind === "open"}
                data-tip={t("media.viewer.openOptions")}
                onClick={(event) =>
                  setMenu({
                    kind: "open",
                    anchor: event.currentTarget.parentElement!,
                  })
                }
              >
                <Icon name="down" className="iv-chevron" />
              </button>
            </div>
            <button
              type="button"
              className="iv-control iv-circle"
              aria-label={t("media.download")}
              data-tip={t("media.download")}
              onClick={() => void mediaActions.saveAs(client, image)}
            >
              <DownloadGlyph />
            </button>
          </div>
          <button
            type="button"
            className="iv-control iv-circle"
            aria-label={t("media.viewer.closeViewer")}
            data-tip={t("media.viewer.closeViewer")}
            onClick={close}
          >
            <Icon name="close" />
          </button>
        </div>
      </header>
      <ImageTools />
      <div className="iv-composer" ref={composer} />
      {menu?.kind === "title" && (
        <CxMenu
          anchor={menu.anchor}
          align="start"
          offset={4.5}
          width={245}
          label={t("media.viewer.image")}
          className="iv-menu"
          onClose={() => setMenu(null)}
        >
          <div className="iv-title-section">
            <span className="iv-title-icon">
              <ImageGlyph />
            </span>
            <span className="iv-title-text">{title}</span>
          </div>
        </CxMenu>
      )}
      {menu && menu.kind !== "title" && (
        <CxMenu
          anchor={menu.anchor}
          align="end"
          offset={4.5}
          width={178}
          label={menu.kind === "zoom" ? t("media.viewer.zoom") : t("common.open")}
          className="iv-menu"
          items={items}
          onClose={() => setMenu(null)}
        />
      )}
    </div>,
    document.body,
  );
}

/** Codex's photo-on-square glyph, at 18 px. */
function ImageGlyph() {
  return (
    <svg
      className="icon iv-glyph"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8.5 4.5h8a3 3 0 0 1 3 3v8" />
      <rect x="4.5" y="8.5" width="11" height="11" rx="2.6" />
      <circle cx="8.6" cy="12.4" r="1.15" />
      <path d="m5 18.2 3.4-3.1a1 1 0 0 1 1.4 0l4.3 4" />
    </svg>
  );
}
/** Codex's arrow-down-line-horizontal. */
function DownloadGlyph() {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 4.5v10M7.5 10.5 12 15l4.5-4.5M5.5 19.5h13" />
    </svg>
  );
}

const TOOLS = [
  {
    id: "annotate",
    label: (t: ReturnType<typeof useT>) => t("media.viewer.tools.annotate"),
    glyph: (
      <path d="M4.5 18.5c2-1 3-3.5 4-6.5s2-5 3-5-1 6 1 6 2.5-4 4-4-.5 6 1 6 1.5-1.5 2-2.5" />
    ),
  },
  {
    id: "comment",
    label: (t: ReturnType<typeof useT>) => t("media.viewer.tools.comment"),
    glyph: (
      <>
        <path d="M5 9V6.5A1.5 1.5 0 0 1 6.5 5H9M15 5h2.5A1.5 1.5 0 0 1 19 6.5V9M5 15v2.5A1.5 1.5 0 0 0 6.5 19H9" />
        <path d="m13 13 6.5 2.3-2.8 1.2-1.2 2.8Z" />
      </>
    ),
  },
  {
    id: "removeBackground",
    label: (t: ReturnType<typeof useT>) => t("media.viewer.tools.removeBackground"),
    glyph: (
      <>
        <rect x="4.5" y="4.5" width="15" height="15" rx="2.5" />
        <path d="m4.8 12.5 7.7-7.7M7.5 19.3 19.3 7.5M14 19.3l5.3-5.3" />
        <circle cx="12" cy="12" r="3" />
      </>
    ),
  },
  {
    id: "erase",
    label: (t: ReturnType<typeof useT>) => t("media.viewer.tools.erase"),
    glyph: (
      <>
        <path d="m10.5 19 8.2-8.2a1.6 1.6 0 0 0 0-2.3l-3.2-3.2a1.6 1.6 0 0 0-2.3 0L5.3 13.2a1.6 1.6 0 0 0 0 2.3l3.5 3.5h9.7" />
        <path d="m9 9.5 5.5 5.5" />
      </>
    ),
  },
  {
    id: "resize",
    label: (t: ReturnType<typeof useT>) => t("media.viewer.tools.resize"),
    glyph: (
      <>
        <rect x="4.5" y="6.5" width="15" height="11" rx="2" />
        <path d="M8 17.5v-4a1 1 0 0 1 1-1h4.5" />
      </>
    ),
  },
];
const TOOLBAR_KEY = "cadrega.imageToolbarPosition";
/**
 * Codex's image tool bar: forced dark, a handle that drags it anywhere (kept for
 * every image, ←→↑↓ by 10 px, Home back to the middle) and five tools that
 * do nothing yet.
 */
function ImageTools() {
  const t = useT();
  const bar = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ x: number; y: number }>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(TOOLBAR_KEY) ?? "null");
      if (saved && typeof saved.x === "number" && typeof saved.y === "number")
        return saved;
    } catch {}
    return { x: 0.5, y: 1 };
  });
  const save = (next: { x: number; y: number }) => {
    const clamped = {
      x: Math.max(0, Math.min(1, next.x)),
      y: Math.max(0, Math.min(1, next.y)),
    };
    setPlace(clamped);
    localStorage.setItem(TOOLBAR_KEY, JSON.stringify(clamped));
  };
  // Its own size, for the share of the free space its place stands for.
  useLayoutEffect(() => {
    const el = bar.current,
      area = el?.parentElement;
    if (!el || !area) return;
    const size = () => {
      area.style.setProperty("--iv-tools-w", `${el.offsetWidth}px`);
      area.style.setProperty("--iv-tools-h", `${el.offsetHeight}px`);
    };
    size();
    const observer = new ResizeObserver(size);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const travel = () => {
    const el = bar.current,
      area = el?.parentElement;
    if (!el || !area) return { w: 1, h: 1 };
    return {
      w: Math.max(1, area.clientWidth - el.offsetWidth),
      h: Math.max(1, area.clientHeight - el.offsetHeight),
    };
  };
  return (
    <div className="iv-tools-area">
      <div
        ref={bar}
        className="iv-tools"
        role="toolbar"
        aria-label={t("media.viewer.tools.toolbarLabel")}
        data-theme="dark"
        style={{
          left: `calc((100% - var(--iv-tools-w, 0px)) * ${place.x})`,
          top: `calc((100% - var(--iv-tools-h, 0px)) * ${place.y})`,
        }}
      >
        <button
          type="button"
          className="iv-tools-handle"
          aria-label={t("media.viewer.tools.moveToolbar")}
          aria-description={t("media.viewer.tools.moveToolbarDescription")}
          onPointerDown={(event) => {
            const start = { x: event.clientX, y: event.clientY, place };
            const span = travel();
            event.currentTarget.setPointerCapture(event.pointerId);
            const move = (e: PointerEvent) =>
              save({
                x: start.place.x + (e.clientX - start.x) / span.w,
                y: start.place.y + (e.clientY - start.y) / span.h,
              });
            const up = () => {
              removeEventListener("pointermove", move);
              removeEventListener("pointerup", up);
            };
            addEventListener("pointermove", move);
            addEventListener("pointerup", up);
          }}
          onKeyDown={(event) => {
            const span = travel();
            const d = {
              ArrowLeft: [-10, 0],
              ArrowRight: [10, 0],
              ArrowUp: [0, -10],
              ArrowDown: [0, 10],
            }[event.key];
            if (d) {
              event.preventDefault();
              save({
                x: place.x + d[0]! / span.w,
                y: place.y + d[1]! / span.h,
              });
            } else if (event.key === "Home") {
              event.preventDefault();
              save({ x: 0.5, y: 1 });
            }
          }}
        >
          <Icon name="grip" />
        </button>
        {TOOLS.map((tool) => (
          <button
            key={tool.id}
            type="button"
            className="iv-tool"
            aria-disabled="true"
          >
            <svg
              className="icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              {tool.glyph}
            </svg>
            <span>{tool.label(t)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

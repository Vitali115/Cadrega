import { icons, line, photo, stack } from "../icons";
import { menuBounds } from "../menuBounds";
import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  IMAGINE_COUNTS,
  IMAGINE_DURATIONS,
  IMAGINE_IMAGE_ASPECTS,
  IMAGINE_RESOLUTIONS,
  IMAGINE_VIDEO_ASPECTS,
  type ImagineSettings,
  type ModelDescriptor,
  type ModelSelection,
} from "@cadrega/contracts";
import { ProviderMark } from "../ModelPicker";
import { Icon } from "../ui";
import { useFrontOnly } from "../composerSession";
import { useT } from "../i18n";

/** Grok Imagine's toolbar inside Cadrega's composer: measures and order from
 * grok.com/imagine (2026-10-28), colours from the composer (docs/immagini.md). */

function aspectLabel(t: ReturnType<typeof useT>, mode: "image" | "video", aspect: string): string {
  if (aspect === "auto") return t("imagine.controls.auto");
  if (mode === "image") {
    switch (aspect) {
      case "2:3": return t("imagine.aspect.image.poster");
      case "3:2": return t("imagine.aspect.image.photoPrint");
      case "4:3": return t("imagine.aspect.image.presentation");
      case "1:1": return t("imagine.aspect.square");
      case "9:16": return t("imagine.aspect.image.story");
      case "16:9": return t("imagine.aspect.widescreen");
      case "21:9": return t("imagine.aspect.image.cinematic");
      case "5:2": return t("imagine.aspect.image.banner");
      default: return aspect;
    }
  }
  switch (aspect) {
    case "2:3": return t("imagine.aspect.video.tall");
    case "3:2": return t("imagine.aspect.video.wide");
    case "1:1": return t("imagine.aspect.square");
    case "9:16": return t("imagine.aspect.video.vertical");
    case "16:9": return t("imagine.aspect.widescreen");
    default: return aspect;
  }
}

function toolbarGlyph(body: string) {
  return <svg viewBox="0 0 24 24" aria-hidden="true" dangerouslySetInnerHTML={{ __html: body }} />;
}

export const glyphs = {
  photo: toolbarGlyph(photo),
  photoFill: toolbarGlyph(line('<path d="M6.3 2.55H17.7A3.75 3.75 0 0 1 21.45 6.3V17.7A3.75 3.75 0 0 1 17.7 21.45H6.3A3.75 3.75 0 0 1 2.55 17.7V6.3A3.75 3.75 0 0 1 6.3 2.55ZM4.45 15.2 8.2 11.5 16.25 19.55H7Q4.45 19.55 4.45 17ZM13.25 8.85a1.9 1.9 0 1 0 3.8 0a1.9 1.9 0 1 0-3.8 0Z" fill="currentColor" stroke="none" fill-rule="evenodd" opacity="1"/>')),
  video: toolbarGlyph(line('<rect x="2.5" y="5" width="14.4" height="14" rx="2.45"/><path d="M17 9 21.5 7V17L17 15Z"/>', 1.95)),
  videoFill: toolbarGlyph(line('<rect x="1.5" y="4" width="15" height="16" rx="3.3" fill="currentColor" stroke="none" opacity="1"/><path d="M18.15 8.45 22.5 5V19L18.15 15.55Z" fill="currentColor" stroke="none" fill-rule="evenodd" opacity="1"/>')),
  check: toolbarGlyph(icons.check),
  count: toolbarGlyph(stack),
  resolution: toolbarGlyph(line('<rect x="3.5" y="4.5" width="17" height="15" rx="2.15"/><path d="M10 9.45H7.6V14.55H10M14 9.45H16.4V14.55H14"/>', 1.9, 'butt')),
  clock: toolbarGlyph(icons.clock),
  speaker: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinejoin="round">
        <path d="M3.65 7H7L12.9 2.85V21.15L7 17H3.65Q2 17 2 15.35V8.65Q2 7 3.65 7Z" />
        <path className="ig-wave" style={{ transformOrigin: "16.65px 12px" }} d="M16.65 8Q19.4 12 16.65 16" />
        <path className="ig-wave" style={{ transformOrigin: "19.9px 12px" }} d="M19.9 5.65Q24.3 12 19.9 18.35" />
        <path className="ig-mute" strokeLinecap="round" style={{ transformOrigin: "19px 12px" }} d="M16.7 9.65 21.4 14.35M21.4 9.65 16.7 14.35" />
      </g>
    </svg>
  ),
};

/** A segmented control whose pill slides to the chosen segment (Radix ToggleGroup on grok.com). */
function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string; content: ReactNode; title?: string }[];
  onChange: (value: T) => void;
}) {
  const group = useRef<HTMLDivElement>(null);
  const [pill, setPill] = useState<CSSProperties>({ opacity: 0 });
  const first = useRef(true);
  useLayoutEffect(() => {
    const root = group.current;
    const active = root?.querySelector<HTMLElement>(`[data-value="${value}"]`);
    if (!root || !active) return;
    const place = () =>
      setPill({
        width: active.offsetWidth,
        transform: `translateX(${active.offsetLeft - 2}px)`,
        transition: first.current ? "none" : undefined,
      });
    place();
    first.current = false;
    // The chosen segment grows with its label: follow it while it does.
    const observer = new ResizeObserver(place);
    observer.observe(active);
    return () => observer.disconnect();
  }, [value]);
  return (
    <div ref={group} className="ig-segmented" role="radiogroup" aria-label={label}>
      <span className="ig-segmented-pill" style={pill} aria-hidden="true" />
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          data-value={o.value}
          aria-checked={o.value === value}
          aria-label={o.label}
          title={o.title}
          className={`ig-segment ${o.value === value ? "is-on" : ""}`}
          onClick={() => onChange(o.value)}
        >
          {o.content}
        </button>
      ))}
    </div>
  );
}

export function ModeSwitch({ settings, onChange, iconOnly }: { settings: ImagineSettings; onChange: (s: Partial<ImagineSettings>) => void; iconOnly?: boolean }) {
  const t = useT();
  const mode = settings.mode;
  // Only the chosen kind is named; the other is its icon (grok.com).
  const label = (text: string, on: boolean) => (iconOnly || !on ? null : <span className="ig-segment-label">{text}</span>);
  const imageLabel = t("imagine.controls.image");
  const videoLabel = t("imagine.controls.video");
  return (
    <Segmented
      label={t("imagine.controls.generationMode")}
      value={mode}
      onChange={(m) => onChange({ mode: m })}
      options={[
        {
          value: "image",
          label: imageLabel,
          content: (
            <>
              <span className="ig-glyph">{mode === "image" ? glyphs.photoFill : glyphs.photo}</span>
              {label(imageLabel, mode === "image")}
            </>
          ),
        },
        {
          value: "video",
          label: videoLabel,
          content: (
            <>
              <span className="ig-glyph">{mode === "video" ? glyphs.videoFill : glyphs.video}</span>
              {label(videoLabel, mode === "video")}
            </>
          ),
        },
      ]}
    />
  );
}

export function SpeedSwitch({ settings, onChange }: { settings: ImagineSettings; onChange: (s: Partial<ImagineSettings>) => void }) {
  const t = useT();
  const speedLabel = t("imagine.controls.speed");
  const qualityLabel = t("imagine.controls.quality");
  return (
    <Segmented
      label={t("imagine.controls.imageSpeed")}
      value={settings.speed}
      onChange={(speed) => onChange({ speed })}
      options={[
        { value: "speed", label: speedLabel, title: t("imagine.controls.imageSpeedTitle"), content: <span className="ig-text">{speedLabel}</span> },
        {
          value: "quality",
          // "2.0" is Grok's model; GPT Image's is its medium quality.
          label: settings.model.provider === "grok" ? t("imagine.controls.quality2") : qualityLabel,
          title: t("imagine.controls.imageQualityTitle"),
          content: (
            <span className="ig-text">
              {qualityLabel} {settings.model.provider === "grok" && <span className="ig-dim">2.0</span>}
            </span>
          ),
        },
      ]}
    />
  );
}

export function AudioToggle({ settings, onChange }: { settings: ImagineSettings; onChange: (s: Partial<ImagineSettings>) => void }) {
  const t = useT();
  return (
    <button
      type="button"
      className={`ig-icon-button ${settings.audio ? "" : "is-muted"}`}
      aria-label={t("imagine.controls.videoAudio")}
      aria-pressed={settings.audio}
      title={settings.audio ? t("imagine.controls.videoAudio") : t("imagine.controls.videoMuted")}
      onClick={() => onChange({ audio: !settings.audio })}
    >
      <span className="ig-glyph">{glyphs.speaker}</span>
    </button>
  );
}

/** The ratio drawn as Grok draws it: a filled card inside a 16 px box. */
export function AspectGlyph({ aspect }: { aspect: string }) {
  const [w, h] = aspect === "auto" ? [2, 3] : aspect.split(":").map(Number) as [number, number];
  const scale = 14 / Math.max(w, h);
  return (
    <span className="ig-aspect-glyph" aria-hidden="true">
      <span style={{ width: Math.max(5, Math.round(w * scale)), height: Math.max(5, Math.round(h * scale)) }} />
    </span>
  );
}

interface MenuItem {
  value: string;
  ratio?: string;
  label: string;
}

/** Grok's dropdown: above or below its button, start-aligned, fading and growing from 95 %. */
function Menu({
  anchor,
  items,
  value,
  onPick,
  onClose,
  label,
  preview,
}: {
  anchor: HTMLElement;
  items: MenuItem[];
  value: string;
  onPick: (value: string) => void;
  onClose: () => void;
  label: string;
  preview?: (hovered: string) => ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  // Nothing is highlighted until the pointer or the keys move (Radix); the
  // preview shows the chosen value meanwhile.
  const [hovered, setHovered] = useState<string | null>(null);
  const [place, setPlace] = useState<{ style: CSSProperties; side: "top" | "bottom" }>({ style: { visibility: "hidden" }, side: "top" });
  // A composer footer's: closed once it is parked, nothing shown or heard (composerSession.ts).
  const front = useFrontOnly(onClose);
  useLayoutEffect(() => {
    const menu = root.current;
    if (!menu) return;
    const position = () => {
      if (!anchor.isConnected) return onClose();
      // The room it has: the window, or what of its page shows (menuBounds.ts).
      const b = menuBounds(anchor),
        a = anchor.getBoundingClientRect(),
        m = menu.getBoundingClientRect(),
        gap = 8,
        above = a.top - gap - m.height >= b.top + 8,
        top = above ? a.top - gap - m.height : Math.min(a.bottom + gap, b.bottom - m.height - 8);
      const reserve = preview ? 172 + 8 : 0;
      const left = Math.max(b.left + 8 + reserve, Math.min(a.left, b.right - m.width - 8));
      setPlace({ style: { top, left }, side: above ? "top" : "bottom" });
    };
    position();
    addEventListener("resize", position);
    return () => removeEventListener("resize", position);
  }, [anchor]);
  useLayoutEffect(() => {
    if (!front) return;
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (root.current?.contains(t) || anchor.contains(t)) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        anchor.focus();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const i = items.findIndex((x) => x.value === (hovered ?? value));
        const next = items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]!;
        setHovered(next.value);
      } else if (e.key === "Enter" && hovered) {
        e.preventDefault();
        onPick(hovered);
      }
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("keydown", key, true);
    };
  });
  if (!front) return null;
  return createPortal(
    <div ref={root} className="ig-menu" data-side={place.side} style={place.style} role="menu" aria-label={label}>
      {preview && <div className="ig-preview">{preview(hovered ?? value)}</div>}
      <div className="ig-menu-list">
        {items.map((item) => (
          <div
            key={item.value}
            role="menuitemradio"
            aria-checked={item.value === value}
            data-highlighted={item.value === hovered ? "" : undefined}
            className="ig-menu-item"
            onPointerEnter={() => setHovered(item.value)}
            onPointerLeave={() => setHovered((h) => (h === item.value ? null : h))}
            onClick={() => onPick(item.value)}
          >
            <span className="ig-menu-text">
              {item.ratio && <span className="ig-menu-ratio">{item.ratio}</span>}
              <span className={item.ratio ? "ig-menu-name" : undefined}>{item.label}</span>
            </span>
            {item.value === value && <span className="ig-menu-check">{glyphs.check}</span>}
          </div>
        ))}
      </div>
    </div>,
    document.body,
  );
}

/** The shape and its name, inside a grid whose lines continue its edges. */
function AspectPreview({ aspect, name }: { aspect: string; name: string }) {
  const [w, h] = aspect === "auto" ? [1, 1] : aspect.split(":").map(Number) as [number, number];
  const scale = Math.min(108 / w, 92 / h);
  return (
    <>
      <div
        className={`ig-preview-shape ${aspect === "auto" ? "is-auto" : ""}`}
        style={{ width: w * scale, height: h * scale }}
      >
        <span className="ig-preview-lines is-x" />
        <span className="ig-preview-lines is-y" />
      </div>
      <span className="ig-preview-name">{name}</span>
    </>
  );
}

function MenuButton({
  label,
  children,
  menu,
}: {
  label: string;
  children: ReactNode;
  menu: (anchor: HTMLElement, close: () => void) => ReactNode;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <button
        type="button"
        className="ig-chip"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        data-state={anchor ? "open" : "closed"}
        onClick={(e) => {
          const target = e.currentTarget;
          setAnchor((open) => (open ? null : target));
        }}
      >
        {children}
      </button>
      {anchor && menu(anchor, () => setAnchor(null))}
    </>
  );
}

export function CountMenu({ settings, onChange }: { settings: ImagineSettings; onChange: (s: Partial<ImagineSettings>) => void }) {
  const t = useT();
  const text = (c: ImagineSettings["count"]) => (c === "auto" ? t("imagine.controls.auto") : `×${c}`);
  const label = t("imagine.controls.imageCount");
  return (
    <MenuButton
      label={label}
      menu={(anchor, close) => (
        <Menu
          anchor={anchor}
          label={label}
          value={String(settings.count)}
          items={IMAGINE_COUNTS.map((c) => ({ value: String(c), label: text(c) }))}
          onClose={close}
          onPick={(v) => {
            onChange({ count: v === "auto" ? "auto" : (Number(v) as 2 | 4 | 8 | 12) });
            close();
          }}
        />
      )}
    >
      <span className="ig-glyph">{glyphs.count}</span>
      <span>{text(settings.count)}</span>
    </MenuButton>
  );
}

export function ResolutionMenu({ settings, onChange }: { settings: ImagineSettings; onChange: (s: Partial<ImagineSettings>) => void }) {
  const t = useT();
  const label = t("imagine.controls.resolution");
  return (
    <MenuButton
      label={label}
      menu={(anchor, close) => (
        <Menu
          anchor={anchor}
          label={label}
          value={settings.resolution}
          items={IMAGINE_RESOLUTIONS.map((r) => ({ value: r, label: r }))}
          onClose={close}
          onPick={(v) => {
            onChange({ resolution: v as ImagineSettings["resolution"] });
            close();
          }}
        />
      )}
    >
      <span className="ig-glyph">{glyphs.resolution}</span>
      <span>{settings.resolution}</span>
    </MenuButton>
  );
}

export function DurationMenu({ settings, onChange }: { settings: ImagineSettings; onChange: (s: Partial<ImagineSettings>) => void }) {
  const t = useT();
  const label = t("imagine.controls.duration");
  return (
    <MenuButton
      label={label}
      menu={(anchor, close) => (
        <Menu
          anchor={anchor}
          label={label}
          value={String(settings.duration)}
          items={IMAGINE_DURATIONS.map((d) => ({ value: String(d), label: `${d}s` }))}
          onClose={close}
          onPick={(v) => {
            onChange({ duration: Number(v) as 6 | 10 | 15 });
            close();
          }}
        />
      )}
    >
      <span className="ig-glyph">{glyphs.clock}</span>
      <span>{settings.duration}s</span>
    </MenuButton>
  );
}

export function AspectMenu({ settings, onChange, editing }: { settings: ImagineSettings; onChange: (s: Partial<ImagineSettings>) => void; editing?: boolean }) {
  const t = useT();
  const mode = settings.mode;
  // Starting from images the format is its own: Automatico keeps theirs.
  const field = mode === "video" ? "videoAspect" : editing ? "editAspect" : "imageAspect";
  const value = settings[field];
  const all: readonly string[] = mode === "image" ? IMAGINE_IMAGE_ASPECTS : IMAGINE_VIDEO_ASPECTS;
  const items = all.map((a) => (a === "auto" ? { value: a, label: t("imagine.controls.auto") } : { value: a, ratio: a, label: aspectLabel(t, mode, a) }));
  const label = t("imagine.controls.aspectRatio");
  return (
    <MenuButton
      label={label}
      menu={(anchor, close) => (
        <Menu
          anchor={anchor}
          label={label}
          value={value}
          items={items}
          onClose={close}
          preview={(hovered) => (
            <AspectPreview aspect={hovered} name={aspectLabel(t, mode, hovered)} />
          )}
          onPick={(v) => {
            onChange({ [field]: v } as Partial<ImagineSettings>);
            close();
          }}
        />
      )}
    >
      <AspectGlyph aspect={value} />
      <span>{value === "auto" ? t("imagine.controls.auto") : value}</span>
    </MenuButton>
  );
}

/** Left of the spacer: what kind of thing to make, and how. Under the viewer's
 * image only the kind, as icons: the edit keeps the image's own model and size. */
export function ImagineLeadingControls({ settings, onChange, variant = "page", editing }: { settings: ImagineSettings; onChange: (s: Partial<ImagineSettings>) => void; variant?: "page" | "edit"; editing?: boolean }) {
  if (variant === "edit") return <ModeSwitch settings={settings} onChange={onChange} iconOnly />;
  // With images attached grok.com edits them: one image, its own model, no speed.
  if (editing && settings.mode === "image") return <ModeSwitch settings={settings} onChange={onChange} />;
  return (
    <>
      <ModeSwitch settings={settings} onChange={onChange} />
      {settings.mode === "image" ? <SpeedSwitch settings={settings} onChange={onChange} /> : <AudioToggle settings={settings} onChange={onChange} />}
    </>
  );
}

/** Right of the spacer, before the round button: how many, how big, how long. */
export function ImagineTrailingControls({ settings, onChange, variant = "page", editing }: { settings: ImagineSettings; onChange: (s: Partial<ImagineSettings>) => void; variant?: "page" | "edit"; editing?: boolean }) {
  if ((variant === "edit" || editing) && settings.mode === "image") return <AspectMenu settings={settings} onChange={onChange} editing />;
  return settings.mode === "image" ? (
    <>
      <CountMenu settings={settings} onChange={onChange} />
      <AspectMenu settings={settings} onChange={onChange} />
    </>
  ) : (
    <>
      <ResolutionMenu settings={settings} onChange={onChange} />
      <DurationMenu settings={settings} onChange={onChange} />
      <AspectMenu settings={settings} onChange={onChange} />
    </>
  );
}

/** Our model picker on the Immagini page: the same rows, marks and surface, only
 * the models to choose from (no thinking to set: the prompt goes straight to the
 * generator). One group per account, as the picker lists them. */
export function ImageModelMenu({
  anchor,
  models,
  selection,
  onChange,
  onClose,
  onProviders,
}: {
  anchor: HTMLElement;
  models: ModelDescriptor[];
  selection: ModelSelection;
  onChange: (s: ModelSelection) => void;
  onClose: () => void;
  onProviders: () => void;
}) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<CSSProperties>({ visibility: "hidden" });
  // A composer footer's: closed once it is parked, nothing shown or heard (composerSession.ts).
  const front = useFrontOnly(onClose);
  useLayoutEffect(() => {
    const menu = root.current;
    if (!menu) return;
    const a = anchor.getBoundingClientRect(), m = menu.getBoundingClientRect();
    const above = a.top - 8 - m.height >= 8;
    setStyle({ top: above ? a.top - 8 - m.height : a.bottom + 8, left: Math.max(8, Math.min(a.left - 6, innerWidth - m.width - 8)) });
  }, [anchor]);
  useLayoutEffect(() => {
    if (!front) return;
    const down = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!root.current?.contains(target) && !anchor.contains(target)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
      anchor.focus();
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("keydown", key, true);
    };
  });
  const groups = new Map<string, ModelDescriptor[]>();
  for (const m of models) {
    const id = m.providerInstanceId ?? `${m.provider}:default`;
    groups.set(id, [...(groups.get(id) ?? []), m]);
  }
  const chosen = (m: ModelDescriptor) =>
    m.provider === selection.provider && (m.providerInstanceId ?? `${m.provider}:default`) === (selection.providerInstanceId ?? `${selection.provider}:default`) && m.model === selection.model;
  if (!front) return null;
  return createPortal(
    <div ref={root} className="ig-model-menu" style={style} role="menu" aria-label={t("imagine.controls.imageModel")}>
      {[...groups.entries()].map(([id, list], i) => (
        <div key={id} className="mp-menu-inner">
          {i > 0 && <div className="mp-rule" />}
          <div className="mp-menu-caption">{list[0]!.accountName ?? id}</div>
          {list.map((m) => (
            <button
              key={m.model}
              type="button"
              className="mp-row"
              data-provider={m.provider}
              role="menuitemradio"
              aria-checked={chosen(m)}
              aria-disabled={m.unverified || undefined}
              disabled={m.unverified}
              title={m.unverified ? t("imagine.controls.gptImageRequiresPaid") : m.description}
              onClick={() => {
                onChange({ provider: m.provider, providerInstanceId: m.providerInstanceId, model: m.model, effort: "", fast: false });
                onClose();
              }}
            >
              <ProviderMark provider={m.provider} />
              <span className="row-label">{m.label}</span>
              <span className="ig-model-note">{m.description}</span>
              <Icon name="check" className="row-check" />
            </button>
          ))}
        </div>
      ))}
      <div className="mp-rule" />
      <button type="button" className="mp-row" role="menuitem" onClick={onProviders}>
        <Icon name="settings" />
        <span className="row-label">{t("imagine.controls.manageProviders")}</span>
      </button>
    </div>,
    document.body,
  );
}

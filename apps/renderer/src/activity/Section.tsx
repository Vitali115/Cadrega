import { useT } from "../i18n";
/**
 * A section of the Riepilogo as the native card draws it (card.rs `block`, `section`): a block that
 * its title drags, its grip just before its title and out of the layout (the title never moves),
 * shown with the pointer on the block or the keyboard on the grip; while it is dragged, lifted on
 * a band with a ring whose corners round only where the band meets the card's edge (`bandCorners`);
 * where it would drop, a crisp line in the card's own ink — white on the dark card, #262626 on the
 * light one, never the accent — with its glow and a dot at its start.
 */
import type { KeyboardEvent, PointerEvent, ReactNode } from "react";
import { bandCorners, bandRadius, SECTION_TITLES, type SectionKey } from "./prefs";
import { ChevronGlyph, GripGlyph } from "./glyphs";

/** Where the drag stands, for the card's blocks: the section dragged and the slot it would drop at. */
export interface DragState {
  section: SectionKey;
  slot: number;
}

export function SectionBlock({
  section,
  index,
  count,
  above,
  drag,
  onGripPointerDown,
  onMove,
  children,
}: {
  section: SectionKey;
  /** Its place among the blocks drawn, and how many there are. */
  index: number;
  count: number;
  /** Something stands above the first block in the card (the project). */
  above: boolean;
  drag: DragState | null;
  onGripPointerDown?: (section: SectionKey, event: PointerEvent<HTMLElement>) => void;
  /** The keyboard's move: one place up (-1) or down (1). */
  onMove?: (section: SectionKey, delta: -1 | 1) => void;
  children: ReactNode;
}) {
  const t = useT();
  const dragged = drag?.section === section;
  const corners = bandCorners(index, count, above);
  const band = corners.top && corners.bottom ? "both" : corners.top ? "top" : corners.bottom ? "bottom" : "middle";
  const lineTop = !!drag && !dragged && drag.slot === index;
  const lineBottom = !!drag && !dragged && drag.slot === count && index === count - 1;
  const title = SECTION_TITLES[section];
  const key = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    onMove?.(section, event.key === "ArrowUp" ? -1 : 1);
    // The grip keeps the keyboard: the block moved, its grip with it.
    const grip = event.currentTarget;
    requestAnimationFrame(() => grip.isConnected && grip.focus());
  };
  return (
    <div
      className="act-block"
      data-section-block={section}
      data-band={band}
      data-dragging={dragged ? "" : undefined}
      style={dragged ? { borderRadius: bandRadius(corners) } : undefined}
    >
      <button
        type="button"
        className="act-grip"
        aria-label={t("activity.section.move", { title })}
        title={t("activity.section.dragToMoveOnTheKeyboard")}
        aria-keyshortcuts="ArrowUp ArrowDown"
        data-grip={section}
        tabIndex={0}
        onPointerDown={(event) => onGripPointerDown?.(section, event)}
        onKeyDown={key}
      >
        <GripGlyph className="act-grip-glyph" />
      </button>
      {children}
      {dragged && <span className="act-band-ring" aria-hidden="true" style={{ borderRadius: bandRadius(corners) }} />}
      {lineTop && <span className="act-drop" data-drop="top" aria-hidden="true" />}
      {lineBottom && <span className="act-drop" data-drop="bottom" aria-hidden="true" />}
    </div>
  );
}

/**
 * A section's title: its label, « · count» quieter in tabular figures, the card's one chevron right
 * after it (with the pointer while open, always and turned while folded), and a slot at the right
 * for its own button. A title with no fold is words only.
 */
export function SectionTitle({
  label,
  count,
  folded,
  onToggle,
  right,
  tip,
}: {
  label: string;
  count?: string | null;
  /** Undefined: the section does not fold. */
  folded?: boolean;
  onToggle?: () => void;
  right?: ReactNode;
  tip?: string;
}) {
  const words = (
    <>
      <span className="activity-head-label">{label}</span>
      {count && <span className="activity-count">· {count}</span>}
    </>
  );
  return (
    <div className="act-title" data-folded={folded ? "" : undefined} data-title={label}>
      {folded === undefined ? (
        <span className="act-title-main" title={tip}>
          {words}
        </span>
      ) : (
        <button type="button" className="act-title-main" aria-expanded={!folded} title={tip} onClick={onToggle}>
          {words}
          <ChevronGlyph />
        </button>
      )}
      {right && <span className="act-title-right">{right}</span>}
    </div>
  );
}

/** A title's own button (the goal's «i», the gallery's «↗»): 24 square at the right, with the title's pointer, or lit while open. */
export function TitleButton({ label, on = false, onClick, children, ...rest }: { label: string; on?: boolean; onClick: () => void; children: ReactNode } & Record<`data-${string}`, string | undefined>) {
  return (
    <button type="button" className="act-title-button" data-on={on ? "" : undefined} aria-label={label} aria-pressed={on} title={label} onClick={onClick} {...rest}>
      {children}
    </button>
  );
}

/** A stop: 24 square, a square of 10 rounded 2.5, quiet brightening to the ink (card.rs `stop`). */
export function StopButton({ label, disabled, onClick, ...rest }: { label: string; disabled?: boolean; onClick: () => void } & Record<`data-${string}`, string | undefined>) {
  const t = useT();
  return <button type="button" className="act-stop" aria-label={label} title={t("chat.shared.stop")} disabled={disabled} onClick={onClick} {...rest} />;
}

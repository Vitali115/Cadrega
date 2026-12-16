import { useEffect, useRef } from "react";
import type { SpazioPageSummary } from "@cadrega/contracts";
import { intlLocale, useT } from "../i18n";
import { drawDots } from "./dotArt";
import { SpIcon, tintClass } from "./SpazioUI";

const day = (at: number) =>
  new Date(at).toLocaleDateString(intlLocale(), { day: "numeric", month: "short", ...(new Date(at).getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}) });

/**
 * A page as a card, the way Claude's gallery shows its artifacts: its first lines
 * on one sheet over its own picture of dots, nothing above it, the sheet fading
 * into the dots below; then its title and when it changed.
 */
export function SpazioCard({
  page,
  menuOpen,
  onOpen,
  onMenu,
}: {
  page: SpazioPageSummary;
  menuOpen: boolean;
  onOpen: () => void;
  onMenu: (x: number, y: number) => void;
}) {
  const t = useT();
  const name = page.title || t("spazio.untitled");
  return (
    <div className="spz-card" role="listitem">
      <button type="button" className="spz-card-hit" aria-label={name} onClick={onOpen} />
      <div className={`spz-card-preview ${tintClass(page.color)}`} aria-hidden="true">
        <DotArt seed={page.id} tint={page.color} />
        <div className="spz-sheet">
          <div className="spz-sheet-title">{name}</div>
          <SheetBody blocks={page.preview} />
        </div>
      </div>
      <div className="spz-card-foot">
        <span className="spz-card-text">
          <span className="spz-card-name">{name}</span>
          <span className="spz-card-meta">{page.trashedAt ? t("spazio.card.deletedAt", { date: day(page.trashedAt) }) : t("spazio.card.editedAt", { date: day(page.updatedAt) })}</span>
        </span>
        <button
          type="button"
          className={`spz-card-more ${menuOpen ? "is-open" : ""}`}
          aria-label={t("spazio.action.moreFor", { title: name })}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            onMenu(r.right - 220, r.bottom + 4);
          }}
        >
          <SpIcon name="more" size={17} />
        </button>
      </div>
    </div>
  );
}

/** The card's picture, drawn again when it changes size, colour or theme. */
function DotArt({ seed, tint }: { seed: string; tint?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const draw = () => {
      const css = getComputedStyle(el);
      drawDots(el, seed, css.color, Number(css.getPropertyValue("--spz-art-strength")) || 0.5);
    };
    draw();
    const resize = new ResizeObserver(draw);
    resize.observe(el);
    const theme = new MutationObserver(draw);
    theme.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    return () => {
      resize.disconnect();
      theme.disconnect();
    };
  }, [seed, tint]);
  return <canvas ref={canvas} className="spz-art" />;
}

/** A page's first lines, as the sheet prints them. */
function SheetBody({ blocks }: { blocks: SpazioPageSummary["preview"] }) {
  const t = useT();
  let n = 0;
  if (!blocks.length) return <div className="spz-sheet-body is-empty">{t("spazio.card.emptyPage")}</div>;
  return (
    <div className="spz-sheet-body">
      {blocks.map((b, i) => {
        n = b.type === "numbered" ? n + 1 : 0;
        if (b.type === "divider") return <hr key={i} />;
        if (/^h[1-6]$/.test(b.type)) return <p key={i} className="is-heading">{b.text}</p>;
        const mark = b.type === "bullet" ? "• " : b.type === "numbered" ? `${n}. ` : b.type === "todo" ? (b.checked ? "☑ " : "☐ ") : "";
        return (
          <p key={i} className={`is-${b.type}`}>
            {mark}
            {b.text}
          </p>
        );
      })}
    </div>
  );
}

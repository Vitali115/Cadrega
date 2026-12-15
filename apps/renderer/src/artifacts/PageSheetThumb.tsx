import type { SpazioPageSummary } from "@cadrega/contracts";
import { useT } from "../i18n";

/** The opening lines a sheet shows, at most. */
export const SHEET_LINES = 9;

/**
 * A Spazio page as a tile (Artefatti v3): a neutral sheet, all HTML and CSS (no canvas, so the
 * gallery's flight copies it whole), its title with a small dot of its colour when it has one, then
 * its opening blocks as the page writes them (headings, paragraphs, bullets, numbers, ticks, quotes,
 * code), fading out at the bottom.
 */
export function PageSheetThumb({ page }: { page: Pick<SpazioPageSummary, "title" | "color" | "preview"> }) {
  const t = useT();
  let number = 0;
  const lines = page.preview.slice(0, SHEET_LINES);
  return (
    <span className="ar-sheet" data-color={page.color}>
      <span className="ar-sheet-paper">
        <span className="ar-sheet-title">
          {page.color && <span className={`ar-sheet-dot is-${page.color}`} aria-hidden="true" />}
          <span className="ar-sheet-title-text">{page.title || t("artifacts.untitled.page")}</span>
        </span>
        <span className="ar-sheet-body">
          {lines.map((b, i) => {
            number = b.type === "numbered" ? number + 1 : 0;
            const kind = /^h[1-6]$/.test(b.type) ? (Number(b.type[1]) <= 2 ? "heading" : "subheading") : b.type;
            if (b.type === "divider") return <span key={i} className="ar-line is-divider" />;
            return (
              <span key={i} className={`ar-line is-${kind}`}>
                {b.type === "bullet" && <span className="ar-mark">•</span>}
                {b.type === "numbered" && <span className="ar-mark">{number}.</span>}
                {b.type === "todo" && <span className={`ar-tick ${b.checked ? "is-checked" : ""}`} />}
                <span className="ar-line-text">{b.text || " "}</span>
              </span>
            );
          })}
        </span>
      </span>
    </span>
  );
}

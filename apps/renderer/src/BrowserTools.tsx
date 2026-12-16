import { Icon } from "./ui";

/** A tool (or an app) on the new tab's sheet: its icon, its name, the keys that open it. */
export interface ToolSheetCard {
  key: string;
  label: string;
  /** An `Icon` name (ui.tsx). */
  icon: string;
  keys?: string[];
  /** Marks for the scripts that drive the page (`data-tool`, `data-app`): ids, never words. */
  attrs?: Record<`data-${string}`, string>;
  onSelect?: () => void;
}

/**
 * «Strumenti» (and the apps under it) on the browser's new tab: one sheet, its cells joined by
 * hairlines, three to a row (browser.css `.newtab-tools`). A cell has its icon pressed into the
 * sheet, its name, and a keycap for each key of its shortcut. The box around the sheet is what the
 * sheet is measured on: it drops the keycaps, then goes to two columns, then to a list, by its own
 * width, the same in a side panel, in the full view and in the styles' preview.
 */
export function ToolSheet({ cards }: { cards: readonly ToolSheetCard[] }) {
  return (
    <div className="newtab-sheet">
      <div className="newtab-tools">
        {cards.map((card) => (
          <button key={card.key} type="button" className="newtab-card" {...card.attrs} onClick={card.onSelect}>
            <span className="newtab-card-icon" aria-hidden="true">
              <Icon name={card.icon} />
            </span>
            <span className="newtab-card-label">{card.label}</span>
            {card.keys && (
              <span className="newtab-keys" aria-label={card.keys.join(" ")}>
                {card.keys.map((key) => (
                  <kbd key={key}>{key}</kbd>
                ))}
              </span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}

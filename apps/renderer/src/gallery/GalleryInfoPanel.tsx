import { formatDate, formatTime, useLocale } from "../i18n";
import type { GalleryInfo } from "./types";
import "./gallery-detail.css";

/**
 * What the info button shows of an item (06-popover-informazioni.jpg): its name and date, a card
 * with what it is and its measures, then how it was made. Only the content: the gallery puts it in
 * the app's popover under the info button, whose label says what it is. Nothing here is editable:
 * Photos' title, caption and keywords fields are not wanted.
 */
export function GalleryInfoPanel({ info }: { info: GalleryInfo }) {
  useLocale();
  const facts = info.facts?.filter(Boolean) ?? [];
  return (
    <div className="gl-info">
      <div className="gl-info-head">
        <div className="gl-info-name">{info.name}</div>
        {info.when != null && <div className="gl-info-when">{infoWhen(info.when)}</div>}
      </div>
      <div className="gl-info-card">
        <div className="gl-info-kind">{info.kind}</div>
        {info.detail != null && info.detail !== "" && <div className="gl-info-detail">{info.detail}</div>}
        {(facts.length > 0 || info.badge) && (
          <div className="gl-info-facts">
            {facts.map((fact, i) => (
              <span key={i} className="gl-info-fact">
                {fact}
              </span>
            ))}
            {info.badge && <span className="gl-info-badge">{info.badge}</span>}
          </div>
        )}
      </div>
      {info.rows && info.rows.length > 0 && (
        <dl className="gl-info-rows">
          {info.rows.map((row, i) => (
            <div key={i} className="gl-info-row">
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

/** «19 novembre 2026 · 03:00», in the person's time zone. */
export function infoWhen(ms: number) {
  const date = new Date(ms);
  return `${formatDate(date, { day: "numeric", month: "long", year: "numeric" })} · ${formatTime(date)}`;
}

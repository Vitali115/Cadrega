import { memo, type CSSProperties } from "react";
import type { HistoryContents } from "@cadrega/contracts";
import { CxMenu, useCxMenu } from "../CxMenu";
import { Icon } from "../ui";
import { formatDate, formatNumber, t, tPlural, useT } from "../i18n";
import { Button } from "./controls";
import { localSize, wrapFit, type MapBox, type MapMeasure, type MapNode, type TextWidth } from "./historyTree";

export function measuredWhen(at: number) {
  const minutes = Math.round((Date.now() - at) / 60_000);
  if (minutes < 1) return t("settings.history.map.now");
  if (minutes < 60) return t("settings.history.map.minutesAgo", { count: minutes });
  const hours = Math.round(minutes / 60);
  return hours < 48 ? t("settings.history.map.hoursAgo", { count: hours }) : formatDate(at, { day: "numeric", month: "short" });
}
export const worth = (node: MapNode, measure: MapMeasure) =>
  measure === "size" ? localSize(node.bytes) : tPlural("settings.history.map.records", node.records, { count: formatNumber(node.records) });
export function share(part: number, whole: number) {
  const value = (part / (whole || 1)) * 100;
  return value >= 10
    ? `${Math.round(value)}%`
    : value >= 0.1
      ? `${formatNumber(value, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`
      : t("settings.history.map.underTenth");
}

function boxLabel(box: MapBox, meter: TextWidth, name: string, value: string) {
  if (box.w <= 36 || box.h < 18) return null;
  if (box.holds) {
    if (meter(name, 11.5, 500) > box.w - 11) return null;
    return (
      <span className="hs-box-name">
        {name}
        {meter(`${name}   ${value}`, 11.5, 500) <= box.w - 12 && <em>{value}</em>}
      </span>
    );
  }
  const lines = wrapFit(name, box.w - 11, Math.min(2, Math.floor((box.h - 3) / 15)), (text) => meter(text, 11.5, 400));
  if (!lines) return null;
  return (
    <span className="hs-box-name">
      {lines.join("\n")}
      {box.h - 6 - lines.length * 15 >= 13 && meter(value, 10.5, 400) <= box.w - 11 && <small>{value}</small>}
    </span>
  );
}

/** Hit testing is delegated to the field, so moving over a dense map never remounts or remeasures the buttons. */
export const HistoryMap = memo(function HistoryMap({
  boxes,
  measure,
  meter,
  empty,
}: {
  boxes: MapBox[];
  measure: MapMeasure;
  meter: TextWidth;
  empty: string;
}) {
  // Its labels follow the language even when the boxes stay the same.
  useT();
  if (!boxes.length) return <div className="hs-map-empty">{empty}</div>;
  return (
    <>
      {boxes.map((box, i) => {
        const name = box.node.label ?? box.node.name;
        const value = worth(box.node, measure);
        return (
          <button
            key={i}
            type="button"
            data-i={i}
            data-tint={box.node.tint}
            aria-label={`${name}, ${value}`}
            tabIndex={-1}
            className={`hs-box${box.holds ? " holds" : ""}${box.node.copied ? " copied" : ""}`}
            style={
              {
                left: box.x,
                top: box.y,
                width: box.w,
                height: box.h,
                borderRadius: Math.min(5, box.w / 4, box.h / 4),
                "--hs-weight": `${Math.round(box.weight * 100)}%`,
              } as CSSProperties
            }
          >
            {boxLabel(box, meter, name, value)}
          </button>
        );
      })}
    </>
  );
});

export function MeasureButton({
  disk,
  measure,
  onChange,
  copies,
  onCopies,
  contents,
  measuring,
  at,
  onMeasure,
}: {
  disk: boolean;
  measure: MapMeasure;
  onChange(next: MapMeasure): void;
  copies: boolean;
  onCopies(next: boolean): void;
  contents: HistoryContents | null;
  measuring: boolean;
  at?: number;
  onMeasure(): void;
}) {
  const t = useT();
  const menu = useCxMenu();
  const again = measuring ? t("settings.history.map.measuring") : t("settings.history.measure.again");
  if (disk)
    return (
      <Button className="hs-measure" variant="ghost" disabled={measuring} onClick={onMeasure}>
        {again}
      </Button>
    );
  const note = contents ? t("settings.history.measure.forksNote", { part: localSize(contents.copies.bytes), whole: localSize(contents.bytes) }) : undefined;
  return (
    <>
      <Button
        className="hs-measure"
        variant="ghost"
        aria-haspopup="menu"
        aria-expanded={!!menu.anchor}
        aria-label={t("settings.history.measure.label")}
        onClick={(e) => menu.toggle(e.currentTarget)}
      >
        {measure === "size" ? t("settings.history.measure.size") : t("settings.history.measure.records")} <Icon name="stChevronDown" />
      </Button>
      {menu.anchor && (
        <CxMenu
          anchor={menu.anchor}
          align="end"
          label={t("settings.history.measure.label")}
          onClose={menu.close}
          focusFirst
          width={272}
          items={[
            { kind: "heading", label: t("settings.history.measure.heading") },
            { label: t("settings.history.measure.size"), radio: true, checked: measure === "size", onSelect: () => onChange("size") },
            { label: t("settings.history.measure.records"), radio: true, checked: measure === "records", onSelect: () => onChange("records") },
            { kind: "separator" },
            { label: t("settings.history.measure.copies"), tip: note, checked: copies, onSelect: () => onCopies(!copies) },
            { kind: "separator" },
            { label: again, shortcut: at ? measuredWhen(at) : undefined, disabled: measuring, onSelect: onMeasure },
          ]}
        />
      )}
    </>
  );
}

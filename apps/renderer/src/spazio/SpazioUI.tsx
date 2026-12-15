import type { SpazioColor } from "@cadrega/contracts";
import { SPAZIO_ICONS, type SpazioIconName } from "./icons";

/** The class that gives a page's colour to what it tones (spazio.css). */
export const tintClass = (color?: SpazioColor) => (color ? `spz-tint-${color}` : "");

/** One of Spazio's icons, drawn as Cadrega draws it, in the text colour. */
export function SpIcon({ name, size = 18, className }: { name: SpazioIconName; size?: number; className?: string }) {
  const icon = SPAZIO_ICONS[name];
  return (
    <svg
      className={`spz-icon ${className ?? ""}`}
      data-icon={`spazio/${name}`}
      width={size}
      height={size}
      viewBox={icon.viewBox}
      fill="currentColor"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: icon.body }}
    />
  );
}

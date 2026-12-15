import type { Look } from "./computersWords";

/**
 * A Computer drawn on the 24 grid, its screen telling its state (the designer's states B,
 * .test-data/connect-design/widget/ui.ts): lit, looking for it (the screen breathes), dark with
 * «z», amber with an up-arrow for another version, struck through when it removed this Mac,
 * empty when not known yet; `warn` is amber without the arrow (this Mac in trouble). The contract
 * says nothing of a machine's kind, so every computer is the same screen. Colours are the text's
 * and Settings' own (warn, danger), so it reads in every style.
 */
export function ComputerDrawing({ look, size = 24, title, laptop = false }: { laptop?: boolean; look: Look | "warn"; size?: number; title?: string }) {
  const scr = { x: 4.6, y: 5.1, w: 14.8, h: 9.3 },
    cx = scr.x + scr.w / 2,
    cy = scr.y + scr.h / 2;
  const fill = look === "on" ? "is-on" : look === "wait" ? "is-wait" : look === "version" || look === "warn" ? "is-warn" : "is-off";
  return (
    <svg
      className={`cp-mach${look === "off" || look === "removed" || look === "unknown" ? " is-dim" : ""}`}
      width={size}
      height={laptop ? size * 0.67 : size}
      viewBox={laptop ? "0 2.5 24 16" : "0 0 24 24"}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      {title && <title>{title}</title>}
      <rect className="cp-mach-o" x="3" y="3.5" width="18" height="12.5" rx="1.8" />
      <path className="cp-mach-o" d={laptop ? "M.5 17h23l-1 1.1h-21zM10 17v.4h4V17" : "M10.3 16.2l-.6 3.4M13.7 16.2l.6 3.4M8.2 19.8h7.6"} />
      {laptop && look === "on" && <path fill="currentColor" opacity=".23" d="M5 5.5h3v8H5zM10 7h7v.55h-7zM10 9h5v.55h-5zM12 11.5h5v1.5h-5z" />}
      <rect className={`cp-mach-scr ${fill}`} x={scr.x} y={scr.y} width={scr.w} height={scr.h} rx="0.8" />
      {look === "off" && (
        <>
          <text className="cp-mach-z" x={cx - 2.2} y={cy + 1.9}>
            z
          </text>
          <text className="cp-mach-z is-small" x={cx + 0.6} y={cy - 0.3}>
            z
          </text>
        </>
      )}
      {look === "removed" && <path className="cp-mach-slash" d={`M${scr.x + 1.2} ${scr.y + scr.h - 1} L${scr.x + scr.w - 1.2} ${scr.y + 1}`} />}
      {look === "version" && <path className="cp-mach-o cp-mach-up" d={`M${cx} ${cy + 2.4}V${cy - 2.4}M${cx - 2} ${cy - 0.5}l2-2 2 2`} />}
    </svg>
  );
}

/** The road a Computer was reached by, in a tile's corner: the bridge's arch, or two linked points (the same network, set by hand or this house's). */
export function RoadMark({ road, size = 16 }: { road: "direct" | "bridge" | "lan"; size?: number }) {
  return (
    <svg className="cp-road" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      {road === "bridge" ? (
        <>
          <path d="M2.5 16.5h19" />
          <path d="M5 16.5v-2.5a7 7 0 0 1 14 0v2.5" />
          <path d="M9 16.5v-3.2M15 16.5v-3.2M12 16.5v-4" />
        </>
      ) : (
        <>
          <circle cx="6" cy="12" r="2.2" />
          <circle cx="18" cy="12" r="2.2" />
          <path d="M8.2 12h7.6" />
        </>
      )}
    </svg>
  );
}

/** The page's mark beside its title: two computers. */
export function ComputersMark({ size = 26 }: { size?: number }) {
  return (
    <svg className="cp-title-mark" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <rect x="2.5" y="4" width="12" height="8.5" rx="1.4" />
      <path d="M1.5 15h14" />
      <rect x="13.5" y="9.5" width="8" height="10.5" rx="1.4" />
      <path d="M15.5 13h4" />
    </svg>
  );
}

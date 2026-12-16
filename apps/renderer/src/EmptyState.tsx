export type EmptyGlyphKind =
  | "bot" | "projects" | "activity" | "later"
  | "pages" | "review" | "terminal";

// The sidebar drawings match apps/shell/assets/inline/*-empty.svg.
// Activity shares its frame with the other landscape cards.
const brackets = {
  stroke: "currentColor",
  strokeOpacity: "0.78",
  strokeWidth: "1.5",
  strokeLinecap: "square",
  strokeLinejoin: "round",
} as const;

const card = (
  <>
    <rect x="4.5" y="6.5" width="27" height="23" rx="2" fill="currentColor" fillOpacity="0.065" />
    <path d="M6.5 6.5H29.5A2 2 0 0 1 31.5 8.5V12H4.5V8.5A2 2 0 0 1 6.5 6.5Z" fill="currentColor" fillOpacity="0.09" />
    <path d="M4.5 13.5V8.5A2 2 0 0 1 6.5 6.5H12.2" {...brackets} />
    <path d="M23.8 6.5H29.5A2 2 0 0 1 31.5 8.5V13.5" {...brackets} />
    <path d="M31.5 22.5V27.5A2 2 0 0 1 29.5 29.5H23.8" {...brackets} />
    <path d="M12.2 29.5H6.5A2 2 0 0 1 4.5 27.5V22.5" {...brackets} />
  </>
);

const glyphs = {
  bot: (
    <>
      <path d="M4.58 7.63A2.4 2.4 0 0 0 2.15 11.64L5.83 28.41A2.4 2.4 0 0 0 8.03 30.89L13.22 32.67A2.4 2.4 0 0 0 15.19 32.73L31.42 28.37A2.4 2.4 0 0 0 33.85 24.36L30.17 7.59A2.4 2.4 0 0 0 27.97 5.11L22.78 3.33A2.4 2.4 0 0 0 20.81 3.27Z" fill="currentColor" fillOpacity="0.065" />
      <path d="M9.0 11.49L3.15 9.45A2.4 2.4 0 0 1 4.58 7.63L20.81 3.27A2.4 2.4 0 0 1 22.78 3.33L27.97 5.11A2.4 2.4 0 0 1 29.45 6.0Z" fill="currentColor" fillOpacity="0.10" />
      <path d="M4.58 7.63A2.4 2.4 0 0 0 2.15 11.64L5.83 28.41A2.4 2.4 0 0 0 8.03 30.89L13.22 32.67A2.4 2.4 0 0 0 15.19 32.73L31.42 28.37A2.4 2.4 0 0 0 33.85 24.36L30.17 7.59A2.4 2.4 0 0 0 27.97 5.11L22.78 3.33A2.4 2.4 0 0 0 20.81 3.27Z" stroke="currentColor" strokeOpacity="0.78" strokeWidth="1.5" strokeDasharray="6.8 4.4" strokeDashoffset="2.4" strokeLinecap="square" strokeLinejoin="round" />
      <g transform="matrix(11.265 -3.025 -2.553 -11.652 21.606 19.234)" fill="currentColor" fillOpacity="0.86">
        <rect x="-0.518" y="-0.193" width="0.365" height="0.527" rx="0.045" />
        <rect x="0.154" y="-0.193" width="0.365" height="0.527" rx="0.045" />
      </g>
    </>
  ),
  projects: (
    <>
      <path d="M5.5 6.5H14.2L16.8 10H30.5A2 2 0 0 1 32.5 12V27.5A2 2 0 0 1 30.5 29.5H5.5A2 2 0 0 1 3.5 27.5V8.5A2 2 0 0 1 5.5 6.5Z" fill="currentColor" fillOpacity="0.065" />
      <path d="M5.5 6.5H14.2L16.8 10H30.5A2 2 0 0 1 32.5 12V13.8H3.5V8.5A2 2 0 0 1 5.5 6.5Z" fill="currentColor" fillOpacity="0.10" />
      <path d="M3.5 14V8.5A2 2 0 0 1 5.5 6.5H12.2" {...brackets} />
      <path d="M24.2 10H30.5A2 2 0 0 1 32.5 12V16.8" {...brackets} />
      <path d="M32.5 23.2V27.5A2 2 0 0 1 30.5 29.5H24.2" {...brackets} />
      <path d="M12.2 29.5H5.5A2 2 0 0 1 3.5 27.5V22.5" {...brackets} />
      <rect x="10" y="17.8" width="4.2" height="4.2" rx="0.7" fill="currentColor" fillOpacity="0.82" />
      <rect x="16" y="18.6" width="10" height="2.4" rx="0.6" fill="currentColor" fillOpacity="0.58" />
      <rect x="16" y="22.8" width="6.5" height="2.2" rx="0.6" fill="currentColor" fillOpacity="0.34" />
    </>
  ),
  activity: (
    <>
      {card}
      <rect x="9.5" y="14.5" width="3.8" height="3.8" rx="0.7" fill="currentColor" fillOpacity="0.84" />
      <rect x="15.2" y="15.1" width="11.2" height="2.5" rx="0.6" fill="currentColor" fillOpacity="0.74" />
      <rect x="15.2" y="20.0" width="7.2" height="2.2" rx="0.6" fill="currentColor" fillOpacity="0.38" />
    </>
  ),
  later: (
    <>
      <path d="M10.5 4.5H25.5A2 2 0 0 1 27.5 6.5V30.8L18 24.8L8.5 30.8V6.5A2 2 0 0 1 10.5 4.5Z" fill="currentColor" fillOpacity="0.065" />
      <path d="M10.5 4.5H25.5A2 2 0 0 1 27.5 6.5V10.4H8.5V6.5A2 2 0 0 1 10.5 4.5Z" fill="currentColor" fillOpacity="0.10" />
      <path d="M8.5 13.5V6.5A2 2 0 0 1 10.5 4.5H14.5" {...brackets} />
      <path d="M21.5 4.5H25.5A2 2 0 0 1 27.5 6.5V13.5" {...brackets} />
      <path d="M8.5 23.2V30.6L13.5 27.5" {...brackets} />
      <path d="M22.5 27.5L27.5 30.6V23.2" {...brackets} />
      <path d="M15.8 26.2L18 24.8L20.2 26.2" stroke="currentColor" strokeOpacity="0.56" strokeWidth="1.4" strokeLinecap="square" />
      <rect x="15.9" y="13.2" width="4.2" height="4.2" rx="0.7" fill="currentColor" fillOpacity="0.82" />
    </>
  ),
  pages: (
    <>
      <path d="M9.5 4.5H21.2L28.5 11.8V29.5A2 2 0 0 1 26.5 31.5H9.5A2 2 0 0 1 7.5 29.5V6.5A2 2 0 0 1 9.5 4.5Z" fill="currentColor" fillOpacity="0.065" />
      <path d="M7.5 10.4V6.5A2 2 0 0 1 9.5 4.5H21.2V10.4Z" fill="currentColor" fillOpacity="0.10" />
      <path d="M21.2 4.5L28.5 11.8H22.7A1.5 1.5 0 0 1 21.2 10.3V4.5Z" fill="currentColor" fillOpacity="0.16" />
      <path {...brackets} d="M7.5 12V6.5A2 2 0 0 1 9.5 4.5H14M19 4.5H21.2L28.5 11.8V14M28.5 24V29.5A2 2 0 0 1 26.5 31.5H22M14 31.5H9.5A2 2 0 0 1 7.5 29.5V24" />
      <rect x="12" y="15.2" width="11.8" height="2.4" rx="0.6" fill="currentColor" fillOpacity="0.82" />
      <rect x="12" y="19.8" width="9.6" height="2.2" rx="0.6" fill="currentColor" fillOpacity="0.48" />
      <rect x="12" y="24.0" width="6.8" height="2.2" rx="0.6" fill="currentColor" fillOpacity="0.38" />
    </>
  ),
  review: (
    <>
      {card}
      <path d="M11.6 13.0V17.4M9.4 15.2H13.8" stroke="currentColor" strokeOpacity="0.82" strokeWidth="1.65" strokeLinecap="square" />
      <rect x="16.4" y="14.1" width="10.2" height="2.3" rx="0.6" fill="currentColor" fillOpacity="0.72" />
      <path d="M9.6 21.4H13.6" stroke="currentColor" strokeOpacity="0.46" strokeWidth="1.65" strokeLinecap="square" />
      <rect x="16.4" y="20.3" width="7.4" height="2.3" rx="0.6" fill="currentColor" fillOpacity="0.36" />
    </>
  ),
  terminal: (
    <>
      {card}
      <path d="M10.6 14.6L14.4 18.2L10.6 21.8M17.2 21.8H23.8" stroke="currentColor" strokeOpacity="0.82" strokeWidth="1.7" strokeLinecap="square" strokeLinejoin="miter" />
    </>
  ),
};

export function EmptyGlyph({ kind, className, size = 36 }: { kind: EmptyGlyphKind; className?: string; size?: number }) {
  return (
    <svg className={className ? `empty-glyph ${className}` : "empty-glyph"} viewBox="0 0 36 36" width={size} height={size} fill="none" aria-hidden="true">
      {glyphs[kind]}
    </svg>
  );
}

// The panel illustrations use the canvas's ink levels. The opaque front
// hides the card behind it even on a translucent panel.
const agents = (
  <>
    <path d="M66 61c12 0 6 9 18 9M96 45v8q0 4-2 6" stroke="var(--es-peak)" strokeWidth="2" strokeDasharray="2.1 4.5" />
    <g transform="rotate(10 81 30)">
      <path d="M81 17V9" stroke="var(--es-peak)" strokeWidth="2.3" />
      <circle cx="81" cy="8" r="3.1" fill="var(--es-detail)" />
      <rect x="60" y="17" width="43" height="33" rx="8" fill="var(--es-back)" stroke="var(--es-edge)" strokeWidth="2" />
      <path d="M63 24q0-4 5-4h26" stroke="var(--es-ink)" strokeOpacity=".06" strokeWidth="1.7" />
      <g fill="var(--es-detail)">
        <rect x="73" y="27" width="4.3" height="9.5" rx="1.6" />
        <rect x="86" y="27" width="4.3" height="9.5" rx="1.6" />
      </g>
      <path d="M79 41h5" stroke="var(--es-sub)" strokeWidth="2.4" />
    </g>
    <g transform="rotate(-8 44 55)">
      <path d="M44 34V23" stroke="var(--es-peak)" strokeWidth="2.8" />
      <circle cx="44" cy="22" r="4.2" fill="var(--es-bright)" />
      <rect x="15" y="33" width="58" height="44" rx="10" fill="var(--es-fill)" stroke="var(--es-line)" strokeDasharray="17 7 11 7 16 6" strokeDashoffset="5" strokeWidth="2.6" strokeLinecap="butt" />
      <g fill="var(--es-title)">
        <rect x="31" y="46" width="6" height="12" rx="2" />
        <rect x="51" y="46" width="6" height="12" rx="2" />
      </g>
      <path d="M38 64q6 3.2 12 0" stroke="var(--es-sub)" strokeWidth="2.8" />
    </g>
    {/* Orchestra */}
    <path transform="translate(82 58)" d="M12 3c7.2 0 9 1.8 9 9s-1.8 9-9 9-9-1.8-9-9 1.8-9 9-9" fill="var(--es-fill)" stroke="var(--es-detail)" strokeWidth="2.45" />
    <path d="m13 34-7-2m12-5-6-7m14 4-.7-5" stroke="var(--es-line)" strokeWidth="2.4" />
  </>
);

const pointer = "M77 57q-.3-1.8 1.4-1L101 68q1.8 1-.2 1.6l-9.2 2.2-5.4 8.7q-1 1.4-1.6-.2Z";
const widgets = (
  <>
    <g transform="rotate(11 80 32)">
      <rect x="56" y="11" width="46" height="39" rx="7" stroke="var(--es-edge)" strokeWidth="2.1" fill="var(--es-back)" />
      <path d="M65 36l8-8 6 4 11-11" stroke="var(--es-detail)" strokeWidth="2.6" />
      <circle cx="90" cy="21" r="2.8" fill="var(--es-detail)" />
    </g>
    <g transform="rotate(-7 47 51)">
      <rect x="15" y="25" width="64" height="50" rx="8" fill="var(--es-fill)" />
      <path d="M15 38v-5q0-8 8-8h48q8 0 8 8v5Z" fill="var(--es-back)" />
      <rect x="15" y="25" width="64" height="50" rx="8" stroke="var(--es-line)" strokeWidth="2.6" strokeDasharray="15 7 14 7 15 7 12 7 12 7" strokeDashoffset="4" strokeLinecap="butt" />
      <circle cx="24" cy="32" r="1.7" fill="var(--es-sub)" />
      <circle cx="30" cy="32" r="1.7" fill="var(--es-edge)" />
      <rect x="26" y="55" height="10" width="7.5" rx="1.8" fill="var(--es-peak)" />
      <rect x="38" y="45" height="20" width="7.5" rx="1.8" fill="var(--es-detail)" />
      <rect x="50" y="51" height="14" width="7.5" rx="1.8" fill="var(--es-edge)" />
      <rect x="62" y="42" height="23" width="7.5" rx="1.8" fill="var(--es-bright)" />
    </g>
    <path d={pointer} stroke="var(--es-page)" fill="var(--es-page)" strokeWidth="6" />
    <path d={pointer} stroke="var(--es-cursor)" fill="var(--es-pointer)" strokeWidth="2.2" />
    <path d="m13 22-6-3m13-3-4-7m13 5 1-5" stroke="var(--es-line)" strokeWidth="2.4" />
  </>
);

const files = (
  <>
    <g transform="rotate(-6 52 51)">
      <path d="M17 67V30q0-6 6-6h15q3 0 5 3l4 5h31q6 0 6 6v29q0 7-7 7H24q-7 0-7-7Z" stroke="var(--es-edge)" strokeWidth="2.25" fill="var(--es-back)" />
      <path d="M21 33v-2q0-3 3-3h12" stroke="var(--es-fold)" strokeWidth="1.7" />
    </g>
    <g className="es-back">
      <g transform="rotate(10 68 36)">
        <path d="M47 58V14q0-6 6-6h23l13 13v37Z" stroke="var(--es-peak)" strokeWidth="2.2" fill="var(--es-back)" />
        <path d="M76 8v10q0 3 3 3h10" stroke="var(--es-peak)" strokeWidth="2.1" fill="var(--es-fold)" />
        <path d="m60 25-5 5 5 5m15-10 5 5-5 5m-6-12-3.5 14" stroke="var(--es-bright)" strokeWidth="2.45" />
      </g>
    </g>
    <g className="es-front">
      <g transform="rotate(-6 52 51)">
        <path d="m18 68 5-20q1.5-6 8-6h53q7 0 5 7l-6 20q-1.6 6-8 6H24q-8 0-6-7Z" fill="var(--es-fill)" stroke="var(--es-line)" strokeWidth="2.6" strokeDasharray="14 7 12 7 14 7" strokeLinecap="butt" />
        <path d="M33 53h13" stroke="var(--es-peak)" strokeWidth="3.15" />
      </g>
    </g>
    <g className="es-pointer">
      <path d="m73 56 24 12-10 3-6 9Z" fill="var(--es-page)" stroke="var(--es-page)" strokeWidth="6.5" />
      <path d="M73 56q-.4-1.6 1.4-.8L97 67q1.8 1-.2 1.5l-9.2 2.4-5.3 8.6q-1.1 1.6-1.7-.2Z" fill="var(--es-pointer)" stroke="var(--es-cursor)" strokeWidth="2.15" />
    </g>
    <path className="es-rays" d="m13 24-6-3m12-3-4-7m13 5 1-6" stroke="var(--es-line)" strokeWidth="2.4" />
  </>
);

const artifacts = (
  <>
    <g transform="rotate(12 74 36)">
      <rect x="49" y="12" width="49" height="51" rx="7" stroke="var(--es-edge)" fill="var(--es-back)" strokeWidth="2.1" />
      <path d="M62 23h25M75 31h12" stroke="var(--es-sub)" strokeWidth="3" />
      <rect x="77" y="39" width="11" height="11" rx="2.2" fill="var(--es-line)" />
    </g>
    <g transform="rotate(-8 47 51)">
      <rect x="18" y="24" width="58" height="52" rx="8" fill="var(--es-fill)" stroke="var(--es-line)" strokeWidth="2.6" strokeDasharray="15 7 13 7 14 7 16 7 11 7" strokeLinecap="butt" strokeDashoffset="4" />
      <path d="m47 34 14 8v16l-14 8-14-8V42Z" fill="var(--es-back)" />
      <path d="m33 42 14-8 14 8-14 8Z" fill="var(--es-edge)" />
      <path d="m33 42 14 8v16l-14-8Z" fill="var(--es-fold)" />
      <path d="m47 34 14 8v16l-14 8-14-8V42Zm-14 8 14 8 14-8m-14 8v16" stroke="var(--es-detail)" strokeWidth="2.15" />
    </g>
    <path d="m15 22-6-2m12-4-4-7m13 5 1-5" stroke="var(--es-line)" strokeWidth="2.4" />
  </>
);

const media = (
  <>
    <g transform="rotate(11 80 32)">
      <rect x="55" y="11" width="48" height="40" rx="6" fill="var(--es-back)" stroke="var(--es-edge)" strokeWidth="2.1" />
      <path d="M62 17h34m-34 28h34" stroke="var(--es-peak)" strokeWidth="2.3" strokeDasharray="2.6 5.2" strokeLinecap="square" />
      <path d="M78 24q0-1.6 1.5-.8L91 30q1.5.9 0 1.8l-11.5 6.8Q78 39.4 78 38Z" fill="var(--es-bright)" />
    </g>
    <g transform="rotate(-8 45 53)">
      <rect x="14" y="28" width="62" height="47" rx="7" stroke="var(--es-line)" strokeWidth="2.6" strokeDasharray="16 7 15 7 13 7 13 7 10 7" strokeDashoffset="5" strokeLinecap="butt" fill="var(--es-fill)" />
      <circle cx="54" cy="42" r="4.6" fill="var(--es-bright)" />
      <path d="m38 64 16-14q1.6-1.5 3.2.3L68 64" fill="var(--es-back)" stroke="var(--es-peak)" strokeWidth="2.1" />
      <path d="m23 64 13-16q2.2-2.6 4.4 0L54 64Z" fill="var(--es-fold)" />
      <path d="m23 64 13-16q2.2-2.6 4.4 0L54 64" stroke="var(--es-detail)" strokeWidth="2.45" />
    </g>
    <path d="M13 25 6 22m13-3-5-7m14 5 1.6-6" stroke="var(--es-line)" strokeWidth="2.4" />
  </>
);

const illustrations = { agents, widgets, files, artifacts, media };

export function IllustratedEmpty({ kind, title, text, filtered, action }: {
  kind: keyof typeof illustrations;
  title?: string;
  text: string;
  filtered?: boolean;
  action?: { label: string; onClick: () => void };
}) {
  const drawing = (
    <svg viewBox="0 0 116 90" width="110" height="85" fill="none" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true" opacity={filtered ? 0.68 : undefined}>
      {illustrations[kind]}
    </svg>
  );
  return (
    <div className="illustrated-empty" data-kind={kind}>
      {action ? (
        <button type="button" aria-label={action.label} onClick={action.onClick}>{drawing}</button>
      ) : drawing}
      {title && <strong>{title}</strong>}
      <span>{text}</span>
    </div>
  );
}

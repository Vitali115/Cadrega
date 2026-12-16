export type EmptyGlyphKind =
  | "bot" | "projects" | "activity" | "later"
  | "artifacts" | "media" | "pages" | "agents"
  | "review" | "widgets" | "files" | "terminal";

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
  artifacts: (
    <>
      <rect x="9.5" y="4.5" width="21.5" height="20.5" rx="2" fill="currentColor" fillOpacity="0.045" />
      <path d="M24.5 4.5H29A2 2 0 0 1 31 6.5V11" stroke="currentColor" strokeOpacity="0.40" strokeWidth="1.5" strokeLinecap="square" />
      <rect x="4.5" y="10.5" width="22" height="21" rx="2" fill="currentColor" fillOpacity="0.075" />
      <path d="M6.5 10.5H24.5A2 2 0 0 1 26.5 12.5V15H4.5V12.5A2 2 0 0 1 6.5 10.5Z" fill="currentColor" fillOpacity="0.10" />
      <path {...brackets} d="M4.5 17V12.5A2 2 0 0 1 6.5 10.5H11M20 10.5H24.5A2 2 0 0 1 26.5 12.5V17M26.5 25V29.5A2 2 0 0 1 24.5 31.5H20M11 31.5H6.5A2 2 0 0 1 4.5 29.5V25" />
      <rect x="9.5" y="15.8" width="5.2" height="5.2" rx="0.7" fill="currentColor" fillOpacity="0.82" />
      <rect x="16.5" y="15.8" width="5.2" height="5.2" rx="0.7" fill="currentColor" fillOpacity="0.40" />
      <rect x="9.5" y="23.2" width="12.2" height="2.4" rx="0.6" fill="currentColor" fillOpacity="0.52" />
    </>
  ),
  media: (
    <>
      {card}
      <rect x="10" y="12.2" width="4" height="4" rx="0.7" fill="currentColor" fillOpacity="0.82" />
      <path d="M9 25L15.5 18.2L20.2 22.8L23.2 19.8L27 23.6V25H9Z" fill="currentColor" fillOpacity="0.58" />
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
  agents: (
    <>
      {card}
      <path d="M18 15V18H12.5V20.5M18 18H23.5V20.5" stroke="currentColor" strokeOpacity="0.44" strokeWidth="1.5" strokeLinecap="square" strokeLinejoin="miter" />
      <rect x="15.8" y="10.6" width="4.4" height="4.4" rx="0.7" fill="currentColor" fillOpacity="0.82" />
      <rect x="10.6" y="20.6" width="3.8" height="3.8" rx="0.7" fill="currentColor" fillOpacity="0.66" />
      <rect x="21.6" y="20.6" width="3.8" height="3.8" rx="0.7" fill="currentColor" fillOpacity="0.66" />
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
  widgets: (
    <>
      {card}
      <rect x="9.4" y="11.8" width="7.4" height="12.6" rx="1" fill="currentColor" fillOpacity="0.72" />
      <rect x="19" y="11.8" width="7.6" height="5.4" rx="1" fill="currentColor" fillOpacity="0.40" />
      <rect x="19" y="19" width="7.6" height="5.4" rx="1" fill="currentColor" fillOpacity="0.56" />
    </>
  ),
  files: (
    <>
      <rect x="7.5" y="4.5" width="21" height="27" rx="2" fill="currentColor" fillOpacity="0.065" />
      <path d="M9.5 4.5H26.5A2 2 0 0 1 28.5 6.5V10.4H7.5V6.5A2 2 0 0 1 9.5 4.5Z" fill="currentColor" fillOpacity="0.10" />
      <path {...brackets} d="M7.5 12V6.5A2 2 0 0 1 9.5 4.5H14M22 4.5H26.5A2 2 0 0 1 28.5 6.5V12M28.5 24V29.5A2 2 0 0 1 26.5 31.5H22M14 31.5H9.5A2 2 0 0 1 7.5 29.5V24" />
      <path d="M15 15L11.6 18.4L15 21.8M21 15L24.4 18.4L21 21.8" stroke="currentColor" strokeOpacity="0.82" strokeWidth="1.65" strokeLinecap="square" strokeLinejoin="miter" />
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

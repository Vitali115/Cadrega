/**
 * The pages' home with nothing to show (docs/spazio.md): a dashed sheet with a folded corner, the
 * sheet behind it and a pencil, in the family of the canvas's empty page. One ink at several
 * strengths over the page's own ground (spazio.css `.spz-blank`), so it reads in every style, dark
 * and light. Where a page can be made (`onCreate`) the drawing makes one, and a hand-drawn arrow
 * leads to «Nuova pagina» at the bar's end; in the Cestino, under a tag or a search it steps back.
 */
import { useT } from "../i18n";

/**
 * The hint's hand: the canvas's single-stroke letters (canvas/canvasApp.js HAND), each
 * [advance, path] on a 30 px line with the baseline at y≈18, with the «N» and «v» that «Nuova
 * pagina» needs. No font is loaded: the words are paths, offline in every theme. A letter it lacks
 * gives null, and the hint falls back to a system script face.
 */
const HAND: Record<string, [number, string?]> = {
  " ": [5.6],
  "’": [4.6, "M1.7 -14.1L.2 -10.7"],
  "'": [4.6, "M1.7 -14.1L.2 -10.7"],
  a: [9.5, "M6.4 -6.9C5.1 -10.8 -1.9 -1.3 1.1 .1C2.5 1 5.2 -3.2 6.7 -7.7Q5 -.8 7.9 -.4"],
  b: [9.6, "M1.5 -15Q.7 -8.9 .6 -.2C2 -5 5.1 -8.8 6.8 -7.4Q9.4 -4.5 1.4 .3"],
  c: [8.6, "M5.9 -6.3C7.2 -11.1 -1.8 -5.8 .7 -.9Q2.2 1.5 7 -2.4"],
  d: [9.5, "M6 -6.4C3.6 -11.7 -2.5 .1 1.6 0C6.5 .4 9.2 -16.2 8.6 -15.4Q8.2 -16.2 6.9 -6Q6.3 -2 7.3 .3"],
  e: [8.6, "M.6 -3.3C9.5 -4.7 5.4 -11.7 1.3 -6C-1.6 -1.7 1 .6 3.1 .1Q5.4 -.4 7.1 -2.4"],
  f: [6.4, "M.9 -4.4C6.4 -13.8 3.4 -18.9 2 -12.4Q.9 -5.6 1.1 7.6M-1.2 -7.1Q2.1 -7.9 5.6 -7.6"],
  g: [9.6, "M6.8 -6.2C5.5 -11.3 -2.7 -.4 1.6 -.2C3.1 -.2 6 -4.5 6.8 -7.4C6.5 1.5 6 8.7 2.4 8.6C-.9 8.5 1.5 4 8.8 1.8"],
  h: [9.5, "M2.4 -15C1.8 -10.4 .3 -3.5 .5 .3C2.3 -4.4 6.9 -11.5 6.5 -6Q5.6 .1 8 -.4"],
  i: [4.6, "M1.5 -7.2Q.9 -4.1 1.3 -.3 M2 -11.6l.1 -.6"],
  k: [9.2, "M2.4 -15C1.8 -10.4 .3 -3.5 .5 .3C1.6 -3.6 3.8 -7.4 6.2 -7.6C8.6 -7.7 6.6 -3.9 2.2 -3.6Q5.2 -2.6 6 -.9Q6.8 .5 8.4 -.5"],
  l: [5.6, "M.9 -4.4C6.4 -13.8 3.1 -18.9 1.8 -12.3Q-.6 -1.2 2.8 -.1"],
  m: [13.6, "M1 -7.1Q1.5 -5 .4 -.2C1.8 -3.7 6.7 -13.6 5.1 -.5C7 -5.8 10.1 -10.8 10.4 -6.5Q10.4 .3 12 -.8"],
  n: [9.5, "M.8 -7.2Q1.1 -4.3 .3 -.1C3.4 -6.5 6.9 -11.3 6.4 -5.5Q6.1 -.2 8 -.5"],
  o: [9.6, "M5.4 -8.1C1 -9 -.9 -.3 2.2 .1C6.1 .7 8.9 -7.9 4.1 -7.2"],
  p: [9.5, "M1.3 -7.7L1 7C.7 -.8 2 -7 5.5 -7.8C9.6 -8.6 6.7 -1.4 1.5 -.1"],
  r: [7.6, "M.8 -7.3Q1.1 -4.5 .5 0Q3.1 -8.2 6.4 -7.7"],
  s: [7.6, "M5.8 -7.2C5.4 -9.1 -.9 -6.8 1.7 -4.6C2.7 -3.9 7.2 -2.6 4.7 -.8Q2.5 .7 .2 -.3"],
  t: [6.6, "M2.4 -12Q-.2 1.4 4.8 -.5M-.9 -7.4Q3.2 -8.3 6 -8.1"],
  u: [9.6, "M1.3 -7C-1 1.5 2.2 3.4 6.5 -7.4Q5.8 -.8 7.6 -.3"],
  v: [8.9, "M.7 -7.3Q1.4 -6.9 1.9 -5.4Q2.6 -2.3 3.4 -.1Q5.7 -3.6 6.5 -7.6Q7.2 -6.3 8.4 -6.7"],
  w: [12.8, "M.9 -7.3C-.4 -2.6 .6 .6 2.3 -.1C3.6 -.7 4.5 -3.6 5.2 -6.2C5 -2.2 5.9 .6 7.5 -.1C9.2 -.9 10.4 -4.4 10.6 -7.6Q10.9 -6 12.4 -6.3"],
  C: [11.6, "M9 -11C11 -17 1 -12 .9 -3.2Q1 3.5 9 -2.6"],
  D: [12.6, "M2 -12Q1 -7 1.3 .5 M-1 -11.8C6 -16.8 12 -14 10 -7.5Q8 -.6 1 .3"],
  N: [12.8, "M1.3 .3Q1.2 -7 2.5 -13.3Q5.4 -6.2 8.5 -.2Q8.5 -7.6 10.4 -14"],
  O: [12.6, "M6.5 -13.1C1.5 -14.1 -2.6 -.2 3.5 .4C10 .7 14 -14.6 7.3 -14L5 -12.4"],
};
/** Each letter a little off the line, [baseline, skew, turn, height], as the concept's were. */
const HAND_JITTER: [number, number, number, number][] = [
  [18, -11, 2.4, 1], [18.89, -9.8, -2.4, 1.062], [18.65, -13.3, 2.39, 0.984], [18.06, -8.1, -2.38, 0.942], [18.21, -14, 2.37, 1.031], [18.44, -8.4, -2.35, 1.05],
  [17.73, -12.7, 2.33, 0.956], [17.25, -10.2, 2.27, 1.054], [18.39, -8.3, 2.2, 0.939], [18.03, -14, -2.15, 0.991], [18.32, -8.2, 2.11, 1.063], [18.92, -13.1, -2.06, 0.993],
  [18.54, -10, 2, 0.939], [17.43, -10.7, -1.95, 1.023], [17.11, -12.5, 1.89, 1.055], [17.72, -8.6, -1.82, 0.963], [17.94, -13.9, 1.76, 0.954], [17.57, -8.1, -1.69, 1.049],
  [17.82, -13.4, 1.62, 1.033], [18.8, -9.6, -1.54, 0.943], [19.08, -11.2, 1.46, 0.981], [18.22, -12, -1.38, 1.062],
];

/** Words as strokes on a 30 px line, or null when a letter is not in the hand. */
export function handwriting(text: string): { width: number; strokes: { d: string; transform: string }[] } | null {
  let x = 4,
    i = 0;
  const strokes: { d: string; transform: string }[] = [];
  for (const ch of text) {
    const glyph = Object.hasOwn(HAND, ch) ? HAND[ch] : undefined;
    if (!glyph) return null;
    if (glyph[1]) {
      const [y, skew, turn, tall] = HAND_JITTER[i++ % HAND_JITTER.length]!;
      strokes.push({ d: glyph[1], transform: `translate(${x.toFixed(1)} ${y}) skewX(${skew}) rotate(${turn}) scale(1 ${tall})` });
    }
    x += glyph[0];
  }
  return { width: Math.ceil(x + 3), strokes };
}

/** Vitali's drawing (outputs/canvas-vuoto/pagina.svg), its colours taken to the ink's strengths. */
const art = (
  <svg className="spz-blank-art" viewBox="0 0 116 90" width="110" height="85" fill="none" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
    <g className="spz-art-back">
      <g transform="rotate(11 62 43)">
        <rect x="40" y="9" width="45" height="58" rx="6" fill="var(--es-back)" stroke="var(--es-edge)" strokeWidth="2.1" />
        <path d="M59 19h16m-16 7h12" stroke="var(--es-detail)" strokeWidth="2.5" />
      </g>
    </g>
    <g className="spz-art-front">
      <g transform="rotate(-8 47 50)">
        {/* The opaque front hides the sheet behind it. */}
        <path d="M30 17h23l15 15v39q0 7-7 7H30q-7 0-7-7V24q0-7 7-7Z" fill="var(--es-fill)" />
        <path d="M53 17v11q0 4 4 4h11Z" fill="var(--es-fold)" />
        <path d="M53 18v10q0 4 4 4h10" stroke="var(--es-line)" strokeWidth="2" />
        <path d="M23 32v-8q0-7 7-7h9m8 0h6l15 15v5m0 8v13m0 7v6q0 7-7 7h-9m-8 0H30q-7 0-7-7v-5m0-7V40" stroke="var(--es-line)" strokeWidth="2.6" strokeLinecap="butt" />
        <path d="M33 36h12" stroke="var(--es-title)" strokeWidth="3.4" />
        <path d="M33 45h23M33 53h15" stroke="var(--es-edge)" strokeWidth="3.1" />
        <path d="M33 67c4-5 8-7 6-2s8-5 7-1c-1 3 6 2 9 1" stroke="var(--es-detail)" strokeWidth="2.1" />
      </g>
    </g>
    <g className="spz-art-pencil">
      <g transform="translate(58 67) rotate(41)">
        {/* A halo of the ground, so the pencil stands clear of the sheet's lines. */}
        <path d="M0 0-6-12v-37q0-3.5 3.5-3.5h5Q6-52.5 6-49v37Z" stroke="var(--es-page)" strokeWidth="5.6" fill="var(--es-page)" />
        <path d="m0 0-6-12 6-4 6 4Z" fill="var(--es-tip)" />
        <path d="m0 0-2.6-5.3h5.2Z" fill="var(--es-lead)" />
        <path d="M-6-12v-31H6v31l-4-1.6-4 1.6-2-1.6Z" fill="var(--es-wood)" />
        <path d="M-6-12v-31h4v31l-2-1.6Z" fill="var(--es-wood-lit)" />
        <path d="M2-13.6V-43h4v31Z" fill="var(--es-wood-shade)" />
        <path d="M-6-47v-2q0-3.5 3.5-3.5h5Q6-52.5 6-49v2Z" fill="var(--es-rubber)" />
        <path d="M-6-47H6v4H-6Z" fill="var(--es-bright)" />
      </g>
    </g>
    <path className="spz-art-rays" d="M16 24 9 21m13-3-5-7m13 3 1-7" stroke="var(--es-line)" strokeWidth="2.4" />
  </svg>
);

export function PagesEmpty({ title, text, onCreate }: { title: string; text?: string; /** A page can be made here: the drawing makes one and the arrow shows where else. */ onCreate?: () => void }) {
  const t = useT();
  const words = t("spazio.action.newPage");
  const drawn = onCreate ? handwriting(words) : null;
  return (
    <div className={`spz-blank ${onCreate ? "is-inviting" : "is-aside"}`}>
      {onCreate ? (
        <button type="button" className="spz-blank-make" aria-label={words} data-tip={words} onClick={onCreate}>
          {art}
        </button>
      ) : (
        art
      )}
      <strong className="spz-blank-title">{title}</strong>
      {text && <span className="spz-blank-text">{text}</span>}
      {onCreate && (
        // The pointer's way to the same button: the bar's own is the one named and reached by keys.
        <div className="spz-hint" aria-hidden="true" onClick={onCreate}>
          {drawn ? (
            <svg className="spz-hint-writing" width={drawn.width} height="30" viewBox={`0 0 ${drawn.width} 30`}>
              {drawn.strokes.map((stroke, i) => (
                <path key={i} d={stroke.d} transform={stroke.transform} />
              ))}
            </svg>
          ) : (
            <span className="spz-hint-script">{words}</span>
          )}
          <svg className="spz-hint-curl" viewBox="0 0 75 54">
            <path d="M3 46C34 48 65 35 65 4M53 15Q61 8 65 3Q69 10 72 18" />
          </svg>
        </div>
      )}
    </div>
  );
}

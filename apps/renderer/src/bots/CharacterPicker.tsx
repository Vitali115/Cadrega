import { BOT_COLORS, type BotColor, type BotShape } from "@cadrega/contracts";
import { BotMark } from "./BotMark";
import { FACES, voltoOf } from "./cubo";
import { BOT_INK, COLOR_NAMES, FIXED_COLOR, hasOriginal, isLight, originalSwatch, paletteHue } from "./palette";
import { useT } from "../i18n";

const PALETTE = BOT_COLORS.filter((c) => c !== "original");

/**
 * The three faces as the picker's cells pick them, for a compact row of their glyphs («Nuovo
 * Bot»): the Bot's own face keeps its body; another takes that face's body, and the palette's hue
 * of an official or fixed look.
 */
export function faceChoices(shape: BotShape, color: BotColor) {
  const face = voltoOf(shape);
  const hue = color === "original" || FIXED_COLOR[shape] ? paletteHue(shape, color) : undefined;
  return FACES.map(({ volto, shape: s, name }) => ({
    volto,
    name,
    own: volto === face,
    pick: volto === face ? ({ shape } as const) : ({ shape: s, color: hue } as const),
  }));
}

/** The colours a body can take, as the picker shows them: none for a fixed look. */
export const colorChoices = (shape: BotShape): BotColor[] =>
  FIXED_COLOR[shape] ? [] : hasOriginal(shape) ? ["original", ...PALETTE] : PALETTE;

/**
 * The character picker (the create dialog and the avatar editor): the Bot
 * Cubo's three faces as 48 px cells with a still 36 px mark, a 1 px ring 3 px
 * out that follows the body, then the colours six and five to a row. A Bot made
 * with a body of before keeps it, and its face shows picked; one with an
 * official look ("Originale", first swatch) keeps it and takes the palette too.
 * The pumpkin wears its own orange and its palette goes.
 */
export function CharacterPicker({
  shape,
  color,
  onShape,
  onColor,
  showRings = true,
}: {
  shape: BotShape;
  color: BotColor;
  onShape(shape: BotShape, color?: BotColor): void;
  onColor(color: BotColor): void;
  /** False while nothing is picked yet over a photo. */
  showRings?: boolean;
}) {
  const t = useT();
  const face = voltoOf(shape);
  const fixed = FIXED_COLOR[shape];
  const theme = isLight() ? "light" : "dark";
  const ink = BOT_INK[theme];
  const colors: BotColor[] = hasOriginal(shape) ? ["original", ...PALETTE] : PALETTE;
  /** The face the Bot has keeps its own body; the others show in its colour. */
  const bodyOf = (s: BotShape) => (voltoOf(s) === face ? shape : s);
  const preview = (s: BotShape): BotColor => (voltoOf(s) === face ? color : paletteHue(shape, color));
  /** The colour a face takes when picked: an official look or a fixed one becomes its hue. */
  const picked = (): BotColor | undefined => (color === "original" || FIXED_COLOR[shape] ? paletteHue(shape, color) : undefined);
  return (
    <div className="cp">
      <div className="cp-shapes" role="group" aria-label={t("bots.character.faceGroupAria")}>
        <div className="cp-row">
          {FACES.map(({ volto, shape: s, name }) => {
            const own = volto === face;
            return (
              <button
                key={volto}
                type="button"
                className="cp-shape"
                aria-label={t("bots.character.faceItemAria", { name: name.toLocaleLowerCase() })}
                aria-pressed={showRings && own}
                title={name}
                onClick={() => (own ? onShape(shape) : onShape(s, picked()))}
              >
                <span className="cp-ring" aria-hidden="true">
                  <BotMark look={{ shape: bodyOf(s), color: preview(s) }} size={36} />
                </span>
                <BotMark look={{ shape: bodyOf(s), color: preview(s) }} size={36} />
              </button>
            );
          })}
        </div>
      </div>
      {!fixed && (
        <div className="cp-colors" role="group" aria-label={t("bots.character.colorGroupAria")}>
          {colors.map((c) => (
            <button
              key={c}
              type="button"
              className="cp-color"
              aria-label={t("bots.character.colorItemAria", { name: COLOR_NAMES[c].toLocaleLowerCase() })}
              aria-pressed={showRings && c === color}
              title={COLOR_NAMES[c]}
              onClick={() => onColor(c)}
            >
              <span style={{ background: c === "original" ? originalSwatch(shape, theme) : ink[c] }} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The ring's drawing: the body grown by 4 px minus the body grown by 3 px,
 *  white on the dark theme and black on the light one (opacity sets its tone). */
export function RingFilters() {
  const ring = (id: string, ink: string) => (
    <filter id={id} x="-25%" y="-25%" width="150%" height="150%" colorInterpolationFilters="sRGB">
      <feMorphology in="SourceAlpha" operator="dilate" radius="4" result="outer" />
      <feMorphology in="SourceAlpha" operator="dilate" radius="3" result="inner" />
      <feComposite in="outer" in2="inner" operator="out" result="ring" />
      <feFlood floodColor={ink} />
      <feComposite in2="ring" operator="in" />
    </filter>
  );
  return (
    <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true">
      {ring("cp-ring", "#f5f5f5")}
      {ring("cp-ring-ink", "#1c1c1c")}
    </svg>
  );
}

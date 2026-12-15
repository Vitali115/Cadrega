import { useEffect, useState } from "react";
import { botColor, botShape } from "@cadrega/contracts";
import { BOT_BUBBLE, BOT_INK, COLOR_BY_ID, isLight, paletteHue, watchLight, type PaletteColor } from "../bots/palette";

/**
 * A Bot's colour as a call wears it (Voce & Chiamate 3.5), read from the Bots' palette
 * (bots/palette.ts): its ink for marks and the waveform, its fill for what carries text —
 * the person's bubbles, the composer's waveform button. Light of its own so the composer
 * can read it without the call's drawing pieces.
 */

/** Re-renders when the theme turns: what is baked into a style (a Bot's ink) follows it. */
export function useLightTheme() {
  const [light, setLight] = useState(isLight);
  useEffect(() => {
    setLight(isLight());
    return watchLight(setLight);
  }, []);
  return light;
}
/** A Bot's colour as text and marks take it in this theme; the eleven palette names, or a name the ring gave. */
export function botTint(color: string | undefined, shape: string | undefined, light: boolean): string | undefined {
  if (!color) return undefined;
  const hue = (shape ? paletteHue(botShape(shape), botColor(color)) : (botColor(color) as PaletteColor)) as PaletteColor;
  return COLOR_BY_ID[hue] ? BOT_INK[light ? "light" : "dark"][hue] : undefined;
}
/**
 * A Bot's colour as a fill white text reads on: the person's bubbles in its chat, the
 * composer's waveform button (palette.ts `BOT_BUBBLE`). Black and grey Bots have none: they
 * keep the neutral fill.
 */
export function botFill(color: string | undefined, shape: string | undefined, light: boolean): string | undefined {
  if (!color) return undefined;
  const hue = shape ? paletteHue(botShape(shape), botColor(color)) : botColor(color);
  return BOT_BUBBLE[light ? "light" : "dark"][hue];
}

/*
 * I toni delle facce: il colore dell'agente schiarito o scurito in OKLab,
 * così il giallo non vira al verde scurendo e il blu non sbiadisce al grigio.
 * I colori escono già calcolati: l'SVG resta valido anche fuori dal browser.
 */

type Lab = [number, number, number];

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

function hexToLab(hex: string): Lab {
  const v = hex.replace("#", "");
  const full = v.length === 3 ? v.split("").map((c) => c + c).join("") : v;
  const n = parseInt(full.slice(0, 6), 16);
  const r = toLinear(((n >> 16) & 255) / 255);
  const g = toLinear(((n >> 8) & 255) / 255);
  const b = toLinear((n & 255) / 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function labToHex([L, a, b]: Lab): string {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return `#${rgb
    .map((c) => Math.round(Math.min(1, Math.max(0, toGamma(c))) * 255).toString(16).padStart(2, "0"))
    .join("")}`;
}

const labs = new Map<string, Lab>();
const labOf = (hex: string) => {
  let lab = labs.get(hex);
  if (!lab) {
    lab = hexToLab(hex);
    labs.set(hex, lab);
  }
  return lab;
};

/** `from` mescolato a `to` per la quota `t`, in OKLab. */
export function mixHex(from: string, to: string, t: number) {
  if (t <= 0) return from;
  const a = labOf(from);
  const b = labOf(to);
  return labToHex([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
}

/** Quanto schiarire verso il bianco o scurire verso il nero per ogni unità di luce in più o in meno. */
const LIGHTEN = 0.62;
const DARKEN = 0.7;
const MAX_LIGHT = 0.4;
const MAX_DARK = 0.46;
/** Sotto questa differenza di luce il tono resta il colore esatto: un agente inclinato di qualche grado non cambia colore. */
const DEAD = 0.03;

const tones = new Map<string, string>();
/**
 * Il tono di una faccia: `shade` è la luce che riceve meno quella del davanti a
 * riposo, quindi zero è esattamente il colore dell'agente.
 */
export function faceTone(ink: string, shade: number) {
  const q = Math.round(Math.sign(shade) * Math.max(0, Math.abs(shade) - DEAD) * 100);
  const key = `${ink}|${q}`;
  let tone = tones.get(key);
  if (!tone) {
    const s = q / 100;
    tone = s >= 0 ? mixHex(ink, "#ffffff", Math.min(MAX_LIGHT, s * LIGHTEN)) : mixHex(ink, "#000000", Math.min(MAX_DARK, -s * DARKEN));
    if (tones.size > 2048) tones.clear();
    tones.set(key, tone);
  }
  return tone;
}

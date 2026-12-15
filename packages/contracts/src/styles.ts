import { z } from "zod";

/**
 * Styles (docs/stili.md): how the app's surfaces look, as data. There is no free
 * CSS: a style holds validated colours and numbers, and `resolveStyle` turns them
 * into the custom properties the stylesheets read. Three levels, each falling back
 * on the next: an exception of one component, its family, the material the family
 * is made of. A property nobody defines keeps the value written in the stylesheet,
 * so Flat, which differs from nothing, defines none and draws the app as it was.
 *
 * Certified styles ship with the app and cannot be changed by anyone; a custom
 * style starts as a copy of another, and keeps every version of itself.
 */
export const STYLE_FORMAT = 1;

const colour = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/, "A colour is #rrggbb or #rrggbbaa");

/** One colour, or a vertical gradient of two or three. */
export const stylePaintSchema = z.strictObject({
  top: colour,
  middle: colour.optional(),
  /** Where the middle colour sits, in percent. */
  at: z.number().min(1).max(99).optional(),
  bottom: colour.optional(),
});
export type StylePaint = z.infer<typeof stylePaintSchema>;

export const styleMaterialSchema = z.strictObject({
  fill: stylePaintSchema,
  /** The rim: one colour is a plain edge, a gradient catches the light. None: no rim. */
  edge: stylePaintSchema.optional(),
  /** The highlight along the lit edge, 0 to 0.5. */
  light: z.number().min(0).max(0.5),
  /** The shadow inside a surface pressed into another, 0 to 1. */
  shade: z.number().min(0).max(1),
  /** How strong the shadow under a raised surface is, 0 to 1.5. */
  drop: z.number().min(0).max(1.5),
  /** What is written on it, when the material decides (the pearl). */
  ink: colour.optional(),
});
export type StyleMaterial = z.infer<typeof styleMaterialSchema>;

export const STYLE_MATERIALS = {
  sheet: { label: "Foglio", description: "Le superfici che galleggiano: composer, pannelli, menu, schede." },
  well: { label: "Incavo", description: "Ciò che è scavato nel foglio: i campi e ciò che è scelto." },
  raised: { label: "Rilievo", description: "Ciò che sporge e si preme: il +, i pulsanti del browser." },
  pearl: { label: "Perla", description: "L'azione principale: invia, ferma, il cursore." },
  line: { label: "Incisione", description: "Le linee che dividono." },
  frame: { label: "Cornice", description: "Ciò che incornicia: la sidebar, le barre degli strumenti." },
  page: { label: "Sfondo", description: "Il fondo della chat, sempre un colore solo." },
} as const;
export type StyleMaterialId = keyof typeof STYLE_MATERIALS;
export const STYLE_MATERIAL_IDS = Object.keys(STYLE_MATERIALS) as StyleMaterialId[];

export const styleMaterialsSchema = z.strictObject({
  sheet: styleMaterialSchema,
  well: styleMaterialSchema,
  raised: styleMaterialSchema,
  pearl: styleMaterialSchema,
  line: styleMaterialSchema,
  frame: styleMaterialSchema,
  page: styleMaterialSchema,
});
export type StyleMaterials = z.infer<typeof styleMaterialsSchema>;

const materialId = z.enum(STYLE_MATERIAL_IDS as [StyleMaterialId, ...StyleMaterialId[]]);
/** How far above what is under it: 0 flat, 5 a menu. */
const elevation = z.number().int().min(0).max(5);
const radius = z.number().min(0).max(40);

/** The kinds of thing the app draws: changing one changes it everywhere it appears. */
export const STYLE_FAMILIES = {
  panel: {
    label: "Pannelli",
    description: "Tutto ciò che galleggia sopra la finestra.",
    members: "composer, chat flottante, pannello ambiente, selettore del modello, menu, ricerca, avvisi, finestre di dialogo",
  },
  chip: {
    label: "Pillole sospese",
    description: "I piccoli controlli sopra la chat.",
    members: "modifiche del turno, freccia verso il fondo",
  },
  card: {
    label: "Schede di contenuto",
    description: "Le card dentro un pannello o nella chat.",
    members: "il tuo messaggio, eventi, scheda finale, piani, richieste, code di prompt, Strumenti, Spazio, Immagini",
  },
  tab: { label: "Schede aperte", description: "La scheda attiva nella barra.", members: "barra delle schede" },
  field: {
    label: "Campi",
    description: "Ciò che è scavato: dove si sceglie o si scrive.",
    members: "modello, autorizzazioni e prompt salvati, indirizzo del browser, blocchi di codice, ricerche, caselle di testo, capsula di dettatura",
  },
  selected: { label: "Righe scelte", description: "La riga attiva in una lista.", members: "chat nella sidebar, provider nel selettore" },
  button: {
    label: "Pulsanti",
    description: "I pulsanti tondi e le loro barre.",
    members: "+ del composer, barra del browser, Controllo, azioni di Immagini e Spazio, Projects/Activity",
  },
  primary: { label: "Azione principale", description: "Il pulsante che conta di più.", members: "invia, ferma, microfono, cursore dello sforzo" },
  divider: { label: "Divisori", description: "Le linee.", members: "menu, pannelli, barre, sidebar" },
  frame: { label: "Cornici", description: "Le fasce fisse della finestra.", members: "sidebar, barre degli strumenti, barra del progetto" },
} as const;
export type StyleFamilyId = keyof typeof STYLE_FAMILIES;
export const STYLE_FAMILY_IDS = Object.keys(STYLE_FAMILIES) as StyleFamilyId[];

export const styleFamilySchema = z.strictObject({
  material: materialId,
  elevation: elevation,
  /** Corner radius in px for every member; none keeps each member's own. */
  radius: radius.optional(),
});
export type StyleFamily = z.infer<typeof styleFamilySchema>;

export const styleFamiliesSchema = z.strictObject({
  panel: styleFamilySchema,
  chip: styleFamilySchema,
  card: styleFamilySchema,
  tab: styleFamilySchema,
  field: styleFamilySchema,
  selected: styleFamilySchema,
  button: styleFamilySchema,
  primary: styleFamilySchema,
  divider: styleFamilySchema,
  frame: styleFamilySchema,
});
export type StyleFamilies = z.infer<typeof styleFamiliesSchema>;

/** The components that can leave their family: the stylesheets read these first. */
export const STYLE_COMPONENTS = {
  composer: { label: "Composer", family: "panel" },
  floating: { label: "Chat flottante", family: "panel" },
  environment: { label: "Pannello ambiente", family: "panel" },
  picker: { label: "Selettore del modello", family: "panel" },
  run: { label: "Modello e autorizzazioni", family: "field" },
  address: { label: "Indirizzo del browser", family: "field" },
  toolbar: { label: "Barra del browser", family: "button" },
  sidebar: { label: "Sidebar", family: "frame" },
  tabbar: { label: "Barra delle schede", family: "frame" },
  message: { label: "Il tuo messaggio", family: "card" },
  events: { label: "Eventi nella vista dettagliata", family: "card" },
  turn: { label: "Scheda finale e piani", family: "card" },
  approval: { label: "Richieste e domande", family: "card" },
  code: { label: "Blocchi di codice", family: "field" },
  menu: { label: "Menu", family: "panel" },
  dialog: { label: "Finestre di dialogo", family: "panel" },
  search: { label: "Ricerca ⌘K", family: "panel" },
} as const satisfies Record<string, { label: string; family: StyleFamilyId }>;
export type StyleComponentId = keyof typeof STYLE_COMPONENTS;
export const STYLE_COMPONENT_IDS = Object.keys(STYLE_COMPONENTS) as StyleComponentId[];

export const styleExceptionSchema = z.strictObject({
  material: materialId.optional(),
  elevation: elevation.optional(),
  radius: radius.optional(),
  /** Its own colours, instead of the material's. */
  fill: stylePaintSchema.optional(),
  edge: stylePaintSchema.optional(),
  /** The same in the light theme, where mirroring would turn a gradient upside down. */
  light: z.strictObject({ fill: stylePaintSchema.optional(), edge: stylePaintSchema.optional() }).optional(),
});
export type StyleException = z.infer<typeof styleExceptionSchema>;
/** A change to an exception: only what it names, and null takes a value away. */
const exceptionPatch = z.strictObject({
  material: materialId.nullable().optional(),
  elevation: elevation.nullable().optional(),
  radius: radius.nullable().optional(),
  fill: stylePaintSchema.nullable().optional(),
  edge: stylePaintSchema.nullable().optional(),
  light: z.strictObject({ fill: stylePaintSchema.nullable().optional(), edge: stylePaintSchema.nullable().optional() }).optional(),
});

const runShape = z.enum(["separate", "joined"]);
const cornersShape = z.enum(["round", "squircle"]);
const selectionShape = z.enum(["fill", "veil", "line"]);
const viewsShape = z.enum(["pill", "titles"]);
export const styleShapesSchema = z.strictObject({
  /** The model and the permission: two controls, or one pill with a groove. */
  run: runShape,
  /** The corners: a plain arc, or the squircle's softer one. */
  corners: cornersShape,
  /** The chosen row: filled by its family, Flat's faint veil whatever the materials, or a line of light on its edge. */
  selection: selectionShape.default("fill"),
  /** Projects and Activity: a pill that slides, or two words. */
  views: viewsShape.default("pill"),
});
export type StyleShapes = z.infer<typeof styleShapesSchema>;

/**
 * The light behind the Bots, after YouTube's ambient mode: their faces drawn very
 * small, stretched, blurred and faded into the background. Not a reflection: only
 * their strongest colours are left. No Bots, no light.
 */
export const styleBotLightSchema = z.strictObject({
  /** How strong, 0 to 1. 0 is none. */
  light: z.number().min(0).max(1),
  /** How far it spreads, in px. */
  blur: z.number().min(10).max(70),
  /** How saturated, 1 to 2.6. */
  colour: z.number().min(1).max(2.6),
});
/** How the light looks unless a style says otherwise; the stylesheet's fallbacks are the same. */
export const BOT_LIGHT = { light: 0.15, blur: 30, colour: 1.45 };
export type StyleBotLight = z.infer<typeof styleBotLightSchema>;

export const styleAuthorSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("person") }),
  z.strictObject({ kind: z.literal("agent"), conversationId: z.string().max(128).optional() }),
  z.strictObject({ kind: z.literal("cadrega") }),
]);
export type StyleAuthor = z.infer<typeof styleAuthorSchema>;

const styleId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
/** Every custom id starts so, and no certified one does: what ships later can never take a person's style. */
export const CUSTOM_STYLE_PREFIX = "custom-";

/** What a style is made of, without who it is. */
export const styleBodySchema = z.strictObject({
  /** The dark mode's materials; the light mode is derived from them unless `light` says otherwise. */
  materials: styleMaterialsSchema,
  light: styleMaterialsSchema.partial().optional(),
  families: styleFamiliesSchema,
  exceptions: z.partialRecord(z.enum(STYLE_COMPONENT_IDS as [StyleComponentId, ...StyleComponentId[]]), styleExceptionSchema),
  shapes: styleShapesSchema,
  botLight: styleBotLightSchema.default(BOT_LIGHT),
});
export type StyleBody = z.infer<typeof styleBodySchema>;

export const styleDocSchema = styleBodySchema.extend({
  format: z.literal(STYLE_FORMAT),
  id: styleId,
  name: z.string().min(1).max(60),
  description: z.string().max(400),
  kind: z.enum(["certified", "custom"]),
  /** The style it was copied from: what its differences are measured against. */
  basedOn: z.string().max(64).optional(),
  revision: z.number().int().min(0),
  createdAt: z.number(),
  updatedAt: z.number(),
  updatedBy: styleAuthorSchema,
});
export type StyleDoc = z.infer<typeof styleDocSchema>;
export type StyleSummary = Pick<StyleDoc, "id" | "name" | "description" | "kind" | "basedOn" | "revision" | "updatedAt" | "updatedBy">;

const materialPatch = styleMaterialSchema.partial().extend({
  /** Null takes the rim away. */
  edge: stylePaintSchema.nullable().optional(),
});
const materialsPatch = z
  .strictObject({
    sheet: materialPatch.optional(),
    well: materialPatch.optional(),
    raised: materialPatch.optional(),
    pearl: materialPatch.optional(),
    line: materialPatch.optional(),
    frame: materialPatch.optional(),
    page: materialPatch.optional(),
  })
  .optional();
const familyPatch = styleFamilySchema.partial().extend({
  /** Null gives each member its own corners back. */
  radius: radius.nullable().optional(),
});
/** A change: only what it names. A material or a family may be given in part. */
export const stylePatchSchema = z.strictObject({
  name: z.string().min(1).max(60).optional(),
  description: z.string().max(400).optional(),
  materials: materialsPatch,
  light: materialsPatch,
  families: z
    .strictObject({
      panel: familyPatch.optional(),
      chip: familyPatch.optional(),
      card: familyPatch.optional(),
      tab: familyPatch.optional(),
      field: familyPatch.optional(),
      selected: familyPatch.optional(),
      button: familyPatch.optional(),
      primary: familyPatch.optional(),
      divider: familyPatch.optional(),
      frame: familyPatch.optional(),
    })
    .optional(),
  /** An exception set to null goes back to its family. */
  exceptions: z
    .partialRecord(z.enum(STYLE_COMPONENT_IDS as [StyleComponentId, ...StyleComponentId[]]), exceptionPatch.nullable())
    .optional(),
  shapes: z
    .strictObject({
      run: runShape.optional(),
      corners: cornersShape.optional(),
      selection: selectionShape.optional(),
      views: viewsShape.optional(),
    })
    .optional(),
  botLight: styleBotLightSchema.partial().optional(),
});
export type StylePatch = z.infer<typeof stylePatchSchema>;

/** A version kept of a custom style: the whole style as it was. */
export const styleVersionSchema = z.object({
  revision: z.number().int().min(0),
  at: z.number(),
  by: styleAuthorSchema,
  /** What happened, in a few words; the person may rename it. */
  note: z.string(),
  /** Named by the person: kept in sight. */
  named: z.boolean().optional(),
  doc: styleDocSchema,
});
export type StyleVersion = z.infer<typeof styleVersionSchema>;
export type StyleVersionSummary = Omit<StyleVersion, "doc">;

export type StylePush = {
  type: "style";
  kind: "created" | "updated" | "deleted" | "activated" | "botLight";
  id: string;
  revision?: number;
  by: StyleAuthor;
};

const anyStyleId = z.string().max(64);
export const styleCommands = [
  z.object({ method: z.literal("style.list") }),
  z.object({ method: z.literal("style.get"), id: anyStyleId }),
  /** A custom style, copied from any other: the only way to make one. */
  z.object({ method: z.literal("style.create"), from: anyStyleId, name: z.string().min(1).max(60) }),
  z.object({ method: z.literal("style.update"), id: anyStyleId, patch: stylePatchSchema, note: z.string().max(200).optional() }),
  z.object({ method: z.literal("style.delete"), id: anyStyleId }),
  z.object({ method: z.literal("style.activate"), id: anyStyleId }),
  /** The Bots' light, on or off whatever the style: a preference, so it needs no copy of a certified style. */
  z.object({ method: z.literal("style.botLight"), on: z.boolean() }),
  z.object({ method: z.literal("style.history"), id: anyStyleId }),
  z.object({ method: z.literal("style.revert"), id: anyStyleId, revision: z.number().int().min(0) }),
  z.object({ method: z.literal("style.name"), id: anyStyleId, revision: z.number().int().min(0), note: z.string().min(1).max(200) }),
] as const;

/**
 * The style_* tools on the cadrega_canvas MCP server. They change custom styles,
 * whose versions can be restored, and which style is in use and whether the Bots'
 * light is on, one click away in Settings: providers let agents use them without
 * asking, as they do for pages. Certified styles refuse any change.
 */
export const STYLE_TOOL_NAMES = [
  "style_list",
  "style_read",
  "style_create",
  "style_update",
  "style_activate",
  "style_bot_light",
  "style_history",
  "style_revert",
] as const;

// ── Colour arithmetic ──────────────────────────────────────────────────────
const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
const alphaOf = (hex: string) => (hex.length === 9 ? parseInt(hex.slice(7), 16) / 255 : 1);
const pair = (n: number) =>
  Math.max(0, Math.min(255, Math.round(n)))
    .toString(16)
    .padStart(2, "0");
const toHex = (rgb: readonly number[], tail = "") => `#${rgb.map(pair).join("")}${tail}`;
/** A shade lighter or darker, for hovers. */
function lift(hex: string, by: number) {
  return toHex(channels(hex).map((c) => c + by), hex.slice(7));
}
function hsl([r, g, b]: readonly number[]) {
  const [x, y, z] = [r! / 255, g! / 255, b! / 255],
    max = Math.max(x, y, z),
    min = Math.min(x, y, z),
    l = (max + min) / 2;
  if (max === min) return [0, 0, l] as const;
  const d = max - min,
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min),
    h = max === x ? (y - z) / d + (y < z ? 6 : 0) : max === y ? (z - x) / d + 2 : (x - y) / d + 4;
  return [h / 6, s, l] as const;
}
function rgb(h: number, s: number, l: number) {
  if (!s) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s,
    p = 2 * l - q,
    hue = (t: number) => {
      t = (t + 1) % 1;
      return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
    };
  return [hue(h + 1 / 3) * 255, hue(h) * 255, hue(h - 1 / 3) * 255];
}
/** The light theme's rule (scripts/generate-light-theme.mjs): lightness mirrored, hue kept. */
function mirror(hex: string) {
  const [h, s, l] = hsl(channels(hex));
  let next = 1 - l;
  next = Math.min(1, next + 0.055 * Math.min(1, Math.max(0, (next - 0.6) / 0.15)));
  return toHex(rgb(h, s, next), hex.slice(7));
}
const mapPaint = (paint: StylePaint, fn: (hex: string) => string): StylePaint => ({
  top: fn(paint.top),
  ...(paint.middle ? { middle: fn(paint.middle) } : {}),
  ...(paint.at !== undefined ? { at: paint.at } : {}),
  ...(paint.bottom ? { bottom: fn(paint.bottom) } : {}),
});
/** The light mode of a style that does not state one. */
function derivedLight(materials: StyleMaterials): StyleMaterials {
  const out = {} as StyleMaterials;
  for (const id of STYLE_MATERIAL_IDS) {
    const m = materials[id];
    out[id] = {
      ...m,
      fill: mapPaint(m.fill, mirror),
      ...(m.edge ? { edge: mapPaint(m.edge, mirror) } : {}),
      ...(m.ink ? { ink: mirror(m.ink) } : {}),
    };
  }
  return out;
}
/** A style's materials in one mode. */
export function styleMaterials(doc: StyleBody, mode: "dark" | "light"): StyleMaterials {
  if (mode === "dark") return doc.materials;
  return { ...derivedLight(doc.materials), ...doc.light };
}

// ── From values to CSS ─────────────────────────────────────────────────────
const isGradient = (paint: StylePaint) => !!(paint.middle || paint.bottom);
function paintImage(paint: StylePaint) {
  const stops = [`${paint.top} 0%`];
  if (paint.middle) stops.push(`${paint.middle} ${paint.at ?? 50}%`);
  if (paint.bottom) stops.push(`${paint.bottom} 100%`);
  if (stops.length === 1) stops.push(`${paint.top} 100%`);
  return `linear-gradient(180deg,${stops.join(",")})`;
}
const paintCss = (paint: StylePaint) => (isGradient(paint) ? paintImage(paint) : paint.top);
function pearlCss(paint: StylePaint) {
  if (!isGradient(paint)) return paint.top;
  return `radial-gradient(120% 120% at 32% 22%,${paint.top} 0%,${paint.middle ?? paint.top} ${paint.at ?? 45}%,${paint.bottom ?? paint.middle} 100%)`;
}
const black = (a: number) => `rgba(0,0,0,${+a.toFixed(3)})`;
const white = (a: number) => `rgba(255,255,255,${+a.toFixed(3)})`;
/** The shadow under a surface, at each height: one offset for the air, one for the contact. */
const ELEVATIONS: [number, number, number, number, number][][] = [
  [],
  [[0, 4, 10, -6, 0.8]],
  [[0, 6, 14, -9, 0.8], [0, 1, 2, -1, 0.4]],
  [[0, 8, 18, -10, 0.8], [0, 2, 4, -2, 0.44]],
  [[0, 12, 30, -16, 0.8], [0, 2, 6, -3, 0.53]],
  [[0, 18, 40, -18, 0.93], [0, 3, 8, -3, 0.53]],
];
/** Not `none`: stylesheets list this token next to other shadows, and `none` would void the list. */
const NO_SHADOW = "0 0 transparent";
function shadowCss(id: StyleMaterialId, m: StyleMaterial, height: number) {
  const parts: string[] = [];
  // A surface pressed in catches the light on its lower edge, one raised on its upper.
  if (id === "well") {
    if (m.shade) parts.push(`inset 0 1px 2px ${black(m.shade)}`);
    if (m.light) parts.push(`inset 0 -1px 0 ${white(m.light)}`);
  } else if (id === "pearl") {
    if (m.shade) parts.push(`inset 0 -1px 1px ${black(m.shade)}`);
  } else {
    if (m.light) parts.push(`inset 0 1px 0 ${white(m.light)}`);
    if (m.shade) parts.push(`inset 0 1px 2px ${black(m.shade)}`);
  }
  if (m.drop) {
    const levels = id === "raised" ? [[0, 1, 1, 0, 0.4] as const] : id === "pearl" ? [[0, 3, 8, -3, 0.667] as const] : ELEVATIONS[height]!;
    for (const [x, y, blur, spread, a] of levels) parts.push(`${x} ${y}px ${blur}px ${spread}px ${black(a * m.drop)}`);
  }
  return parts.join(",") || NO_SHADOW;
}
const asImage = (paint: StylePaint) => paintImage(paint);
const liftPaint = (paint: StylePaint, by: number) => mapPaint(paint, (hex) => lift(hex, by));

/** Everything one surface needs. */
function surface(id: StyleMaterialId, m: StyleMaterial, height: number) {
  const draw = (fill: StylePaint) => {
    if (id === "pearl") return pearlCss(fill);
    if (m.edge && isGradient(m.edge)) return `${asImage(fill)} padding-box,${paintImage(m.edge)} border-box`;
    return paintCss(fill);
  };
  const rimmed = !!m.edge && isGradient(m.edge),
    edge = !m.edge ? "transparent" : rimmed ? "transparent" : m.edge.top,
    shadow = shadowCss(id, m, height);
  return {
    bg: draw(m.fill),
    "bg-hover": draw(liftPaint(m.fill, 6)),
    border: `${m.edge ? 1 : 0}px solid ${edge}`,
    edge,
    focus: !m.edge || rimmed ? "transparent" : lift(m.edge.top, 6),
    // One colour for what cannot take a gradient: a cover over what scrolls, a footer.
    solid: solid(m.fill),
    shadow,
    // The same shadow, for a member that draws its rim as a ring.
    ringed: m.edge && !rimmed && m.edge.top ? `${shadow === NO_SHADOW ? "" : `${shadow},`}0 0 0 1px ${m.edge.top}` : shadow,
    ...(m.ink ? { ink: m.ink } : {}),
    // Glass paints its own fill: the rim alone, for it to keep (styles/shapes.css).
    ...(rimmed ? { rim: paintImage(m.edge!) } : {}),
  } as Record<string, string>;
}

const solid = (paint: StylePaint) => paint.middle ?? paint.top;

/** The existing tokens other stylesheets read: they follow the materials, in one solid colour. */
function aliases(materials: StyleMaterials): Record<string, string> {
  const { sheet, line, page, frame } = materials,
    fill = solid(sheet.fill),
    edge = sheet.edge ? solid(sheet.edge) : fill;
  return {
    "--raised": fill,
    "--tool-fill": fill,
    "--tool-fill-hover": lift(fill, 12),
    "--tool-edge": edge,
    "--border-strong": edge,
    "--act-bg-base": fill,
    "--act-edge-base": edge,
    "--bp-elev": fill,
    "--bp-ring": edge,
    "--glass-menu-tint": fill,
    "--tool-rule": line.fill.top,
    "--act-rule-base": line.fill.top,
    "--bg": page.fill.top,
    "--s-page-solid": page.fill.top,
    "--cadrega-surface-timeline": page.fill.top,
    "--sidebar": solid(frame.fill),
  };
}

function familyRules(doc: StyleBody, mode: "dark" | "light") {
  const materials = styleMaterials(doc, mode),
    out = {} as Record<StyleFamilyId, Record<string, string>>;
  for (const id of STYLE_FAMILY_IDS) {
    const spec = doc.families[id];
    out[id] = surface(spec.material, materials[spec.material], spec.elevation);
    if (spec.radius !== undefined) out[id].radius = `${spec.radius}px`;
  }
  return out;
}

const dividerVars = (m: StyleMaterial) => ({
  "--s-divider-color": solid(m.fill),
  "--s-divider-light": m.light ? `0 1px 0 ${white(m.light)}` : "none",
  "--s-divider-light-side": m.light ? `1px 0 0 ${white(m.light)}` : "none",
  "--s-divider-inset": m.light ? `inset 0 1px 0 ${white(m.light)}` : "none",
});
/** An exception's own colour in one mode: the light theme's if it states one, else the dark one mirrored. */
export function exceptionPaint(exception: StyleException | undefined, field: "fill" | "edge", mode: "dark" | "light") {
  const dark = exception?.[field];
  return mode === "dark" ? dark : (exception?.light?.[field] ?? (dark && mapPaint(dark, mirror)));
}
function exceptionRule(doc: StyleBody, mode: "dark" | "light", id: StyleComponentId) {
  const exception = doc.exceptions[id];
  if (!exception) return null;
  const materials = styleMaterials(doc, mode),
    family = doc.families[STYLE_COMPONENTS[id].family],
    name = exception.material ?? family.material,
    fill = exceptionPaint(exception, "fill", mode),
    edge = exceptionPaint(exception, "edge", mode),
    m: StyleMaterial = { ...materials[name], ...(fill ? { fill } : {}), ...(edge ? { edge } : {}) };
  return surface(name, m, exception.elevation ?? family.elevation);
}
/**
 * A style's custom properties in one mode: only those that differ from Flat, so
 * whatever it leaves alone keeps the stylesheet's own value. A family that differs
 * in anything sets all of its properties: a rim drawn as a border and a shadow
 * drawn as a ring must change together.
 */
export function resolveStyle(doc: StyleBody, mode: "dark" | "light"): Record<string, string> {
  const vars: Record<string, string> = {},
    flat = familyRules(FLAT_BODY, mode),
    now = familyRules(doc, mode),
    materials = styleMaterials(doc, mode);
  for (const id of STYLE_FAMILY_IDS) {
    if (id === "selected" && doc.shapes.selection === "veil") continue;
    if (Object.keys(now[id]!).every((k) => now[id]![k] === flat[id]![k])) continue;
    for (const [key, value] of Object.entries(now[id]!)) vars[`--s-${id}-${key}`] = value;
    if (id === "divider") Object.assign(vars, dividerVars(materials[doc.families.divider.material]));
  }
  const flatAliases = aliases(styleMaterials(FLAT_BODY, mode)),
    nowAliases = aliases(materials);
  for (const [key, value] of Object.entries(nowAliases)) if (value !== flatAliases[key]) vars[key] = value;
  for (const id of STYLE_COMPONENT_IDS) {
    const own = exceptionRule(doc, mode, id);
    if (!own) continue;
    const inherited = now[STYLE_COMPONENTS[id].family]!;
    for (const [key, value] of Object.entries(own)) if (value !== inherited[key]) vars[`--s-${id}-${key}`] = value;
    const radius = doc.exceptions[id]!.radius;
    if (radius !== undefined) vars[`--s-${id}-radius`] = `${radius}px`;
  }
  if (doc.shapes.run === "joined") vars["--s-run"] = "joined";
  if (doc.shapes.corners === "squircle") vars["--s-corners"] = "squircle";
  if (doc.shapes.selection === "line") vars["--s-selection"] = "line";
  if (doc.shapes.views === "titles") vars["--s-views"] = "titles";
  if (doc.botLight.light !== BOT_LIGHT.light) vars["--s-bot-light"] = String(doc.botLight.light);
  if (doc.botLight.blur !== BOT_LIGHT.blur) vars["--s-bot-blur"] = `${doc.botLight.blur}px`;
  if (doc.botLight.colour !== BOT_LIGHT.colour) vars["--s-bot-colour"] = String(doc.botLight.colour);
  return vars;
}

/** What a mode has for a property the other mode sets, so nothing leaks across. */
function lightValue(doc: StyleBody, key: string): string {
  const same = resolveStyle(doc, "dark")[key];
  if (same !== undefined && /^--s-(run|corners|selection|views|bot-)/.test(key)) return same;
  const match = /^--s-([a-z]+)-(.+)$/.exec(key);
  if (match) {
    const [, owner, field] = match;
    const materials = styleMaterials(doc, "light");
    const line = dividerVars(materials[doc.families.divider.material]) as Record<string, string>;
    if (owner === "divider" && key in line) return line[key]!;
    const rule = STYLE_FAMILY_IDS.includes(owner as StyleFamilyId)
      ? familyRules(doc, "light")[owner as StyleFamilyId]
      : exceptionRule(doc, "light", owner as StyleComponentId);
    return rule?.[field!] ?? "initial";
  }
  return aliases(styleMaterials(doc, "light"))[key] ?? "initial";
}

/**
 * The stylesheet that puts a style on the window. Empty for one that changes nothing, and for one
 * that is not a valid style: this is where data becomes CSS, so a value is checked against the
 * style's schema here, whatever brought it (a Computer's core: docs/connect.md).
 */
export function styleSheet(doc: StyleBody) {
  if (!styleDocSchema.safeParse(doc).success && !styleBodySchema.safeParse(doc).success) return "";
  const block = (selector: string, vars: Record<string, string>) => {
    const lines = Object.entries(vars);
    return lines.length ? `${selector}{${lines.map(([k, v]) => `${k}:${v}`).join(";")}}` : "";
  };
  const dark = resolveStyle(doc, "dark"),
    light = resolveStyle(doc, "light");
  for (const key of Object.keys(dark)) if (!(key in light)) light[key] = lightValue(doc, key);
  return [block(":root,body", dark), block("body.synara-light", light)].filter(Boolean).join("\n");
}

const SURFACE_FIELDS = ["bg", "bg-hover", "border", "edge", "focus", "solid", "shadow", "ringed", "ink", "rim", "radius"];
/** Every token the stylesheets may read: a test holds them to this list. */
export const EVERY_STYLE_VAR = [
  ...[...STYLE_FAMILY_IDS, ...STYLE_COMPONENT_IDS].flatMap((owner) => SURFACE_FIELDS.map((field) => `--s-${owner}-${field}`)),
  "--s-page-solid",
  "--s-divider-color",
  "--s-divider-light",
  "--s-divider-light-side",
  "--s-divider-inset",
  "--s-run",
  "--s-corners",
  "--s-selection",
  "--s-views",
  "--s-bot-light",
  "--s-bot-blur",
  "--s-bot-colour",
];
/**
 * A style's properties for one subtree, whatever the window has: custom
 * properties inherit, so a preview is a wrapper with these on it, and what the
 * style leaves alone is cleared rather than taken from the style in use.
 */
export function stylePreviewVars(doc: StyleBody, mode: "dark" | "light"): Record<string, string> {
  const vars = resolveStyle(doc, mode),
    out: Record<string, string> = { ...aliases(styleMaterials(doc, mode)) };
  for (const key of EVERY_STYLE_VAR) out[key] = vars[key] ?? "initial";
  return out;
}

/** A paint as CSS, to show it. */
export const stylePaintCss = (paint: StylePaint) => paintCss(paint);

/** A change applied to a style: what the core keeps, and what the editor shows at once. */
export function applyStylePatch<T extends StyleBody & { name?: string; description?: string }>(doc: T, patch: StylePatch): T {
  const materials = { ...doc.materials },
    light = { ...doc.light },
    families = { ...doc.families },
    exceptions = { ...doc.exceptions };
  const merged = (base: StyleMaterial, change: NonNullable<NonNullable<StylePatch["materials"]>[StyleMaterialId]>): StyleMaterial => {
    const { edge, ...rest } = change,
      next: StyleMaterial = { ...base, ...rest };
    if (edge === null) delete next.edge;
    else if (edge) next.edge = edge;
    return next;
  };
  for (const id of STYLE_MATERIAL_IDS) {
    const change = patch.materials?.[id];
    if (change) materials[id] = merged(materials[id], change);
    const lightChange = patch.light?.[id];
    if (lightChange) light[id] = merged(styleMaterials(doc, "light")[id], lightChange);
  }
  for (const id of STYLE_FAMILY_IDS) {
    const change = patch.families?.[id];
    if (!change) continue;
    const { radius, ...rest } = change,
      next: StyleFamily = { ...families[id], ...rest };
    if (radius === null) delete next.radius;
    else if (radius !== undefined) next.radius = radius;
    families[id] = next;
  }
  for (const id of STYLE_COMPONENT_IDS) {
    const change = patch.exceptions?.[id];
    if (change === null) delete exceptions[id];
    else if (change) {
      const next: Record<string, unknown> = { ...exceptions[id] },
        { light: lightChange, ...rest } = change;
      for (const [key, value] of Object.entries(rest)) {
        if (value === null) delete next[key];
        else if (value !== undefined) next[key] = value;
      }
      if (lightChange) {
        const lit: Record<string, unknown> = { ...exceptions[id]?.light };
        for (const [key, value] of Object.entries(lightChange)) {
          if (value === null) delete lit[key];
          else if (value !== undefined) lit[key] = value;
        }
        if (Object.keys(lit).length) next.light = lit;
        else delete next.light;
      }
      if (Object.keys(next).length) exceptions[id] = next as StyleException;
      else delete exceptions[id];
    }
  }
  return {
    ...doc,
    ...(patch.name ? { name: patch.name } : {}),
    ...(patch.description !== undefined ? { description: patch.description } : {}),
    materials,
    ...(Object.keys(light).length ? { light } : {}),
    families,
    exceptions,
    shapes: { ...doc.shapes, ...patch.shapes },
    botLight: { ...doc.botLight, ...patch.botLight },
  };
}

// ── Differences ────────────────────────────────────────────────────────────
export interface StyleDifference {
  level: "material" | "lightMaterial" | "family" | "exception" | "shape" | "light";
  /** The material, family, component or shape. */
  id: string;
  /** Which of its values. */
  field: string;
  from: unknown;
  to: unknown;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** What a style changes compared with another: all there is to redo it by hand. */
export function styleDifferences(doc: StyleBody, base: StyleBody): StyleDifference[] {
  const out: StyleDifference[] = [];
  for (const id of STYLE_MATERIAL_IDS)
    for (const field of ["fill", "edge", "light", "shade", "drop", "ink"] as const)
      if (!same(doc.materials[id][field], base.materials[id][field]))
        out.push({ level: "material", id, field, from: base.materials[id][field], to: doc.materials[id][field] });
  for (const id of STYLE_MATERIAL_IDS)
    for (const field of ["fill", "edge", "light", "shade", "drop", "ink"] as const)
      if (!same(doc.light?.[id]?.[field], base.light?.[id]?.[field]))
        out.push({ level: "lightMaterial", id, field, from: base.light?.[id]?.[field], to: doc.light?.[id]?.[field] });
  for (const id of STYLE_FAMILY_IDS)
    for (const field of ["material", "elevation", "radius"] as const)
      if (!same(doc.families[id][field], base.families[id][field]))
        out.push({ level: "family", id, field, from: base.families[id][field], to: doc.families[id][field] });
  for (const id of STYLE_COMPONENT_IDS)
    if (!same(doc.exceptions[id], base.exceptions[id]))
      out.push({ level: "exception", id, field: "exception", from: base.exceptions[id] ?? null, to: doc.exceptions[id] ?? null });
  for (const field of ["run", "corners", "selection", "views"] as const)
    if (doc.shapes[field] !== base.shapes[field])
      out.push({ level: "shape", id: field, field, from: base.shapes[field], to: doc.shapes[field] });
  for (const field of ["light", "blur", "colour"] as const)
    if (doc.botLight[field] !== base.botLight[field])
      out.push({ level: "light", id: "botLight", field, from: base.botLight[field], to: doc.botLight[field] });
  return out;
}

// ── Reading it ─────────────────────────────────────────────────────────────
const luminance = (hex: string) => {
  const [r, g, b] = channels(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
function over(hex: string, under: string) {
  const a = alphaOf(hex),
    top = channels(hex),
    bottom = channels(under);
  return toHex(top.map((c, i) => c * a + bottom[i]! * (1 - a)));
}
/** WCAG 2.2's ratio, from 1 to 21. */
export function contrastRatio(a: string, b: string) {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
export interface StyleWarning {
  mode: "dark" | "light";
  material: StyleMaterialId;
  /** When the colour is a component's own, not its material's. */
  component?: StyleComponentId;
  ratio: number;
  message: string;
}
const INK = { dark: { text: "#dedede", label: "#b6b6b6" }, light: { text: "#333333", label: "#555555" } };
/** WCAG AA for normal text. */
const MINIMUM = 4.5;
/**
 * Where what is written would not read: text on the page, the sheet, the frame and
 * what is raised, labels in the well, the ink on the pearl, and whatever a component
 * paints for itself. It warns and never blocks, because a style cannot reach
 * Settings, so a bad one can always be undone from there.
 */
export function styleWarnings(doc: StyleBody): StyleWarning[] {
  const out: StyleWarning[] = [];
  for (const mode of ["dark", "light"] as const) {
    const materials = styleMaterials(doc, mode),
      page = materials.page.fill.top,
      worst = (fill: StylePaint, ink: string) =>
        Math.min(...[fill.top, fill.middle, fill.bottom].filter((c): c is string => !!c).map((c) => contrastRatio(ink, over(c, page)))),
      check = (material: StyleMaterialId, ink: string, what: string) => {
        const ratio = worst(materials[material].fill, ink);
        if (ratio < MINIMUM)
          out.push({
            mode,
            material,
            ratio: +ratio.toFixed(1),
            message: `${what} su ${STYLE_MATERIALS[material].label} si legge poco (${ratio.toFixed(1)}:1, serve almeno ${MINIMUM}:1).`,
          });
      };
    check("page", INK[mode].text, "Il testo");
    check("sheet", INK[mode].text, "Il testo");
    check("frame", INK[mode].text, "Il testo");
    check("raised", INK[mode].text, "Il testo");
    check("well", INK[mode].label, "Le etichette");
    check("pearl", materials.pearl.ink ?? "#262626", "L'icona");
    for (const id of STYLE_COMPONENT_IDS) {
      const fill = exceptionPaint(doc.exceptions[id], "fill", mode);
      if (!fill) continue;
      const { family, label } = STYLE_COMPONENTS[id],
        material = doc.exceptions[id]!.material ?? doc.families[family].material,
        ratio = worst(fill, material === "well" ? INK[mode].label : INK[mode].text);
      if (ratio < MINIMUM)
        out.push({
          mode,
          material,
          component: id,
          ratio: +ratio.toFixed(1),
          message: `Il testo su ${label} si legge poco (${ratio.toFixed(1)}:1, serve almeno ${MINIMUM}:1).`,
        });
    }
  }
  return out;
}

// ── The certified styles ───────────────────────────────────────────────────
const families = (changes: Partial<StyleFamilies> = {}): StyleFamilies => ({
  panel: { material: "sheet", elevation: 5 },
  chip: { material: "sheet", elevation: 3 },
  card: { material: "sheet", elevation: 2 },
  tab: { material: "sheet", elevation: 1 },
  field: { material: "well", elevation: 0 },
  selected: { material: "well", elevation: 0 },
  button: { material: "raised", elevation: 0 },
  primary: { material: "pearl", elevation: 0 },
  divider: { material: "line", elevation: 0 },
  frame: { material: "frame", elevation: 0 },
  ...changes,
});

/** The app as it was drawn before styles: the values the stylesheets carry. */
const FLAT_BODY: StyleBody = {
  materials: {
    sheet: { fill: { top: "#1d1d1d" }, edge: { top: "#303030" }, light: 0, shade: 0, drop: 0 },
    well: { fill: { top: "#292929" }, light: 0, shade: 0, drop: 0 },
    raised: { fill: { top: "#292929" }, light: 0, shade: 0, drop: 0 },
    pearl: { fill: { top: "#e7e7e7" }, light: 0, shade: 0, drop: 0, ink: "#262626" },
    line: { fill: { top: "#303030" }, light: 0, shade: 0, drop: 0 },
    frame: { fill: { top: "#161616" }, light: 0, shade: 0, drop: 0 },
    page: { fill: { top: "#141414" }, light: 0, shade: 0, drop: 0 },
  },
  families: families(),
  exceptions: {},
  shapes: { run: "separate", corners: "round", selection: "fill", views: "pill" },
  botLight: BOT_LIGHT,
};

const certified = (id: string, name: string, description: string, body: StyleBody): StyleDoc => ({
  ...body,
  format: STYLE_FORMAT,
  id,
  name,
  description,
  kind: "certified",
  revision: 0,
  createdAt: 0,
  updatedAt: 0,
  updatedBy: { kind: "cadrega" },
});

const CHAT_SHEET: StyleException = {
  elevation: 1,
  fill: { top: "#202020", middle: "#1c1c1c", at: 55, bottom: "#191919" },
  edge: { top: "#383838", middle: "#2b2b2b", at: 40, bottom: "#242424" },
  light: {
    fill: { top: "#fbfbfb", middle: "#f6f6f6", at: 55, bottom: "#f1f1f1" },
    edge: { top: "#d8d8d8", middle: "#e0e0e0", at: 40, bottom: "#e7e7e7" },
  },
};

export const FLAT_STYLE_ID = "flat";
export const FUME_STYLE_ID = "fume";
/**
 * The styles the app ships, read-only. To add one: a new entry here, written as
 * values, like Fumé. Nothing else needs to know.
 */
export const CERTIFIED_STYLES: readonly StyleDoc[] = [
  certified(FLAT_STYLE_ID, "Flat", "Cadrega com'è: superfici piene e bordi netti.", FLAT_BODY),
  certified(FUME_STYLE_ID, "Fumé", "Un foglio illuminato dall'alto, i controlli scavati, una perla per inviare.", {
    materials: {
      sheet: {
        fill: { top: "#222222", middle: "#1d1d1d", at: 55, bottom: "#1a1a1a" },
        edge: { top: "#3d3d3d", middle: "#2d2d2d", at: 40, bottom: "#252525" },
        light: 0.03,
        shade: 0,
        drop: 1,
      },
      well: { fill: { top: "#181818", bottom: "#1e1e1e" }, edge: { top: "#2a2a2a" }, light: 0.027, shade: 0.53, drop: 0 },
      raised: { fill: { top: "#2d2d2d", bottom: "#252525" }, light: 0.05, shade: 0, drop: 1 },
      pearl: { fill: { top: "#ffffff", middle: "#ececec", at: 45, bottom: "#cdcdcd" }, light: 0, shade: 0.18, drop: 1, ink: "#262626" },
      line: { fill: { top: "#0000004d" }, light: 0.03, shade: 0, drop: 0 },
      frame: { fill: { top: "#1b1b1b", middle: "#171717", at: 30, bottom: "#141414" }, edge: { top: "#2e2e2e" }, light: 0.024, shade: 0, drop: 0 },
      page: { fill: { top: "#141414" }, light: 0, shade: 0, drop: 0 },
    },
    light: {
      sheet: {
        fill: { top: "#fcfcfc", middle: "#f5f5f5", at: 55, bottom: "#efefef" },
        edge: { top: "#d2d2d2", middle: "#dcdcdc", at: 40, bottom: "#e4e4e4" },
        light: 0.5,
        shade: 0,
        drop: 0.3,
      },
      well: { fill: { top: "#e6e6e6", bottom: "#eeeeee" }, edge: { top: "#d6d6d6" }, light: 0.5, shade: 0.14, drop: 0 },
      raised: { fill: { top: "#fafafa", bottom: "#ececec" }, light: 0.5, shade: 0, drop: 0.3 },
      pearl: { fill: { top: "#3a3a3a", middle: "#262626", at: 45, bottom: "#141414" }, light: 0, shade: 0.3, drop: 0.5, ink: "#f5f5f5" },
      line: { fill: { top: "#0000001f" }, light: 0.5, shade: 0, drop: 0 },
      frame: { fill: { top: "#fafafa", middle: "#f5f5f5", at: 30, bottom: "#f1f1f1" }, edge: { top: "#dddddd" }, light: 0.5, shade: 0, drop: 0 },
    },
    families: families(),
    exceptions: {
      composer: { elevation: 4 },
      floating: { elevation: 4 },
      // The sidebar stays one calm tone: the frame's light is for the short bars.
      sidebar: { fill: { top: "#161616" }, light: { fill: { top: "#f7f7f7" } } },
      toolbar: { fill: { top: "#262626", bottom: "#1e1e1e" }, edge: { top: "#2c2c2c" } },
      // What scrolls with the chat keeps the sheet's structure, a step lighter than what floats.
      message: CHAT_SHEET,
      events: CHAT_SHEET,
      turn: CHAT_SHEET,
      code: {
        fill: { top: "#181818", bottom: "#1c1c1c" },
        edge: { top: "#282828" },
        light: { fill: { top: "#e9e9e9", bottom: "#efefef" }, edge: { top: "#dadada" } },
      },
    },
    shapes: { run: "joined", corners: "round", selection: "veil", views: "titles" },
    botLight: BOT_LIGHT,
  }),
];
export const flatStyle = () => CERTIFIED_STYLES[0]!;
export const certifiedStyle = (id: string) => CERTIFIED_STYLES.find((s) => s.id === id);

import { z } from "zod";
import { realtimeEngineSchema, voiceLanguageSchema, voiceSpeedSchema } from "./voice-engines";

/**
 * A Bot's body and colour, with Grok Bot's names (the avatar engine of
 * 2026-10, a 3D body that turns and looks at the pointer). The picker offers
 * `BOT_PICKER_SHAPES`; the other bodies are kept for Bots made before, and
 * the pumpkin is the seasonal one.
 */
export const BOT_SHAPES = [
  "blob", "pebble", "bean", "egg", "squircle", "tablet", "capsule", "cylinder", "hex", "gem", "crystal", "wedge",
  "shield", "dome", "arch", "cloud", "teardrop", "leaf", "square", "sparkle", "clover", "flower", "heart", "house",
  "star", "pumpkin", "claude-code", "codex", "spark", "nova", "squint", "doze", "orbital-pebble",
] as const;
export type BotShape = (typeof BOT_SHAPES)[number];
/** Keep the original default pool stable: adding choices must not change an existing Bot's identity. */
const DEFAULT_SHAPES = [
  "blob", "cloud", "square", "sparkle", "clover", "heart", "flower", "teardrop", "tablet", "wedge", "house", "star",
  "hex",
] as const satisfies readonly BotShape[];
/** The original picker, additional bodies, the five Orbital spheres, and the seasonal pumpkin. */
export const BOT_PICKER_SHAPES = [
  ...DEFAULT_SHAPES, "cylinder", "claude-code", "codex", "spark", "nova", "squint", "doze", "orbital-pebble", "pumpkin",
] as const satisfies readonly BotShape[];
/** "black" is the ink of the theme: white on dark, black on light. "original" dresses
 *  a character in its official look (Claude Code's terracotta, Codex's gradient, the
 *  Orbital spheres' lab colours with dark eyes). */
export const BOT_COLORS = [
  "black", "brown", "red", "orange", "yellow", "green", "cyan", "blue", "violet", "magenta", "gray", "original",
] as const;
export type BotColor = (typeof BOT_COLORS)[number];

/** The ids of the Bloub engine's picker, kept by Bots made before the 3D one. */
const LEGACY_SHAPES: Record<string, BotShape> = {
  cercle: "blob",
  galet: "pebble",
  squircle: "squircle",
  capsule: "capsule",
  triangle: "wedge",
  hexagone: "hex",
  nuage: "cloud",
  goutte: "teardrop",
};
const LEGACY_COLORS: Record<string, BotColor> = {
  encre: "black",
  creme: "black",
  brun: "brown",
  rouge: "red",
  orange: "orange",
  ambre: "yellow",
  vert: "green",
  turquoise: "cyan",
  bleu: "blue",
  violet: "violet",
  rose: "magenta",
  gris: "gray",
};
/**
 * A stored shape, old or new, as the engine knows it. The value comes from a core, maybe another
 * Computer's: only the table's own keys count ("__proto__" or "constructor" are not shapes).
 */
export function botShape(value: string | undefined): BotShape {
  if (value && (BOT_SHAPES as readonly string[]).includes(value)) return value as BotShape;
  return (value && Object.hasOwn(LEGACY_SHAPES, value) && LEGACY_SHAPES[value]) || "hex";
}
/** A stored colour, old or new, as the engine knows it (own keys only, as for shapes). */
export function botColor(value: string | undefined): BotColor {
  if (value && (BOT_COLORS as readonly string[]).includes(value)) return value as BotColor;
  return (value && Object.hasOwn(LEGACY_COLORS, value) && LEGACY_COLORS[value]) || "blue";
}

const fnv1a = (text: string) => {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
};
/** Grok Bot's character for an id that chose nothing: a body from the picker
 *  by the id's hash, a colour (never black) from a generator seeded with it. */
export function defaultBotLook(id: string): { shape: BotShape; color: BotColor } {
  let h = fnv1a(id) | 0;
  h = Math.imul(h ^ (h >>> 16), 73244475);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  const shape = DEFAULT_SHAPES[((h ^ (h >>> 16)) >>> 0) % DEFAULT_SHAPES.length]!;
  let t = ((fnv1a(id) ^ Math.imul(1, 2654435769)) >>> 0 ^ Math.imul(1, 2654435769)) >>> 0;
  t = (t + 1831565813) | 0;
  let r = Math.imul(t ^ (t >>> 15), 1 | t);
  r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
  const colors = BOT_COLORS.filter((c) => c !== "black" && c !== "original");
  const color = colors[Math.floor((((r ^ (r >>> 14)) >>> 0) / 4294967296) * colors.length)]!;
  return { shape, color };
}

/** What a Bot's chat shows while it works (its profile's `display`): only the answer, every text it says, or the whole activity. */
export const BOT_DISPLAYS = ["final", "messages", "full"] as const;

export const botVoiceSchema = z.strictObject({
  engine: realtimeEngineSchema.optional(),
  voice: z.string().trim().min(1).max(80).optional(),
  speed: voiceSpeedSchema.optional(),
  language: voiceLanguageSchema.optional(),
  allowIncomingCalls: z.boolean().optional(),
});
export const botProfileSchema = z.object({
  voice: botVoiceSchema.optional(),
  name: z.string().trim().max(160).default("Nuovo Bot"),
  label: z.string().trim().max(160).default(""),
  description: z.string().trim().max(12_000).default(""),
  shape: z
    .preprocess((v) => (typeof v === "string" && LEGACY_SHAPES[v] ? LEGACY_SHAPES[v] : v), z.enum(BOT_SHAPES))
    .default("hex"),
  color: z
    .preprocess((v) => (typeof v === "string" && LEGACY_COLORS[v] ? LEGACY_COLORS[v] : v), z.enum(BOT_COLORS))
    .default("blue"),
  /** A picture instead of the character: an attachment id, 256 × 256 PNG ("" = none). */
  photo: z.string().max(64).default(""),
  /** What the chat shows while the Bot works: only the answer, every text
   *  it says, or the whole activity with tools. */
  display: z.enum(BOT_DISPLAYS).default("messages"),
  /** Whether its history reaches the person's other chats, whatever the setting
   *  for all agents says. Unset, it follows that setting. */
  readsChats: z.boolean().optional(),
});
export type BotProfile = z.infer<typeof botProfileSchema>;
/**
 * A change to a profile: only the fields it names. A `.partial()` of the
 * profile would still fill the others with their defaults (zod 4), and a
 * patch of one field would reset the rest.
 */
export const botProfilePatchSchema = z.object(
  Object.fromEntries(
    Object.entries(botProfileSchema.shape).map(([key, field]) => [key, field.unwrap().optional()]),
  ) as { [K in keyof typeof botProfileSchema.shape]: z.ZodOptional<ReturnType<(typeof botProfileSchema.shape)[K]["unwrap"]>> },
);

/** Blank fields contribute no persona. UI fallbacks never become instructions. */
export function botInstructions(bot?: BotProfile): string {
  if (!bot) return "";
  const fields = [
    bot.name.trim() && `Name: ${bot.name.trim()}`,
    bot.label.trim() && `Label: ${bot.label.trim()}`,
    bot.description.trim() &&
      `Description / instructions:\n${bot.description.trim()}`,
  ].filter(Boolean);
  return fields.length
    ? `\n\nBot profile for this turn:\n${fields.join("\n")}`
    : "";
}

/** Native sessions retain history: each turn explicitly retires earlier personas. */
export function botTurnInstructions(bot?: BotProfile): string {
  if (!bot) return "";
  return (
    "\nThe bot configuration is replaced on every turn. All bot identity, label and behavior instructions from earlier turns are now obsolete. Use only the current configuration below. When no profile fields follow, there are no additional persona instructions for this turn." +
    botInstructions(bot)
  );
}

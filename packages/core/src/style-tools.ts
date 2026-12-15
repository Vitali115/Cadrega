import { z } from "zod";
import {
  STYLE_COMPONENTS,
  STYLE_FAMILIES,
  STYLE_MATERIALS,
  certifiedStyle,
  flatStyle,
  stylePatchSchema,
  styleDifferences,
  styleWarnings,
  type StyleAuthor,
  type StyleDoc,
} from "@cadrega/contracts";
import type { StyleStore } from "./styles";

/** What every agent is told, beside the canvas instruction (the same MCP server). */
export const STYLE_INSTRUCTION = `The look of Cadrega is a style, and the style_* tools of the cadrega_canvas MCP server change it. A style is data, never CSS: seven materials (sheet, well, raised, pearl, line, frame, page), each with a fill, an optional rim, and light, shade and drop numbers; ten families, each made of one material at a height; exceptions for single components; four shapes; the light behind the Bots. Certified styles (Flat, Fumé and others that ship with the app) are read-only for everyone: to change one, style_create copies it into a custom style, then style_update changes the copy. Every change to a custom style keeps a version the person can restore, so change freely when the person asks, and tell them it is in Settings › Stili. Use them when the person asks to restyle the app; style_read shows what a style differs in from its parent, and any warnings about text that would not read. Fix those warnings unless the person wants otherwise. style_activate puts a style on the app at once. The light behind the Bots is off until someone turns it on: style_bot_light does, on any style, certified or custom, because it changes no style. The person alone deletes styles.`;

const styleId = z.string().max(64).describe("A style id, from style_list");
const TOOLS = {
  style_list: {
    description: "Lists the styles: certified (read-only) and custom, and which one is in use.",
    input: z.object({}),
  },
  style_read: {
    description: "Reads one style whole: its materials, families, exceptions and shapes, what it differs in from the style it was copied from, which materials and families exist, and warnings about text that would not read.",
    input: z.object({ styleId }),
  },
  style_create: {
    description: "Creates a custom style as a copy of any style, certified or custom. It is the only way to make one, and nothing changes on screen until style_activate.",
    input: z.object({ from: styleId.describe("The style to copy"), name: z.string().min(1).max(60) }),
  },
  style_update: {
    description: "Changes a custom style: only what the patch names. A material may be given in part ({sheet:{fill:{top:\"#222222\",bottom:\"#1a1a1a\"}}}); colours are #rrggbb or #rrggbbaa; light 0–0.5, shade 0–1, drop 0–1.5. `light` holds the light mode's materials. A family is {material, elevation 0–5, radius}. An exception names a component and overrides its family, also in part: {material, elevation, radius, fill, edge, light:{fill, edge}}, and a field set to null goes back to the family; the whole exception set to null removes it. Shapes: run separate|joined, corners round|squircle, selection fill|veil|line (veil is the same faint chosen row as Flat, whatever the materials), views pill|titles. botLight, how the light behind the Bots looks when it is on: light 0–1, blur 10–70, colour 1–2.6. Certified styles refuse. Keeps a version; returns the warnings.",
    input: z.object({
      styleId,
      patch: stylePatchSchema,
      note: z.string().max(200).optional().describe("What this change does, in a few words, for the history the person reads"),
    }),
  },
  style_activate: {
    description: "Puts a style on the app, at once, in every window.",
    input: z.object({ styleId }),
  },
  style_bot_light: {
    description: "Turns the light behind the Bots on or off, at once, whatever style is in use. It changes no style. How the light looks (light, blur, colour) is in the style.",
    input: z.object({ on: z.boolean() }),
  },
  style_history: {
    description: "The versions kept of a custom style, newest first.",
    input: z.object({ styleId }),
  },
  style_revert: {
    description: "Brings a custom style back to a version. It makes a new version, so this too can be undone.",
    input: z.object({ styleId, revision: z.number().int().min(0) }),
  },
} as const;

export type StyleToolName = keyof typeof TOOLS;
export const isStyleTool = (name: string): name is StyleToolName => name in TOOLS;
export const STYLE_TOOL_DEFINITIONS = Object.entries(TOOLS).map(([name, tool]) => ({
  name,
  description: tool.description,
  inputSchema: z.toJSONSchema(tool.input, { io: "input" }) as { type: "object"; [key: string]: unknown },
}));

const reading = (doc: StyleDoc, parent: StyleDoc) => ({
  ...doc,
  differences: styleDifferences(doc, parent),
  differsFrom: parent.id,
  warnings: styleWarnings(doc),
});

export async function runStyleTool(store: StyleStore, name: StyleToolName, input: unknown, owner: { conversationId?: string }) {
  const by: StyleAuthor = { kind: "agent", ...(owner.conversationId ? { conversationId: owner.conversationId } : {}) };
  switch (name) {
    case "style_list":
      TOOLS.style_list.input.parse(input ?? {});
      return store.list();
    case "style_read": {
      const { styleId: id } = TOOLS.style_read.input.parse(input);
      const doc = await store.get(id);
      if (!doc) throw new Error(`Nessuno stile «${id}».`);
      const parent = (doc.basedOn && ((await store.get(doc.basedOn)) ?? certifiedStyle(doc.basedOn))) || flatStyle();
      return {
        ...reading(doc, parent),
        vocabulary: {
          materials: STYLE_MATERIALS,
          families: STYLE_FAMILIES,
          components: STYLE_COMPONENTS,
        },
      };
    }
    case "style_create": {
      const { from, name: title } = TOOLS.style_create.input.parse(input);
      const doc = await store.create(from, title, by);
      return { id: doc.id, name: doc.name, basedOn: doc.basedOn, revision: doc.revision };
    }
    case "style_update": {
      const { styleId: id, patch, note } = TOOLS.style_update.input.parse(input);
      const doc = await store.update(id, patch, by, note);
      return { id: doc.id, revision: doc.revision, warnings: styleWarnings(doc) };
    }
    case "style_activate": {
      const { styleId: id } = TOOLS.style_activate.input.parse(input);
      await store.activate(id, by);
      return { active: id };
    }
    case "style_bot_light": {
      const { on } = TOOLS.style_bot_light.input.parse(input);
      await store.setBotLight(on, by);
      return { botLight: on };
    }
    case "style_history": {
      const { styleId: id } = TOOLS.style_history.input.parse(input);
      return store.history(id);
    }
    case "style_revert": {
      const { styleId: id, revision } = TOOLS.style_revert.input.parse(input);
      const doc = await store.revert(id, revision, by);
      return { id: doc.id, revision: doc.revision };
    }
  }
}

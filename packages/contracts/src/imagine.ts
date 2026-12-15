import { z } from "zod";

/** Images and videos made straight from a prompt, without an agent turn
 * (docs/immagini.md). The choices are Grok Imagine's, value for value. */
export const IMAGINE_IMAGE_ASPECTS = ["auto", "2:3", "3:2", "4:3", "1:1", "9:16", "16:9", "21:9", "5:2"] as const;
export const IMAGINE_VIDEO_ASPECTS = ["auto", "2:3", "3:2", "1:1", "9:16", "16:9"] as const;
export const IMAGINE_COUNTS = ["auto", 2, 4, 8, 12] as const;
export const IMAGINE_RESOLUTIONS = ["480p", "720p", "1080p"] as const;
export const IMAGINE_DURATIONS = [6, 10, 15] as const;

/** Which image model of which account: our model picker chooses it. Grok makes
 * images and videos, GPT Image (a Codex account signed in with ChatGPT) images. */
export const imagineModelSchema = z
  .object({
    provider: z.enum(["grok", "codex"]),
    providerInstanceId: z.string().max(200).optional(),
    model: z.string().max(80),
  })
  .strict();
export type ImagineModel = z.infer<typeof imagineModelSchema>;
export const IMAGINE_DEFAULT_MODEL: ImagineModel = { provider: "grok", model: "grok-imagine" };

export const imagineSettingsSchema = z
  .object({
    mode: z.enum(["image", "video"]),
    /** Velocità or Qualità 2.0: two image models, not a quality knob. */
    speed: z.enum(["speed", "quality"]),
    /** 1 only for a change made in the viewer; the menu offers the others. */
    count: z.union([z.literal("auto"), z.literal(1), z.literal(2), z.literal(4), z.literal(8), z.literal(12)]),
    imageAspect: z.enum(IMAGINE_IMAGE_ASPECTS),
    videoAspect: z.enum(IMAGINE_VIDEO_ASPECTS),
    resolution: z.enum(IMAGINE_RESOLUTIONS),
    duration: z.union([z.literal(6), z.literal(10), z.literal(15)]),
    audio: z.boolean(),
    /** The format when there are images to start from: Automatico keeps theirs,
     * as grok.com does, until another one is chosen. */
    editAspect: z.enum(IMAGINE_IMAGE_ASPECTS).default("auto"),
    model: imagineModelSchema.default(IMAGINE_DEFAULT_MODEL),
  })
  .strict();
export type ImagineSettings = z.infer<typeof imagineSettingsSchema>;

export const defaultImagineSettings: ImagineSettings = {
  mode: "image",
  speed: "quality",
  count: 4,
  imageAspect: "2:3",
  videoAspect: "2:3",
  resolution: "720p",
  duration: 15,
  audio: true,
  editAspect: "auto",
  model: IMAGINE_DEFAULT_MODEL,
};

/** One image or video of a generation, kept in the attachment store. */
export interface ImagineOutput {
  id: string;
  name: string;
  type: string;
  size: number;
  width?: number;
  height?: number;
  /** Seconds, for a video. */
  duration?: number;
}

export type ImagineStatus = "running" | "done" | "failed" | "cancelled";

/** A prompt sent once: its outputs, and where it came from. */
export interface ImagineGeneration {
  id: string;
  prompt: string;
  settings: ImagineSettings;
  /** The model the request named, e.g. grok-imagine-image-2.0. */
  model: string;
  provider: "grok" | "codex";
  /** The images it started from (an edit, a video from an image), attachment ids. */
  sources: string[];
  /** The generation whose output was edited or animated: the chain the viewer's
   * strip shows, from the first prompt to the latest change. */
  parentId?: string;
  /** Which output of the parent, when it had several. */
  parentOutputId?: string;
  status: ImagineStatus;
  /** How many outputs are expected: placeholders while it runs. */
  expected: number;
  outputs: ImagineOutput[];
  createdAt: number;
  finishedAt?: number;
  /** What the generator usually takes, so the progress can be drawn. */
  etaMs: number;
  /** What Grok billed, from the answers' `usage` (USD). */
  costUsd?: number;
  error?: string;
}

const attachmentId = z.string().min(1).max(64);
export const imagineCommands = [
  /** Answers at once with the running generation; outputs arrive as `imagine` pushes. */
  z.object({
    method: z.literal("imagine.generate"),
    prompt: z.string().max(8000),
    settings: imagineSettingsSchema,
    sources: z.array(attachmentId).max(14).default([]),
    parentId: z.string().max(64).optional(),
    parentOutputId: attachmentId.optional(),
  }),
  /** Newest first. */
  z.object({
    method: z.literal("imagine.list"),
    limit: z.number().int().min(1).max(500).default(200),
    before: z.number().optional(),
  }),
  z.object({ method: z.literal("imagine.get"), id: z.string().max(64) }),
  z.object({ method: z.literal("imagine.cancel"), id: z.string().max(64) }),
  z.object({ method: z.literal("imagine.delete"), id: z.string().max(64) }),
  /** The library's likes and tags (grok.com's Apprezzati and its tag views). */
  z.object({ method: z.literal("imagine.library") }),
  z.object({ method: z.literal("imagine.like"), outputIds: z.array(attachmentId).min(1).max(5000), liked: z.boolean() }),
  z.object({ method: z.literal("imagine.tag.create"), name: z.string().trim().min(1).max(60), outputIds: z.array(attachmentId).max(5000).default([]) }),
  z.object({ method: z.literal("imagine.tag.rename"), tagId: z.string().max(64), name: z.string().trim().min(1).max(60) }),
  z.object({ method: z.literal("imagine.tag.delete"), tagId: z.string().max(64) }),
  z.object({ method: z.literal("imagine.tag.assign"), tagId: z.string().max(64), outputIds: z.array(attachmentId).min(1).max(5000), remove: z.boolean().default(false) }),
  /** Selected images out of the library: a generation left empty goes with them. */
  z.object({ method: z.literal("imagine.outputs.delete"), outputIds: z.array(attachmentId).min(1).max(5000) }),
] as const;

export interface ImagineTag {
  id: string;
  name: string;
  outputIds: string[];
  createdAt: number;
}
export interface ImagineLibrary {
  liked: string[];
  tags: ImagineTag[];
}

export type ImaginePush =
  | { type: "imagine"; generation: ImagineGeneration; deleted?: boolean }
  | { type: "imagine.library"; library: ImagineLibrary };

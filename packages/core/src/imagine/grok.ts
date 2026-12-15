import { own } from "../../../shared/src/processes";
import { personEnvironment } from "../../../shared/src/person-environment";
import { readFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { ImagineSettings } from "@cadrega/contracts";
import { boundedResponse } from "../../../shared/src/io";

/** Grok Imagine through api.x.ai with the Grok CLI's own login, as Grok Build's
 * image_gen, image_edit and video_gen tools call it: no agent turn in between. */
const API = "https://api.x.ai/v1";
const MAX_IMAGE_RESPONSE = 200 * 1024 * 1024;
const MAX_VIDEO_BYTES = 1024 * 1024 * 1024;
/** What image_edit sends unchanged; a larger reference is made smaller first. */
const MAX_REFERENCE_BYTES = 400 * 1024;

export const IMAGE_MODELS = { speed: "grok-imagine-image", quality: "grok-imagine-image-2.0" } as const;
/** Images that start from images: Grok Build's image_edit model, at 2K. grok.com
 * edits with its own model too, one image at a time; 2K costs what 1K does
 * (cost_in_usd_ticks measured equal on 2026-10-28). */
export const EDIT_MODEL = "grok-imagine-image-quality";
const EDIT_RESOLUTION = "2k";
/** `usage.cost_in_usd_ticks`: 1e10 ticks to the dollar ($0.02 = 200000000). */
const TICKS_PER_USD = 1e10;
export const VIDEO_MODEL = "grok-imagine-video-1.5";

export class GenerationError extends Error {}

/** The saved Grok sign-in, read again for every request (the CLI renews it). */
export async function grokToken(env: NodeJS.ProcessEnv = personEnvironment()): Promise<string> {
  const key = env.XAI_API_KEY?.trim();
  if (key) return key;
  const home = env.GROK_HOME?.trim() || join(homedir(), ".grok");
  let token: string | undefined;
  try {
    const credentials = JSON.parse(env.GROK_AUTH?.trim() || (await readFile(join(home, "auth.json"), "utf8"))) as Record<string, { key?: string; auth_mode?: string; oidc_issuer?: string }>;
    const credential =
      credentials["https://auth.x.ai::b1a00492-073a-47ea-816f-4c329264a828"] ??
      credentials["https://accounts.x.ai/sign-in"] ??
      Object.values(credentials).find((c) => c.oidc_issuer === "https://auth.x.ai");
    token = credential?.key?.trim();
  } catch {
    token = undefined;
  }
  if (!token) throw new GenerationError("Accedi a Grok con «grok login» per generare immagini.");
  const exp = jwtExpiry(token);
  if (exp !== undefined && exp <= Date.now())
    throw new GenerationError("L'accesso a Grok è scaduto: si rinnova con il prossimo turno di Grok.");
  return token;
}
function jwtExpiry(token: string): number | undefined {
  try {
    const exp = (JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as { exp?: unknown }).exp;
    return typeof exp === "number" ? exp * 1000 : undefined;
  } catch {
    return undefined;
  }
}

async function failure(response: Response): Promise<GenerationError> {
  const text = (await response.text().catch(() => "")).slice(0, 600);
  let message = text;
  try {
    const body = JSON.parse(text) as { error?: string | { message?: string }; message?: string; code?: string };
    message = (typeof body.error === "string" ? body.error : body.error?.message) ?? body.message ?? text;
  } catch {}
  if (response.status === 401 || response.status === 403)
    return new GenerationError(`Grok ha rifiutato l'accesso (${response.status}): ${message || "serve SuperGrok o un nuovo accesso"}`);
  if (response.status === 429) return new GenerationError("Grok: troppe generazioni, riprova tra poco.");
  return new GenerationError(`Grok ha risposto ${response.status}${message ? `: ${message}` : ""}`);
}

async function post(path: string, token: string, body: unknown, signal: AbortSignal) {
  const response = await fetch(API + path, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    redirect: "error",
    signal,
  });
  if (!response.ok) throw await failure(response);
  return response;
}

/** A reference as Imagine takes it: a data URL of at most 400 KB, JPEG or PNG. */
/** `limit`: GPT Image takes far larger references than Imagine's 400 KB. */
export async function referenceURL(path: string, type: string, limit = MAX_REFERENCE_BYTES): Promise<string> {
  const data = await readFile(path);
  if (data.length <= limit && (type === "image/jpeg" || type === "image/png"))
    return `data:${type};base64,${data.toString("base64")}`;
  // macOS's own converter: no image library in the core.
  const dir = await mkdtemp(join(tmpdir(), "cadrega-imagine-"));
  try {
    const source = join(dir, "source"), out = join(dir, "reference.jpg");
    await writeFile(source, data);
    const steps = limit > MAX_REFERENCE_BYTES ? ([[2048, 88], [1536, 85], [1024, 85]] as const) : ([[1024, 85], [768, 80], [640, 70]] as const);
    for (const [edge, quality] of steps) {
      await promisify(own("system images").execFile)("/usr/bin/sips", ["-s", "format", "jpeg", "-s", "formatOptions", String(quality), "-Z", String(edge), source, "--out", out]);
      const small = await readFile(out);
      if (small.length <= limit) return `data:image/jpeg;base64,${small.toString("base64")}`;
    }
    throw new GenerationError("L'immagine di riferimento è troppo grande.");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** n images from a prompt, or from references when there are some (an edit). */
export async function grokImages(options: {
  prompt: string;
  settings: ImagineSettings;
  n: number;
  references: string[];
  signal: AbortSignal;
  env?: NodeJS.ProcessEnv;
}): Promise<{ images: Buffer[]; costUsd?: number }> {
  const token = await grokToken(options.env);
  const edit = options.references.length > 0;
  const body: Record<string, unknown> = {
    model: edit ? EDIT_MODEL : IMAGE_MODELS[options.settings.speed],
    prompt: options.prompt,
    n: options.n,
    resolution: edit ? EDIT_RESOLUTION : "1k",
    response_format: "b64_json",
  };
  if (!edit) body.aspect_ratio = options.settings.imageAspect;
  // One reference keeps its proportions unless a format is chosen (the API does
  // apply it: 16:9 gave 1280×720 on 2026-10-28); several need one, "auto" included.
  else if (options.references.length > 1 || options.settings.editAspect !== "auto") body.aspect_ratio = options.settings.editAspect;
  if (options.references.length === 1) body.image = { url: options.references[0] };
  else if (edit) body.images = options.references.map((url) => ({ url }));
  const response = await post(edit ? "/images/edits" : "/images/generations", token, body, options.signal);
  const data = JSON.parse((await boundedResponse(response, MAX_IMAGE_RESPONSE)).toString("utf8")) as {
    data?: { b64_json?: string; url?: string }[];
    usage?: { cost_in_usd_ticks?: number };
  };
  const images: Buffer[] = [];
  for (const item of data.data ?? []) {
    if (item.b64_json) images.push(Buffer.from(item.b64_json, "base64"));
    else if (item.url?.startsWith("https://")) {
      const download = await fetch(item.url, { signal: options.signal, redirect: "error" });
      if (download.ok) images.push(await boundedResponse(download, MAX_IMAGE_RESPONSE));
    }
  }
  if (!images.length) throw new GenerationError("Grok non ha restituito immagini: prova a riformulare.");
  const ticks = data.usage?.cost_in_usd_ticks;
  return { images, ...(typeof ticks === "number" ? { costUsd: ticks / TICKS_PER_USD } : {}) };
}

/** Starts a video; the request id is kept so a restart can go on waiting for it. */
export async function startGrokVideo(options: {
  prompt: string;
  settings: ImagineSettings;
  references: string[];
  signal: AbortSignal;
  env?: NodeJS.ProcessEnv;
}): Promise<string> {
  const token = await grokToken(options.env);
  const s = options.settings;
  const body: Record<string, unknown> = {
    model: VIDEO_MODEL,
    prompt: options.prompt,
    duration: s.duration,
    resolution: s.resolution,
  };
  if (s.videoAspect !== "auto") body.aspect_ratio = s.videoAspect;
  if (options.references.length === 1) body.image = { url: options.references[0] };
  else if (options.references.length > 1) body.reference_images = options.references.map((url) => ({ url }));
  const response = await post("/videos/generations", token, body, options.signal);
  const data = (await response.json()) as { request_id?: string };
  if (!data.request_id) throw new GenerationError("Grok non ha avviato il video.");
  return data.request_id;
}

/** Polls every 5 s, as video_gen does, then downloads the signed file without the login. */
export async function waitGrokVideo(requestId: string, signal: AbortSignal, env?: NodeJS.ProcessEnv): Promise<Buffer> {
  const deadline = Date.now() + 10 * 60_000;
  while (Date.now() < deadline) {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, 5000);
      signal.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
    });
    const token = await grokToken(env);
    const response = await fetch(`${API}/videos/${encodeURIComponent(requestId)}`, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal,
    });
    if (!response.ok) throw await failure(response);
    const data = (await response.json()) as { status?: string; video?: { url?: string }; error?: unknown };
    if (data.video?.url) {
      const url = new URL(data.video.url);
      if (url.protocol !== "https:") throw new GenerationError("Grok ha restituito un indirizzo video non sicuro.");
      const download = await fetch(url, { signal, redirect: "error" });
      if (!download.ok) throw new GenerationError(`Download del video non riuscito (${download.status}).`);
      return boundedResponse(download, MAX_VIDEO_BYTES);
    }
    if (data.status === "failed" || data.status === "expired")
      throw new GenerationError(`Il video non è stato generato (${data.status}).`);
  }
  throw new GenerationError("Il video non è arrivato in 10 minuti.");
}

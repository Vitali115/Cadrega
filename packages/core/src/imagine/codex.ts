import type { ImagineSettings } from "@cadrega/contracts";
import { boundedResponse } from "../../../shared/src/io";
import { GenerationError } from "./grok";

/** GPT Image through ChatGPT's Codex backend, as Codex's own image tool calls it
 * (codex-rs/codex-api/src/endpoint/images.rs, 0.160.0), with the token of a Codex
 * account signed in with ChatGPT. Verified on 2026-10-28 (RESULTS.md). */
const API = "https://chatgpt.com/backend-api/codex/images";
export const GPT_IMAGE_MODEL = "gpt-image-2";
const MAX_RESPONSE = 200 * 1024 * 1024;
/** ChatGPT refused the token: the core reads it again before the next request. */
export class AuthRejected extends GenerationError {}

/** GPT Image draws three sizes: the closest one to the chosen format. */
export function gptImageSize(aspect: string): string {
  if (aspect === "auto") return "auto";
  const [w, h] = aspect.split(":").map(Number) as [number, number];
  return w === h ? "1024x1024" : w > h ? "1536x1024" : "1024x1536";
}

function accountId(token: string): string | undefined {
  try {
    const claims = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, { chatgpt_account_id?: string } | undefined>;
    return claims["https://api.openai.com/auth"]?.chatgpt_account_id;
  } catch {
    return undefined;
  }
}

export async function codexImages(options: {
  token: string;
  prompt: string;
  settings: ImagineSettings;
  n: number;
  references: string[];
  signal: AbortSignal;
}): Promise<{ images: Buffer[]; costUsd?: number }> {
  const edit = options.references.length > 0;
  const s = options.settings;
  const account = accountId(options.token);
  const body: Record<string, unknown> = {
    model: GPT_IMAGE_MODEL,
    prompt: options.prompt,
    n: options.n,
    // Velocità and Qualità are GPT Image's low and medium (Codex's tool default).
    quality: s.speed === "speed" ? "low" : "medium",
    size: gptImageSize(edit ? s.editAspect : s.imageAspect),
    background: "opaque",
    ...(edit ? { images: options.references.map((image_url) => ({ image_url })) } : {}),
  };
  const response = await fetch(`${API}/${edit ? "edits" : "generations"}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${options.token}`,
      "Content-Type": "application/json",
      originator: "cadrega",
      "User-Agent": "cadrega/3",
      ...(account ? { "ChatGPT-Account-ID": account } : {}),
    },
    body: JSON.stringify(body),
    redirect: "error",
    signal: options.signal,
  });
  if (!response.ok) {
    const text = (await response.text().catch(() => "")).slice(0, 500);
    let message = text;
    try {
      const parsed = JSON.parse(text) as { error?: { message?: string } | string; detail?: string };
      message = (typeof parsed.error === "string" ? parsed.error : parsed.error?.message) ?? parsed.detail ?? text;
    } catch {}
    if (response.status === 401 || response.status === 403)
      // A Free plan gets a bare "Forbidden" (codex:default, 2026-10-28).
      throw new AuthRejected(`ChatGPT ha rifiutato la generazione (${response.status}): GPT Image richiede un account ChatGPT a pagamento.`);
    if (response.status === 429) throw new GenerationError("GPT Image: limite raggiunto, riprova più tardi.");
    throw new GenerationError(`GPT Image ha risposto ${response.status}${message ? `: ${message}` : ""}`);
  }
  const data = JSON.parse((await boundedResponse(response, MAX_RESPONSE)).toString("utf8")) as { data?: { b64_json?: string }[] };
  const images = (data.data ?? []).flatMap((d) => (d.b64_json ? [Buffer.from(d.b64_json, "base64")] : []));
  if (!images.length) throw new GenerationError("GPT Image non ha restituito immagini: prova a riformulare.");
  return { images };
}

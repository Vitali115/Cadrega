import type { CSSProperties } from "react";
import claude from "./assets/providers/claude.png";
import codex from "./assets/providers/codex.png";
import gemini from "./assets/providers/gemini.png";
import grok from "./assets/providers/grok.png";
import mistral from "./assets/providers/mistral.png";
import muse from "./assets/providers/muse.png";
import opencode from "./assets/providers/opencode.png";
import { ProviderMark } from "./ModelPicker";

/**
 * A provider's mark in relief: the satin 3D badge of the welcome, the empty new chat and Settings ›
 * Provider e modelli. Seven transparent PNGs (512 × 512, rendered once from the marks' outlines), each
 * shipped with the app: nothing here is fetched. Gemini's is Antigravity's «A», Muse's is Meta's,
 * Mistral Vibe's is Mistral's pixel «M» in satin silver, like the others.
 */
const RELIEFS: Readonly<Record<string, string>> = {
  codex,
  claude,
  antigravity: gemini,
  gemini,
  opencode,
  mistral,
  grok,
  meta: muse,
  muse,
};

/** The relief of a provider (by its adapter's id or its name), or none where there is no badge for it. */
export const providerRelief = (provider: string): string | undefined => RELIEFS[provider];

/**
 * The badge at `size` CSS px: the picture is 512 px, so it stays sharp at any size the app draws it
 * (and at 2× and 3×). A provider with no relief of its own (the demo) falls back to its flat mark.
 */
export function ProviderRelief({ provider, size = 32, className = "", style }: { provider: string; size?: number; className?: string; style?: CSSProperties }) {
  const src = RELIEFS[provider];
  const box = { width: size, height: size, ...style };
  if (!src)
    return (
      <span className={`provider-relief is-flat ${className}`.trim()} data-relief={provider} style={box} aria-hidden="true">
        <ProviderMark provider={provider} />
      </span>
    );
  return <img className={`provider-relief ${className}`.trim()} data-relief={provider} src={src} width={size} height={size} style={style} alt="" aria-hidden="true" draggable={false} decoding="async" />;
}

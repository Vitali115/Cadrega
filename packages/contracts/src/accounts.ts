import { z } from "zod";
import { instanceId } from "./chat-record";
export { instanceId } from "./chat-record";

export const DEFAULT_CODEX_ACCOUNT = "codex:default";
export const DEFAULT_CLAUDE_ACCOUNT = "claude:default";
export const providerInstanceSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[a-z]+:[a-zA-Z0-9_-]+$/);
export const providerSchema = z.enum(["codex", "claude", "grok", "meta", "antigravity", "opencode", "mistral", "demo"]);
export const selectionSchema = z.object({
  provider: providerSchema,
  providerInstanceId: providerInstanceSchema.optional(),
  model: z.string().max(160).default(""),
  effort: z.string().max(32).default(""),
  fast: z.boolean().default(false),
});

export function sameInstance(
  a: { provider: string; providerInstanceId?: string },
  b: { provider: string; providerInstanceId?: string },
) {
  return a.provider === b.provider && instanceId(a) === instanceId(b);
}
export type CodexAccount = {
  provider?: "codex";
  kind?: never;
  id: string;
  name: string;
  managed: boolean;
  enabled: boolean;
  storage?: "keyring" | "file";
  state: "connected" | "signedOut" | "unavailable" | "disabled";
  email?: string;
  plan?: string;
  authType?: string;
};
export type ClaudeAccount = Omit<CodexAccount, "provider" | "kind"> & {
  provider: "claude";
  kind: "account" | "apiKey";
};
/** A Gemini (Antigravity) sign-in of Cadrega's own: its folder, its name; removable. */
export type AntigravityAccount = Omit<CodexAccount, "provider" | "kind" | "state"> & {
  provider: "antigravity";
  kind?: never;
  state: "connected" | "signedOut" | "unavailable" | "disabled";
  signingIn?: boolean;
};
export const DEFAULT_ANTIGRAVITY_INSTANCE = "antigravity:default";
export type ProviderAccount = CodexAccount | ClaudeAccount | AntigravityAccount;
export type CodexLogin = {
  accountId: string;
  status: "pending" | "completed" | "cancelled" | "failed";
  authUrl?: string;
  expiresAt: number;
  requiresCode?: boolean;
  /** A failed sign-in's reason, in the provider's known words (Gemini). */
  error?: string;
};
export type ProviderLogin = CodexLogin;
export const accountCommands = [
  z.object({
    method: z.literal("accounts.list"),
    refresh: z.boolean().optional(),
  }),
  z.object({
    method: z.literal("accounts.add"),
    provider: z.enum(["codex", "claude", "antigravity"]).optional(),
    name: z.string().trim().min(1).max(80),
    storage: z.enum(["keyring", "file"]).optional(),
    kind: z.enum(["account", "apiKey"]).optional(),
    apiKey: z.string().trim().min(1).max(4096).optional(),
  }),
  z.object({
    method: z.literal("accounts.update"),
    accountId: providerInstanceSchema,
    name: z.string().trim().min(1).max(80).optional(),
    enabled: z.boolean().optional(),
    apiKey: z.string().trim().min(1).max(4096).optional(),
  }),
  z.object({
    method: z.literal("accounts.login"),
    accountId: providerInstanceSchema,
  }),
  z.object({
    method: z.literal("accounts.loginStatus"),
    accountId: providerInstanceSchema,
  }),
  z.object({
    method: z.literal("accounts.cancelLogin"),
    accountId: providerInstanceSchema,
  }),
  z.object({
    method: z.literal("accounts.completeLogin"),
    accountId: providerInstanceSchema,
    code: z.string().trim().min(1).max(4096),
  }),
  z.object({
    method: z.literal("accounts.logout"),
    accountId: providerInstanceSchema,
  }),
  /** Removes a managed account and its own sign-in folder (Codex, Claude, Gemini). */
  z.object({
    method: z.literal("accounts.remove"),
    accountId: providerInstanceSchema,
  }),
] as const;

/** Only native Codex OAuth pages can leave the desktop shell. */
export function codexLoginUrl(value: unknown): string {
  if (typeof value !== "string" || value.length > 16_384)
    throw new Error("Indirizzo di accesso Codex non valido.");
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    !["auth.openai.com", "chatgpt.com"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.port
  )
    throw new Error("Indirizzo di accesso Codex non valido.");
  return url.href;
}

/** Native Claude OAuth destinations only; never a URL supplied by a model. */
export function claudeLoginUrl(value: unknown): string {
  if (typeof value !== "string" || value.length > 16_384)
    throw new Error("Indirizzo di accesso Claude non valido.");
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    !["claude.ai", "claude.com", "platform.claude.com", "console.anthropic.com"].includes(url.hostname) ||
    url.username || url.password || url.port
  ) throw new Error("Indirizzo di accesso Claude non valido.");
  return url.href;
}

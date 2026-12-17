import { z } from "zod";

/** Native ACP setup belongs to Cadrega's own profile, separate from agy/IDE. */
export interface AntigravityLogin {
  id: string;
  status: "pending" | "completed" | "cancelled" | "failed";
  authUrl?: string;
  requiresCode?: boolean;
  error?: string;
}
export interface AntigravityStatus {
  installed: boolean;
  binary?: string;
  version?: string;
  state: "unavailable" | "signedOut" | "connected" | "connecting";
  error?: string;
  login?: AntigravityLogin;
}

export const antigravityCommands = [
  z.object({ method: z.literal("antigravity.status") }),
  z.object({ method: z.literal("antigravity.install") }),
  z.object({ method: z.literal("antigravity.login") }),
  z.object({
    method: z.literal("antigravity.loginStatus"),
    id: z.string().uuid(),
  }),
  z.object({
    method: z.literal("antigravity.completeLogin"),
    id: z.string().uuid(),
    code: z.string().trim().min(1).max(4096),
  }),
  z.object({
    method: z.literal("antigravity.cancelLogin"),
    id: z.string().uuid(),
  }),
] as const;

/**
 * Only the native Google OAuth page may leave the shell, with either a loopback
 * callback (`agy acp` 1.5.25) or Google's official Antigravity OAuth callback
 * (`agy acp --login` 1.5.32, which shows an authorization code to paste back).
 */
export function antigravityLoginUrl(value: unknown): string {
  if (typeof value !== "string" || value.length > 16_384 || /\s/.test(value))
    throw new Error("Invalid Antigravity sign-in URL");
  const url = new URL(value);
  if (
    url.origin !== "https://accounts.google.com" ||
    !["/o/oauth2/auth", "/o/oauth2/v2/auth"].includes(url.pathname) ||
    url.username ||
    url.password ||
    url.hash ||
    url.searchParams.getAll("state").length !== 1 ||
    !url.searchParams.get("state") ||
    url.searchParams.getAll("redirect_uri").length !== 1 ||
    url.searchParams.getAll("response_type").length !== 1 ||
    url.searchParams.get("response_type") !== "code"
  )
    throw new Error("Invalid Antigravity sign-in URL");
  const callback = new URL(url.searchParams.get("redirect_uri")!);
  const isOfficialCodeCallback =
    callback.origin === "https://antigravity.google" &&
    callback.pathname === "/oauth-callback" &&
    !callback.username &&
    !callback.password &&
    !callback.port &&
    !callback.search &&
    !callback.hash;
  const isLoopbackCallback =
    callback.protocol === "http:" &&
    ["127.0.0.1", "[::1]", "localhost"].includes(callback.hostname) &&
    !callback.username &&
    !callback.password &&
    !callback.search &&
    !callback.hash &&
    Boolean(callback.port) &&
    Number(callback.port) >= 1024;
  if (!isOfficialCodeCallback && !isLoopbackCallback)
    throw new Error("Invalid Antigravity sign-in callback");
  return url.href;
}

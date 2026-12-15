import { personEnvironment } from "../../shared/src/person-environment";
import { homedir } from "node:os";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { claudeSdk } from "./claude-sdk";
import type { UsageLimits } from "@cadrega/contracts";
import { claudeLimits, type ClaudeUsageRead } from "./usage";

/**
 * Claude's subscription windows, read through the SDK the turns already use:
 * a query whose prompt never yields, so nothing reaches the model, answers the
 * `get_usage` control request (the data behind /usage) and is closed. No
 * settings are loaded (no hooks, no MCP servers); the CLI's own sign-in is used,
 * Cadrega reads no token. The SDK marks the method experimental: a missing or
 * failing method is reported as a failed read, never as zero usage.
 */
export async function readClaudeUsage(
  env: NodeJS.ProcessEnv = personEnvironment(),
  timeoutMs = 20_000,
): Promise<UsageLimits & { email?: string }> {
  // First: without the SDK nothing below starts (no timer left behind).
  const { query } = await claudeSdk();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const prompt = (async function* (): AsyncGenerator<SDKUserMessage> {
    await new Promise<void>((resolve) =>
      controller.signal.addEventListener("abort", () => resolve(), { once: true }),
    );
  })();
  const q = query({
    prompt,
    options: {
      cwd: homedir(),
      env: env as Record<string, string>,
      abortController: controller,
      settingSources: [],
      persistSession: false,
    },
  });
  try {
    await q.initializationResult();
    const usage = (q as unknown as {
      usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?: (o?: { skipBehaviors?: boolean }) => Promise<ClaudeUsageRead>;
    }).usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
    if (typeof usage !== "function") throw new Error("This Claude SDK does not report usage.");
    const [read, account] = await Promise.all([
      usage.call(q, { skipBehaviors: true }),
      q.accountInfo().catch(() => undefined),
    ]);
    const limits = claudeLimits(read);
    // The sign-in names the plan ("Claude Ultra"); get_usage only its type ("max").
    if (account?.subscriptionType) limits.plan = account.subscriptionType;
    return account?.email ? { ...limits, email: account.email } : limits;
  } finally {
    clearTimeout(timer);
    if (!controller.signal.aborted) controller.abort();
    await q.return?.(undefined).catch(() => {});
  }
}

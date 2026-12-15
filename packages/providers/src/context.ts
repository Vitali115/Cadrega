import type { ContextCategory, ContextObservation } from "@cadrega/contracts";

const count = (n: unknown): number | null =>
  typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1e12 ? n : null;
const positive = (n: unknown) => {
  const v = count(n);
  return v && v > 0 ? v : null;
};
type Measurement = Pick<
  ContextObservation,
  | "used"
  | "capacity"
  | "effectiveLimit"
  | "autoCompactThreshold"
  | "autoCompactEnabled"
  | "categories"
  | "method"
> & { model?: string };

/** `total` is lifetime processing. Cached input and reasoning are subsets. */
export function codexContext(usage: any): Measurement | null {
  const used = count(usage?.last?.totalTokens);
  if (used === null) return null;
  return {
    used,
    capacity: positive(usage.modelContextWindow),
    effectiveLimit: null,
    autoCompactThreshold: null,
    autoCompactEnabled: null,
    categories: {},
    method: "codex-last-request",
  };
}

const names: Record<string, ContextCategory> = {
  "system prompt": "systemPrompt",
  "system tools": "toolDefinitions",
  "memory files": "rules",
  skills: "skills",
  "mcp tools": "mcp",
  "custom agents": "subagents",
  messages: "conversation",
};
/** Categories are top-level only. Nested tools, skills and deferred definitions overlap. */
export function claudeContext(raw: any): Measurement | null {
  const used = count(raw?.totalTokens);
  if (used === null) return null;
  const categories: Partial<Record<ContextCategory, number>> = {};
  for (const category of Array.isArray(raw.categories)
    ? raw.categories.slice(0, 64)
    : []) {
    if (!category || typeof category !== "object") continue;
    const key = names[String(category.name).toLowerCase()],
      value = count(category.tokens);
    if (key && value !== null && !category.isDeferred)
      categories[key] = (categories[key] ?? 0) + value;
  }
  // Provider category estimates may exceed its API-derived total. Retain them
  // as reported; the UI uses an unsegmented total in that case, never rescales.
  return {
    used,
    capacity: positive(raw.rawMaxTokens),
    effectiveLimit: positive(raw.maxTokens),
    autoCompactThreshold: positive(raw.autoCompactThreshold),
    autoCompactEnabled:
      typeof raw.isAutoCompactEnabled === "boolean"
        ? raw.isAutoCompactEnabled
        : null,
    categories,
    method: "claude-context-usage",
    ...(typeof raw.model === "string" && raw.model
      ? { model: raw.model.slice(0, 160) }
      : {}),
  };
}

/** Single flight; a timed-out control request stays occupied until actually settled. */
export class ContextSampler {
  private pending?: Promise<void>;
  private stopped = false;
  private last = 0;
  constructor(
    private read: () => Promise<unknown>,
    private epoch: () => number,
    private accept: (raw: unknown) => void,
    private timeoutMs = 1500,
  ) {}
  async sample(force = false): Promise<void> {
    if (this.stopped) return;
    if (force && this.pending) {
      await this.wait();
      if ((this.pending as Promise<void> | undefined) || this.stopped) return;
    }
    if (!this.pending && (force || Date.now() - this.last >= 5000)) {
      this.last = Date.now();
      const epoch = this.epoch();
      this.pending = Promise.resolve()
        .then(this.read)
        .then((raw) => {
          if (!this.stopped && epoch === this.epoch()) this.accept(raw);
        })
        .catch(() => {})
        .finally(() => {
          this.pending = undefined;
        });
    }
    await this.wait();
  }
  private async wait() {
    if (!this.pending) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.pending,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, this.timeoutMs);
      }),
    ]);
    clearTimeout(timer);
  }
  stop() {
    this.stopped = true;
  }
}

/** Native context size, not the cumulative billing usage on turn_completed. */
export function grokContext(raw: any): Measurement | null {
  const info = raw?.result ?? raw;
  const c = info?.context;
  const used = count(c?.used);
  if (used === null) return null;
  const capacity = positive(c.total);
  const percent = positive(c.autoCompactThresholdPercent);
  return { used, capacity, effectiveLimit: null,
    autoCompactThreshold: capacity && percent && percent <= 100 ? Math.floor(capacity * percent / 100) : null,
    autoCompactEnabled: typeof c.autoCompactEnabled === "boolean" ? c.autoCompactEnabled : null,
    categories: {}, method: "grok-context-usage",
    ...(typeof info.model === "string" ? { model: info.model } : {}) };
}

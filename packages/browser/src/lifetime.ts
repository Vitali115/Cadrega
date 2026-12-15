import { BrowserError } from "./errors";
/** A run may retain pages, but can never retain its authority or pending actions. */
export class BrowserLease {
  readonly controller = new AbortController();
  private pending = new Set<Promise<unknown>>();
  private tails = new Map<string, Promise<unknown>>();
  private closing?: Promise<void>;
  get signal() {
    return this.controller.signal;
  }
  assert() {
    this.signal.throwIfAborted();
  }
  execute<T>(
    key: string,
    operation: (signal: AbortSignal) => Promise<T>,
    timeoutMs = 30000,
  ): Promise<T> {
    this.assert();
    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([this.signal, deadline]);
    const preceding = this.tails.get(key) ?? Promise.resolve();
    const next = preceding
      .catch(() => {})
      .then(async () => {
        signal.throwIfAborted();
        return operation(signal);
      });
    this.tails.set(key, next);
    this.pending.add(next);
    void next
      .finally(() => {
        this.pending.delete(next);
        if (this.tails.get(key) === next) this.tails.delete(key);
      })
      .catch(() => {});
    return next;
  }
  close(): Promise<void> {
    this.controller.abort(
      new Error("Browser control ended. No further actions are authorized."),
    );
    return (this.closing ??= Promise.allSettled([...this.pending]).then(
      () => {},
    ));
  }
  get diagnostics() {
    return {
      pending: this.pending.size,
      queues: this.tails.size,
      revoked: this.signal.aborted,
    };
  }
}

/** Observe cancellation without leaving an unhandled late result or an abort listener. */
export function abortable<T>(
  operation: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) {
    void operation.catch(() => {});
    return Promise.reject(signal.reason);
  }
  return new Promise((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    operation
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort))
      .catch(() => {});
  });
}

export function browserUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BrowserError(
      "InvalidArguments",
      `"${raw.slice(0, 200)}" is not a URL. Use a full http:// or https:// address.`,
      { phase: "arguments" },
    );
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new BrowserError(
      "InvalidArguments",
      "Use an HTTP or HTTPS URL without embedded credentials.",
      { phase: "arguments" },
    );
  return url.href;
}

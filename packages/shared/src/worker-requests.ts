type Request = {
  write: boolean;
  message?: Record<string, unknown>;
  resolve(value: unknown): void;
  reject(error: Error): void;
  timeoutMs: number;
  timer?: ReturnType<typeof setTimeout>;
};

/** Entries stay in submission order until answered. A worker that processes
 * messages serially can wait at capacity and time just its oldest posted call. */
export class WorkerRequests {
  private next = 0;
  private nextToPost = 1;
  private posted = 0;
  private requests = new Map<number, Request>();
  private failure?: Error;
  private writesAtFailure?: { posted: number; waiting: number };
  private failureListener?: (error: Error) => void;
  private draining?: Promise<void>;
  private finishDrain?: () => void;

  constructor(private options: {
    name: string;
    limit: number;
    atCapacity: "wait" | "refuse" | ((message: Record<string, unknown>) => "wait" | "refuse");
    timeoutMs: number;
    timeoutMessage?: string;
    isWrite?(message: Record<string, unknown>): boolean;
    send(message: Record<string, unknown>): void;
    timedOut(error: Error): void;
  }) {}

  get size() { return this.posted; }

  get outstandingWrites() {
    if (this.writesAtFailure) return this.writesAtFailure;
    let posted = 0, waiting = 0;
    for (const entry of this.requests.values()) {
      if (!entry.write) continue;
      if (entry.message) waiting++;
      else posted++;
    }
    return { posted, waiting };
  }

  onFailure(listener: (error: Error) => void) {
    this.failureListener = listener;
    if (this.failure) listener(this.failure);
  }

  private arm(request: Request) {
    request.timer = setTimeout(() => {
      const error = new Error(this.options.timeoutMessage ??
        `${this.options.name} request timed out; its outcome may be unknown`);
      try { this.fail(error); }
      finally { this.options.timedOut(error); }
    }, request.timeoutMs);
    request.timer.unref();
  }

  settle(id: number, value: unknown, error?: Error) {
    const request = this.requests.get(id);
    if (!request || request.message) return; // Unknown, late, or never posted.
    this.requests.delete(id);
    this.posted--;
    clearTimeout(request.timer);
    if (error) request.reject(error);
    else request.resolve(value);
    this.pump();
  }

  private pump() {
    while (this.posted < this.options.limit && this.nextToPost <= this.next) {
      const id = this.nextToPost++;
      const request = this.requests.get(id)!;
      const message = request.message!;
      delete request.message; // Only the reply handlers need to survive postMessage.
      this.posted++;
      // Only a serial worker times its head. Concurrent workspace calls
      // keep their own service deadlines, including calls that waited to post.
      if (this.options.atCapacity !== "wait") this.arm(request);
      try {
        this.options.send({ ...message, id });
      } catch (error) {
        this.requests.delete(id);
        this.posted--;
        clearTimeout(request.timer);
        request.reject(error instanceof Error ? error : new Error(String(error)));
      }
    }
    const head = this.requests.values().next().value;
    if (!head) this.finishDrain?.();
    else if (!head.timer) this.arm(head);
  }

  fail(error: Error) {
    if (this.failure) return;
    this.writesAtFailure = this.outstandingWrites;
    this.failure = error;
    for (const request of this.requests.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    this.requests.clear();
    this.posted = 0;
    this.finishDrain?.();
    this.failureListener?.(error);
  }

  /** Seal admission, then wait for every call already accepted to settle. */
  drain() {
    if (this.failure) return Promise.reject(this.failure);
    return this.draining ??= new Promise<void>((resolve, reject) => {
      this.finishDrain = () => this.failure ? reject(this.failure) : resolve();
      if (!this.requests.size) resolve();
    });
  }

  call<T>(message: Record<string, unknown>, timeoutMs = this.options.timeoutMs): Promise<T> {
    if (this.failure) return Promise.reject(this.failure);
    if (this.draining) return Promise.reject(new Error(`${this.options.name} worker is closing`));
    const policy = this.options.atCapacity;
    if (this.posted >= this.options.limit && (typeof policy === "function" ? policy(message) : policy) === "refuse")
      return Promise.reject(new Error(`${this.options.name} queue is full`));
    return new Promise<T>((resolve, reject) => {
      // postMessage snapshots its arguments. A caller may reuse its object as
      // soon as call returns, including when this message has to wait.
      const snapshot = this.posted >= this.options.limit ? structuredClone(message) : message;
      this.requests.set(++this.next, {
        message: snapshot, write: this.options.isWrite?.(message) ?? false, timeoutMs, resolve: value => resolve(value as T), reject,
      });
      this.pump();
    });
  }
}

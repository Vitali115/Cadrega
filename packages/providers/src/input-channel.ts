import { SteerUnavailable } from "./types";
/** Acknowledges consumption by the SDK input reader, never model attention. */
export class InputChannel<T> implements AsyncIterableIterator<T> {
  private queued: { value: T; resolve(): void; reject(error: Error): void }[] =
    [];
  private reader?: (result: IteratorResult<T>) => void;
  private closed = false;
  private accepting = true;
  send(value: T): Promise<void> {
    if (!this.accepting)
      return Promise.reject(
        new SteerUnavailable("The live input channel is closed"),
      );
    return new Promise((resolve, reject) => {
      if (this.reader) {
        const reader = this.reader;
        this.reader = undefined;
        reader({ value, done: false });
        resolve();
      } else this.queued.push({ value, resolve, reject });
    });
  }
  next(): Promise<IteratorResult<T>> {
    const next = this.queued.shift();
    if (next) {
      next.resolve();
      return Promise.resolve({ value: next.value, done: false });
    }
    if (this.closed) return Promise.resolve({ value: undefined, done: true });
    return new Promise((resolve) => {
      this.reader = resolve;
    });
  }
  stopAccepting() {
    this.accepting = false;
    for (const pending of this.queued.splice(0))
      pending.reject(
        new SteerUnavailable(
          "The turn ended before the SDK consumed this input",
        ),
      );
  }
  close() {
    this.stopAccepting();
    this.closed = true;
    this.reader?.({ value: undefined, done: true });
    this.reader = undefined;
  }
  [Symbol.asyncIterator]() {
    return this;
  }
}

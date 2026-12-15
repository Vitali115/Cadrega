import { appendFile, readFile, rename, writeFile } from "node:fs/promises";
import type { HistoryLogEntry, HistoryLogEvent } from "@cadrega/contracts";

/**
 * What agents asked and what the index did, in a file of its own: a line per
 * event, the last few thousand kept. It stays on this computer, and a query is
 * masked before it gets here.
 */
export class HistoryLog {
  private events?: HistoryLogEvent[];
  private loading?: Promise<void>;
  private writing: Promise<unknown> = Promise.resolve();
  private lines = 0;
  constructor(
    private path: string,
    private keep = 5000,
    private now = () => Date.now(),
  ) {}
  private ready() {
    return (this.loading ??= readFile(this.path, "utf8").then(
      (text) => {
        const lines = text.split("\n").filter(Boolean);
        this.lines = lines.length;
        const events: HistoryLogEvent[] = [];
        for (const line of lines.slice(-this.keep)) {
          try {
            events.push(JSON.parse(line));
          } catch {
            /* a line cut by a crash says nothing */
          }
        }
        this.events = events;
      },
      () => {
        this.events = [];
      },
    ));
  }
  add(entry: HistoryLogEntry) {
    const event = { at: this.now(), ...entry } as HistoryLogEvent;
    this.writing = this.writing
      .then(() => this.ready())
      .then(async () => {
        this.events!.push(event);
        if (this.events!.length > this.keep) this.events!.splice(0, this.events!.length - this.keep);
        await appendFile(this.path, `${JSON.stringify(event)}\n`, { mode: 0o600 });
        if (++this.lines <= this.keep * 2) return;
        // Twice what it keeps: written again whole, once in a long while.
        const temporary = `${this.path}.tmp`;
        await writeFile(temporary, this.events!.map((one) => JSON.stringify(one)).join("\n") + "\n", { mode: 0o600 });
        await rename(temporary, this.path);
        this.lines = this.events!.length;
      })
      .catch(() => {});
  }
  /** Newest first. */
  async read(limit: number) {
    await this.writing;
    await this.ready();
    return this.events!.slice(-limit).reverse();
  }
}

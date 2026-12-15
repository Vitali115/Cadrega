// Chi esegue i lavori: un gestore per tipo, un orologio finto per le prove, un diario di
// quello che è successo.
import type { JobQueue } from "./queue.ts";

export type Handler = (payload: unknown) => void | Promise<void>;

export class FakeClock {
  now: number;
  constructor(start = 0) {
    this.now = start;
  }
  advance(ms: number): number {
    this.now += ms;
    return this.now;
  }
}

export class Worker {
  queue: JobQueue;
  handlers: Record<string, Handler>;
  clock: FakeClock;
  journal: string[] = [];

  constructor(queue: JobQueue, handlers: Record<string, Handler>, clock: FakeClock) {
    this.queue = queue;
    this.handlers = handlers;
    this.clock = clock;
  }

  /** Esegue un lavoro pronto, se c'è; dice se ne ha eseguito uno. */
  async tick(): Promise<boolean> {
    const job = this.queue.next(this.clock.now);
    if (!job) return false;
    const handler = this.handlers[job.kind];
    try {
      if (!handler) throw new Error(`nessun gestore per ${job.kind}`);
      await handler(job.payload);
      this.queue.complete(job.id);
      this.journal.push(`${this.clock.now} ${job.id} fatto al tentativo ${job.attempts}`);
    } catch (error) {
      const state = this.queue.fail(job.id, error instanceof Error ? error.message : String(error), this.clock.now);
      this.journal.push(`${this.clock.now} ${job.id} fallito (${job.lastError}) → ${state}`);
    }
    return true;
  }

  /** Va avanti a passi di `stepMs` finché la coda non è vuota o finisce il tempo. */
  async drain(stepMs = 250, limitMs = 60_000): Promise<void> {
    const end = this.clock.now + limitMs;
    while (this.clock.now <= end && (this.queue.waiting.length || this.queue.running.size)) {
      if (!(await this.tick())) this.clock.advance(stepMs);
    }
  }
}

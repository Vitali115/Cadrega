// Una coda di lavori con priorità e nuovi tentativi: i più urgenti prima, a parità il più
// vecchio; un lavoro fallito torna in coda dopo un'attesa che raddoppia, fino al massimo
// dei tentativi, poi finisce tra i morti.
export type Job = {
  id: string;
  kind: string;
  payload: unknown;
  priority: number;
  attempts: number;
  maxAttempts: number;
  notBefore: number;
  enqueuedAt: number;
  lastError?: string;
};

export type JobState = "waiting" | "running" | "done" | "dead";

export class JobQueue {
  waiting: Job[] = [];
  running = new Map<string, Job>();
  done: Job[] = [];
  dead: Job[] = [];
  baseDelayMs: number;
  private seq = 0;

  constructor(baseDelayMs = 1000) {
    this.baseDelayMs = baseDelayMs;
  }

  enqueue(kind: string, payload: unknown, now: number, options: { priority?: number; maxAttempts?: number } = {}): Job {
    const job: Job = { id: `${kind}-${++this.seq}`, kind, payload, priority: options.priority ?? 0, attempts: 0, maxAttempts: options.maxAttempts ?? 3, notBefore: now, enqueuedAt: now };
    this.waiting.push(job);
    return job;
  }

  /** Il prossimo lavoro pronto, o niente se tutti aspettano il loro momento. */
  next(now: number): Job | undefined {
    const ready = this.waiting.filter((j) => j.notBefore <= now).sort((a, b) => b.priority - a.priority || a.enqueuedAt - b.enqueuedAt);
    const job = ready[0];
    if (!job) return undefined;
    this.waiting.splice(this.waiting.indexOf(job), 1);
    job.attempts++;
    this.running.set(job.id, job);
    return job;
  }

  complete(id: string): Job {
    const job = this.take(id);
    this.done.push(job);
    return job;
  }

  fail(id: string, error: string, now: number): JobState {
    const job = this.take(id);
    job.lastError = error;
    if (job.attempts > job.maxAttempts) {
      this.dead.push(job);
      return "dead";
    }
    job.notBefore = now + this.baseDelayMs * 2 ** (job.attempts - 1);
    this.waiting.push(job);
    return "waiting";
  }

  stats() {
    return { waiting: this.waiting.length, running: this.running.size, done: this.done.length, dead: this.dead.length };
  }

  private take(id: string): Job {
    const job = this.running.get(id);
    if (!job) throw new Error(`Lavoro ${id} non in esecuzione`);
    this.running.delete(id);
    return job;
  }
}

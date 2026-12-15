// node src/demo.ts: una giornata simulata di lavori, con errori a caso ma ripetibili.
import { JobQueue } from "./queue.ts";
import { FakeClock, Worker } from "./worker.ts";

let seed = 42;
const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed / 2147483648);

const clock = new FakeClock();
const queue = new JobQueue(500);
const worker = new Worker(
  queue,
  {
    email: () => {
      if (random() < 0.3) throw new Error("server SMTP occupato");
    },
    fattura: () => {
      if (random() < 0.5) throw new Error("PDF non generato");
    },
    backup: () => {},
  },
  clock,
);
for (let i = 0; i < 12; i++) queue.enqueue(["email", "fattura", "backup"][i % 3]!, { n: i }, clock.now, { priority: i % 3 === 1 ? 5 : 0 });
await worker.drain();
console.log(worker.journal.join("\n"));
console.log(queue.stats());
for (const job of queue.dead) console.log(`morto: ${job.id} dopo ${job.attempts} tentativi (${job.lastError})`);

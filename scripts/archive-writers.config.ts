// pnpm exec vitest run --config scripts/archive-writers.config.ts
import { defineConfig } from "vitest/config";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writerCoverage } from "./archive-writer-inventory";
import base from "../vitest.config";

const records = mkdtempSync(join(tmpdir(), "archive-writer-kinds-"));
process.env.CADREGA_TEST_WRITER_KINDS = records;
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: [
      "packages/core/src/{orchestra,orchestra-ripresa,orchestra-fork,orchestra-spesa,orchestra-finiti,orchestra-avvio,engine,bots,bot-messages,outbox,forks}.test.ts",
      "packages/persistence/src/{database,fork}.test.ts",
    ],
    setupFiles: ["./scripts/archive-writer-observer.ts"],
    reporters: [
      "dot",
      {
        onTestRunEnd() {
          const labels = readdirSync(records);
          rmSync(records, { recursive: true });
          const { product, seeded } = writerCoverage(labels);
          console.log(
            "Product-written shapes:",
            product.size,
            [...product].sort().join(", "),
          );
          console.log(
            "Seeded fixture shapes:",
            seeded.size,
            [...seeded].sort().join(", "),
          );
        },
      },
    ],
  },
});

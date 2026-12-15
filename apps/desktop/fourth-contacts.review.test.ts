/**
 * GPT-6.2 Astra's fourth reading of 446c0915 (review-tests/fourth-app.review.test.ts): her F2 case
 * alone, as she wrote it (rule 5: a contact is a file of its own under its Computer's lock,
 * packages/connect/src/contacts.ts). Her F1, F1b, F1c and F3 belong to another builder. Taken with
 * F2 only what it needs: her imports of what it uses, her mock of `node:fs/promises` (the gate on
 * the two reads of `contacts.json`) and her `scratch`; left out, as F2 uses none of them, the
 * Electron and pairing mocks, `connectHost`, `computers`, `HALF_WINDOW` and `hooks.accept` (and so
 * its reset in `scratch`). Import paths from apps/desktop. Her gate is kept: contacts no longer read
 * `contacts.json`, so it opens on its own after her 200 ms, and both checks write their own files.
 */
import { describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  computersDir,
  contacts,
  pairingSeen,
  recordIfStillPaired,
} from "../../packages/connect/src/app-files";
import { saveComputer } from "../../packages/connect/src/computer-file";

const hooks = vi.hoisted(() => ({
  bothRead: undefined as undefined | ((path: unknown) => Promise<void>),
}));
vi.mock("node:fs/promises", async (load) => {
  const fs = await load<typeof import("node:fs/promises")>();
  return {
    ...fs,
    async readFile(...args: Parameters<typeof fs.readFile>) {
      const value = await fs.readFile(...args);
      await hooks.bothRead?.(args[0]);
      return value;
    },
  };
});
async function scratch(work: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "fourth-app-"));
  try {
    await work(root);
  } finally {
    hooks.bothRead = undefined;
    await rm(root, { recursive: true, force: true });
  }
}

describe("Connect fourth reading", () => {
  it("F2 two successful checks of different paired computers retain both contacts", () =>
    scratch(async (data) => {
      const pins = [1, 2].map((i) => Buffer.alloc(32, i).toString("base64url"));
      for (const pin of pins)
        await saveComputer(
          computersDir(data),
          {
            pin,
            name: "Studio",
            identity: data,
            remote: { host: "127.0.0.1", port: 1 },
          },
          { data },
        );
      const file = join(data, "connect", "contacts.json");
      await writeFile(file, "{}");
      const seen = await Promise.all(pins.map((pin) => pairingSeen(data, pin)));
      // Delay only the completion of reads that already obtained their bytes, so both
      // checks see the same starting document. All locks, writes and renames are real.
      let arrivals = 0,
        release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const timeout = setTimeout(release, 200);
      hooks.bothRead = async (path) => {
        if (path === file) {
          if (++arrivals === 2) release();
          await gate;
        }
      };
      try {
        const result = await Promise.all(
          pins.map((pin, i) =>
            recordIfStillPaired(data, pin, seen[i]!, {
              at: i + 1,
              road: "direct",
            }),
          ),
        );
        expect(result).toEqual([true, true]);
      } finally {
        clearTimeout(timeout);
        release();
        hooks.bothRead = undefined;
      }
      expect(Object.keys(await contacts(data).read()).sort()).toEqual(
        [...pins].sort(),
      );
    }));
});

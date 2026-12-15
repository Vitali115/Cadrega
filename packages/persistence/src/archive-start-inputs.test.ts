import { build } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

/*
 * The archive check bundles the core's start (scripts/archive-check.mjs: esbuild, the entry
 * scripts/archive-start-child.ts) and runs it in a child under Node's `--permission`, inside its
 * clone. On 1 December 2026 the engine's import of the title code pulled the dictation's cleaners
 * and the whole Agent SDK into it (476 inputs, 4.34 MB against 447 and 3.04 MB), and the child no
 * longer completed: thirteen archive files went red. What reaches a generator, a provider's launch
 * or the SDK stays out of the start program; the engine's title code is titles.ts alone.
 */
const root = fileURLToPath(new URL("../../..", import.meta.url));

it("the core's start program carries no generator, no provider launch but Codex's, no Agent SDK", async () => {
  const out = mkdtempSync(join(tmpdir(), "archive-start-inputs-"));
  try {
    // As archive-check.mjs builds it; nothing is written (the folder only names where it would go).
    const result = await build({
      entryPoints: { start: join(root, "scripts/archive-start-child.ts") },
      outdir: out,
      outExtension: { ".js": ".cjs" },
      bundle: true,
      platform: "node",
      format: "cjs",
      logLevel: "silent",
      metafile: true,
      write: false,
    });
    const inputs = Object.keys(result.metafile.inputs);
    const refused = inputs.filter(
      (input) =>
        /@anthropic-ai\/claude-agent-sdk\//.test(input) ||
        /packages\/core\/src\/dictation\//.test(input) ||
        (/packages\/providers\/src\/[^/]+-instance\.ts$/.test(input) && !/codex-instance\.ts$/.test(input)) ||
        /packages\/core\/src\/title-writers\.ts$/.test(input),
    );
    expect(refused).toEqual([]);
    // The engine's title code is there, and it is the small part.
    expect(inputs.some((input) => /packages\/core\/src\/titles\.ts$/.test(input))).toBe(true);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}, 120_000);

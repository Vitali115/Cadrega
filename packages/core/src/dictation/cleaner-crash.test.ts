import { expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import {rmSync} from 'node:fs';
it('L5: a refused Codex turn must not crash the core on the next cleanup deadline', () => {
  // The suite already runs without the live app's variables: node itself runs the probe.
  const result=spawnSync(process.execPath,['packages/core/src/dictation/fixtures/codex-unhandled-probe.mjs'],{cwd:process.cwd(),env:process.env,encoding:'utf8',timeout:5000});
  rmSync('packages/core/src/dictation/fixtures/.codex-probe.generated.mjs',{force:true});
  // Adapted for decision 1 (15 November 2026): the provider's words («quota denied»)
  // never reach the page any more; the refusal reads as our own sentence.
  expect(result.stdout).toContain('"kept":"failed"');
  expect(result.stdout).toContain('Pulizia non riuscita: testo come detto.');
  expect(result.stdout).not.toContain('quota denied');
  expect(result.status, result.stderr.slice(-1500)).toBe(0);
});

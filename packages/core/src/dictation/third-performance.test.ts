import { expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
it('T3: the subsequence guard must not freeze the core beyond the eight-second deadline',()=>{
 // The suite already runs without the live app's variables: node itself runs the probe.
 const child=spawnSync(process.execPath,['packages/core/src/dictation/fixtures/third-performance-probe.mjs','3000'],{cwd:process.cwd(),env:process.env,encoding:'utf8',timeout:10000});
 rmSync('packages/core/src/dictation/fixtures/.third-performance.generated.mjs',{force:true});
 expect(child.stdout).toContain('"phase":"enter-cleanDictation"');
 expect((child.error as NodeJS.ErrnoException|undefined)?.code,child.stdout+child.stderr).not.toBe('ETIMEDOUT');
 expect(child.status,child.stderr).toBe(0);
 const result=JSON.parse(child.stdout.trim().split('\n').at(-1)!);
 expect(result.elapsed).toBeLessThan(8500);
},15000);

import { build } from 'esbuild';
import { writeFile, rm } from 'node:fs/promises';
const built=await build({stdin:{contents:`
 import {cleanDictation} from './packages/core/src/dictation/cleanup';
 const n=Number(process.argv[2]||3000);
 const raw=('ehm '.repeat(n)+'apri il file.').trim();
 const output=('ehm '.repeat(n/2)+'apri il file.').trim();
 const began=performance.now();
 console.log(JSON.stringify({phase:'enter-cleanDictation',chars:raw.length,words:n+3}));
 const result=await cleanDictation(raw,{enabled:true,level:'strong'},[{provider:'fake',status:async()=>({engine:'fake',available:true}),clean:async()=>({output,model:'fake'})}]);
 console.log(JSON.stringify({elapsed:performance.now()-began,chars:raw.length,kept:result.kept,cleaned:result.cleaned}));
 `,resolveDir:process.cwd(),loader:'ts'},bundle:true,platform:'node',format:'esm',write:false,packages:'external'});
const target=new URL('./.third-performance.generated.mjs',import.meta.url);
await writeFile(target,built.outputFiles[0].text);
try{await import(target.href);}finally{await rm(target,{force:true});}

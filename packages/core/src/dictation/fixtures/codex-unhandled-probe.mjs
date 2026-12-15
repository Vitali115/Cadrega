import { build } from 'esbuild';
import {writeFile} from 'node:fs/promises';
const result = await build({
  stdin:{contents:`import {codexCleaner} from './packages/core/src/dictation/cleaners';
    import {cleanDictation} from './packages/core/src/dictation/cleanup';
    const cleaner=codexCleaner({env:{},root:'/fake',catalog:async()=>({models:[{provider:'codex',model:'gpt-6-luna',label:'Luna'}],errors:{}}),codexLaunch:id=>({instanceId:id,key:id})});
    const result=await cleanDictation('Apri il file.',{enabled:true,level:'medium',provider:'codex'},[cleaner],undefined,undefined,30);
    console.log(JSON.stringify(result));
    await new Promise(r=>setTimeout(r,100)); cleaner.close();`,resolveDir:process.cwd(),loader:'ts'},
  bundle:true,platform:'node',format:'esm',write:false,packages:'external',
  plugins:[{name:'fake-rpc',setup(b){b.onResolve({filter:/providers\/src\/json-rpc$/},()=>({path:'rpc',namespace:'fake'}));b.onLoad({filter:/.*/,namespace:'fake'},()=>({contents:`export class JsonRpcProcess { send() {} async dispose() {} async request(method) {if(method==='thread/start')return {thread:{id:'thread-1'}};if(method==='turn/start')throw new Error('quota denied');return {};} }`,loader:'js'}));}}]
});
const target=new URL('./.codex-probe.generated.mjs',import.meta.url);
await writeFile(target,result.outputFiles[0].text);
await import(target.href);

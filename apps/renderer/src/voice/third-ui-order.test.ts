import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {expect,it} from 'vitest';
import {appendTranscript} from '@cadrega/client';
import {DictationTake} from './dictation';
function find(file:string,predicate:(n:ts.Node,s:ts.SourceFile)=>boolean){
 const s=ts.createSourceFile(file,readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let found:ts.Node|undefined;
 const walk=(n:ts.Node)=>{if(!found&&predicate(n,s))found=n;else if(!found)ts.forEachChild(n,walk);};walk(s);
 if(!found)throw new Error('production code not found');return {s,node:found};
}
function evaluate(code:string,vars:Record<string,unknown>){const js=ts.transpileModule(`return (${code});`,{compilerOptions:{target:ts.ScriptTarget.ES2023,module:ts.ModuleKind.ESNext}}).outputText;return new Function(...Object.keys(vars),js)(...Object.values(vars));}
it('T5: flushSync must not dismiss Originale before the composer returns its range',()=>{
 const callback=find('apps/renderer/src/Composer.tsx',n=>ts.isMethodDeclaration(n)&&n.name.getText()==='onText');
 const effect=find('apps/renderer/src/voiceRecorder.ts',(n,s)=>ts.isCallExpression(n)&&n.expression.getText(s)==='useEffect'&&n.arguments[0]!.getText(s).includes('review.at === undefined'));
 const take=new DictationTake(),latest={current:{text:''}};
 const onText=evaluate(`(text,intent)=>${(callback.node as ts.MethodDeclaration).body!.getText(callback.s)}`,{
  latest,appendTranscript,input:{current:null},sendNow:{current:()=>{}},update:(v:{text:string})=>{latest.current=v;},
  // React flushSync can flush passive effects before returning. Confirmed with
  // real React 19 / react-dom in third-ui.html (see third-ui-result.json).
  flushSync:(update:()=>void)=>{
   update();
   evaluate((effect.node as ts.CallExpression).arguments[0]!.getText(effect.s),{review:take.state.get().review,props:{text:latest.current.text},take})();
  },
 });
 take.attach(onText);
 (take as any).deliver('Apri il file.','insert',{raw:'Ehm, apri il file.',text:'Apri il file.',cleaned:true});
 expect(latest.current.text).toBe('Apri il file.');
 expect(take.state.get().review).toMatchObject({at:0,raw:'Ehm, apri il file.'});
});

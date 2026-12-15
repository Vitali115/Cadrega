import ts from 'typescript';import {readFileSync} from 'node:fs';
export function named(path:string,name:string,bindings:Record<string,unknown>){
 const file=ts.createSourceFile(path,readFileSync(path,'utf8'),ts.ScriptTarget.Latest,true,path.endsWith('tsx')?ts.ScriptKind.TSX:ts.ScriptKind.TS);let found:ts.Node|undefined;
 function visit(n:ts.Node){if(found)return;if((ts.isVariableDeclaration(n)||ts.isFunctionDeclaration(n)||ts.isMethodDeclaration(n))&&n.name?.getText(file)===name)found=ts.isVariableDeclaration(n)?n.initializer:n;else n.forEachChild(visit);}visit(file);if(!found)throw Error(name);
 let s=found.getText(file).replace(/^export /,'');if(ts.isMethodDeclaration(found))s='function '+s;
 const out=ts.transpileModule('const value=('+s+');',{compilerOptions:{jsx:ts.JsxEmit.React,target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
 return new Function(...Object.keys(bindings),out+';return value;')(...Object.values(bindings));
}

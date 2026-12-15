import fs from 'node:fs';
import ts from 'typescript';
import {build} from 'esbuild';
import os from 'node:os';
import path from 'node:path';
const here=path.dirname(new URL(import.meta.url).pathname);
const cases=process.argv[2]??'browser.tsx';
const outfile=path.join(os.tmpdir(),'pill-consent-browser.js');
function get(path,pred){const src=ts.createSourceFile(path,fs.readFileSync(path,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let found;function walk(n){if(found)return;if(pred(n,src))found=n;else n.forEachChild(walk)}walk(src);if(!found)throw Error('missing '+path);return found.getText(src).replace(/^export\s+/,'')}
const ask=get('apps/renderer/src/pill/PillWork.tsx',n=>ts.isFunctionDeclaration(n)&&n.name?.text==='PillAsk');
const request=get('apps/renderer/src/pill/pillModel.ts',n=>ts.isFunctionDeclaration(n)&&n.name?.text==='fullRequest');
const consent=['CONSENT_ARM_MS','consentDrawn'].map(name=>get('apps/renderer/src/pill/pillModel.ts',n=>ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>d.name.getText()===name))).concat(['consentShown','consentShownNow'].map(name=>get('apps/renderer/src/pill/pillModel.ts',n=>ts.isFunctionDeclaration(n)&&n.name?.text===name))).concat([get('apps/renderer/src/pill/ConsentButton.tsx',n=>ts.isFunctionDeclaration(n)&&n.name?.text==='ConsentButton')]).join('\n');
const root=get('apps/renderer/src/pill/PillApp.tsx',(n,s)=>ts.isJsxElement(n)&&n.openingElement.attributes.properties.some(a=>ts.isJsxAttribute(a)&&a.name.getText(s)==='className'&&a.initializer?.getText(s)==='"pl-req"'));
const css=fs.readFileSync('apps/renderer/src/pill/pill.css','utf8')+'\n'+fs.readFileSync('apps/renderer/src/orchestra-d.css','utf8');
const prelude=`import React from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';const {useRef}=React;const INLINE_REQUEST={chars:240,lines:3};${request};${consent};const forYouId=(item)=>item.ask.chat;const askingChat=()=>({title:'Worker',provider:'claude'});const ChatMark=()=>null;const askWord=(ask)=>ask.question;const OFFERED='offered';const failureWord=()=>'';${ask};const RootPermission=({approval,client,onOpen})=>{const c={id:approval.conversationId||'root'};const bridge=()=>({open:onOpen});return (${root})};const css=${JSON.stringify(css)};`;
await build({stdin:{contents:prelude+fs.readFileSync(path.join(here,cases),'utf8'),resolveDir:process.cwd(),loader:'tsx'},bundle:true,format:'iife',outfile,platform:'browser'});

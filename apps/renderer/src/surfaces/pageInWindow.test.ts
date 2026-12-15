import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import ts from "typescript";
import { viewPullRequest } from "../pullRequests";
import { WidgetSection } from "../widgets/WidgetSection";
import { inOtherWindow, servesOtherComputer } from "../inWindow";
/**
 * Another Computer's composer page inside this Mac's window (P1a, inWindow.ts), from the shell
 * reading of 728b8d0c (review-tests/guscio-p1a-page.test.ts, made a tracked test): «Visualizza PR»
 * by the road of «Apri su GitHub»; no secondary microphone with a draft; no «Fine chiamata» for a
 * call held in that Computer's own window; no «Visualizza tutto» of the Widgets; no promise to
 * attach a chat dropped there; Ctrl-O changes nothing of that Computer's layout. Its own window
 * («Apri») keeps all of them. The composer's own guards are read from its source and evaluated.
 */

vi.mock("../widgets/widgetData", () => ({
  useWidgetPages: () => ({ entries: Array.from({ length: 5 }, (_, i) => ({itemId: String(i), visual:{ title: "fixture", width: 10 }})) }),
  useWidgetFreshness: () => "fixture", useAssetKey: () => "fixture", useStills: () => ({posters: {}}), stillURL: () => null,
}));
afterEach(()=>vi.unstubAllGlobals());
function host(inWindow:boolean) {
  const action=vi.fn().mockResolvedValue(undefined);
  const openGitHub=vi.fn().mockResolvedValue(undefined);
  const open=vi.fn().mockReturnValue(null);
  vi.stubGlobal("window",{cadregaDesktop:{computer:"mini",inWindow,browser:{action},files:{openGitHub}},open});
  return {action,openGitHub,open};
}
const path="apps/renderer/src/Composer.tsx";
const source=ts.createSourceFile(path,readFileSync(path,"utf8"),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function find(node:ts.Node,fn:(x:ts.Node)=>boolean):ts.Node|undefined{
  if(fn(node)) return node;
  return ts.forEachChild(node,child=>find(child,fn));
}
// Evaluate the rendered control's own guards. Never start a recorder or send an RPC.
function mic() {
  const button=find(source,node=>ts.isJsxOpeningElement(node) && node.tagName.getText(source)==="button" && node.attributes.properties.some(a=>a.getText(source)==='className="dictation-button"')) as ts.JsxOpeningElement;
  function value(name:string){
    const a=button.attributes.properties.find(a=>ts.isJsxAttribute(a)&&a.name.getText(source)===name) as ts.JsxAttribute;
    const expression=(a.initializer as ts.JsxExpression).expression!.getText(source);
    const state={hasContent:true,stoppable:false,resumable:false,action:"send",inCall:false,callElsewhere:false,capsule:false,busy:false,dictation:true,inOtherWindow};
    return Function(...Object.keys(state),"return ("+expression+")")(...Object.values(state));
  }
  return {visible:!value("hidden"),enabled:!value("disabled")};
}
const fakeClient={} as never;
const pr="https://github.com/example/fixture/pull/1";
it("la riga PR apre il browser di sistema tramite il bridge anche nella pagina del mini",()=>{
  const h=host(true);
  viewPullRequest(fakeClient,"same",pr);
  expect(h.openGitHub).toHaveBeenCalledWith(pr);
});
it("una bozza del mini con del testo non offre il microfono secondario",()=>{
  host(true);expect(mic()).not.toEqual({visible:true,enabled:true});
});
it("un Widget del mini non offre Visualizza tutto che la replica rifiuta",()=>{
  host(true);const html=renderToStaticMarkup(createElement(WidgetSection,{client:fakeClient,conversationId:"same"}));
  expect(html).not.toContain("Visualizza tutto");
});
it("la finestra propria conserva il pulsante del microfono, la scheda PR e il pannello Widget",()=>{
  const h=host(false);viewPullRequest(fakeClient,"same",pr);
  expect(h.action).toHaveBeenCalledOnce();expect(h.open).not.toHaveBeenCalled();
  expect(mic()).toEqual({visible:true,enabled:true});
  const html=renderToStaticMarkup(createElement(WidgetSection,{client:fakeClient,conversationId:"same"}));
  expect(html).toContain("Visualizza tutto");expect(html).toContain("+2");
});

it("trascinare una chat sulla pagina del mini non promette di allegarla",()=>{
  host(true);
  const declaration=find(source,n=>ts.isVariableDeclaration(n)&&n.name.getText(source)==="droppable") as ts.VariableDeclaration;
  const init=declaration.initializer!.getText(source);
  const js=ts.transpile("const d="+init).replace(/;\s*$/,"");
  // An artifact drag (Artefatti v3) is judged by its own names: not one here.
  const accepts=Function("isChatDrag","isArtifactDrag","imagine","inOtherWindow","servesOtherComputer",js+"; return d({types:[]})");
  expect(accepts(()=>true,()=>false,false,inOtherWindow,servesOtherComputer)).toBe(false);
});
it("una chiamata vocale attiva nell’altra finestra del mini non sostituisce il tasto di invio con Fine chiamata",()=>{
  host(true);
  const decl=find(source,n=>ts.isVariableDeclaration(n)&&n.name.getText(source)==="action") as ts.VariableDeclaration;
  const env={inCall:false,callElsewhere:true,hasContent:true,call:{phase:"idle"},dictating:false,editing:false,stoppable:false,resumable:false,realtime:false,inOtherWindow};
  const action=Function(...Object.keys(env),"return "+decl.initializer!.getText(source))(...Object.values(env));
  expect(action).toBe("send");
});
it("Ctrl-O nella pagina incorporata lascia intatta la preferenza e il workspace rifiuta una modifica",async()=>{
  host(true);
  vi.stubGlobal("matchMedia",()=>({matches:false,addEventListener(){},removeEventListener(){}}));
  const {cycleChatView}=await import("../transcriptView");
  cycleChatView(fakeClient,"same");
  const {WorkspaceStore}=await import("../workspaceState");
  const apply=vi.fn(()=>true);
  expect((WorkspaceStore.prototype as any).dispatch.call({replica:{apply}}, {type:"tool.show"})).toBe(false);
  expect(apply).not.toHaveBeenCalled();
});

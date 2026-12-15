/**
 * GPT-6.2 Astra's fifth reading (review-tests/fifth-cli.test.ts), kept next to the code. As written.
 */
import {it,expect} from "vitest";
import {build} from "esbuild";
import {mkdtemp,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {standIn} from "./loopback-rig";
it("an explicitly empty CLI alias is refused before contacting the relay",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"relay-fifth-cli-")),entry=join(dir,"connect.mjs");
  let contacts=0;
  const relay=await standIn(ws=>{contacts++;ws.close(1000);});
  try{
    await build({banner:{js:'import {createRequire} from "node:module";const require=createRequire(import.meta.url);'},entryPoints:["packages/connect/src/main.ts"],bundle:true,platform:"node",format:"esm",target:"node24",outfile:entry,logLevel:"silent"});
    const err=await promisify(execFile)(process.execPath,[entry,"pair-accept","--identity",join(dir,"keys"),"--relay",relay.url,"--code","0123456789","--computers",join(dir,"files"),"--as",""],{timeout:3000}).then(()=>"success",e=>String(e.stderr));
    expect({contacts,aliasError:err.includes("--as")}).toEqual({contacts:0,aliasError:true});
  }finally{await relay.close();await rm(dir,{recursive:true,force:true});}
});

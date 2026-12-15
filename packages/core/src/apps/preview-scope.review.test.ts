import { it, expect, vi } from "vitest";
import { readFileSync, realpathSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { admitFolder } from "../folder-rule";

// GPT-6.2 Astra's R7 (review-tests/second-boundary.review.test.ts, second reading of e7a126d9), as
// written: the folder the rule admitted is what the package preview receives, so the recursive
// copy can leave out what the rule leaves out under it (docs/connect.md, «Ogni discendente»).
const src = (p: string) => readFileSync(p, "utf8");
it("R7 the scope handed to a recursive package preview excludes nested reserved directories",async()=>{
 const dir=await mkdtemp(join(realpathSync(tmpdir()),"package-scope-"));
 try {
   await mkdir(join(dir,"private"));
   const folder=admitFolder("remote",dir,"read",[],{known:()=>[dir],workspaces:()=>[dir],reserved:[{path:join(dir,"private")}]});
   expect(folder.shows("private")).toBe(false);
   const engine=src("packages/core/src/engine.ts");
   const body=engine.split('case "apps.preview":')[1]!.split('case "apps.install":')[0]!;
   const preview=vi.fn();
   runInNewContext("(function(){"+body+"}).call(service)",{actor:"remote",cmd:{source:{kind:"folder",path:dir}},
     service:{requireKnownFolder:()=>folder,requireApps:()=>({preview})}});
   expect(preview.mock.calls[0]).toContain(folder);
 } finally {await rm(dir,{recursive:true,force:true})}
});

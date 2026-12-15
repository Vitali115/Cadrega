import { it, expect, afterEach } from "vitest";
import { mkdtemp, rm, mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { copyPackage } from "./package";
import { admitFolder } from "../folder-rule";

// GPT-6.2 Astra's R7b (review-tests/second-profile.review.test.ts, second reading of e7a126d9). One
// change: the copy is given the admitted folder (`copyPackage(folder, out)`), not the bare path
// (`copyPackage(project, out)`): a path alone does not say what the rule leaves out under it, and
// the copy now takes only a folder the rule (or the core, for its own folders) made.
const roots: string[] = [];
async function fixture() { const dir = await mkdtemp(join(realpathSync(tmpdir()), "step-a-")); roots.push(dir); return dir; }
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
it("R7b even an empty excluded directory stays out of a recursive package copy",async()=>{
 const root=await fixture(),project=join(root,"project"),out=join(root,"staging"),excluded=join(project,"private");
 await mkdir(excluded,{recursive:true});await writeFile(join(project,"README"),"public fixture");
 const folder=admitFolder("remote",project,"read",[],{known:()=>[project],workspaces:()=>[project],reserved:[{path:excluded}]});
 expect(folder.shows("private")).toBe(false);
 await copyPackage(folder,out);
 expect(await stat(join(out,"private")).then(()=>true,()=>false)).toBe(false);
});

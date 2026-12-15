import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { it, expect, vi } from "vitest";

// GPT-6.2 Astra's A2b (review-tests/app-boundaries.test.ts, review of 9831d712). One change: the
// case now names the request's actor (`requireKnownFolder(cmd.cwd, actor, …)`), a parameter of
// Engine.request, so the context gives the slice an `actor` as it gives it `cmd`; without it the
// slice ends on «actor is not defined» before reaching either method.
it("A2b generic file reads consult a workspace authorization before the file service",async()=>{
  const engine=readFileSync("packages/core/src/engine.ts","utf8");
  const start=engine.indexOf('case "files.read":');
  const end=engine.indexOf('case "files.remoteUrl":',start);
  expect(start).toBeGreaterThan(0);
  const readFile=vi.fn();
  const service={requireKnownFolder:()=>{throw Error("folder refused")},requireWorkspace:()=>({readFile})};
  try { await runInNewContext("(function(){switch(cmd.type){"+engine.slice(start,end)+"}}).call(service)",{cmd:{type:"files.read",cwd:"unapproved fixture",path:"note"},service,actor:"remote"}); } catch (error) {expect(String(error)).toContain("folder refused")}
  expect(readFile).not.toHaveBeenCalled();
});

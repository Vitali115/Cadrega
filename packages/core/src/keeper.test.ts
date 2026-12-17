import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import ts from "typescript";
import { expect, it } from "vitest";
import { CORE_SHUTDOWN_MS } from "./shutdown";

// From GPT-6 Astra's second review (S7, review-tests/second-keeper.review.test.ts): with its keeper
// killed, a core still closing (and writing) let a second core in. The real resident.ts and the real
// close() of server.ts run in a child, a stand-in resource slowing the close; Astra's harness kept,
// adapted only to start the children with this Node directly (not through clean.sh).
it("S7: after the keeper dies, a second core does not enter while the first still lives", async () => {
  const dir = mkdtempSync(join(tmpdir(), "connect-keeper2-"));
  const compiled = join(dir, "resident.mjs");
  // resident.ts starts its processes through the one module that does (packages/shared/src/processes.ts)
  // and holds what it made through held.ts: those modules and what they import are compiled beside
  // it, each import pointed at its copy.
  const transpiled = (file: string, from?: string, to?: string) => {
    const out = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
    if (from === undefined) return out;
    if (!out.includes(JSON.stringify(from))) throw new Error(`${file} no longer imports ${from}`);
    return out.replace(JSON.stringify(from), JSON.stringify(to));
  };
  writeFileSync(join(dir, "person-environment.mjs"), transpiled("packages/shared/src/person-environment.ts"));
  writeFileSync(join(dir, "windows-tools.mjs"), transpiled("packages/shared/src/windows-tools.ts"));
  writeFileSync(join(dir, "processes.mjs"), transpiled("packages/shared/src/processes.ts", "./person-environment", "./person-environment.mjs").replace(JSON.stringify("./windows-tools"), JSON.stringify("./windows-tools.mjs")));
  writeFileSync(join(dir, "held.mjs"), transpiled("packages/shared/src/held.ts"));
  writeFileSync(join(dir, "keeper-program.mjs"), transpiled("packages/core/src/keeper-program.ts"));
  writeFileSync(compiled, transpiled("packages/core/src/resident.ts", "../../shared/src/processes", "./processes.mjs")
    .replace(JSON.stringify("../../shared/src/held"), JSON.stringify("./held.mjs"))
    .replace(JSON.stringify("./keeper-program"), JSON.stringify("./keeper-program.mjs")));
  const marker = join(dir, "second-entered");
  const cleanupModule = join(dir, "cleanup.mjs");
  writeFileSync(cleanupModule, ts.transpileModule(readFileSync("packages/shared/src/cleanup.ts", "utf8"), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText);
  const s = ts.createSourceFile("server.ts", readFileSync("packages/core/src/server.ts", "utf8"), ts.ScriptTarget.Latest, true);
  let close = "";
  for (const n of s.statements) if (ts.isFunctionDeclaration(n) && n.name?.text === "close") close = n.getText(s);
  const names = ["botsMcp", "orchestraMcp", "importMcp", "engine", "wallet", "apps", "imagine", "dictation", "usage", "pullRequestsMcp", "devicesMcp", "pullRequests", "accounts", "claudeAccounts", "antigravityAccounts", "antigravityService", "providerVersions", "terminals", "historySearch", "workspaceService", "storage", "desktopSocket", "mobilePush", "appUpdate", "connect", "peerLink", "computersMcp", "turnMcp"];
  const script = `import {existsSync} from "node:fs";import {holdDataFolder,lockHolder,releaseDataFolder,clearCoreRecord} from ${JSON.stringify("file://" + compiled)};import {cleanup} from ${JSON.stringify("file://" + cleanupModule)};
 const dataDir=${JSON.stringify(dir)},clients=new Map(),catalogs={end(){}},server={close(){}},heartbeat=setInterval(()=>{},1000),CORE_SHUTDOWN_MS=${CORE_SHUTDOWN_MS};let closing=false;
 const canvasMcp={close:async()=>{const until=Date.now()+2000;while(!existsSync(${JSON.stringify(marker)})&&Date.now()<until)await new Promise(r=>setTimeout(r,10));if(existsSync(${JSON.stringify(marker)}))console.log('old core writes AFTER second admission')}};
 const attachments={drain:async()=>{}},devices={dispose:async()=>{}},titleWriters=[];${names.map((n) => "const " + n + "={close:async()=>{}};").join("")}
 ${ts.transpileModule(close, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText}
 await holdDataFolder(dataDir,0,()=>void close());console.log('keeper '+lockHolder());`;
  const children: ReturnType<typeof spawn>[] = [];
  const launch = (code: string) => {
    const c = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "pipe"] });
    children.push(c);
    return c;
  };
  const first = launch(script);
  const lines = createInterface({ input: first.stdout! });
  const firstDone = once(first, "exit");
  let seen = "";
  first.stdout!.on("data", (d: Buffer) => (seen += d));
  let errors = "";
  first.stderr!.on("data", (d: Buffer) => (errors += d));
  const deadline = setTimeout(() => {
    for (const c of children) c.kill("SIGKILL");
  }, 8000);
  try {
    const [line] = await Promise.race([once(lines, "line"), firstDone.then(([code]) => {
      throw new Error(`core exited before its keeper was ready (${code}): ${errors}`);
    })]);
    expect(line).toMatch(/^keeper \d+$/);
    process.kill(Number(line.split(" ")[1]), "SIGKILL");
    const second = launch(`import {writeFileSync} from "node:fs";import {holdDataFolder,releaseDataFolder} from ${JSON.stringify("file://" + compiled)};try{await holdDataFolder(${JSON.stringify(dir)},0);writeFileSync(${JSON.stringify(marker)},'entered');console.log('SECOND ENTERED');await new Promise(r=>setTimeout(r,1000));await releaseDataFolder()}catch{console.log('SECOND REFUSED')}`);
    let result = "";
    second.stdout!.on("data", (d: Buffer) => (result += d));
    const secondDone = once(second, "exit");
    const [status] = await firstDone;
    await secondDone;
    expect(status, errors).toBe(0);
    expect(seen, result).not.toContain("old core writes AFTER second admission");
    expect(result).toContain("SECOND REFUSED");
  } finally {
    clearTimeout(deadline);
    lines.close();
    for (const c of children) if (c.exitCode === null && c.signalCode === null) {
      c.kill("SIGKILL");
      await once(c, "exit");
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

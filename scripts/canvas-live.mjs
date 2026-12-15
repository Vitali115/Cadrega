import { requireElectronEntry } from "./electron-entry.cjs";
requireElectronEntry("This check is disabled until it has a shielded launcher");
// Real Cadrega core/providers/Electron. User-account calls are deliberately opt-in.
import { build } from "esbuild";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { spawn } from "node:child_process";
import electron from "electron";
import { monitor } from "./canvas-live/resources.mjs";
if (process.env.CADREGA_NATIVE_SMOKE !== "1")
  throw Error(
    "Set CADREGA_NATIVE_SMOKE=1 to use the native provider accounts.",
  );
const root = resolve(
  process.env.CADREGA_CANVAS_LIVE_DIR ??
    `.test-data/canvas-live-${new Date().toISOString().replace(/[:.]/g, "-")}`,
);
await mkdir(root, { recursive: true, mode: 0o700 });
await build({
  entryPoints: ["packages/core/src/server.ts"],
  outfile: "dist/core/canvas-live-core.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  packages: "external",
  plugins: [
    {
      name: "canvas-call-evidence",
      setup(b) {
        b.onLoad({ filter: /core\/src\/canvas-mcp\.ts$/ }, async (args) => {
          const source = await readFile(args.path, "utf8");
          return {
            loader: "ts",
            contents:
              'import {appendFileSync as appendCanvasTrace} from "node:fs";\n' +
              source
                .replace(
                  "async (request, extra): Promise<CallToolResult> => {",
                  "async (request, extra): Promise<CallToolResult> => { const traceStart=Date.now(); const response=await (async (): Promise<CallToolResult> => {",
                )
                .replace(
                  "      },\n    );\n    try {",
                  `        })(); appendCanvasTrace(${JSON.stringify(join(root, "canvas-transport.jsonl"))},JSON.stringify({at:new Date(traceStart).toISOString(),durationMs:Date.now()-traceStart,name:request.params.name,input:request.params.arguments,isError:!!response.isError,responseCharacters:JSON.stringify(response).length,text:response.content.filter(c=>c.type==='text').map(c=>c.text).join('\\n')})+'\\n',{mode:0o600}); return response;\n      },\n    );\n    try {`,
                )
                .replace(
                  "export async function runCanvasTool(",
                  "async function runCanvasToolImpl(",
                ) +
              `\nexport async function runCanvasTool(...args:Parameters<typeof runCanvasToolImpl>):Promise<unknown>{if(!(args[0] instanceof CanvasStore))return runCanvasToolImpl(...args);const start=Date.now();const record=(result:unknown,error?:unknown)=>{const output=JSON.stringify(result);appendCanvasTrace(${JSON.stringify(join(root, "canvas-calls.jsonl"))},JSON.stringify({at:new Date(start).toISOString(),durationMs:Date.now()-start,name:args[1],input:args[2],result,error:error?String(error):undefined,responseCharacters:output?.length??0},(key,value)=>key==='image'?'[image omitted]':typeof value==='string'&&value.length>4000?value.slice(0,4000)+' [truncated]':value)+'\\n',{mode:0o600});};try{const result=await runCanvasToolImpl(...args);record(result);return result;}catch(error){record(undefined,error);throw error;}}`,
          };
        });
      },
    },
  ],
});
await build({
  entryPoints: ["scripts/canvas-live/desktop.mjs"],
  outfile: join(root, "desktop.cjs"),
  platform: "node",
  format: "cjs",
  bundle: true,
  external: ["electron"],
  target: "node24",
});
const child = spawn(electron, [join(root, "desktop.cjs")], {
  env: {
    ...process.env,
    ELECTRON_RUN_AS_NODE: "",
    CADREGA_CANVAS_LIVE_DIR: root,
  },
  stdio: ["ignore", "pipe", "pipe"],
});
const meter = monitor(child.pid, join(root, "resources.jsonl"), () => {
  try {
    return JSON.parse(readFileSync(join(root, "state.json"), "utf8")).active;
  } catch {
    return ["startup"];
  }
});
let output = "";
child.stdout.on("data", (c) => {
  output += c;
  process.stdout.write(c);
});
child.stderr.on("data", (c) => {
  output += c;
  process.stderr.write(c);
});
console.log(
  JSON.stringify({ event: "matrix-start", root, electronPid: child.pid }),
);
const timeout = setTimeout(() => child.kill("SIGTERM"), 55 * 60 * 1000);
const code = await new Promise((r) => child.once("exit", r));
clearTimeout(timeout);
await meter.stop(join(root, "resource-summary.json"));
await writeFile(join(root, "process.log"), output);
console.log(JSON.stringify({ event: "matrix-exit", code, root }));
process.exitCode = code ?? 1;

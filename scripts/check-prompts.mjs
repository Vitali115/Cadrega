import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const maxRequest = 32 * 1024;
let peerGroup;
const commandLineTools = "/Library/Developer/CommandLineTools";
const xcodeDeveloper = /^\/Applications\/Xcode[^/]*\.app\/Contents\/Developer$/;

export function resolveDeveloperTools(selected, canonical = realpathSync) {
  const tools = canonical(selected);
  const standalone = tools === commandLineTools;
  if (!standalone && !xcodeDeveloper.test(tools)) {
    throw new Error("The prompt channel requires a system Command Line Tools or Xcode installation");
  }
  const compiler = canonical(join(tools, standalone ? "usr/bin/clang" : "Toolchains/XcodeDefault.xctoolchain/usr/bin/clang"));
  const sdk = canonical(join(tools, standalone ? "SDKs/MacOSX.sdk" : "Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk"));
  if (![compiler, sdk].every((path) => path.startsWith(tools + "/"))) {
    throw new Error("The prompt channel's compiler and SDK must resolve inside the selected installation");
  }
  return { compiler, sdk };
}

function loadPeerGroup() {
  if (peerGroup) return peerGroup;
  const directory = mkdtempSync(join(tmpdir(), "check-prompt-peer-"));
  try {
    const source = fileURLToPath(new URL("./check-prompt-peer.c", import.meta.url));
    const module = join(directory, "peer.node");
    const headers = join(dirname(dirname(process.execPath)), "include", "node");
    // Use the selected installation's compiler directly. The system clang
    // stub can request a graphical developer-tools install if none is present.
    const env = { ...process.env };
    delete env.DEVELOPER_DIR;
    const selected = execFileSync("/usr/bin/xcode-select", ["-p"], { encoding: "utf8", env }).trim();
    const { compiler, sdk } = resolveDeveloperTools(selected);
    execFileSync(compiler, ["-O2", "-shared", "-undefined", "dynamic_lookup",
      "-isysroot", sdk, "-arch", process.arch === "x64" ? "x86_64" : "arm64",
      "-I", headers, source, "-o", module], { env, stdio: ["ignore", "ignore", "pipe"] });
    peerGroup = createRequire(import.meta.url)(module);
    return peerGroup;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

// Called only after the launcher verifies that it created the data directory.
export async function serveCheckPrompts(data, answers, ownsGroup, record) {
  const path = join(data, ".prompt.sock");
  const next = structuredClone(answers);
  for (const { prompt, response, delayMs = 0 } of next) {
    if (!Array.isArray(prompt?.buttons) || !Number.isInteger(response) || response < 0 ||
        response >= prompt.buttons.length || !Number.isInteger(delayMs) || delayMs < 0 || delayMs > 60_000) {
      throw new Error("invalid planned shield prompt answer");
    }
  }
  const groupOf = loadPeerGroup();
  const allowed = (socket) => {
    // Node has no public peer-credentials API for a Unix socket.
    const fd = socket._handle?.fd;
    return Number.isInteger(fd) && ownsGroup(groupOf(fd));
  };
  const connections = new Set();
  const server = createServer((socket) => {
    connections.add(socket);
    let pending;
    socket.once("close", () => {
      clearTimeout(pending);
      connections.delete(socket);
    });
    socket.on("error", () => socket.destroy());
    if (!allowed(socket)) {
      record({ result: "unauthorized peer" });
      socket.end();
      return;
    }
    socket.setEncoding("utf8");
    let line = "";
    function receive(chunk) {
      line += chunk;
      if (line.length > maxRequest) {
        record({ result: "oversize request" });
        socket.destroy();
        return;
      }
      const end = line.indexOf("\n");
      if (end < 0) return;
      socket.off("data", receive);
      if (!allowed(socket)) {
        record({ result: "unauthorized peer" });
        socket.end();
        return;
      }
      let prompt;
      try {
        if (end === line.length - 1) prompt = JSON.parse(line.slice(0, end));
      } catch {
        // No response is authorized for malformed data.
      }
      record({ prompt: prompt ?? null });
      const index = next.findIndex((answer) => isDeepStrictEqual(answer.prompt, prompt));
      if (index < 0) {
        record({ result: "unmatched" });
        socket.end();
        return;
      }
      // Taking the entry once also reserves it during a delayed or cancelled reply.
      const [{ response, delayMs = 0 }] = next.splice(index, 1);
      record({ response, delayMs });
      const reply = () => socket.end(JSON.stringify(response) + "\n");
      if (delayMs) pending = setTimeout(reply, delayMs);
      else reply();
    }
    socket.on("data", receive);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => resolve());
  });
  const close = () => new Promise((resolve, reject) => {
    for (const socket of connections) socket.destroy();
    server.close((error) => error ? reject(error) : resolve());
  });
  try {
    chmodSync(path, 0o600);
    return { close };
  } catch (error) {
    await close();
    throw error;
  }
}

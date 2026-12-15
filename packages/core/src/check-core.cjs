// Read by Electron-as-Node before importing the core or the Connect client.
const Module = require("node:module");
const child = require("node:child_process");
const { KEEPER } = require("./keeper-program");
const { tmpdir } = require("node:os");
const { realpathSync, lstatSync, writeSync } = require("node:fs");
const { basename, join } = require("node:path");
const { isMainThread } = require("node:worker_threads");

const workerViolation = "SIGUSR2";

function violation(message) {
  try {
    writeSync(2, `shield violation core pid ${process.pid}: ${message}\n`);
  } catch {
    // Losing stderr does not let the process continue.
  }
  // process.exit in a worker exits only its thread. Notify this process before returning 79.
  if (!isMainThread) process.kill(process.pid, workerViolation);
  process.exit(79);
}

if (process.env.CADREGA_CHECK_CORE !== "1") violation("check bootstrap without check mode");
if (isMainThread) process.on(workerViolation, () => violation("a core worker reported a shield violation"));
const data = process.env.CADREGA_DATA_DIR;
try {
  const proof = JSON.parse(process.env.CADREGA_CHECK_DATA);
  const info = lstatSync(data, { bigint: true });
  if (proof.path !== data || realpathSync(data) !== data || !info.isDirectory() ||
      info.dev.toString() !== proof.dev || info.ino.toString() !== proof.ino ||
      info.uid !== BigInt(process.getuid()) || (info.mode & 0o777n) !== 0o700n) {
    violation("unverified data directory");
  }
} catch {
  violation("missing check data proof");
}

const connect = realpathSync(join(__dirname, "../connect/connect.mjs"));
const spawn = child.spawn;
const execFileSync = child.execFileSync;
const realLoad = Module._load;
Module.setSourceMapsSupport?.(true);

function program(method, command, options) {
  // For exec, name the shell without printing the expression.
  if (method === "exec" || method === "execSync") command = typeof options?.shell === "string" ? options.shell : "/bin/sh";
  return typeof command === "string" ? JSON.stringify(basename(command)) : "<invalid executable>";
}

function processRefused(method, command, options) {
  const trace = new Error().stack.split("\n").slice(3).join("\n");
  violation(`process start refused (${method}) ${program(method, command, options)}\n${trace}`);
}

function processAllowed(method, command, reason, started) {
  const pid = started?.pid;
  console.error(`shield core pid ${process.pid}: process allowed (${method}) ${program(method, command)} [${reason}]${pid ? ` child pid ${pid}` : ""}`);
  return started;
}

function allowedHost(command, args, options) {
  if (command !== process.execPath || options?.shell || options?.detached || !Array.isArray(args)) return false;
  const [bundle, action, dataFlag, directory, identityFlag, identity, listenFlag, listen, relayFlag, relay, move, core] = args;
  if (args.length !== 12 || bundle !== connect || action !== "host" ||
      dataFlag !== "--data" || directory !== data || identityFlag !== "--identity" ||
      identity !== join(data, "connect", "identity") || listenFlag !== "--listen" || listen !== "127.0.0.1:0" ||
      relayFlag !== "--relay" || move !== "--move-room" || core !== "--core-from-stdin") return false;
  try {
    const url = new URL(relay);
    return ["ws:", "http:"].includes(url.protocol) && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)
      && !url.username && !url.password;
  } catch {
    return false;
  }
}

// Delivery 4, the road between two cores: the link's socket exactly where peer-link.ts
// `linkSocketPlace` puts it (the security reading's F8): `<folder>/link.sock` in a folder made for
// that start by mkdtemp (`cadrega-link-` and six random letters or digits), in this core's own
// temporary folder (os.tmpdir(), the one peer-link.ts reads in this same process) or in /tmp.
// The temporary folder only when it is truly this user's own (its real path a folder of this uid, no
// group or other write bit): a caller's TMPDIR kept by the check lane cannot point the socket elsewhere.
function ownTemporaryFolder() {
  try {
    const info = lstatSync(realpathSync(tmpdir()));
    return info.isDirectory() && info.uid === process.getuid() && (info.mode & 0o022) === 0;
  } catch {
    return false;
  }
}

function linkSocket(path) {
  if (typeof path !== "string") return false;
  for (const base of [...(ownTemporaryFolder() ? [tmpdir()] : []), "/tmp"]) {
    const folder = join(base, "cadrega-link-");
    if (path.startsWith(folder) && /^[A-Za-z0-9]{6}\/link\.sock$/.test(path.slice(folder.length))) return true;
  }
  return false;
}

// The link, as peer-link.ts starts it: the same program and bundle as the host, the word `link`,
// the check's own data folder, its socket, its life line; nothing else.
function allowedLink(command, args, options) {
  if (command !== process.execPath || options?.shell || options?.detached || !Array.isArray(args)) return false;
  const [bundle, action, dataFlag, directory, socketFlag, socket, life] = args;
  return args.length === 7 && bundle === connect && action === "link" && dataFlag === "--data" && directory === data &&
    socketFlag === "--socket" && linkSocket(socket) && life === "--until-stdin-ends";
}

for (const name of ["exec", "execSync", "execFile", "fork", "spawnSync"]) {
  child[name] = (command, options) => processRefused(name, command, options);
}
child.execFileSync = (command, args, options) => {
  if (command === "/bin/ps" && args?.length === 4 && args[0] === "-o" && args[1] === "lstart=" &&
      args[2] === "-p" && /^\d+$/.test(args[3]) && !options?.shell) {
    processAllowed("execFileSync", command, "process start time");
    return execFileSync(command, args, options);
  }
  processRefused("execFileSync", command);
};
child.spawn = (command, args, options) => {
  if (command === process.execPath && !options?.shell && !options?.detached && args?.length === 4 &&
      args[0] === "-e" && args[1] === KEEPER && args[2] === join(data, ".locks", "core.lock") &&
      /^\d+$/.test(args[3])) {
    const keeper = spawn(command, args, { stdio: ["pipe", "pipe", "ignore"], env: {
      ELECTRON_RUN_AS_NODE: "1", HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
    } });
    return processAllowed("spawn", command, "data lock keeper", keeper);
  }
  const kind = allowedHost(command, args, options) ? "host" : allowedLink(command, args, options) ? "link" : undefined;
  if (!kind) processRefused("spawn", command);
  // The host is a fixed module talking only to the check's loopback relay; the link, the same bundle,
  // dials only Computers whose every road is loopback (link.ts `loopbackOnly`, set by this mode).
  // Both run under this bootstrap: they start nothing, and their violation is this core's.
  const started = spawn(command, ["--require", __filename, ...args], {
    ...options,
    env: {
      PATH: "/usr/bin:/bin", HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
      ELECTRON_RUN_AS_NODE: "1", CADREGA_CHECK_CORE: "1",
      CADREGA_DATA_DIR: data, CADREGA_CHECK_DATA: process.env.CADREGA_CHECK_DATA,
    },
  });
  started.once("exit", (code) => {
    if (code === 79) violation(kind === "host" ? "the loopback Connect host reported a shield violation (see connect/host.log)" : "the loopback Connect link reported a shield violation");
  });
  return processAllowed("spawn", command, `loopback Connect ${kind}`, started);
};
Module._load = function (name, ...args) {
  if (name === "node-pty" || name.includes("pty.node")) violation("PTY refused");
  return realLoad.call(this, name, ...args);
};
Module.syncBuiltinESMExports();

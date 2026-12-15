#!/usr/bin/env node
import { build } from "esbuild";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { constants as C, openSync, closeSync, fstatSync, lstatSync, mkdirSync, readFileSync, writeFileSync, readdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { hold, removeHeld, withHeldDirectory } from "../packages/shared/src/held.ts";
import { inside as within } from "../packages/shared/src/path-identity.ts";

// Every clone lives in the checker's own parent folder (0700). A check removes only what it created
// in that very run. Clones an interrupted check left are removed by `--remove-abandoned` alone, an
// invocation of its own that takes no archive (below).
const parentName = "cadrega-archive-check", prefix = "run-", token = ".cadrega-archive-check-v1";
const args = process.argv.slice(2);
const files = args.filter(v => !v.startsWith("-"));
const switches = new Set(["--all","--allow-unbounded-migration","--full-copy","--fail-on-lint","--remove-abandoned","--demo=0","--demo=1"]);
const valued = /^--(heap-mib=[1-9][0-9]{0,5}|data-dir=.+|bots-dir=.+|runtime=\/.+)$/;
const launch = fileURLToPath(new URL("./",import.meta.url));
const usage = "Uso: node scripts/archive-check.mjs [--all] [--demo=0|1] [--data-dir=CARTELLA] [--bots-dir=CARTELLA] [--heap-mib=N] [--runtime=/percorso/del/binario] [--full-copy] [--allow-unbounded-migration] [--fail-on-lint] <copia-archivio.sqlite>\n     node scripts/archive-check.mjs --remove-abandoned   (da sola: rimuove le copie lasciate da verifiche interrotte)";

function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  try { process.kill(pid,0); return true; } catch (error) { return error.code !== "ESRCH"; }
}

/** The checker's own parent folder: made 0700 by this user, never a link. */
function parentFolder() {
  const parent = join(tmpdir(), parentName);
  try { mkdirSync(parent, { mode: 0o700 }); } catch (error) { if (error.code !== "EEXIST") throw error; }
  const seen = lstatSync(parent);
  if (!seen.isDirectory() || seen.isSymbolicLink() || seen.uid !== process.getuid() || (seen.mode & 0o777) !== 0o700)
    throw new Error("La cartella della verifica non appartiene a questo utente o non è privata: " + parent);
  return parent;
}

/** Clones an earlier interrupted run left: an entry directly inside the checker's own folder that
 * is a directory itself (by lstat: a link is never followed), carrying the marker of its own
 * identity, whose recorded processes have ended. Reported by a check; removed only by
 * `--remove-abandoned`, on its own. */
async function abandoned(parent) {
  const found = [];
  for (const entry of readdirSync(parent, { withFileTypes: true })) {
    if (!entry.name.startsWith(prefix) || entry.name.includes(sep) || !entry.isDirectory()) continue;
    try {
      const seen = lstatSync(join(parent, entry.name));
      if (!seen.isDirectory() || seen.isSymbolicLink() || seen.uid !== process.getuid()) continue;
      const room = hold(join(parent, entry.name));
      const left = await withHeldDirectory(room, async dir => {
        const fd = openSync(join(dir,token),C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK);
        try {
          const st = fstatSync(fd);
          if (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid() || st.size > 256) return false;
          const mark=JSON.parse(readFileSync(fd,"utf8"));
          return mark.version===1 && mark.dev===String(room.dev) && mark.ino===String(room.ino)
            && Number.isSafeInteger(mark.pid) && !alive(mark.pid) && !alive(mark.scanner);
        } finally { closeSync(fd); }
      },"private");
      if (left) found.push(room);
    } catch { /* Without our matching marker, not a clone of this checker. */ }
  }
  return found;
}

async function main() {
  // The cleanup is an invocation of its own: no archive, no other option. With an archive (or
  // anything else) it is refused, so no input can ever lead into what it removes.
  if (args.includes("--remove-abandoned")) {
    if (args.length !== 1) {
      console.error("--remove-abandoned va usata da sola, senza archivio né altre opzioni: una verifica rimuove soltanto ciò che ha creato.\n" + usage);
      return 2;
    }
    const parent = parentFolder();
    for (const room of await abandoned(parent))
      if (removeHeld(room, "la copia privata di una verifica interrotta")) console.error("Rimossa la copia di una verifica interrotta: " + room.path);
    return 0;
  }
  if (files.length!==1 || args.some(v=> v.startsWith("-") && !switches.has(v) && !valued.test(v))) {
    console.error(usage);
    return 2;
  }
  // The input first: it and its sidecars are never touched, whatever else is asked.
  const input = resolve(files[0]);
  const inputs = ["", "-wal", "-shm", "-journal"].map(suffix => input + suffix);
  const parent = parentFolder();
  const real = (path) => { try { return realpathSync(path); } catch { return resolve(path); } };
  const realParent = real(parent);
  // By identity (device and inode of every folder above the input, and above what it leads to),
  // never by spelling: a case or a link alias of the checker's folder is still the checker's folder.
  const inside = inputs.some(path => within(path, parent) || (real(dirname(path)) + sep).startsWith(realParent + sep) || (real(path) + sep).startsWith(realParent + sep));
  // Named, never removed: a check removes only what it creates.
  for (const room of await abandoned(parent))
    console.error(`Copia di una verifica interrotta: ${room.path} (rimuovila con node scripts/archive-check.mjs --remove-abandoned, da sola, oppure a mano).`);
  if (inside) {
    console.error("Indica una copia dell’archivio fuori dalla cartella della verifica (" + parent + ").");
    return 2;
  }
  const room = hold(mkdtempSync(join(parent,prefix)));
  let scanner, interrupted=false;
  const signals = ["SIGINT","SIGTERM","SIGHUP"];
  function interrupt() {
    interrupted=true;
    if (scanner?.pid) {
      try { process.kill(-scanner.pid,"SIGKILL"); } catch {}
    }
  }
  for (const sig of signals) process.on(sig,interrupt);
  try {
    return await withHeldDirectory(room,async dir => {
      const mark={version:1,dev:String(room.dev),ino:String(room.ino),pid:process.pid};
      const marker=join(dir,token);
      writeFileSync(marker,JSON.stringify(mark),{flag:"wx",mode:0o600});
      const entryPoints = {scanner:join(launch,"archive-check-runner.ts"),start:join(launch,"archive-start-child.ts"),worker:join(launch,"../packages/persistence/src/worker.ts"),identity:join(launch,"../packages/shared/src/path-identity-cli.ts")};
      const pinned=dir.replace("/proc/self/fd/",`/proc/${process.pid}/fd/`);
      await build({entryPoints,outdir:pinned,outExtension:{".js":".cjs"},bundle:true,platform:"node",format:"cjs",logLevel:"silent"});
      if (interrupted) return 2;
      // Node resolves a main module through realpath, which cannot walk Darwin's volume path. The
      // ordinary name was just checked to lead to the held folder.
      scanner=spawn(process.execPath,[join(room.path,"scanner.cjs"),input,join(launch,"archive-locks.py"),room.path,String(room.dev),String(room.ino),JSON.stringify(args)],{detached:true,stdio:"inherit"});
      const exited=once(scanner,"exit");
      writeFileSync(marker,JSON.stringify({...mark,scanner:scanner.pid}),{mode:0o600});
      const [code]=await exited;
      return interrupted ? 2 : code ?? 2;
    },"private");
  } finally {
    removeHeld(room,"la cartella privata della verifica");
    for (const sig of signals) process.off(sig,interrupt);
  }
}
try { process.exitCode=await main(); }
catch { console.error("Verifica non completata. Controlla la versione di Node e le dipendenze del checkout."); process.exitCode=2; }

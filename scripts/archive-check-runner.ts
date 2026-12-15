import {
  accessSync,
  constants as C,
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  fstatSync,
  lstatSync,

  createReadStream,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
} from "node:fs";
import { createInterface } from "node:readline";
import { userInfo } from "node:os";
import { basename, dirname, isAbsolute, join, resolve as resolvePath, sep } from "node:path";
import { defaultBotsRoot } from "../packages/core/src/bot-workspace";
import { inside, sameName } from "../packages/shared/src/path-identity";
import { spawn,spawnSync } from "node:child_process";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import type { Held } from "../packages/shared/src/held";
import { serialize } from "node:v8";
import { physicalKeyOf } from "../packages/persistence/src/decode";
import { checkAllRecords, type IssueKind } from "./archive-deep-check";


import { inspectAddresses } from "./archive-addresses";
import { Database } from "../packages/persistence/src/database";
import {
  InvalidStorageRow,
  storedRow,
} from "../packages/persistence/src/stored-row";

class CheckError extends Error {}
function refuse(message: string): never {
  throw new CheckError(message);
}
const active =
  "L’archivio è in uso o è cambiato. Fornisci una copia completa del backup.";
type Member = { path: string; fd: number; stamp: bigint[] };

function openMember(path: string): Member {
  const fd = openSync(path, C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK);
  try {
    const s = fstatSync(fd, { bigint: true });
    if (!s.isFile() || s.nlink !== 1n)
      refuse("Fornisci una copia regolare e indipendente del backup.");
    return { fd, path, stamp: [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs] };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}
function checkSet(path: string, members: Member[], probe: string) {
  for (const suffix of ["", "-wal", "-shm"]) {
    const member = members.find((m) => m.path === path + suffix);
    const s = lstatSync(path + suffix, { bigint: true, throwIfNoEntry: false });
    if (
      member
        ? !s ||
          [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].some(
            (x, i) => x !== member.stamp[i],
          )
        : !!s
    )
      refuse(active);
  }
  if (existsSync(path + "-journal"))
    refuse(
      "Journal di rollback presente. Fornisci un backup SQLite consolidato.",
    );
  const lock = spawnSync(
    "/usr/bin/python3",
    ["-I", probe, String(members.length)],
    { stdio: ["ignore", "ignore", "ignore", ...members.map((m) => m.fd)] },
  );
  if (lock.status !== 0)
    refuse(
      lock.status === 1 ? active : "Impossibile verificare i lock del backup.",
    );
}

export async function checkArchive(
  input: string,
  fullCopy: boolean,
  probe: string,
  work: Held,
  { all = false, allowUnboundedMigration = false, failOnLint = false, heap = 0, config = {} as Config } = {},
) {
  const members: Member[] = [];
  let workFd: number | undefined,

    sql: DatabaseSync | undefined,
    original: DatabaseSync | undefined;
  try {
    const dir = realpathSync(dirname(input)),
      path = join(dir, basename(input));
    const home = userInfo().homedir;
    const reserved = [
      join(home, ".cadrega"),
      join(home, "Library/Application Support/Cadrega 3"),
      join(home, "Library/Application Support/app.cadrega.desktop"),
    ].map((root) => (existsSync(root) ? realpathSync(root) : root));
    // Inside a live folder by identity (device and inode), not only by spelling; a folder named
    // `.cadrega` in any case or Unicode form (a volume may not tell them apart).
    if (reserved.some((root) => dir === root || dir.startsWith(root + sep) || inside(path, root)))
      refuse(active);
    for (let ancestor = dir; ; ancestor = dirname(ancestor)) {
      if (
        sameName(basename(ancestor), ".cadrega") ||
        existsSync(join(ancestor, "core.json")) ||
        existsSync(join(ancestor, "core.lock"))
      )
        refuse(active);
      if (ancestor === home || dirname(ancestor) === ancestor) break;
    }
    for (const suffix of ["", "-wal", "-shm"]) {
      if (!suffix || lstatSync(path + suffix, { throwIfNoEntry: false }))
        members.push(openMember(path + suffix));
    }
    checkSet(path, members, probe);
    const header = Buffer.alloc(100);
    if (
      readSync(members[0]!.fd, header, 0, 100, 0) !== 100 ||
      header.toString("ascii", 0, 16) !== "SQLite format 3\0"
    )
      refuse("Il file non contiene un archivio SQLite completo.");

    workFd = openSync(work.path, C.O_RDONLY | C.O_DIRECTORY | C.O_NOFOLLOW);
    const opened = fstatSync(workFd, { bigint: true });
    if (
      opened.dev !== work.dev ||
      opened.ino !== work.ino ||
      (opened.mode & 0o777n) !== 0o700n
    )
      refuse("La cartella privata della verifica è cambiata.");
    const privateDir =
      process.platform === "darwin"
        ? `/.vol/${work.dev}/${work.ino}`
        : `/proc/self/fd/${workFd}`;
    const clone = join(privateDir, "check.sqlite");
    for (const member of members.filter((m) => !m.path.endsWith("-shm"))) {
      const target = member.path === path ? clone : clone + "-wal";
      const held =
        process.platform === "darwin"
          ? `/.vol/${member.stamp[0]}/${member.stamp[1]}`
          : `/proc/self/fd/${member.fd}`;
      try {
        copyFileSync(held, target, C.COPYFILE_EXCL | C.COPYFILE_FICLONE_FORCE);
      } catch (error) {
        // Node 24/libuv on Darwin returns ENOSYS for the force flag. clonefile(2)
        // itself fails on another volume or an existing name and cannot copy bytes.
        const nativeClone =
          process.platform === "darwin" &&
          (error as NodeJS.ErrnoException).code === "ENOSYS" &&
          spawnSync(
            "/usr/bin/python3",
            [
              "-I",
              "-c",
              "import ctypes,os,sys; sys.exit(int(ctypes.CDLL(None).clonefile(os.fsencode(sys.argv[1]),os.fsencode(sys.argv[2]),0) != 0))",
              held,
              target,
            ],
            { stdio: "ignore" },
          ).status === 0;
        if (!nativeClone) {
          if (!fullCopy)
            refuse(
              "Clone non disponibile. Usa un TMPDIR sullo stesso volume APFS o richiedi --full-copy.",
            );
          copyFileSync(held, target, C.COPYFILE_EXCL);
        }
      }
      // clonefile preserves the source mode, including a read-only backup.
      chmodSync(target, 0o600);
    }
    checkSet(path, members, probe);
    sql = new DatabaseSync(clone);
    sql.exec(
      "PRAGMA temp_store=FILE; PRAGMA cache_size=-8192; PRAGMA mmap_size=0; PRAGMA trusted_schema=OFF",
    );
    const wal = members.find((m) => m.path === path + "-wal");
    if (wal) {
      if (wal.stamp[2]! > 0n) {
        const h = Buffer.alloc(32);
        if (
          readSync(wal.fd, h, 0, 32, 0) !== 32 ||
          ![0x377f0682, 0x377f0683].includes(h.readUInt32BE(0)) ||
          h.readUInt32BE(4) !== 3007000
        )
          refuse("Il journal del backup non ha un’intestazione WAL valida.");
        const word =
          h.readUInt32BE(0) === 0x377f0682
            ? (i: number) => h.readUInt32LE(i)
            : (i: number) => h.readUInt32BE(i);
        let a = 0,
          b = 0;
        for (let i = 0; i < 24; i += 8) {
          a = (a + word(i) + b) >>> 0;
          b = (b + word(i + 4) + a) >>> 0;
        }
        if (a !== h.readUInt32BE(24) || b !== h.readUInt32BE(28))
          refuse("Il checksum dell’intestazione WAL non è valido.");
        const pages = header.readUInt16BE(16);
        if (h.readUInt32BE(8) !== (pages === 1 ? 65536 : pages))
          refuse("Journal e archivio hanno pagine incompatibili.");
      }
      const receipt = sql.prepare("PRAGMA wal_checkpoint(PASSIVE)").get();
      if (
        !receipt ||
        receipt.busy ||
        Number(receipt.log) !== Number(receipt.checkpointed)
      )
        refuse("Impossibile recuperare il journal del backup.");
      const frames = Math.max(0, Number(receipt.log));
      console.error(`Archivio con ${frames} frame di journal recuperati.`);
      const pageSize =
        header.readUInt16BE(16) === 1 ? 65536 : header.readUInt16BE(16);
      if (wal.stamp[2]! > 32n + BigInt(frames) * BigInt(pageSize + 24))
        console.error(
          "SQLite ha ignorato la coda del journal oltre l’ultima transazione confermata. Verifica la provenienza della coppia di file.",
        );
    }
    const version = Number(
      sql.prepare("PRAGMA user_version").get()?.user_version,
    );
    console.error(`Versione dello schema: ${version}.`);
    if (version < 14 && !allowUnboundedMigration)
      refuse(
        "La migrazione storica può caricare intere tabelle in memoria. Usa --allow-unbounded-migration soltanto con memoria sufficiente.",
      );
    console.error("Verifica della struttura SQLite…");
    if (sql.prepare("PRAGMA quick_check(1)").get()?.quick_check !== "ok")
      refuse("Struttura SQLite non integra.");
    const names = sql
      .prepare(
        "SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('conversations','items')",
      )
      .get();
    if (names?.n !== 2)
      refuse("Il file non contiene un archivio Cadrega riconoscibile.");
    const db = new Database(sql, () => {}); // Apply the installed schema migrations to the private clone.
    original = new DatabaseSync(clone, { readOnly: true });
    original.exec("PRAGMA mmap_size=0; PRAGMA cache_size=-8192; BEGIN");
    original.prepare("SELECT rootpage FROM sqlite_schema LIMIT 1").get();
    const verdict = await inspect(sql, db, original, all || failOnLint, failOnLint, () => trialStart(work,heap,config,sql!,original!));
    console.error("Verifica conclusa.");
    return verdict;
  } catch (error) {
    if (error instanceof InvalidStorageRow) {
      printRow(error);
      return 1;
    }
    console.error(
      error instanceof CheckError
        ? error.message
        : "Verifica non completata: archivio incompleto, illeggibile o incompatibile.",
    );
    return 2;
  } finally {
    try {
      if (original?.isOpen) original.close();
      if (sql?.isOpen) sql.close();
    } finally {
      for (const member of members) closeSync(member.fd);
      if (workFd !== undefined) closeSync(workFd);

    }
  }
}

type Details = {table:string;key:string;problem:string};
// Electron 44.4.3 in Node mode on the owner’s 24 GiB arm64 Mac reported this total.
const coreHeapMiB=4192;
/** The product's configuration on the owner's Mac (their launcher): Demo, the data folder (whose
 * `bots` is the legacy Bot root) and the Bots root, defaulting as the product defaults. */
export type Config = { demo?: boolean; dataDir?: string; botsDir?: string; runtime?: string };
/**
 * The runtime the real start's child runs on: the checker's own Node, or one the owner names with
 * --runtime (the Electron binary of the version to install, run as plain Node with
 * ELECTRON_RUN_AS_NODE=1, which opens nothing). Checked first, read-only: it must run Node's
 * permission model (the child is sandboxed by it) and have node:sqlite; otherwise the check stops
 * inconclusive (exit 2) instead of running the start unsandboxed or on another engine.
 */
function runtimeOf(given: string | undefined): string {
  if (!given) return process.execPath;
  // Recognised before it is run, without running it, on its real path (a link is followed):
  // a `node` binary that is not inside any `.app`, or the exact `…/Electron.app/Contents/MacOS/
  // Electron` whose bundle's Info.plist says `com.github.Electron`. Anything else is refused, any
  // `cadrega-shell` and any app's own executable (a packaged Cadrega's included) among them: run by
  // mistake it would start as an app, with its window.
  let path: string;
  try { path = realpathSync(given); } catch { refuse(RUNTIME_REFUSED + " Non trovato: " + given); }
  const node = basename(path) === "node" && !/\.app(\/|$)/i.test(dirname(path));
  const electron = /\/Electron\.app\/Contents\/MacOS\/Electron$/.test(path) && bundleIdentifier(join(dirname(path), "..", "Info.plist")) === "com.github.Electron";
  if (!node && !electron) refuse(RUNTIME_REFUSED + " Indicato: " + path);
  try { accessSync(path, C.X_OK); } catch { refuse("Il runtime indicato non esiste o non è eseguibile: " + path); }
  const probe = spawnSync(path, ["--permission", "-e", "process.stdout.write(JSON.stringify({node:process.version,arch:process.arch,v8:process.versions.v8,sqlite:typeof process.getBuiltinModule==='function'&&!!process.getBuiltinModule('node:sqlite'),permission:!!process.permission}))"],
    { env: { ELECTRON_RUN_AS_NODE: "1", PATH: "", NODE_NO_WARNINGS: "1" }, encoding: "utf8", timeout: 30_000 });
  let seen: { node?: string; arch?: string; v8?: string; sqlite?: boolean; permission?: boolean } | undefined;
  try { seen = probe.status === 0 ? JSON.parse(probe.stdout) : undefined; } catch { seen = undefined; }
  if (!seen?.permission) refuse("Verifica inconclusiva: il runtime indicato non avvia Node con il modello di permessi (--permission), con cui la prova di avvio è isolata: " + path);
  if (!seen.sqlite) refuse("Verifica inconclusiva: il runtime indicato non ha node:sqlite: " + path);
  console.error(`Runtime della prova di avvio: ${path} (Node ${seen.node}, ${seen.arch}, V8 ${seen.v8}).`);
  return path;
}
const RUNTIME_REFUSED = "Verifica non avviata: --runtime accetta soltanto un binario `node` fuori da ogni app (.app), oppure l'Electron di una versione di Cadrega, cioè un percorso …/Electron.app/Contents/MacOS/Electron il cui Info.plist dice com.github.Electron. Non accetta cadrega-shell né l'eseguibile di un'app (come …/Cadrega 3.app/Contents/MacOS/Cadrega 3).";
/** A bundle's CFBundleIdentifier, read from its XML Info.plist (never by running a tool). */
function bundleIdentifier(plist: string): string | undefined {
  try {
    const text = readFileSync(plist, "utf8");
    if (!text.startsWith("<?xml")) return undefined;
    return /<key>CFBundleIdentifier<\/key>\s*<string>([^<]*)<\/string>/.exec(text)?.[1];
  } catch { return undefined; }
}
/** The installed inventory's coverage as the child simulated it: the omitted rows, `omitted` of
 * them, one JSON record a line in `file` (never in the receipt, whose size is capped). */
type Inventory = { ends: boolean; position?: string; omitted: number; file?: string } | undefined;
type Trial = { error?: Details; inventory?: Inventory; configuration: { effect: string; table?: string; key?: string }[] };
async function trialStart(room:Held, requested:number, config:Config, sql:DatabaseSync, original:DatabaseSync): Promise<Trial> {
  const path=realpathSync(room.path);
  const configuration: Trial["configuration"] = [];
  // A Bot whose workspace may lie in the legacy root is moved by the product at the start. Every
  // decision about it is the child's dry run's (bot-workspace.ts), on the Bots the start sees after
  // the worker's replay: the product's string comparison, the disk's identity beside it, and,
  // without --data-dir, every Bot the product would move under some data folder (all told back as
  // steps, below). The receipt says which folders the verdict was decided with.
  const legacyGiven = config.dataDir ? join(resolvePath(config.dataDir), "bots") : undefined;
  const botsGiven = resolvePath(config.botsDir ?? defaultBotsRoot(userInfo().homedir, process.platform));
  console.error(config.dataDir
    ? `Cartella dei dati della prova: ${resolvePath(config.dataDir)} (--data-dir); cartella vecchia dei Bot: ${legacyGiven}.`
    : "Cartella dei dati della prova: non indicata (--data-dir assente): nessun Bot è spostato nella prova, e ogni Bot che il prodotto sposterebbe con qualche cartella dei dati è un rilievo di configurazione.");
  console.error(config.dataDir
    ? `Cartella dei Bot della prova: ${botsGiven} (${config.botsDir ? "--bots-dir" : "predefinita del prodotto, CADREGA_BOTS_DIR non impostata"}).`
    : "Cartella dei Bot della prova: nessuna (senza --data-dir la prova usa cartelle segnaposto nella sua copia privata).");
  const runtime = runtimeOf(config.runtime);
  const roots = config.dataDir
    ? { legacyBotsRoot: join(resolvePath(config.dataDir), "bots"), botsRoot: resolvePath(config.botsDir ?? defaultBotsRoot(userInfo().homedir, process.platform)) }
    : { legacyBotsRoot: join(path, "no-legacy-bots"), botsRoot: join(path, "no-bots"), dataDirUnknown: true };
  // What the relocation's dry run could not establish without doing it: never certified.
  const unproven = (trial: Omit<Trial, "configuration"> & { unproven?: { key: string; what: string; paths?: [string, string] }[] }) => {
    // The disk is asked about every pair at once, in a process bounded in time (a share that does
    // not answer cannot stall the check): past the bound, each pair is not established.
    const pairs = (trial.unproven ?? []).filter(step => step.what === "compare").map(step => (Array.isArray(step.paths) ? step.paths : ["", ""]) as [string, string]);
    const answers = identities(pairs, path);
    let asked = 0;
    for (const step of trial.unproven ?? []) {
      // A pair the product's strings call different, told by the dry run where the product compares:
      // the disk's identity beside it. The same entry by identity: the verdict depends on the
      // spelling; names the volume may or may not tell apart: not established; another entry, or a
      // disk that does not answer: the strings' verdict stands (identity never makes a doubt).
      let effect = UNPROVEN[step.what] ?? UNPROVEN.rename!;
      if (step.what === "compare") {
        const identity = answers ? answers[asked] : "late";
        const [a, b] = pairs[asked++] ?? ["", ""];
        if (identity === "same") effect = SPELLED;
        else if (identity === "ambiguous") effect = UNSETTLED;
        // A disk that does not answer leaves the strings' verdict, except where the two paths are
        // equal once case and Unicode form are set aside: then the strings themselves cannot tell.
        else if (identity === "unanswered" && sameName(a, b)) effect = UNSETTLED;
        else if (identity === "late") effect = LATE;
        else continue;
      }
      const record = { effect, table: "conversations", key: step.key };
      // Both runs (Demo on and off) meet the same Bots: each step is said once.
      if (!configuration.some(known => known.effect === record.effect && known.key === record.key)) configuration.push(record);
    }
    const { unproven: _, ...rest } = trial;
    return rest;
  };
  if (config.demo !== undefined) return { ...unproven(await runChild(room, requested, "check.sqlite", { demo: config.demo, ...roots }, runtime)), configuration };
  // Demo not given: the product's own start decides whether it matters, on two equal copies.
  sql.exec(`VACUUM INTO '${join(path, "check-demo-off.sqlite").replace(/'/g, "''")}'`);
  const on = await runChild(room, requested, "check.sqlite", { demo: true, ...roots }, runtime);
  const off = await runChild(room, requested, "check-demo-off.sqlite", { demo: false, ...roots }, runtime);
  if (JSON.stringify(on.error ?? null) !== JSON.stringify(off.error ?? null))
    configuration.push({ effect: "the outcome depends on --demo: the start differs with Demo on and off" });
  unproven(off);
  return { ...unproven(on), configuration };
}
/** The disk did not answer in time about a pair (a share that does not answer). */
const LATE = "not established: the disk did not answer within 20 s about this Bot's folders (a network share that does not answer?); run again with the share reachable";
/** The disk's identity for each pair, from a process given at most 20 s; undefined when it is late. */
function identities(pairs: [string, string][], room: string): string[] | undefined {
  if (!pairs.length) return [];
  const asked = spawnSync(process.execPath, [join(room, "identity.cjs")], { input: JSON.stringify(pairs), encoding: "utf8", timeout: 20_000, env: { PATH: "", NODE_NO_WARNINGS: "1" }, maxBuffer: 64 * 1024 * 1024 });
  if (asked.status !== 0) return undefined;
  try {
    const answers = JSON.parse(asked.stdout) as unknown[];
    return Array.isArray(answers) && answers.length === pairs.length ? answers.map(String) : undefined;
  } catch { return undefined; }
}
const SPELLED = "the outcome depends on how the data folder is spelled: the stored path and --data-dir name the same folder differently; pass the launcher's own CADREGA_DATA_DIR value, character for character";
/** Identity cannot settle it: names below the last folder on disk that differ only in case or
 * Unicode form (the volume may or may not tell them apart), or a folder the checker may not read. */
const UNSETTLED = "the outcome depends on how the data folder is spelled, and the disk cannot settle it: the stored path and --data-dir differ in a name below the last folder that exists, in a way the volume may or may not distinguish; pass the launcher's own CADREGA_DATA_DIR value, character for character";
/** What a dry run could not establish, by step (bot-workspace.ts `UnprovenMove`). */
const UNPROVEN: Record<string, string> = {
  root: "not established without doing it: the start creates the Bots folder (--bots-dir) for this Bot's workspace; a read-only check found nothing that stops it",
  rename: "not established without doing it: the start moves this Bot's workspace into the Bots folder (--bots-dir); a read-only check found nothing that stops it (same volume, write access, not into itself)",
  create: "not established without doing it: the start creates this Bot's missing workspace in the Bots folder (--bots-dir); a read-only check found nothing that stops it",
  read: "not established: this Bot's workspace or its new place lies outside the folders the checker was given to read (its id leads elsewhere), so whether it exists could not be read",
  "data-dir": "the outcome depends on --data-dir: this Bot's workspace may be moved at the start",
  relative: "the outcome depends on --data-dir and on the core's working folder: this Bot's stored workspace is a relative path",
};
async function runChild(room:Held, requested:number, archive:string, options:{demo:boolean; legacyBotsRoot:string; botsRoot:string; dataDirUnknown?: boolean}, runtime = process.execPath): Promise<Omit<Trial,"configuration"> & { unproven: { key: string; what: string; paths?: [string, string] }[] }> {
  const heap=requested || coreHeapMiB;
  if(heap<16) refuse("Il limite dello heap deve essere almeno 16 MiB.");
  // V8 counts three young semi-spaces in heap_size_limit. Pass both flags and
  // check the resulting total again inside the actual child before it starts.
  const semiSpace=Math.min(64,Math.floor(heap/12));
  const path=realpathSync(room.path);
  // The Bot roots are read, never written (the child moves nothing outside the clone).
  const reads=[path, ...[options.legacyBotsRoot, options.botsRoot].filter(root => !root.startsWith(path + sep))];
  const args=[`--max-old-space-size=${heap-3*semiSpace}`,`--max-semi-space-size=${semiSpace}`,
    "--permission","--allow-worker",...reads.map(read => `--allow-fs-read=${read}`),`--allow-fs-write=${path}`,
    join(path,"start.cjs"),join(path,archive),path,String(heap),JSON.stringify(options)];
  const child=spawn(runtime,args,{
    // ELECTRON_RUN_AS_NODE: an Electron binary named with --runtime runs as plain Node (no window).
    cwd:path, env:{HOME:path,TMPDIR:path,PATH:"",CADREGA_JOURNAL_FOLD:"0",NODE_NO_WARNINGS:"1",ELECTRON_RUN_AS_NODE:"1"},
    stdio:["ignore","ignore","pipe","pipe"],
  });
  let exhausted=false, tail="", reply="";
  child.stderr!.setEncoding("utf8").on("data",(chunk:string)=>{
    exhausted ||= /heap out of memory|reached heap limit|allocation failed.*heap/i.test(tail+chunk);
    tail=chunk.slice(-100);
  });
  const result=child.stdio[3] as import("node:stream").Readable;
  result.setEncoding("utf8").on("data",(chunk:string)=>{if(reply.length<16384) reply+=chunk;});
  const [status]=await once(child,"close");
  const receipt=reply.length>0 && reply.length<=16384 ? JSON.parse(reply):undefined;
  if(receipt?.ceilingMismatch) refuse("Verifica inconclusiva: questo Node non ha rispettato il limite dello heap richiesto.");
  if(exhausted || receipt?.exhausted)
    refuse(`Verifica inconclusiva: per avviare questo archivio il core richiede almeno lo heap disponibile (${heap} MiB). Usa --heap-mib=N.`);
  if(status!==0 || !receipt)
    refuse("Verifica inconclusiva: il processo Node di avvio non ha completato la prova.");
  console.error(`Prova di avvio con Node ${String(receipt.node ?? "?")} (${String(receipt.arch ?? "?")}, V8 ${String(receipt.v8 ?? "?")}): heap massimo ${receipt.heapMiB} MiB, picco residente ${Math.ceil(receipt.peakKiB/1024)} MiB.`);
  if (receipt.transport)
    console.error("Una risposta dell’archivio non può arrivare al core (valore annidato troppo in profondità). Il prodotto attenderebbe circa 60 s la risposta, poi l’archivio risulterebbe non disponibile e l’avvio si fermerebbe.");
  const inventory = receipt.inventory && typeof receipt.inventory.omitted === "number"
    ? { ...receipt.inventory, file: join(path, archive + ".omitted.jsonl") } : undefined;
  // The dry run's unproven steps, one a line beside the clone (a step per Bot at most).
  const unprovenFile = join(path, archive + ".unproven.jsonl");
  const unproven = typeof receipt.unproven === "number" && receipt.unproven > 0 && existsSync(unprovenFile)
    ? readFileSync(unprovenFile, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as { key: string; what: string; paths?: [string, string] }) : [];
  if (unproven.length !== (typeof receipt.unproven === "number" ? receipt.unproven : 0))
    refuse("Verifica inconclusiva: il processo Node di avvio non ha completato la prova.");
  return { error: receipt.error, inventory, unproven };
}

/** One JSON record per finding. `start` says what the product's real start did on this archive;
 * `effect` says it in words: "stops the start" for the read the start fails on, "the start
 * completes, but …" when it completes, "the start stops at another row; independently, …" for a
 * finding beside the one that stops it. */
function printRow(error: Details,kind:IssueKind="diagnosis",effect="stops the start",start:"stops"|"completes"|"unknown"="stops") {
  const field = /\bcampo ([\w.]+)/.exec(error.problem)?.[1] ?? /colonna ([\w.]+)/.exec(error.problem)?.[1] ?? "data";
  console.log(JSON.stringify({kind,effect,start,table:error.table,key:error.key,field,reason:error.problem}));
}

async function inspect(sql:DatabaseSync,_db:Database,original:DatabaseSync,all:boolean,failOnLint:boolean,start:()=>Promise<Trial>) {
  sql.exec("CREATE TEMP TABLE check_issues(t,k,p,kind,identity BLOB,effect,PRIMARY KEY(t,identity,p,kind)) WITHOUT ROWID");
  const remember=sql.prepare("INSERT OR IGNORE INTO check_issues VALUES(?,?,?,?,?,?)");
  const observe=(error:InvalidStorageRow, kind:IssueKind, effect:string) => {
    // Keys read from SQLite (and composites of them) are scalar SQL values.
    remember.run(error.table,error.key,error.problem,kind,serialize(physicalKeyOf(error)),effect);
  };
  const checkAddress=inspectAddresses(sql,error=>observe(error,"diagnosis","conflicting physical address"));
  if(all) {
    for(const phase of ["writes","reads"] as const) {
      let refusals=0;
      console.error(phase==="writes" ? "Record da cui dipendono le scritture successive:" : "Record letti su richiesta:");
      checkAllRecords(original,phase,(error,kind)=>{
        if(kind==="diagnosis") refusals++;
        observe(error,kind,kind==="lint" ? "writer lint" : phase==="writes" ? "a later write can fail" : "an on-demand read can fail");
      },(table,n)=>console.error(table,n),checkAddress);
      console.error(`Diagnosi nel passaggio: ${refusals}.`);
    }
  } else {
    for(const [table, query] of [
      ["event_ingress","SELECT sequence AS k,event_id AS owner,data FROM event_ingress"],
      ["events","SELECT seq AS k,conversation_id AS owner,data FROM events"],
    ] as const) {
      let count=0;
      const read = original.prepare(query);
      read.setReadBigInts(true);
      for (const r of read.iterate()) {
        if(++count%10000===0) console.error(table,count);
        try { checkAddress(table, Number(r.k),r.owner,storedRow(table,r.k,r.data)); }
        catch(error) { if (!(error instanceof InvalidStorageRow)) throw error; }
      }
      console.error(table,count);
    }
  }
  console.error(`Picco residente del processo di scansione: ${Math.ceil(process.resourceUsage().maxRSS/1024)} MiB.`);
  const trial=await start();
  // When the start itself depends on configuration the checker was not given, no record claims
  // what it does: the verdict is that configuration record, exit 2.
  const unknown=trial.configuration.length>0;
  const stop=unknown ? undefined : trial.error;
  // Departure B, before installation: the installed inventory as simulated by the child on the
  // archive after replay and recovery. A notice: it never changes the exit code.
  const inventory=trial.inventory;
  if (inventory && !inventory.ends) {
    console.error("L’inventario installato chiederebbe di nuovo la stessa pagina senza finire: l’avvio installato non si concluderebbe.");
    console.log(JSON.stringify({kind:"inventory-notice",effect:"the installed inventory asks for the same page again and does not end",table:"conversations",position:inventory.position}));
  }
  if (inventory?.ends) {
    console.error(`Conversazioni non visitate dall’inventario installato: ${inventory.omitted}.`);
    // Streamed from the child's file, a record a line: as many as the receipt counted.
    let printed = 0;
    if (inventory.omitted > 0 && inventory.file)
      for await (const line of createInterface({ input: createReadStream(inventory.file, { encoding: "utf8" }), crlfDelay: Infinity })) {
        if (!line) continue;
        const row = JSON.parse(line) as { key: string; position: string };
        console.log(JSON.stringify({kind:"inventory-notice",effect:"installed inventory omitted this row",table:"conversations",key:String(row.key),position:String(row.position)}));
        printed++;
      }
    if (printed !== inventory.omitted) refuse("Verifica inconclusiva: il processo Node di avvio non ha completato la prova.");
  }
  // An outcome that depends on configuration the checker was not given: its own kind, exit 2.
  for (const record of trial.configuration) console.log(JSON.stringify({kind:"configuration",...record}));
  if (stop) {
    // Once start establishes the failing read, enumerate independent syntax
    // failures for that table before printing, even in the start-only mode.
    const related = stop.table==="items" ? ["detail","SELECT id,detail AS raw FROM items WHERE status='running'"] :
      stop.table==="conversations" ? ["data","SELECT id,data AS raw FROM conversations"] : undefined;
    if (!all && related) {
      const read = original.prepare(related[1]!);
      read.setReadBigInts(true);
      for(const r of read.iterate()) {
        try { storedRow(stop.table as "items"|"conversations",r.id,r.raw,related[0]); }
        catch(error) {
          if(!(error instanceof InvalidStorageRow)) throw error;
          observe(error,"diagnosis","another row fails the same read");
        }
      }
    }
    // The worker has already formatted the one failure it returns. The scan
    // retains all physical identities, even when several have that same label.
    const match=sql.prepare("SELECT identity FROM check_issues WHERE t=? AND k=? AND kind='diagnosis' AND p=? LIMIT 1").get(stop.table,stop.key,stop.problem);
    if(match) sql.prepare("UPDATE check_issues SET effect='stops the start' WHERE t=? AND identity=? AND p=? AND kind='diagnosis'").run(stop.table,match.identity!,stop.problem);
    else remember.run(stop.table,stop.key,stop.problem,"diagnosis",serialize(null),"stops the start");
  }
  let lints=0,rejections=0;
  for(const r of sql.prepare("SELECT t,k,p,kind,effect FROM check_issues l WHERE kind<>'lint' OR NOT EXISTS(SELECT 1 FROM check_issues d WHERE d.t=l.t AND d.identity=l.identity AND d.kind='diagnosis') ORDER BY t,identity,p").iterate()){
    const kind=r.kind as IssueKind;
    printRow({table:String(r.t),key:String(r.k),problem:String(r.p)},kind,
      r.effect==="stops the start" ? String(r.effect) : (unknown ? "the start depends on the configuration; independently, " : stop ? "the start stops at another row; independently, " : "the start completes, but ")+String(r.effect),
      unknown ? "unknown" : stop ? "stops" : "completes");
    if(kind==="lint") lints++; else rejections++;
  }
  console.error(`Rilievi di lint: ${lints}.`);
  if (trial.configuration.length) {
    console.error("Verifica inconclusiva: indica la configurazione del launcher (--demo, --data-dir, --bots-dir).");
    return 2;
  }
  return rejections>0 || (failOnLint && lints>0) ? 1 : 0;
}

const [input,probe,path,dev,ino,argv]=process.argv.slice(2);
if (input && probe && path && dev && ino && argv) {
 const flags=JSON.parse(argv) as string[];
 void checkArchive(input,flags.includes("--full-copy"),probe,{path,dev:BigInt(dev),ino:BigInt(ino)},{
    all:flags.includes("--all"),allowUnboundedMigration:flags.includes("--allow-unbounded-migration"),failOnLint:flags.includes("--fail-on-lint"),
    heap:Number(flags.find(v=>v.startsWith("--heap-mib="))?.split("=")[1] ?? 0),
    config:{
      ...(flags.some(v=>v.startsWith("--demo=")) ? {demo:flags.includes("--demo=1")} : {}),
      ...(flags.some(v=>v.startsWith("--data-dir=")) ? {dataDir:flags.find(v=>v.startsWith("--data-dir="))!.slice("--data-dir=".length)} : {}),
      ...(flags.some(v=>v.startsWith("--bots-dir=")) ? {botsDir:flags.find(v=>v.startsWith("--bots-dir="))!.slice("--bots-dir=".length)} : {}),
      ...(flags.some(v=>v.startsWith("--runtime=")) ? {runtime:flags.find(v=>v.startsWith("--runtime="))!.slice("--runtime=".length)} : {}),
    },
 }).then(code=>{process.exitCode=code;});
}

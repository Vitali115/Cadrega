import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  openSync,
  writeFileSync,
  writeSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { Database } from "./database";

const dirs: string[] = [];
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "offline-copy-"));
  dirs.push(dir);
  const path = join(dir, "copy.sqlite");
  new Database(path).close();
  return { dir, path };
}
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { force: true, recursive: true });
});
const check = (path: string) =>
  spawnSync(process.execPath, ["scripts/archive-check.mjs", path], {
    encoding: "utf8",
  });
const digest = (path: string) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");

it("reports every malformed inventory row and keeps the read-only source unchanged", () => {
  const { dir, path } = fixture();
  const db = new DatabaseSync(path);
  for (const key of ["a", "b"])
    db.prepare("INSERT INTO conversations VALUES(?,?,?)").run(
      key,
      "private-invalid-content",
      1,
    );
  db.close();
  chmodSync(path, 0o400);
  const before = digest(path),
    result = check(path);
  expect(result.status, result.stderr).toBe(1);
  expect(
    result.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).key),
  ).toEqual(["a", "b"]);
  expect(result.stdout + result.stderr).not.toContain(
    "private-invalid-content",
  );
  expect(digest(path)).toBe(before);
  expect(readdirSync(dir)).toEqual(["copy.sqlite"]);
});

it("refuses a live lock, then sees a committed WAL-only error in an offline backup pair", () => {
  const { dir, path } = fixture();
  const writer = new DatabaseSync(path);
  const backup = join(dir, "dated.sqlite");
  try {
    writer.exec(
      "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; BEGIN IMMEDIATE",
    );
    expect(check(path).stderr).toContain("in uso");
    writer
      .prepare("INSERT INTO conversations VALUES(?,?,?)")
      .run("wal-row", "private-invalid-content", 1);
    writer.exec("COMMIT");
    copyFileSync(path, backup);
    copyFileSync(path + "-wal", backup + "-wal");
  } finally {
    writer.close();
  }
  const before = digest(backup + "-wal"),
    result = check(backup);
  expect(result.status, result.stderr).toBe(1);
  expect(result.stdout).toContain("wal-row");
  expect(result.stderr).toMatch(/[1-9]\d* frame di journal/);
  expect(digest(backup + "-wal")).toBe(before);
  expect(readdirSync(dir)).not.toContain("dated.sqlite-shm");
});

it("accepts a standalone quiescent copy", () => {
  const { path } = fixture(),
    result = check(path);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toBe("");
});

it("refuses a broken SQLite file without printing its bytes", () => {
  const { path } = fixture();
  const fd = openSync(path, "r+");
  try {
    writeSync(fd, Buffer.from("never-print-this"), 0, 16, 0);
  } finally {
    closeSync(fd);
  }
  const result = check(path);
  expect(result.status).toBe(2);
  expect(result.stderr).toContain("SQLite");
  expect(result.stderr + result.stdout).not.toContain("never-print-this");
});

it("names every damaged item that required recovery reads in the same chat", () => {
  const { path } = fixture();
  const archive = new Database(path);
  archive.append([
    {
      type: "conversation",
      conversation: {
        id: "chat",
        cwd: "/tmp",
        title: "Test",
        provider: "demo",
        model: "",
        state: "running",
        runId: "run",
        updatedAt: 1,
      },
    },
  ]);
  for (const id of ["first", "second"])
    archive.append([
      {
        type: "item.start",
        item: {
          id,
          conversationId: "chat",
          runId: "run",
          kind: "tool",
          title: "test",
          text: "",
          status: "running",
          provider: "demo",
        },
      },
    ]);
  archive.close();
  const sql = new DatabaseSync(path);
  sql.exec("UPDATE items SET detail='invalid'");
  sql.close();
  const result = check(path);
  expect(result.status, result.stderr).toBe(1);
  const rows = result.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(
    rows
      .filter((row) => row.table === "items")
      .map((row) => row.key)
      .sort(),
  ).toEqual(["first", "second"]);
});

it("the deep pass checks a turn older than startup's last twenty and both item columns", () => {
  const {path} = fixture();
  const db = new Database(path);
  db.append([{type:"conversation",conversation:{
    id:"c",cwd:"/tmp",title:"Test",provider:"demo",model:"",state:"idle",runId:null,updatedAt:1,createdAt:1,
  }}]);
  db.close();
  const sql = new DatabaseSync(path);
  const put = sql.prepare("INSERT INTO turns(id,conversation_id,run_id,start_seq,end_seq,status,data) VALUES(?,?,?,?,?,?,?)");
  for (let i=0; i<23; i++) {
    const id = "t" + i, runId = "r" + i;
    put.run(id,"c",runId,i+1,i+1,"completed",JSON.stringify({
      id,conversationId:"c",runId,selection:i===0 ? null : {provider:"demo"},workspace:"/tmp",providerInstanceId:"demo:default",status:"completed",native:{},
    }));
  }
  sql.prepare("INSERT INTO items(id,conversation_id,run_id,kind,title,text,status,provider,ord,seq,turn_id,detail,native) VALUES('item','c','r0','tool','','','completed','demo',1,1,'t0','private-invalid','private-invalid')").run();
  sql.close();
  expect(check(path).status).toBe(0);
  const result=spawnSync(process.execPath,["scripts/archive-check.mjs","--all",path],{encoding:"utf8"});
  expect(result.status,result.stderr).toBe(1);
  const rows=result.stdout.trim().split("\n").map(line=>JSON.parse(line));
  expect(rows).toEqual(expect.arrayContaining([
    expect.objectContaining({table:"turns",key:"t0",field:"selection"}),
    expect.objectContaining({table:"items",key:"item",field:"native"}),
    expect.objectContaining({table:"items",key:"item",field:"detail"}),
  ]));
  expect(result.stdout + result.stderr).not.toContain("private-invalid");
  expect(result.stderr).toContain("turns 23");
});

it("refuses a private backup under any ancestor that identifies an active profile", () => {
  const {dir,path} = fixture();
  const child = join(dir,"computers","fixture");
  mkdirSync(child,{recursive:true});
  writeFileSync(join(dir,"core.json"),"{}");
  const backup = join(child,"copy.sqlite");
  copyFileSync(path,backup);
  expect(check(backup).status).toBe(2);
});

it("declares the historical migration's memory cost before it runs", () => {
  const {path} = fixture();
  const db = new DatabaseSync(path);
  db.exec("PRAGMA user_version=13"); db.close();
  const bounded = check(path);
  expect(bounded.status).toBe(2);
  expect(bounded.stderr).toContain("Versione dello schema: 13");
  expect(bounded.stderr).toContain("--allow-unbounded-migration");
  const opted = spawnSync(process.execPath,["scripts/archive-check.mjs", "--allow-unbounded-migration", path],{encoding:"utf8"});
  expect(opted.status,opted.stderr).toBe(0);
});

it("separates a writer lint from a refused read and only fails lint when requested", () => {
  const {path}=fixture(), db=new Database(path);
  db.append([{type:"conversation",conversation:{id:"lint-chat",title:"Chat",cwd:"/fixture",provider:"demo",model:"",state:"idle",runId:null,updatedAt:1}}]);
  db.close();
  const sql=new DatabaseSync(path);
  sql.prepare("UPDATE conversations SET data=json_set(data,'$.inbox',json('{}')) WHERE id='lint-chat'").run();
  sql.close();
  const before=digest(path);
  for(const flag of [[],["--fail-on-lint"]]) {
    const result=spawnSync(process.execPath,["scripts/archive-check.mjs","--all",...flag,path],{encoding:"utf8"});
    expect(result.status,result.stderr).toBe(flag.length?1:0);
    const records=result.stdout.trim().split("\n").map(line=>JSON.parse(line));
    expect(records).toContainEqual(expect.objectContaining({kind:"lint",table:"conversations",key:"lint-chat",field:"inbox"}));
    expect(records.every(line=>line.kind==="lint")).toBe(true);
    expect(result.stderr).toContain("Rilievi di lint:");
  }
  expect(digest(path)).toBe(before);
});

it("makes a conflicting payload identity a diagnosis even with a cleanly opening archive", () => {
  const {path}=fixture(), sql=new DatabaseSync(path);
  sql.prepare("INSERT INTO conversations VALUES('physical',?,1)").run(JSON.stringify({id:"other",title:"X",cwd:"/fixture",updatedAt:1,provider:"demo"}));
  sql.close();
  const before=digest(path),report=check(path);
  expect(report.status,report.stderr).toBe(1);
  const rows=report.stdout.trim().split("\n").map(line=>JSON.parse(line));
  expect(rows).toContainEqual(expect.objectContaining({kind:"diagnosis",start:"completes",table:"conversations",key:"physical",reason:expect.stringContaining("identità")}));
  // The installed cursor is the payload id "other": the next page is the same row, forever (B).
  expect(rows).toContainEqual(expect.objectContaining({kind:"inventory-notice",effect:"the installed inventory asks for the same page again and does not end",table:"conversations"}));
  expect(rows).toHaveLength(2);
  expect(digest(path)).toBe(before);
});

it("names a committed event that would reproject under another owner in the deep pass", () => {
  const { path } = fixture();
  const sql = new DatabaseSync(path);
  sql.prepare("INSERT INTO events(seq,conversation_id,data) VALUES(8,?,?)").run(
    "a", JSON.stringify({ type: "conversation", conversation: { id: "b" } }),
  );
  sql.close();
  const before = digest(path);
  expect(check(path).status).toBe(1);
  const deep = spawnSync(process.execPath, ["scripts/archive-check.mjs", "--all", path], { encoding: "utf8" });
  expect(deep.status, deep.stderr).toBe(1);
  const rows = deep.stdout.trim().split("\n").map(line => JSON.parse(line));
  expect(rows).toContainEqual(expect.objectContaining({ kind: "diagnosis", table: "events", key: "8", reason: expect.stringContaining("identità") }));
  expect(digest(path)).toBe(before);
});

it("reports the pending address and a committed event depending on a conflicting record", () => {
  const {path} = fixture(), sql = new DatabaseSync(path);
  const chat = {id:"victim",title:"private title",updatedAt:1,provider:"demo",cwd:"/fixture"};
  sql.prepare("INSERT INTO conversations VALUES(?,?,1)").run("source",JSON.stringify(chat));
  const event = {type:"conversation",eventId:"copied",conversation:{...chat,id:"source"}};
  sql.prepare("INSERT INTO event_ingress(event_id,data) VALUES(?,?)").run("physical",JSON.stringify(event));
  sql.prepare("INSERT INTO events(seq,conversation_id,data) VALUES(9,?,?)").run("source",JSON.stringify(event));
  sql.close();
  const before=digest(path);
  const result=spawnSync(process.execPath,["scripts/archive-check.mjs","--all",path],{encoding:"utf8"});
  expect(result.status).toBe(1);
  const rows=result.stdout.trim().split("\n").map(line=>JSON.parse(line));
  for (const table of ["event_ingress","events"]) expect(rows).toContainEqual(expect.objectContaining({
    kind:"diagnosis",table,reason:expect.stringMatching(/conversations.*altra identità/),
  }));
  expect(rows).toContainEqual(expect.objectContaining({table:"event_ingress",reason:expect.stringMatching(/proiezione.*altra riga/)}));
  expect(result.stdout).not.toContain(chat.title);
  expect(digest(path)).toBe(before);
});

it("fails the startup-only pass at the first use of an unreadable turn selection", () => {
  const {path} = fixture(), sql = new DatabaseSync(path);
  sql.prepare("INSERT INTO conversations VALUES(?,?,1)").run("c",JSON.stringify({id:"c",cwd:"/fixture",title:"",updatedAt:1,provider:"demo"}));
  sql.prepare("INSERT INTO turns(id,conversation_id,run_id,status,start_seq,end_seq,data) VALUES('turn','c','run','completed',1,2,?)")
    .run(JSON.stringify({id:"turn",runId:"run",conversationId:"c",status:"completed",selection:null}));
  sql.close();
  const report = check(path);
  expect(report.status,report.stderr).toBe(1);
  expect(report.stdout.trim().split("\n").map(line=>JSON.parse(line))).toContainEqual(expect.objectContaining({
    kind:"diagnosis",table:"turns",key:"turn",reason:expect.stringContaining("selection"),
  }));
});

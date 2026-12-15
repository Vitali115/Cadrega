import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import type {DatabaseSync} from "node:sqlite";
import {it,expect,vi} from "vitest";
import {Database} from "./database";
import {archiveRecords} from "./archive-records";
import {storageReplyFailure} from "./errors";
// @ts-expect-error The installed recorder seeds these tables using the product writers.
import {readTrial} from "../../../scripts/archive-oracle/trials.mjs";

it("never echoes content from a persisted column through a named worker error, startup log or checker report",()=>{
  const dir=mkdtempSync(join(tmpdir(),"private-row-test-")),file=join(dir,"copy.sqlite");
  const dest=new Database(file), sql=(dest as unknown as {db:DatabaseSync}).db;
  const log=vi.spyOn(console,"error").mockImplementation(()=>{});
  const marker="ZZ_stored_payload_private_marker";
  const raw='{"id":"'+marker+'","text":"'+marker+'",';
  try {
    for(const [table,record] of Object.entries(archiveRecords)){
      const cols=new Set([...record.reads,...record.writes]);
      for(const col of cols){
        const source=new Database(":memory:");
        try {
          const read=readTrial(source,table+"."+col,raw);
          try { read(); } catch(error) {
            expect(JSON.stringify(storageReplyFailure(error))).not.toContain(marker);
            expect(String(error)).not.toContain(marker);
          }
          const one=(source as unknown as {db:DatabaseSync}).db.prepare(`SELECT * FROM ${table} WHERE ${col}=? LIMIT 1`).get(raw)!;
          expect(one).toBeTruthy();
          const names=Object.keys(one);
          sql.prepare(`INSERT OR REPLACE INTO ${table}(${names.join(",")}) VALUES(${names.map(()=>"?").join(",")})`).run(...names.map(n=>cols.has(n)?raw:one[n]!));
        } finally { source.close(); }
      }
    }
    dest.close();
    const check=spawnSync(process.execPath,["scripts/archive-check.mjs","--all","--full-copy",file],{encoding:"utf8"});
    expect(check.status,check.stderr).toBe(1);
    expect(check.stdout+check.stderr+log.mock.calls.map(String).join()).not.toContain(marker);
    const rows=check.stdout.trim().split("\n").map(line=>JSON.parse(line));
    expect(new Set(rows.map(r=>r.table))).toEqual(new Set(Object.keys(archiveRecords)));
    expect(rows.filter(r=>r.effect==="stops the start")).toHaveLength(1);
  } finally { if(sql.isOpen) dest.close();log.mockRestore();rmSync(dir,{recursive:true,force:true}); }
});

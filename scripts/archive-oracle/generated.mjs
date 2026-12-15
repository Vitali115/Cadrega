// Fixed seeds feed the recorder, the installed bundle and the candidate the very same SQLite file.
import { pairlessRow, withoutPair } from "./wire4.mjs";
import { createHash, randomUUID } from "node:crypto";
import { serialize } from "node:v8";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

export const countFamilies=18;
const marker="zz_copied_content_marker";
export {marker};
const chat=id=>({id,title:"test",model:"",provider:"demo",createdAt:1,updatedAt:1,cwd:"/fixture",state:"idle",runId:null});
const bytes=value=>createHash("sha256").update(serialize(value)).digest("hex");
/**
 * A value as a typed text: every type apart (undefined, a hole, -0, a BigInt, bytes), keys in their
 * order, a function of the values alone. V8's serialization is not: one number can be written as an
 * integer or as a double by how it was made (the archive reviewer's seed 88: one changed digest of
 * held chats equal as JSON and as typed text). The recorded oracle keeps V8's digest, made once per
 * archive early in a process; a comparison of starts within one process takes this one (`typed`).
 */
export function typedText(value) {
  const open = new Set();
  const walk = (v) => {
    if (v === undefined) return "u";
    if (v === null) return "n";
    switch (typeof v) {
      case "boolean": return v ? "t" : "f";
      case "number": return Object.is(v, -0) ? "d-0" : "d" + String(v);
      case "bigint": return "b" + v.toString();
      case "string": return "s" + JSON.stringify(v);
      case "object": break;
      default: return "?" + typeof v;
    }
    if (open.has(v)) return "cycle";
    open.add(v);
    try {
      if (ArrayBuffer.isView(v)) return "x" + Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("hex");
      if (Array.isArray(v)) { const out = []; for (let i = 0; i < v.length; i++) out.push(i in v ? walk(v[i]) : "hole"); return "[" + out.join(",") + "]"; }
      if (v instanceof Map) return "M[" + [...v].map(([k, x]) => walk(k) + ":" + walk(x)).join(",") + "]";
      if (v instanceof Set) return "S[" + [...v].map(walk).join(",") + "]";
      if (v instanceof Date) return "D" + v.getTime();
      return (Object.getPrototypeOf(v) === null ? "o" : "") + "{" + Object.keys(v).map((k) => JSON.stringify(k) + ":" + walk(v[k])).join(",") + "}";
    } finally { open.delete(v); }
  };
  return walk(value);
}
const typedBytes=value=>createHash("sha256").update(typedText(value)).digest("hex");
function stamp(sql, typed=false) {
  const hash=createHash("sha256");
  for(const t of sql.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").iterate()) {
    hash.update(t.name);
    const order=sql.prepare("SELECT name FROM pragma_table_info(?) WHERE pk>0 ORDER BY pk").all(t.name).map(c=>'"'+c.name+'"').join(",") || "rowid";
    const read=sql.prepare('SELECT * FROM "'+t.name+'" ORDER BY '+order);
    read.setReadBigInts(true);
    // Wire 4's declared departure (wire4.mjs): a chat's record is compared without its pair.
    for(const r of read.iterate())
      hash.update(typed ? typedText(Object.entries(pairlessRow(r))) : serialize(Object.entries(pairlessRow(r))));
  }
  return hash.digest("hex");
}

export function makeInput(Db,seed,index) {
  let n=seed>>>0;
  const rand=()=> (n=(Math.imul(1664525,n)+1013904223)>>>0);
  const folder=mkdtempSync(join(tmpdir(),"archive-read-parity-"));
  const source=join(folder,"source.sqlite"), db=new Db(source);
  const sql=db.db, k=index%countFamilies, key="row-"+(rand()%99999);
  let bad=null;
  const put=(physical,data)=>sql.prepare("INSERT INTO conversations VALUES(?,?,1)").run(physical, typeof data==="string"?data:JSON.stringify(data));
  const turn=(id,data)=>sql.prepare("INSERT INTO turns(id,conversation_id,run_id,status,start_seq,end_seq,data) VALUES(?,?,'r','completed',1,1,?)").run(id,key,data);
  const first=data=>sql.prepare("INSERT INTO events(conversation_id,event_id,data) VALUES(?,'first',?)").run(key,data);
  try {
    if(k===0||k===1||k===2||k===3) {
      const c={...chat(key),createdAt:k===0 ? null : undefined};
      put(key,c);
      first(k===0?"{bad":k===1?"{conversation:{updatedAt:12,},}":k===2?'{"conversation":{"updatedAt":31,"updatedAt":29}}':'{"conversation":{"updatedAt":1e400}}');
      if(!k) bad=["events","1"];
    } else if(k===4||k===5) {
      const nested=k===4?'['.repeat(12000)+'0'+']'.repeat(12000):'{"x":'.repeat(12000)+'0'+'}'.repeat(12000);
      put(key,JSON.stringify(chat(key)).slice(0,-1)+',"unused":'+nested+'}');
      bad=["conversations",key];
    } else if(k===6||k===7) {
      const name=k===6?"event_ingress":"outbox";
      const stmt=sql.prepare(k===6?"INSERT INTO event_ingress(sequence,event_id,data) VALUES(?,?,?)":"INSERT INTO outbox(id,state,data) VALUES(?,'sending',?)");
      for(const [i,value] of [rand()%2?"null":"4","{"+marker,"["].entries())
        if(k===6)stmt.run(i,i===0?"zero":"event"+i,value);
        else stmt.run(key+i,value);
      bad=[name,k===6?"1":key+"1"];
    } else if(k===8||k===9) {
      put(key,chat(key));
      turn(key+"-turn",k===8?"42":JSON.stringify({id:marker,conversationId:key,selection:null,unused:marker}));
      bad=["turns",key+"-turn"];
    } else if(k===10) {
      put(key,{...chat(key),cwd:7});
      sql.prepare("INSERT INTO turns(id,conversation_id,run_id,status,start_seq,end_seq,session_binding_id,data) VALUES('turn',?,'r','interrupted',1,1,'binding',?)").run(key,JSON.stringify({id:"turn",conversationId:key,runId:"r",status:"interrupted",selection:{provider:"demo"},workspace:"/fixture",providerInstanceId:"demo:default",sessionBindingId:"binding",native:{}}));
      sql.prepare("INSERT INTO session_bindings VALUES('binding',?,'demo','demo:default','/fixture',1,1,?)").run(key,JSON.stringify({bindingId:"binding",conversationId:key}));
      bad=["conversations",key];
    } else if(k===11||k===12||k===13) {
      for(let i=0;i<257;i++) {
        const id="c"+String(i).padStart(3,"0");
        const physical=k===11? id : k===12?Uint8Array.of(i>>>8,i&255):null;
        put(physical,chat(i===255&&k===11?"zz_forward":id));
      }
    } else if(k===14) {
      // No column affinity: SQLite really stores each of its five classes.
      sql.exec("DROP TABLE conversations; CREATE TABLE conversations(id PRIMARY KEY,data TEXT NOT NULL,updated_at INTEGER NOT NULL)");
      for(const [i,v] of [null,-191,3.75,"alpha",Uint8Array.of(65,0,66)].entries()) put(v,chat("physical-"+i));
    } else if(k===15) {
      const raw=["1e400","-1e400","1e-400","9007199254740993","-0"][rand()%5];
      put(key,JSON.stringify(chat(key)).slice(0,-1)+',"id":'+raw+',"duplicates":1,"duplicates":2}');
    } else if (k===16) {
      put(key,JSON.stringify(chat(key)).slice(0,-1)+',"unused":{"__proto__":1,"constructor":2,"toJSON":"'+marker+'","large":"'+'a'.repeat(8000+rand()%70000)+'"}}');
    } else {
      put(key,{...chat(key),id:marker});
      turn("physical-turn","{"+marker);
      sql.prepare("UPDATE turns SET conversation_id=?").run(marker);
    }
  } finally {db.close();}
  return {source,folder,bad,index:k,clean:()=>rmSync(folder,{recursive:true,force:true})};
}

export async function startTrial(Db,Product,input,physicalReference=false,typed=false) {
  const path=join(input.folder,randomUUID()+".sqlite");
  copyFileSync(input.source,path);
  const db=new Db(path);
  const sql=db.db,cursors=new Set();
  let offset=0;
  let phase="ingress",lastRead,engine, status="completed", diagnosis, repeated=false;
  const storage={};
  for(const method of ["inventoryPage","append","questions","outbox","turns","session","executions","forkOperation","page",...(typeof db.locate==="function"?["locate"]:[])]) {
    storage[method]=async (...args)=>{
      if(method==="inventoryPage" && physicalReference) {
        // Installed SQL hydration and Engine consumption with a deliberately independent
        // physical traversal. OFFSET is safe on the unchanged differential input.
        const rows=db.conversationRows("ORDER BY c.id,c.rowid LIMIT 256 OFFSET ?",offset);
        offset+=rows.length;
        return rows;
      }
      if(method==="inventoryPage") {
        const raw=args[0], cursor=raw && typeof raw==="object" ? raw.after : raw;
        const token=bytes(cursor);
        if(cursors.has(token)) {repeated=true;throw new Error("repeated physical page");}
        cursors.add(token);
      }
      try {return db[method](...args);}
      catch(error){lastRead={method,error};throw error;}
    };
  }
  let recovered;
  try {
    db.replayIngress(false); phase="recovery";db.recover(); phase="engine";
    engine=new Product(storage,{}, {defaultCwd:"/fixture"});
    await engine.init();
    // Wire 4's declared departure (wire4.mjs): a chat's record is compared without its pair.
    recovered=(typed?typedBytes:bytes)([...engine.conversations].map(([id,c])=>[id,withoutPair(c)]));
  } catch(error) {
    status=repeated?"repeated page":"threw";
    if(lastRead?.error===error) phase=lastRead.method;
    if(error.details) diagnosis=error.details;
  }
  const after=stamp(sql,typed);
  try {await engine?.close();} finally{db.close();}
  return {status,phase,after,recovered,...(diagnosis?{diagnosis}:{})};
}

export async function recordSeeds(Db,Engine,seed,count) {
  const records=[];
  for(let i=0;i<count;i++) {
    const input=makeInput(Db,seed+i*17,i);
    try {
      const base=await startTrial(Db,Engine,input);
      if ([11,12,13,14,15].includes(input.index)) base.physicalReference=await startTrial(Db,Engine,input,true);
      records.push(base);
    } finally {input.clean();}
  }
  return records;
}

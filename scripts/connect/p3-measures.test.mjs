import assert from "node:assert/strict";
import { test } from "node:test";
import { readP3, summarizeP3 } from "./p3-measures.mjs";

test("first changed input in the chosen field, including cold starts and interrupted choices", () => {
  const dest = "P".repeat(43) + "/chat/same";
  const choice = {v:1, event:"choice", seq:2, at_ms:100, from:"same", to:dest, ready:{page:true}, preview_ready:{page:false}};
  const remote = {v:1, event:"input", at_ms:110.5, wall_ms:110, field:dest, front:dest, shown:true};
  const rows = [remote, {event:"drop", at_ms:102}, choice, {event:"attempt", at_ms:101}, {event:"attempt", at_ms:110}];
  const result = summarizeP3(rows).choices[0];
  assert.equal(result.route, "local-computer-cold");
  assert.equal(result.first_input_ms, 10.5);
  assert.deepEqual([result.attempts, result.drops, result.inputs], [2,1,1]);
  assert.equal(result.status, "entered");
  assert.equal(summarizeP3([...rows, {...remote, field:"same"}]).choices[0].status, "wrong-field");
  assert.equal(summarizeP3([choice, {...remote, wall_ms:600}]).choices[0].status, "clock");
  assert.equal(summarizeP3([choice, {event:"motion", motion:"open", at_ms:104}, remote]).choices[0].status, "superseded");
  assert.equal(summarizeP3(rows, 105).choices[0].status, "no-input");
});

test("paint intervals use contemporary measured periods and preserve interruptions", () => {
  const start = {v:1, event:"motion", seq:1, motion:"open", at_ms:10};
  const end = {v:1, event:"motion-end", seq:1, first_move_us:8400, status:"interrupted",
    paints:[[100,null],[8400,8300],[25100,8350],[50100,null]]};
  const rows = readP3(["other", ...[start,end].map(row => "helper: p3.measure " + JSON.stringify(row))].join("\n"));
  const [motion] = summarizeP3(rows).motions;
  assert.equal(motion.status, "interrupted");
  assert.equal(motion.frames, 4);
  assert.equal(motion.first_move_us, 8400);
  assert.deepEqual(motion.gap_us, {p50:16700,p95:25000,max:25000});
  assert.deepEqual(motion.gap_over_period, {p50:1,p95:2,max:2});
  assert.equal(motion.missing_period, 1);
  assert.equal(summarizeP3([start]).motions[0].status, "unfinished");
});

test("intact measurements survive neighbouring broken records, even mid-line and twice on a line", () => {
  const row = x => "p3.measure " + JSON.stringify({v:1, ...x});
  const start = {event:"motion", seq:1, motion:"open", at_ms:5};
  const choice = n => ({event:"choice", seq:n, at_ms:n*10, from:"a", to:"b", ready:{page:true}});
  const input = n => ({event:"input", at_ms:n, wall_ms:n, field:"b", front:"b", shown:true});
  const log = [
    "other { diagnostic " + row(start) + " trailing output }",
    'p3.measure {"v":1,"event":"motion-end","seq":1,"paints":[[0,',
    row(choice(2)),
    'p3.measure {"v":1,"event":"choice","seq":3,"at_ms":other process',
    row(input(31)),
    'p3.measure {"v":1,"event":"drop","at_ms":34.1bad ' + row(choice(4)) + row(input(41)),
    'unrelated prefix ' + row({event:"drop", at_ms:42, gesture:'a brace } and quote " in a string'}),
    'p3.measure {"v":1,"event":"motion","seq":5,"motion":"cross","other":interrupted',
    row({event:"attempt", at_ms:60}),
  ].join("\n");
  const rows = readP3(log);
  assert.equal(rows.length,7);
  const result = summarizeP3(rows);
  assert.equal(result.spezzate,4);
  assert.deepEqual(result.non_viste.map(e => [e.line,e.event,e.seq]), [
    [2,"motion-end",1], [4,"choice",3], [6,"drop",undefined], [8,"motion",5],
  ]);
  assert.equal(result.motions[0].status,"unobserved");
  assert.deepEqual(result.choices.map(c => [c.seq,c.status,c.first_input_ms]), [
    [2,"superseded",null], [4,"entered",1],
  ]);
});

test("a damaged shape and an unidentifiable record are reported without exposing their payloads", () => {
  const raw = "unrelated-log-fragment";
  const rows = readP3('p3.measure {"v":1,"event":"choice","seq":1}\n' +
    "p3.measure {" + raw + '\np3.measure {"v":1,"event":"attempt","at_ms":7}');
  const result = summarizeP3(rows);
  assert.equal(rows.length,1);
  assert.deepEqual(result.non_viste.map(r => r.event),["choice","unknown"]);
  assert.equal(JSON.stringify(result).includes(raw),false);
});

test("wheel diagnostics preserve neighbouring choices and their first letter", () => {
  const stages = ["aim","synthetic","shell","gesture","step"];
  const log = stages.map((stage,i) => "p3.measure " + JSON.stringify({v:1,event:"wheel",at_ms:i,stage,data:{}})).join("\n");
  const rows = readP3(log);
  assert.deepEqual(rows.map(r => r.stage), stages);
  assert.equal(summarizeP3(rows).spezzate,0);
});

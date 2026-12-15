import assert from "node:assert/strict";
import test from "node:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { observeWindow } from "./p3-scenes.mjs";
import { jobRadioToPress, jobSettingsHome, needsReversePair, ownedSettingsPage } from "./t4-job-settings.mjs";
import { runWorkPageScenes, stoppedOnPage, workPageFor } from "./t4-work-scenes.mjs";

const pin = "K".repeat(43), remote = pin + "/chat/same", paired = "composer@" + pin;
const label = "t4-lavoro-fasce-ritorno";
const measure = (page, kind, bandGeneration) => ({label, page, kind, bandGeneration, bands:[], delegations:[], chips:[]});

test("enabling jobs and restoring them aim at the unchecked radio in this Computer's jobs group", () => {
  const group = '[data-setting="computer-jobs-from-others"]';
  const auto = '[role="radio"][data-jobs-option="auto"]', off = '[role="radio"][data-jobs-option="off"]';
  assert.equal(jobRadioToPress(false,true), group + ':has(' + auto + '[aria-checked="false"]) ' + auto + '[aria-checked="false"]:enabled');
  assert.equal(jobRadioToPress(true,false), group + ':has(' + auto + '[aria-checked="true"]) ' + off + '[aria-checked="false"]:enabled');
  for (const initial of [true,false]) assert.equal(jobRadioToPress(initial,initial),null);
});

test("the two confirmed stops belong to the armed subjects even after the link releases the Computer", () => {
  const subjects = [{id:"red",since:10},{id:"green",since:20}];
  const rows = subjects.map(s => ({...s, targetPin:pin, phase:"stopped", since:s.since + 1, stopAsked:false, reach:"unknown"}));
  assert.ok(stoppedOnPage(subjects,pin,rows));
  assert.ok(stoppedOnPage(subjects,pin,rows.map(row => ({...row, reach:"reachable"}))));
  assert.equal(stoppedOnPage(subjects,pin,[rows[0],rows[0]]),false);
  for (const patch of [{targetPin:"elsewhere"}, {phase:"working"}, {since:20}, {stopAsked:true}]) {
    assert.equal(stoppedOnPage(subjects,pin,[rows[0],{...rows[1],...patch}]),false);
  }
});

test("the matching Settings are identified by the public pairing at both ends, even for equal names", () => {
  const a = {pin:"A".repeat(43), bridge:"ws://127.0.0.1:5101"};
  const b = {pin:"B".repeat(43), bridge:"ws://127.0.0.1:5102"};
  const homes = {a,b};
  const laptop = {name:"Same", bridge:a.bridge, kept:[b.pin], visitors:[]};
  const studio = {name:"Same", bridge:b.bridge, kept:[], visitors:[a.pin]};
  assert.equal(jobSettingsHome(laptop,homes),a.pin);
  assert.equal(jobSettingsHome(studio,homes),b.pin);
  assert.equal(jobSettingsHome({...laptop,visitors:[b.pin]},homes),a.pin);
  assert.equal(jobSettingsHome({...studio,kept:[a.pin]},homes),b.pin);
  assert.equal(jobSettingsHome({...studio,bridge:a.bridge},homes),undefined);
  assert.equal(jobSettingsHome({...studio,visitors:[]},homes),undefined);
  assert.equal(jobSettingsHome({...laptop,kept:[b.pin,a.pin]},homes),undefined);
  assert.equal(jobSettingsHome(studio,{a,b:{...b,pin:a.pin}}),undefined);
});

test("a listener changing owner after opening Settings cannot receive the next click", async () => {
  const order = [];
  let ours = true;
  const page = ownedSettingsPage({click:(x,y)=>order.push([x,y])}, async () => { order.push("identity"); },
    () => { order.push("listener"); return ours; });
  await page.click(5,8);
  ours = false;
  await assert.rejects(page.click(9,2));
  assert.deepEqual(order,["listener","identity","listener",[5,8],"listener"]);
  let ownerChecks = 0;
  const changed = ownedSettingsPage({click:()=>assert.fail("listener changed during identity read")}, async () => {}, () => ++ownerChecks === 1);
  await assert.rejects(changed.click(1,1));
  const typed = [];
  const pairing = ownedSettingsPage({send:method=>typed.push(method)},async () => {},() => ours);
  await assert.rejects(pairing.send("Input.insertText",{}));
  ours = true;
  await pairing.send("Input.insertText",{});
  assert.deepEqual(typed,["Input.insertText"]);
  const wrong = ownedSettingsPage({click:()=>assert.fail("wrong profile clicked")}, async () => { throw Error("wrong profile"); }, () => ours);
  await assert.rejects(wrong.click(1,1),/wrong profile/);
});

test("only a missing reverse pairing is made; a pre-existing half is never overwritten", () => {
  const homes = {a:{pin:"A",bridge:"portatile"},b:{pin:"B",bridge:"studio"}};
  const laptop = {bridge:"portatile",kept:["B"],visitors:[]}, studio = {bridge:"studio",kept:[],visitors:["A"]};
  const trusting = {...laptop,visitors:["B"]}, keeping = {...studio,kept:["A"]};
  assert.equal(needsReversePair(laptop,studio,homes),true);
  assert.equal(needsReversePair(trusting,keeping,homes),false);
  for (const [here,there] of [[trusting,studio],[laptop,keeping],[studio,laptop]]) {
    assert.throws(()=>needsReversePair(here,there,homes));
  }
});

test("two physical composers, including a late reply from a previous helper, keep independent observations", () => {
  const dir = mkdtempSync(join(tmpdir(),"t4-work-watch-"));
  let window;
  try {
    const log = join(dir,"window.log");
    writeFileSync(log,"");
    window = observeWindow(log);
    const parent = measure("composer#1","composer",14), child = measure(paired + "#2","composer-remote",29);
    const old = measure(paired + "#1","composer-remote",12);
    for (const p of [parent,child,old]) appendFileSync(log,"t4.work-page " + JSON.stringify(p) + "\n");
    for (const p of [parent,child,old]) assert.deepEqual(window.get("t4.work-page/" + p.page,label),p);
    assert.equal(window.get("t4.work-page/" + paired + "#3",label),undefined);
  } finally { window?.close(); rmSync(dir,{recursive:true,force:true}); }
});

test("equal chat ids do not stand for one another across Computers, visits or a band's A to B to A", () => {
  const t4 = {workPages:{[paired]:{page:paired,life:7,wire:2,exposure:3,band:14}},
    references:{[paired]:{exposure:3,sources:[remote]}}};
  const shell = {label,front:"same",t4}, current = measure(paired+"#2","composer-remote",14);
  assert.equal(workPageFor(shell,current,"same",paired,[remote]),true);
  assert.equal(workPageFor(shell,current,"same",paired,["same"]),false);
  for (const patch of [{bandGeneration:12},{page:paired+"#1"},{kind:"composer"},{label:"previous"}]) {
    assert.equal(workPageFor(shell,{...current,...patch},"same",paired,[remote]),false);
  }
  assert.equal(workPageFor({...shell,open:true},current,"same",paired,[remote]),false);
  t4.references[paired].exposure++;
  assert.equal(workPageFor(shell,current,"same",paired,[remote]),false);
});

test("only the scenarios that request jobs enable them on their destination and every aim belongs to a named watch in this suite", async () => {
  const names = [];
  await runWorkPageScenes(async (name, count, build) => {
    assert.equal(count,1);
    names.push(name);
    const spec = build({local:["here"],remote:[remote],watch:x=>"p3-watch "+name+"-"+x,
      hit:x=>"p3-hit "+name+"-"+x,gate:x=>"/fixture/"+x});
    const rpc = async c => c.method === "bot.create" ? {id:"writer",bot:{display:"messages"}} : {};
    await spec.prepareProjects?.({here:rpc,there:rpc});
    assert.equal(spec.workPages,true);
    assert.equal(spec.jobHome,["t4-lavoro-fasce","t4-lavoro-arresto"].includes(name) ? "Studio" : name === "t4-lavoro-inverso" ? "Portatile" : undefined);
    const watches = spec.steps.filter(s=>s.startsWith("p3-watch "));
    assert.ok(watches.length >= 5 && watches.length === new Set(watches).size);
    for (const step of spec.steps) {
      assert.doesNotMatch(step,/\b(?:cmd-[cvx]|copy|paste|cut|pbcopy|pbpaste|screencapture)\b/i);
      if (step.startsWith("p3-hit ")) assert.ok(step.slice(7).startsWith(name+"-"));
    }
  });
  assert.deepEqual(names,["t4-lavoro-fasce","t4-lavoro-inverso","t4-lavoro-arresto","t4-riferimenti-coda","t4-riferimenti-messaggio"]);
});

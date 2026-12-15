import assert from "node:assert/strict";
import test from "node:test";
import { readPlacement } from "./chat-doppia-check.mjs";

const front = "window active false, transcript text, focus pages, keyboard composer:side, timeline selection none (sidebar's edge at 300, divider at -, ";
const placed = "at 300,700 1150x150 o1.00 sent 1150x150 drawn 1150x150 ready true context 12 resting false";
const fields = new Map([["composer:side", 'no focus, active textarea.composer-input [3,3] of 3 "abc", selection 0 ""']]);

test("reads the card and parent timeline separately from the native side timeline", () => {
  const control = readPlacement(front + "timeline 300..1410, side timeline -, floating card 500,400 600×480)",
    "composer: " + placed + "; composer:side: unplaced", fields);
  assert.equal(control.card, true);
  assert.equal(control.mainTimeline, true);
  assert.equal(control.sideTimeline, null);
  assert.deepEqual(control.composers, ["composer"]);

  const side = readPlacement(front + "timeline -, side timeline side-conversation 300..1450)",
    "composer: unplaced; composer:side: " + placed, fields);
  assert.equal(side.card, false);
  assert.equal(side.mainTimeline, false);
  assert.equal(side.sideTimeline, "side-conversation");
  assert.equal(side.keyboard, "composer:side");
  assert.deepEqual(side.composers, ["composer:side"]);
  assert.equal(side.ready("composer:side"), true);
  assert.equal(side.draft("composer:side"), "abc");
  assert.equal(side.draft("composer"), undefined);
});

test("recognizes a placed Subagenti tab before its renderer has a frame", () => {
  const say = front + "timeline -, side timeline -, floating card 637,878 791×51)";
  const tab = "tab:agents";
  const tool = "at 403,50 1061x897 o1.00 sent 1061x897 drawn - ready false context 0 resting false";
  const read = (surface) => readPlacement(say, "composer: " + placed + "; " + tab + ": " + surface, fields);

  const control = read(tool);
  assert.equal(control.card, true);
  assert.equal(control.mainTimeline, false);
  assert.equal(control.sideTimeline, null);
  assert.equal(control.placed(tab), true);
  assert.equal(control.ready(tab), false);
  assert.equal(control.placed("tab:different"), false);
  assert.equal(control.ready("composer"), true);
  assert.equal(read("unplaced").placed(tab), false);
  assert.equal(read(tool.replace("1061x897", "0x897")).placed(tab), false);
  assert.equal(read(tool.replace("o1.00", "o0.00")).placed(tab), false);
});

test("missing telemetry, duplicate composers and a truncated draft cannot satisfy the side assertion", () => {
  const withoutTelemetry = readPlacement(front + "timeline -)", "composer:side: " + placed, new Map());
  assert.equal(withoutTelemetry.sideTimeline, undefined);

  const duplicate = readPlacement(front + "timeline -, side timeline side-conversation 300..300)",
    "composer: " + placed + "; composer:side: " + placed + "; chat:parent: " + placed,
    new Map([["composer:side", 'no focus, active textarea.composer-input [4,4] of 4 "abc"']]));
  assert.equal(duplicate.sideTimeline, undefined);
  assert.deepEqual(duplicate.composers, ["composer", "composer:side"]);
  assert.equal(duplicate.webChat, true);
  assert.equal(duplicate.draft("composer:side"), undefined);
});

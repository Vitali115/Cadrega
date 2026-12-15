import assert from "node:assert/strict";
import { botPictures, panelPictures } from "./bot-pictures.mjs";
import test from "node:test";
import { botFieldDigest, botPageFor, runBotPageScenes } from "./t4-bot-scenes.mjs";

const pin = "K".repeat(43);

test("the field digest reads both bytes of each UTF-16 unit, including marked and astral text", () => {
  assert.equal(botFieldDigest("Adaè"), "d9d0a5c9");
  assert.equal(botFieldDigest("e\u0301"), "d8334d50");
  assert.equal(botFieldDigest("é"), "59fb6f0c");
  assert.equal(botFieldDigest("🟢"), "b677c08b");
});

test("a sample must belong to the same open visit, wire, kind, and Computer", () => {
  for (const [on, kind, page] of [[null, "overlay", "overlay"], [pin, "bot-create", "bot-create@" + pin + "/4"]]) {
    const form = { on, visit: 4, page, wire: 2, exposed: true };
    const s = { front: "same", t4: { form, botPage: { page, wire: 2, life: 17, exposure: 4 } } };
    const p = { page: page + "#2", kind, dialog: { visit: 4, computer: on } };
    assert.ok(botPageFor(s, p, "same", kind));
    assert.equal(botPageFor({ ...s, pending: "another" }, p, "same", kind), false);
    assert.equal(botPageFor(s, { ...p, page: page + "#1" }, "same", kind), false);
    assert.equal(botPageFor(s, { ...p, dialog: { visit: 2, computer: on } }, "same", kind), false);
    assert.equal(botPageFor(s, { ...p, dialog: { visit: 4, computer: on ? null : pin } }, "same", kind), false);
    assert.equal(botPageFor(s, p, pin + "/chat/same", kind), false);
    assert.equal(botPageFor(s, p, "same", kind === "overlay" ? "bot-create" : "overlay"), false);
    form.exposed = false;
    assert.equal(botPageFor(s, p, "same", kind), false);
  }
});

test("the Bot panel sample comes from the shown document of this chat and Computer", () => {
  const front = pin + "/chat/same", page = "tab@" + pin + "/same/bot";
  const shell = { front, t4: { botPage: { page, life: 6, wire: 1, exposure: 3 } } };
  const report = { kind: "bot", page: page + "#1", panel: { chat: "same", sight: "shown", settings: [12, 8] } };
  assert.ok(botPageFor(shell, report, front, "bot"));
  assert.equal(botPageFor(shell, { ...report, panel: { ...report.panel, chat: "other" } }, front, "bot"), false);
  assert.equal(botPageFor(shell, { ...report, panel: { ...report.panel, sight: "parked" } }, front, "bot"), false);
  assert.equal(botPageFor(shell, { ...report, page: page + "#2" }, front, "bot"), false);
  const other = "L".repeat(43) + "/chat/same";
  assert.equal(botPageFor({ ...shell, front: other }, report, other, "bot"), false);
});

test("each Bot scene uses its own numbered watches and keeps clipboard commands out", async () => {
  const all = [];
  const pictures = botPictures("/scratch", "/evidence", panelPictures);
  await runBotPageScenes(async (name, count, build) => {
    assert.equal(count, 1);
    const spec = build({ local: ["here"], remote: [pin + "/chat/studio"],
      watch: label => "p3-watch " + name + "-" + label, hit: label => "p3-hit " + name + "-" + label, gate: x => "/fixture/" + x });
    const rpc = async command => command.method === "bot.create" ? { id: "same", bot: command.profile } : {};
    await spec.prepareProjects({ here: rpc, there: rpc });
    assert.equal(spec.botPages, true);
    const watches = spec.steps.filter(step => step.startsWith("p3-watch "));
    assert.ok(watches.length > 4 && watches.length === new Set(watches).size);
    if (name === "t4-bot-pannello") {
      const chat = spec.steps.indexOf("p3-watch " + name + "-chat");
      assert.deepEqual(spec.steps.slice(chat + 1, chat + 14), [
        "p3-watch " + name + "-foto-davanti", "wait 600", "picture /scratch/bot-davanti.png",
        "press bot-pill:" + pin + "/chat/same", "p3-watch " + name + "-pannello", "wait 600", "picture /scratch/bot-pannello.png",
        "p3-hit " + name + "-impostazioni", "p3-watch " + name + "-profilo", "wait 600", "picture /scratch/bot-impostazioni.png",
        "p3-hit " + name + "-nome", "key cmd-a",
      ]);
    } else assert.ok(!spec.steps.some(step => step.startsWith("picture ")));
    // These scenes lay the Bots out «Per computer» (`prepareBots`): each Computer keeps its own
    // «+» there, this Mac's opening its form at once and Studio's its own (sidebar/bots.rs `Plus`);
    // the one list's «+» menu is t4-bot-fissa's (t4-scenes.mjs).
    if (name === "t4-bot-visita") assert.equal(spec.steps[spec.steps.indexOf("press tip:bots-new") + 1], "p3-watch " + name + "-qui");
    if (name === "t4-bot-riprova" || name === "t4-bot-visita-scaduta") assert.ok(spec.steps.includes("press bot-new:" + pin));
    assert.ok(!spec.steps.some(step => step.startsWith("c3-choose ")));
    for (const step of spec.steps) {
      assert.doesNotMatch(step, /\b(?:cmd-[cvx]|copy|paste|cut|pbcopy|pbpaste)\b/i);
      if (step.startsWith("p3-hit ") || step.startsWith("t4-bot-wheel ")) {
        assert.ok(step.split(" ")[1].startsWith(name + "-"));
      }
    }
    all.push(name);
  }, null, pictures);
  assert.deepEqual(all, ["t4-bot-visita", "t4-bot-riprova", "t4-bot-visita-scaduta", "t4-bot-pannello"]);
});

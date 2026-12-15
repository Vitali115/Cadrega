import { readFileSync } from "node:fs";
import vm from "node:vm";
import { expect, it } from "vitest";

/**
 * The first reading of P5's shell and page, 5: each of the four «la rete cade» scene checks
 * (scripts/connect/passo1-check.mjs) accepted a wrong trace. Their conditions, as the scene has
 * them, judged here on what each observes: the reviewer's four counterexamples (guscio-p5-scenes.mjs,
 * said in the observations these checks now take) must fail, and a right trace must pass.
 *
 * Wire 4 (stage 3): the checks read what the arbiter keeps (one file per Computer, by key: the typed
 * draft and the attempt of a Return, sealed bytes, never the text) and what the person sees (the row
 * of a held attempt and the field, as the page says them: lengths and digests). Each check is cut out
 * of the scene by its text, with the helpers it calls and the lines it derives in its step, so that
 * what is judged here is the scene's own code. p2-down is judged the same way. Besides the reviewer's,
 * the counterexamples the new mechanism makes possible: a held attempt sent by itself once Studio is
 * back (no Return, no «Verifica e completa»), and a Return that leaves both a draft and an attempt
 * (the text twice).
 */
const scene = readFileSync("scripts/connect/passo1-check.mjs", "utf8");
const rig = readFileSync("scripts/connect/p3-scenes.mjs", "utf8");

/** A statement of a source, cut by its text: from `head` (searched from `from`) to the end of its line's `;`. */
function statement(source: string, head: string, from = 0) {
  const start = source.indexOf(head, from);
  if (start < 0) throw new Error(`not in the scene: ${head.trim()}`);
  return source.slice(start, source.indexOf(";\n", start) + 2);
}
// The digest the page's observation uses (p3-scenes.mjs), and the scene's helpers the checks call.
const digestCode = rig.slice(rig.indexOf("const extendDigest = "), rig.indexOf("const hasLetters = "));
const helpers = [digestCode, ...["keptSaid", "textSaid", "sameText", "TO_VERIFY", "heldRow", "rowSaid", "exactly"].map((name) => statement(scene, `  const ${name} = `))].join("\n");
const digest = vm.runInNewContext(`${digestCode}; digest`) as (value: string) => number;

/** A step's check, with the lines its step derives before it (`derived`, by name, searched in that step). */
function step(name: string, derived: string[] = []) {
  const at = scene.indexOf(`if (want("${name}"))`);
  const call = scene.indexOf(`check("${name}.`, at);
  if (at < 0 || call < 0) throw new Error(`no check ${name}`);
  const line = scene.lastIndexOf("\n", call) + 1;
  return [...derived.map((d) => statement(scene, `const ${d} = `, at)), scene.slice(line, scene.indexOf(");\n", call) + 2)].join("\n");
}
async function verdict(code: string, observed: Record<string, unknown>) {
  let ok: unknown;
  await vm.runInNewContext(`(async()=>{${helpers}\n${code}})()`, { ...observed, check: (_: string, value: unknown) => (ok = value) });
  return ok;
}

const id = "chat-a",
  stamp = "synthetic";
/** The arbiter's file as the scene's reader gives it: a key's draft and attempt, in sealed bytes. */
const file = (draft?: number, attempt?: number, key = id) => ({
  raw: `{"version":3,"keys":{"${key}":{${draft ? '"draft":{"sealed":"c2VhbGVk","at":1}' : ""}${draft && attempt ? "," : ""}${attempt ? '"attempt":{"sealed":"c2VhbGVk"}' : ""}}}}`,
  drafts: draft ? { [key]: draft } : {},
  attempts: attempt ? { [key]: attempt } : {},
  unknown: null,
});
const unknownFile = { raw: '{"drafts":{}}', drafts: {}, attempts: {}, unknown: "the arbiter's file has a shape this check does not know (top: drafts; version undefined)" };
/** A text as the page says it: its length and digest. */
const said = (text: string) => ({ length: text.length, hash: digest(text) });
const NOT_RECEIVED = "Studio non è raggiungibile ora: non l'ha ricevuto.";
/** The page's observation: its field, and the row of a held attempt if any. */
const page = (field: string, attempt?: { text: string; state?: string; line?: string }) => ({
  ...said(field),
  attempt: attempt ? { state: attempt.state ?? "unknown", text: said(attempt.text), line: said(attempt.line ?? NOT_RECEIVED) } : null,
});

// ---- p5-cut
const before = `metà${stamp}`,
  after = ` e il resto scritto dopo il taglio ${stamp}`,
  typedText = before + after;
const cutRight = {
  id, stamp, before, after, sent: 0, byItself: 0,
  mid: file(115), typed: file(163), kept: file(undefined, 435), backFile: file(undefined, 435),
  field: page(typedText), row: page("", { text: typedText }), backRow: page("", { text: typedText }),
};
// ---- p5-back
const backText = `torna${stamp}`;
const backRight = {
  id, text: backText, whileCut: 0, before: 0, sent: 1, queued: 0,
  cutFile: file(undefined, 400), beforeFile: file(undefined, 400), afterFile: file(),
  held: page("", { text: backText }), still: page("", { text: backText }), after: page(""),
};
// ---- p5-reopen and p5-restart
const reopenText = `domani${stamp}`,
  restartText = `riparte${stamp}`;
const reopenRight = {
  id, text: reopenText, closed: file(80), beforeFile: file(80), afterFile: file(), before: 0,
  shown: page(reopenText), texts: [reopenText], after: page(""),
};
const restartRight = {
  id, text: restartText, ended3: true, beforeFile: file(80), afterFile: file(), before: 0,
  shown: page(restartText), texts: [restartText], after: page(""),
};
// ---- p2-down
const downText = `rete giu ${stamp}`;
const downRight = {
  text: downText, whileCut: 0, byItself: 0, made: ["chat-new"], sent: 1, born: [],
  cutFile: file(undefined, 400, "new"), beforeFile: file(undefined, 400, "new"), afterFile: file(),
  held: page("", { text: downText }), still: page("", { text: downText }),
  at: { where: "the launcher" }, launcherSaid: () => "", s: { log: "" },
};

type Case = [string, string, Record<string, unknown>, boolean];
const steps: Record<string, string[]> = { "p5-cut": ["near", "shown", "grew"], "p5-back": [], "p5-reopen": [], "p5-restart": [], "p2-down": [] };
const cases: Case[] = [
  // p5-cut
  ["p5-cut", "right: what was written after the cut kept, sealed, before the Return; the Return holds it as the row; nothing by itself once back", cutRight, true],
  ["p5-cut", "the reviewer's: what was written after the cut lost, the sealed draft from before it still there", { ...cutRight, typed: file(115) }, false],
  ["p5-cut", "new: the held attempt sent by itself once Studio is back (no Return, no «Verifica e completa»)", { ...cutRight, byItself: 1, backFile: file(), backRow: page("") }, false],
  ["p5-cut", "new: the Return while cut leaves both a draft and an attempt (the text twice)", { ...cutRight, kept: file(163, 435), backFile: file(163, 435) }, false],
  ["p5-cut", "new: the row above an empty field and the text still in the field (the text twice on screen)", { ...cutRight, row: page(typedText, { text: typedText }) }, false],
  ["p5-cut", "the row holds another text than the field showed", { ...cutRight, row: page("", { text: before }), backRow: page("", { text: before }) }, false],
  ["p5-cut", "the text in clear in the arbiter's file", { ...cutRight, kept: { ...file(undefined, 435), raw: `{"text":"${typedText}"}` } }, false],
  ["p5-cut", "a file in a shape the reader does not know", { ...cutRight, kept: unknownFile }, false],
  // p5-back
  ["p5-back", "right: held while cut and once back, nothing before the Return, one after, nothing left kept", backRight, true],
  ["p5-back", "the reviewer's: one sent by itself before the second Return, then a Return on an empty field", { ...backRight, before: 1, beforeFile: file(), still: page("") }, false],
  ["p5-back", "new: the held attempt sent by itself once Studio is back, seen only on Studio (the file and the row read before it)", { ...backRight, before: 1 }, false],
  ["p5-back", "new: the Return while cut leaves both a draft and an attempt (the text twice)", { ...backRight, cutFile: file(130, 400), beforeFile: file(130, 400) }, false],
  ["p5-back", "new: the text in the field and in the row while cut (the text twice on screen)", { ...backRight, held: page(backText, { text: backText }) }, false],
  ["p5-back", "the attempt still held after the Return that sent it", { ...backRight, afterFile: file(undefined, 400), after: page("", { text: backText }) }, false],
  // p5-reopen
  ["p5-reopen", "right", reopenRight, true],
  ["p5-reopen", "the reviewer's: one sent by itself at the mount, then a Return on an empty field", { ...reopenRight, before: 1, beforeFile: file(), shown: page(""), texts: [reopenText] }, false],
  ["p5-reopen", "new: the draft made a held attempt by itself at the mount (no Return), then completed by the Return on an empty field", { ...reopenRight, beforeFile: file(undefined, 400), shown: page("", { text: reopenText }) }, false],
  ["p5-reopen", "new: the Return leaves both a draft and an attempt (the text twice)", { ...reopenRight, afterFile: file(80, 400) }, false],
  ["p5-reopen", "new: the Return sends it and leaves the text in the field (the text twice on screen)", { ...reopenRight, after: page(reopenText) }, false],
  // p5-restart
  ["p5-restart", "right", restartRight, true],
  ["p5-restart", "the reviewer's: one sent by itself on the reconnection, then a Return on an empty field", { ...restartRight, before: 1, beforeFile: file(), shown: page(""), texts: [restartText] }, false],
  ["p5-restart", "new: the draft made a held attempt by itself on the reconnection (no Return), then completed by the Return", { ...restartRight, beforeFile: file(undefined, 400), shown: page("", { text: restartText }) }, false],
  ["p5-restart", "new: the Return leaves both a draft and an attempt (the text twice)", { ...restartRight, afterFile: file(80, 400) }, false],
  ["p5-restart", "the client's end with code 3 not seen", { ...restartRight, ended3: false }, false],
  // p2-down
  ["p2-down", "right: held while cut and once back, nothing made by itself, ONE chat after the Return, nothing left kept, none on Portatile", downRight, true],
  ["p2-down", "the hole of the old check: a chat made by itself once Studio is back (the held attempt sent with no Return)", { ...downRight, byItself: 1, beforeFile: file(), still: page("") }, false],
  ["p2-down", "new: made by itself, seen only on Studio (the file and the row read before it)", { ...downRight, byItself: 1 }, false],
  ["p2-down", "new: the Return while cut leaves both a draft and an attempt (the text twice)", { ...downRight, cutFile: file(130, 400, "new"), beforeFile: file(130, 400, "new") }, false],
  ["p2-down", "the attempt still held after the Return that made the chat", { ...downRight, afterFile: file(undefined, 400, "new") }, false],
  ["p2-down", "a chat born on Portatile", { ...downRight, born: ["portatile-chat"] }, false],
];

it.each(cases)("%s: %s", async (name, _what, observed, right) => {
  expect(await verdict(step(name, steps[name]), observed)).toBe(right);
});

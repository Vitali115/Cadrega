import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import ts from "typescript";
import { expect, it } from "vitest";
import { dumpDom, headless } from "../test/headless-chromium";

/**
 * «Originale» and Send under REAL React (react-dom 19, flushSync and passive
 * effects as the app runs them), with the Composer's own onText and onSwap taken
 * from its source and useVoiceRecorder as it is: the order bug of the third
 * review (the review published before its range, let go by the effect flushSync
 * ran) only shows there. The page drives itself in a headless Chromium and
 * writes what it saw; no network, no microphone (both stand-ins refuse).
 */

function composerCallbacks() {
  const file = "apps/renderer/src/Composer.tsx";
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const methods: Record<string, string> = {};
  const walk = (n: ts.Node) => {
    if (ts.isMethodDeclaration(n) && ["onText", "onSwap"].includes(n.name.getText(source))) methods[n.name.getText(source)] = n.getText(source);
    ts.forEachChild(n, walk);
  };
  walk(source);
  if (!methods.onText || !methods.onSwap) throw new Error("the Composer's dictation callbacks are missing");
  return methods;
}

const page = (methods: Record<string, string>, afterSend: "review" | "send") => `
import React, { useState, useRef } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { useVoiceRecorder } from "./apps/renderer/src/voiceRecorder";
import { Cell, appendTranscript } from "@cadrega/client";
let processor;
const node = () => ({ connect() {}, disconnect() {} });
class Context { sampleRate = 24000; destination = {}; resume = async () => {}; close = async () => {}; createMediaStreamSource = node; createGain = () => ({ ...node(), gain: { value: 1 } }); createScriptProcessor = () => (processor = node()); }
window.AudioContext = Context;
Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }], getAudioTracks: () => [{ stop() {} }] }) } });
window.fetch = async () => { throw new Error("no network in this test"); };
window.WebSocket = class { constructor() { throw new Error("no socket in this test"); } };
let cleanup = { raw: "Ehm, apri il file.", text: "Apri il file.", cleaned: true, removed: true };
const client = {
  error: new Cell(null),
  request: async (r) => (r.method === "voice.settings.get" ? { dictation: { engine: "codex", cleanup: { enabled: true, level: "medium", afterSend: "${afterSend}" } } } : { engines: [{ engine: "codex", available: true }], cleanup: [] }),
  transport: { prepareDictation: async () => {}, transcribe: async () => ({ text: cleanup.raw, engine: "codex" }), cleanDictation: async () => cleanup },
};
const sent = [];
let probe;
function App() {
  const [text, setText] = useState("");
  const latest = useRef({ text });
  latest.current = { text };
  const update = (change) => { latest.current = { ...latest.current, ...change }; setText(latest.current.text); };
  const input = { current: null };
  // What Send does in the composer: the text goes, the field empties.
  const sendNow = { current: async () => { sent.push(latest.current.text); update({ text: "" }); } };
  const callbacks = { ${methods.onText}, ${methods.onSwap} };
  const voice = useVoiceRecorder({ client, cwd: "/fake", inline: true, text, onText: callbacks.onText, onSwap: callbacks.onSwap });
  probe = { voice, text: () => latest.current.text, set: (t) => update({ text: t }) };
  return React.createElement("textarea", { readOnly: true, value: text });
}
createRoot(document.getElementById("root")).render(React.createElement(App));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check) { for (let i = 0; i < 200 && !check(); i++) await wait(10); }
async function dictate(intent) {
  await probe.voice.start();
  await until(() => probe.voice.state === "recording" && processor);
  processor.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(2048).fill(0.1) } });
  probe.voice.finish(intent);
  await until(() => probe.voice.state === "idle");
  await wait(1500);
}
const seen = {};
(async () => {
  try {
    await until(() => probe);
    // One dictation, ended in the field: «Originale» stays, with its range, after every render.
    await dictate("insert");
    seen.single = { text: probe.text(), review: probe.voice.review ?? null, sent: [...sent] };
    probe.voice.original();
    await wait(50);
    seen.restored = probe.text();
    // Ended with Send, words removed: held («review») or sent at once («send»).
    const ended = async (key, result) => {
      probe.set("");
      cleanup = result;
      await wait(50);
      const before = sent.length;
      await dictate("send");
      seen[key] = { text: probe.text(), review: probe.voice.review ?? null, sent: sent.slice(before) };
    };
    await ended("sendRemoved", { raw: "Ehm, apri il file.", text: "Apri il file.", cleaned: true, removed: true });
    // The same in both modes: refused, late and unchanged go as they are, once.
    await ended("sendRefused", { raw: "Ehm, apri il file.", text: "Ehm, apri il file.", cleaned: false, kept: "refused", reason: "rifiutata" });
    await ended("sendLate", { raw: "Ehm, apri il file.", text: "Ehm, apri il file.", cleaned: false, kept: "timeout", reason: "tardi" });
    await ended("sendUnchanged", { raw: "apri il file", text: "Apri il file.", cleaned: true, removed: false });
  } catch (error) {
    seen.error = String(error && error.stack || error);
  }
  document.getElementById("result").textContent = btoa(unescape(encodeURIComponent(JSON.stringify(seen))));
})();
`;

for (const afterSend of ["review", "send"] as const)
it.skipIf(!headless.binary)(`keeps «Originale» after a single dictation, and after Send ${afterSend === "review" ? "holds" : "sends once"} a changed text, under real React`, async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-composer-react-"));
  try {
    const bundle = await build({
      stdin: { contents: page(composerCallbacks(), afterSend), resolveDir: process.cwd(), loader: "tsx" },      bundle: true,
      platform: "browser",
      format: "iife",
      write: false,
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [
        {
          name: "stand-ins",
          setup(b) {
            // The page's own helpers would pull in the whole app; the hook needs only useCell.
            b.onResolve({ filter: /^\.\/ui$/ }, (args) => (args.importer.endsWith("voiceRecorder.ts") ? { path: "ui", namespace: "stand-in" } : undefined));
            b.onLoad({ filter: /^ui$/, namespace: "stand-in" }, () => ({
              contents: "import { useSyncExternalStore } from 'react'; export const useCell = (c) => useSyncExternalStore(c.subscribe, c.get, c.get);",
              resolveDir: process.cwd(),
              loader: "js",
            }));
            b.onResolve({ filter: /dictation-tap\.js\?url/ }, () => ({ path: "tap", namespace: "stand-in" }));
            b.onLoad({ filter: /^tap$/, namespace: "stand-in" }, () => ({ contents: "export default '';", loader: "js" }));
          },
        },
      ],
    });
    await writeFile(join(dir, "page.js"), bundle.outputFiles[0]!.text);
    await writeFile(join(dir, "page.html"), '<!doctype html><meta charset="utf-8"><div id="root"></div><pre id="result"></pre><script src="page.js"></script>');
    const run = await dumpDom(join(dir, "page.html"), { virtualTimeMs: 30_000, limitMs: 60_000 });
    const encoded = /<pre id="result">([^<]*)<\/pre>/.exec(run.stdout)?.[1];
    expect(encoded, run.stderr.slice(-800)).toBeTruthy();
    const seen = JSON.parse(Buffer.from(encoded!, "base64").toString("utf8"));
    expect(seen.error).toBeUndefined();
    // E: the review survives the Composer's flushSync, with the range of the text.
    expect(seen.single).toMatchObject({ text: "Apri il file.", review: { raw: "Ehm, apri il file.", text: "Apri il file.", cleaned: true, at: 0 }, sent: [] });
    expect(seen.restored).toBe("Ehm, apri il file.");
    // Ended with Send, a changed text: held for review by default, sent exactly once by choice.
    if (afterSend === "review") expect(seen.sendRemoved).toMatchObject({ text: "Apri il file.", review: { cleaned: true, at: 0 }, sent: [] });
    else expect(seen.sendRemoved).toMatchObject({ text: "", sent: ["Apri il file."] });
    // In both modes: refused and late send the words as said once; unchanged sends the cleaned text once.
    expect(seen.sendRefused).toMatchObject({ text: "", sent: ["Ehm, apri il file."] });
    expect(seen.sendLate).toMatchObject({ text: "", sent: ["Ehm, apri il file."] });
    expect(seen.sendUnchanged).toMatchObject({ text: "", sent: ["Apri il file."] });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 90_000);

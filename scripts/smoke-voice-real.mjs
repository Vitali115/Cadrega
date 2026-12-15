// The voice in front of the agent, for real (docs/voice.md, «Voce davanti all'agente»):
// xAI's realtime voice with the Grok login on this Mac, in front of a cheap agent (Claude
// Haiku at low effort; Codex's Luna if Haiku is not there), through a core of its own from
// dist/ on a temporary folder. The person's voice is SYNTHETIC: macOS `say` with an Italian
// voice, converted with afconvert; no microphone is opened and nothing is played (the
// voice's audio goes to a WAV file). It uses the person's subscriptions: opt in with
// CADREGA_NATIVE_SMOKE=1. Run it plainly, not through clean.sh: it strips the app's
// CADREGA_* and CLAUDE_CONFIG_DIR itself for the core it forks.
//
//   pnpm build && CADREGA_NATIVE_SMOKE=1 node scripts/smoke-voice-real.mjs [report.json]
import { execFileSync, fork } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "esbuild";

if (process.env.CADREGA_NATIVE_SMOKE !== "1") throw new Error("This check uses native provider accounts and xAI's voice. Run with CADREGA_NATIVE_SMOKE=1.");
const out = resolve(process.argv[2] ?? ".test-data/reports/voice-real.json");
const dir = await mkdtemp(join(tmpdir(), "cadrega-voice-real-"));
const data = join(dir, "data"),
  cwd = join(dir, "cartella");
await mkdir(data, { recursive: true });
await mkdir(cwd);
// The throwaway folder the agent counts: three files.
await writeFile(join(cwd, "appunti.md"), "# Appunti\n");
await writeFile(join(cwd, "lista.txt"), "pane\nlatte\n");
await writeFile(join(cwd, "idee.txt"), "una voce davanti all'agente\n");

// ------------------------------------------------------------------ synthetic speech
const RATE = 24_000;
function pcmOf(wav) {
  for (let at = 12; at + 8 <= wav.length; ) {
    const id = wav.toString("ascii", at, at + 4),
      size = wav.readUInt32LE(at + 4);
    if (id === "data") return wav.subarray(at + 8, at + 8 + size);
    at += 8 + size + (size % 2);
  }
  throw new Error("no data chunk");
}
async function speech(name, text) {
  const aiff = join(dir, `${name}.aiff`),
    wav = join(dir, `${name}.wav`);
  execFileSync("say", ["-v", "Alice", "-o", aiff, text]);
  execFileSync("afconvert", ["-f", "WAVE", "-d", `LEI16@${RATE}`, "-c", "1", aiff, wav]);
  const pcm = pcmOf(await readFile(wav));
  return new Int16Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + (pcm.byteLength & ~1)));
}
function wavOf(pcm) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write("WAVE", 8);
  h.write("fmt ", 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(RATE, 24);
  h.writeUInt32LE(RATE * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
const QUESTION = "Quanti file ci sono in questa cartella?";
const CHAT = "Ciao! Raccontami in due frasi cosa sai fare.";
const OVER = "Aspetta, basta così.";
const FOLLOW = "E quanti di questi sono file di testo?";
const voices = { question: await speech("question", QUESTION), follow: await speech("follow", FOLLOW), chat: await speech("chat", CHAT), over: await speech("over", OVER) };

// ------------------------------------------------------------------ the core
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CADREGA_") && key !== "CLAUDE_CONFIG_DIR")),
  CADREGA_DATA_DIR: data,
  CADREGA_WORKSPACE: cwd,
  CADREGA_BOTS_DIR: join(dir, "bots"),
  CADREGA_CHATS_DIR: join(dir, "chats"),
  CADREGA_ACCOUNTS_DIR: join(dir, "codex-accounts"),
  CADREGA_CLAUDE_ACCOUNTS_DIR: join(dir, "claude-accounts"),
  CADREGA_DEMO: "0",
  CADREGA_PORT: "0",
  CADREGA_USAGE: "0",
  CADREGA_PULL_REQUESTS: "0",
  CADREGA_DESKTOP_BROWSER: "0",
};
const child = fork(resolve("dist/core/core.mjs"), [], { stdio: ["ignore", "ignore", "pipe", "ipc"], env });
let diagnostic = "";
child.stderr.on("data", (c) => (diagnostic = (diagnostic + c).slice(-6000)));
const ready = await new Promise((done, reject) => {
  child.once("message", done);
  child.once("error", reject);
  child.once("exit", (code) => reject(new Error(`Core stopped ${code}: ${diagnostic}`)));
});
const rpc = async (command) => {
  const response = await fetch(ready.url + "/rpc", {
    method: "POST",
    headers: { Authorization: `Bearer ${ready.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(command),
  });
  const body = await response.json();
  if (body.error) throw new Error(body.error);
  return body.result;
};
const t0 = Date.now();
const at = (time = Date.now()) => Math.round(time - t0);
const log = (text) => console.error(`[${(at() / 1000).toFixed(1)}s] ${text}`);
const report = { date: new Date().toISOString(), timings: {}, steps: [], spoken: [], notes: [], usage: [] };

// The core's pushes (voice.note) for this smoke's pages, as the renderer reads them.
const pushListeners = new Set();
const events = new AbortController();
void (async () => {
  try {
    const response = await fetch(ready.url + "/events", { headers: { Authorization: `Bearer ${ready.token}` }, signal: events.signal });
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let end;
      while ((end = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        for (const line of block.split("\n"))
          if (line.startsWith("data: ")) {
            try {
              const push = JSON.parse(line.slice(6));
              for (const fn of pushListeners) fn(push);
            } catch {}
          }
      }
    }
  } catch {}
})();

// The renderer's own protocol module, bundled for Node.
const bundled = join(dir, "realtime.mjs");
await build({ entryPoints: [resolve("apps/renderer/src/voice/realtime.ts")], bundle: true, format: "esm", platform: "node", outfile: bundled, logLevel: "silent" });
const { FrontCall } = await import(pathToFileURL(bundled).href);

/** Plays nothing: keeps the voice's audio for the WAV and its timing as a speaker would. */
class FileSpeaker {
  chunks = [];
  cursor = 0;
  items = new Map();
  play(itemId, pcm) {
    const now = Date.now();
    const start = Math.max(now, this.cursor);
    this.cursor = start + (pcm.length / RATE) * 1000;
    this.chunks.push(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
    let item = this.items.get(itemId);
    if (!item) {
      item = { start, end: this.cursor, timers: [] };
      this.items.set(itemId, item);
      item.timers.push(setTimeout(() => this.onStart?.(itemId, start), start - now));
    }
    item.end = this.cursor;
  }
  finish(itemId) {
    const item = this.items.get(itemId);
    if (!item) return;
    item.timers.push(
      setTimeout(() => {
        this.items.delete(itemId);
        this.onEnd?.(itemId, Date.now());
      }, Math.max(0, item.end - Date.now())),
    );
  }
  cut() {
    const now = Date.now();
    let cut;
    for (const [id, item] of this.items) {
      for (const t of item.timers) clearTimeout(t);
      if (item.start <= now && now < item.end) cut = { itemId: id, playedMs: now - item.start };
    }
    this.items.clear();
    this.cursor = 0;
    return cut;
  }
  playing() {
    return Date.now() < this.cursor;
  }
}

let micQueue = [];
let speechEnds = [];
/** A live microphone: 40 ms frames, silence when nobody speaks. */
const FRAME = (RATE / 1000) * 40;
function say(pcm, label) {
  micQueue.push(pcm);
  const seconds = pcm.length / RATE + micQueue.slice(0, -1).reduce((n, p) => n + p.length / RATE, 0);
  const end = Date.now() + seconds * 1000;
  speechEnds.push({ label, at: end });
  log(`the person says «${label}» (${seconds.toFixed(1)} s)`);
  return end;
}

let front, conversationId, micTimer;
const waitFor = async (what, read, ms = 90_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await delay(150);
  }
};
const items = async () => (await rpc({ method: "timeline.page", conversationId, scope: "root", limit: 100 })).items;

try {
  await rpc({ method: "voice.settings.save", settings: { ...(await rpc({ method: "voice.settings.get" })), language: "it", style: "concise", realtime: { engine: "grok", voices: { grok: "eve" } } } });
  const engines = await rpc({ method: "voice.engines" });
  report.engines = engines.map((e) => ({ engine: e.engine, available: e.available, reason: e.reason, voices: e.voices?.length }));
  const grok = engines.find((e) => e.engine === "grok");
  if (!grok?.available) throw new Error(`Grok's voice is not available: ${grok?.reason}`);

  // The cheapest agent there is: Claude Haiku at low effort, else Codex's Luna.
  const catalog = await rpc({ method: "models.list" });
  const haiku = catalog.models.find((m) => m.provider === "claude" && /haiku/i.test(m.model));
  const luna = catalog.models.find((m) => m.provider === "codex" && /luna/i.test(m.model));
  const model = haiku ?? luna;
  if (!model) throw new Error("Neither Claude Haiku nor Codex Luna is available");
  const selection = { provider: model.provider, ...(model.providerInstanceId ? { providerInstanceId: model.providerInstanceId } : {}), model: model.model, effort: model.efforts.includes("low") ? "low" : "", fast: false };
  report.agent = `${selection.provider} ${selection.model} ${selection.effort}`;
  report.catalogErrors = catalog.errors;
  const chat = await rpc({ method: "conversation.create", cwd, provider: selection.provider, ...(selection.providerInstanceId ? { providerInstanceId: selection.providerInstanceId } : {}), title: "Chat vocale" });
  conversationId = chat.id;
  // The model for the chat's turns, as the composer's picker sets it: the voice's hand-off opens them.
  await rpc({ method: "conversation.configure", conversationId, ...selection });

  const connectedAt = Date.now();
  const connection = await rpc({ method: "voice.connect", conversationId });
  report.timings.secretMs = Date.now() - connectedAt;
  report.secretSeconds = connection.expiresAt ? Math.round((connection.expiresAt - Date.now()) / 1000) : undefined;
  const speaker = new FileSpeaker();
  front = new FrontCall(connection, {
    socket: (url, protocols) => new WebSocket(url, protocols),
    speaker,
    core: {
      send: (event) => {
        if (event.type === "said") report.spoken.push({ at: at(event.endedAt), text: event.text, interrupted: event.interrupted, audible: event.audible, seconds: (event.endedAt - event.startedAt) / 1000 });
        if (event.type === "call") report.steps.push({ at: at(), call: event.name, arguments: event.arguments });
        return rpc({ method: "voice.realtime", conversationId, callId: connection.callId, event });
      },
      notes: (listener) => {
        const fn = (push) => {
          if (push.type === "voice.note" && push.conversationId === conversationId && push.callId === connection.callId) {
            report.notes.push({ at: at(), kind: push.kind, text: push.text.slice(0, 400) });
            listener(push);
          }
        };
        pushListeners.add(fn);
        return () => pushListeners.delete(fn);
      },
    },
    onClosed: (reason) => report.steps.push({ at: at(), closed: reason ?? "by us" }),
  });
  await front.start();
  report.timings.openMs = Date.now() - connectedAt;
  log(`call open in ${report.timings.openMs} ms`);
  micTimer = setInterval(() => {
    let frame = new Int16Array(FRAME);
    if (micQueue.length) {
      const head = micQueue[0];
      frame.set(head.subarray(0, FRAME));
      micQueue[0] = head.subarray(FRAME);
      if (!micQueue[0].length) micQueue.shift();
    }
    front.sendAudio(frame);
  }, 40);

  // 1. The question about the work: the voice hands it to the agent, then says its answer.
  const spokeAt = say(voices.question, QUESTION);
  const firstAudio = await waitFor("the voice's first words", () => front.marks.find((m) => m.what.startsWith("audio:") && m.at > spokeAt));
  report.timings.speechEndToFirstAudioMs = firstAudio.at - spokeAt;
  const call = await waitFor("the hand-off", () => front.marks.find((m) => m.what === "call" && m.at > spokeAt));
  report.timings.speechEndToHandOffMs = call.at - spokeAt;
  const running = await waitFor("the agent's turn", async () => ((await rpc({ method: "bootstrap" })).conversations.find((c) => c.id === conversationId)?.state === "running" ? Date.now() : 0));
  report.timings.speechEndToAgentTurnMs = running - spokeAt;
  log(`handed over; the agent works (${report.timings.speechEndToAgentTurnMs} ms after the end of speech)`);
  const answered = await waitFor("the agent's answer for the voice", () => report.notes.find((n) => n.kind === "result" || n.text.includes("I finished") || n.text.includes("failed")), 180_000);
  report.timings.speechEndToAgentAnswerMs = t0 + answered.at - spokeAt;
  // The note waits until the voice is free (it may still be saying «it is on it»): the
  // answer is the first sentence that begins after the note was given to it.
  const given = await waitFor("the note given to the voice", () => front.marks.find((m) => m.what === "note"), 60_000);
  const spoken = await waitFor("the spoken answer", () => report.spoken.find((s) => t0 + s.at - s.seconds * 1000 >= given.at - 50), 60_000);
  report.timings.agentAnswerToNoteGivenMs = given.at - (t0 + answered.at);
  report.timings.agentAnswerToSpokenStartMs = front.marks.find((m) => m.what.startsWith("audio:") && m.at > given.at)?.at - (t0 + answered.at);
  report.timings.speechEndToSpokenAnswerEndMs = t0 + spoken.at - spokeAt;
  log(`the voice said: «${spoken.text}»`);
  await delay(1500);

  // 1b. A follow-up after the voice's answer played whole: the agent gets the person's words
  // and, as context, that sentence (only a sentence heard whole may be context).
  const followAt = say(voices.follow, FOLLOW);
  report.timings.voiceEndToFollowSpeechMs = followAt - voices.follow.length / 24 - (t0 + spoken.at);
  const handed2 = await waitFor("the second hand-off", () => report.steps.filter((x) => x.call === "ask_agent").length >= 2 && Date.now());
  report.timings.followSpeechEndToHandOffMs = handed2 - followAt;
  const answered2 = await waitFor("the agent's second answer", () => report.notes.filter((n) => n.kind === "result" || n.text.includes("I finished") || n.text.includes("failed")).length >= 2, 180_000);
  void answered2;
  const given2 = await waitFor("the second note given", () => front.marks.filter((m) => m.what === "note").length >= 2 && front.marks.filter((m) => m.what === "note").at(-1), 60_000);
  await waitFor("the second spoken answer", () => report.spoken.find((x) => t0 + x.at - x.seconds * 1000 >= given2.at - 50), 60_000);
  await delay(1500);

  // 2. Barge-in: a chat question, and the person speaks over the answer.
  const chatAt = say(voices.chat, CHAT);
  const replyAudio = await waitFor("the voice's reply", () => front.marks.find((m) => m.what.startsWith("audio:") && m.at > chatAt));
  report.timings.chatSpeechEndToFirstAudioMs = replyAudio.at - chatAt;
  await delay(1800);
  const overAt = say(voices.over, OVER);
  const cut = await waitFor("the cut sentence", () => report.spoken.find((s) => s.interrupted && s.at > at(chatAt)), 30_000);
  report.bargeIn = { cutAfterMs: t0 + cut.at - (overAt - voices.over.length / 24), heard: cut.text };
  await delay(4000);

  // 3. The session outlives its one-minute secret.
  const left = (connection.expiresAt ?? 0) - Date.now();
  if (left > -5000) await delay(Math.max(0, left + 6000));
  report.outlivedSecret = !report.steps.some((s) => s.closed);
  log(`the call ${report.outlivedSecret ? "outlived" : "did not outlive"} its secret`);

  front.stop();
  await front.settled();
  await rpc({ method: "voice.stop", conversationId });
  const all = await items();
  report.timeline = all.filter((i) => i.voice || i.kind === "assistant" || i.kind === "user").map((i) => ({ kind: i.kind, voice: !!i.voice, run: i.runId.slice(0, 8), text: i.text.slice(0, 200), saidAt: i.saidAt ? at(i.saidAt) : undefined }));
  const turns = await rpc({ method: "turns.list", conversationId });
  report.agentTurns = turns.map((t) => ({ run: t.runId.slice(0, 8), status: t.status, ms: t.endedAt ? t.endedAt - t.startedAt : null, model: t.effectiveModel ?? t.selection.model }));
  // What the agent actually received (decision A: only the person's words, verbatim, and at
  // most the sentence the voice said aloud): Codex's own log of the turn, read only, as
  // Cadrega's import reads Codex threads.
  if (report.agent.startsWith("codex")) {
    const ids = turns.flatMap((t) => Object.values(t.native ?? {}).filter((v) => typeof v === "string"));
    const day = join(process.env.CODEX_HOME?.trim() || join(homedir(), ".codex"), "sessions", ...new Date().toISOString().slice(0, 10).split("-"));
    const file = (() => {
      try {
        return readdirSync(day).find((name) => ids.some((id) => name.includes(id)));
      } catch {
        return undefined;
      }
    })();
    if (file) {
      const lines = (await readFile(join(day, file), "utf8")).split("\n").filter(Boolean);
      // The person's turn as Codex logs it: a user message item (its own context messages,
      // in angle-bracket tags, are Codex's, not ours).
      report.agentReceived = lines
        .map((line) => JSON.parse(line))
        .filter((e) => e.type === "response_item" && e.payload?.type === "message" && e.payload.role === "user")
        .flatMap((e) => (e.payload.content ?? []).filter((c) => c.type === "input_text").map((c) => c.text))
        .filter((text) => !/^\s*</.test(text));
    } else report.agentReceived = "(Codex's log of the turn was not found)";
  }
  const audio = Buffer.concat(speaker.chunks);
  const wav = out.replace(/\.json$/, "") + "-voice.wav";
  await mkdir(dirname(out), { recursive: true });
  await writeFile(wav, wavOf(audio));
  report.voiceAudio = { file: wav, seconds: audio.length / 2 / RATE };
  report.marks = front.marks.map((m) => ({ at: at(m.at), what: m.what.startsWith("audio:") ? "audio" : m.what, ...(m.detail ? { detail: m.detail.slice(0, 160) } : {}) }));
  report.ok = true;
} catch (error) {
  report.ok = false;
  report.error = error instanceof Error ? error.message : String(error);
  console.error(error);
} finally {
  clearInterval(micTimer);
  try {
    front?.stop();
  } catch {}
  if (conversationId) await rpc({ method: "voice.stop", conversationId }).catch(() => {});
  events.abort();
  child.kill("SIGTERM");
  await new Promise((done) => {
    if (child.exitCode !== null) return done();
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      done();
    }, 10_000);
    child.once("exit", () => {
      clearTimeout(timer);
      done();
    });
  });
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify(report, null, 2) + "\n");
  await rm(dir, { recursive: true, force: true });
  console.log(JSON.stringify({ ok: report.ok, error: report.error, timings: report.timings, steps: report.steps, agentReceived: report.agentReceived, spoken: report.spoken, bargeIn: report.bargeIn, outlivedSecret: report.outlivedSecret, agent: report.agent, report: out }, null, 2));
}

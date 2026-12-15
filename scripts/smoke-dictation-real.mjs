// Dictation with real engines, through the real core (docs/voice.md › Dettatura). It uses the
// logins already on this Mac and spends a little of their subscriptions: opt in with
// CADREGA_NATIVE_SMOKE=1. The speech is SYNTHETIC: Italian sentences spoken by macOS `say`
// and converted with `afconvert` to the recorder's WAV (24 kHz mono 16-bit); the person's
// microphone is never used. Each available engine transcribes each sentence; each available
// cleaner cleans the long transcript at each level. A table of what came back, the times and
// what failed (and why) is printed and written beside the JSON report.
//
//   pnpm build && CADREGA_NATIVE_SMOKE=1 node scripts/smoke-dictation-real.mjs [report.json] [--only=claude+clean]
//
// --only= limits the run: engine names (claude, codex, grok, meta, gemini) transcribe, «clean»
// runs the cleaners, «clean:grok» only that one, on the first transcript heard or the last report's. With --only the light
// level runs cold, without readying the cleaner, so the 8 s deadline covers a cleaner that is
// still starting; medium and strong are readied as the composer does.
//
// Run it plainly (not through a wrapper that strips CLAUDE_CONFIG_DIR): the core's own Claude
// profile is the shell's, as the Orchestra smoke does. Its other account folders and its data
// live in a temporary folder removed at the end. Gemini reads Cadrega's Antigravity login where
// the app keeps it (never written: the dictation asks Google for an access token in memory),
// with no Antigravity runtime given to this core, so nothing of Antigravity's starts.
import { execFileSync, fork } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

if (process.env.CADREGA_NATIVE_SMOKE !== "1")
  throw new Error("This check uses native provider accounts. Run with CADREGA_NATIVE_SMOKE=1.");
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7).split(/[+,]/);
const cleanOnly = !!only;
const out = resolve(process.argv.slice(2).find((a) => !a.startsWith("--")) ?? ".test-data/dettatura/smoke-dictation-real.json");
const previous = cleanOnly ? JSON.parse(await readFile(out, "utf8").catch(() => "{}")) : {};
const dir = await mkdtemp(join(tmpdir(), "cadrega-dictation-real-"));
const data = join(dir, "data"),
  cwd = join(dir, "workspace"),
  clips = join(dir, "clips");
await Promise.all([mkdir(data), mkdir(cwd), mkdir(clips)]);

/* ---------------------------------------------------------------- the speech */

const SENTENCES = {
  correzione: "Ci vediamo lunedì, no aspetta, martedì alle dieci per rivedere la pull request.",
  codice: "Ehm, allora, apri package.json e lancia pnpm test --filter core, poi dimmi se, cioè, se passa.",
  lunga:
    "Allora, ehm, vorrei che tu sistemassi il componente DictationStrip, cioè, quello della capsula. Praticamente quando la trascrizione fallisce il messaggio è troppo lungo, no aspetta, troppo corto, e non si capisce cosa è successo. Poi, tipo, apri il file voice.ts dentro packages/core/src e guarda la funzione transcribe. Mi sa che il timeout di trenta secondi è troppo, forse venti bastano. Alla fine lancia pnpm test --filter core e dimmi se passa.",
};
const voices = execFileSync("say", ["-v", "?"], { encoding: "utf8" });
const voice = ["Alice", "Federica", "Luca"].find((v) => voices.includes(`${v} `) && /it_IT/.test(voices.split("\n").find((l) => l.startsWith(`${v} `)) ?? ""));
if (!voice) throw new Error("No Italian voice for `say` on this Mac.");
const audio = {};
for (const [name, text] of Object.entries(SENTENCES)) {
  const aiff = join(clips, `${name}.aiff`),
    wav = join(clips, `${name}.wav`);
  execFileSync("say", ["-v", voice, "-r", "175", "-o", aiff, text]);
  execFileSync("afconvert", ["-f", "WAVE", "-d", "LEI16@24000", "-c", "1", aiff, wav]);
  const bytes = await readFile(wav);
  audio[name] = { bytes, seconds: (bytes.length - 44) / 48_000 };
}

/* ------------------------------------------------------------------ the core */

const antigravityProfile =
  process.env.DICTATION_SMOKE_ANTIGRAVITY_PROFILE ??
  (() => {
    const root = join(homedir(), ".cadrega", "antigravity");
    for (const hash of existsSync(root) ? readdirSync(root) : [])
      if (existsSync(join(root, hash, "profile", "antigravity-acp", "antigravity-oauth-token"))) return join(root, hash, "profile");
    return join(dir, "antigravity", "profile");
  })();
// A shell inside Cadrega carries the running app's own variables: a core started with them
// would take the app's socket and data for its own.
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CADREGA_"))),
  CADREGA_DATA_DIR: data,
  CADREGA_WORKSPACE: cwd,
  CADREGA_BOTS_DIR: join(dir, "bots"),
  CADREGA_CHATS_DIR: join(dir, "chats"),
  CADREGA_ACCOUNTS_DIR: join(dir, "codex-accounts"),
  CADREGA_CLAUDE_ACCOUNTS_DIR: join(dir, "claude-accounts"),
  // No runtime here: nothing of Antigravity's starts, and its profile is only read.
  CADREGA_ANTIGRAVITY_DIR: join(dir, "antigravity"),
  CADREGA_ANTIGRAVITY_PROFILE_DIR: antigravityProfile,
  CADREGA_DEMO: "0",
  CADREGA_PORT: "0",
  CADREGA_USAGE: "0",
  CADREGA_PULL_REQUESTS: "0",
  CADREGA_DESKTOP_BROWSER: "0",
};
const child = fork(resolve("dist/core/core.mjs"), [], { stdio: ["ignore", "ignore", "pipe", "ipc"], env });
let diagnostic = "";
child.stderr.on("data", (c) => (diagnostic = (diagnostic + c).slice(-6000)));
const report = { at: new Date().toISOString(), voice, clips: {}, engines: [], transcriptions: [], cleanups: [] };
const started = Date.now();
const note = (text) => console.error(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${text}`);
try {
  const ready = await new Promise((done, reject) => {
    child.once("message", done);
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error(`Core stopped ${code}: ${diagnostic}`)));
  });
  const auth = { Authorization: `Bearer ${ready.token}` };
  const rpc = async (command) => {
    const response = await fetch(ready.url + "/rpc", { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(command) });
    const body = await response.json();
    if (body.error) throw new Error(body.error);
    return body.result;
  };
  const settings = await rpc({ method: "voice.settings.get" });
  const save = (dictation) => rpc({ method: "voice.settings.save", settings: { ...settings, dictation } });
  for (const [name, { seconds }] of Object.entries(audio)) report.clips[name] = { text: SENTENCES[name], seconds: Number(seconds.toFixed(2)) };

  // What the core says can work here, before anything is sent anywhere.
  let t = performance.now();
  // The catalog is read once (the Codex and Claude models the cleaners need).
  await rpc({ method: "models.list" }).catch(() => null);
  t = performance.now();
  const engines = await rpc({ method: "dictation.engines" });
  report.enginesMs = Math.round(performance.now() - t);
  report.engines = engines.engines;
  report.cleaners = engines.cleanup;
  report.defaultCleanup = engines.defaultCleanup;
  note(`dictation.engines in ${report.enginesMs} ms: ${engines.engines.map((e) => `${e.engine}=${e.available ? "sì" : "no"}`).join(" ")}; cleanup ${engines.cleanup.map((c) => `${c.engine}=${c.available ? "sì" : "no"}`).join(" ")}`);

  /* ------------------------------------------------------------ transcription */
  const transcripts = {};
  for (const status of only ? engines.engines.filter((e) => only.includes(e.engine)) : engines.engines) {
    if (!status.available) {
      report.transcriptions.push({ engine: status.engine, skipped: status.reason });
      continue;
    }
    await save({ engine: status.engine, language: "it", cleanup: { enabled: false, level: "medium" } });
    for (const [name, { bytes, seconds }] of Object.entries(audio)) {
      t = performance.now();
      const response = await fetch(`${ready.url}/voice/transcribe?cwd=${encodeURIComponent(cwd)}`, { method: "POST", headers: { ...auth, "Content-Type": "audio/wav" }, body: bytes });
      const body = await response.json();
      const row = { engine: status.engine, clip: name, seconds: Number(seconds.toFixed(1)), ms: Math.round(performance.now() - t), ...(body.error ? { error: body.error, failure: body.failure } : { text: body.result.text }) };
      report.transcriptions.push(row);
      if (row.text) (transcripts[status.engine] ??= {})[name] = row.text;
      note(`${status.engine} ${name}: ${row.ms} ms ${row.error ? `✗ ${row.error}` : `«${row.text}»`}`);
    }
  }

  /* ------------------------------------------------------------------ cleanup */
  // The long sentence as an engine heard it: ChatGPT's when there is one.
  const raw = transcripts.codex?.lunga ?? Object.values(transcripts).find((t) => t.lunga)?.lunga ?? previous.cleanupInput ?? SENTENCES.lunga;
  report.cleanupInput = raw;
  // `clean:<provider>` (e.g. --only=grok+clean:grok) runs that cleaner alone.
  const named = only?.filter((o) => o.startsWith("clean:")).map((o) => o.slice(6)) ?? [];
  const cleaning = !only || only.includes("clean") || named.length > 0;
  for (const cleaner of !cleaning ? [] : engines.cleanup.filter((c) => !named.length || named.includes(c.engine))) {
    if (!cleaner.available) {
      report.cleanups.push({ provider: cleaner.engine, skipped: cleaner.reason });
      continue;
    }
    for (const level of ["light", "medium", "strong"]) {
      await save({ engine: "codex", language: "it", cleanup: { enabled: true, level, provider: cleaner.engine } });
      // As the composer does when the microphone opens: the cleaner readies itself while
      // the person speaks (here, for as long as the long sentence lasts, at most 8 s).
      await fetch(`${ready.url}/voice/clean`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ prepare: true }) });
      if (!(cleanOnly && level === "light")) await new Promise((r) => setTimeout(r, 8_000));
      t = performance.now();
      const response = await fetch(`${ready.url}/voice/clean`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ text: raw }) });
      const body = await response.json();
      const result = body.result ?? {};
      const row = {
        provider: cleaner.engine,
        model: result.model,
        level,
        ms: Math.round(performance.now() - t),
        cleaned: !!result.cleaned,
        ...(result.kept ? { kept: result.kept, reason: result.reason } : {}),
        ...(body.error ? { error: body.error } : {}),
        text: result.text,
        usage: result.usage,
      };
      report.cleanups.push(row);
      note(`${cleaner.engine} ${level}: ${row.ms} ms ${row.cleaned ? "✓" : `✗ ${row.kept ?? ""} ${row.reason ?? row.error ?? ""}`} «${(row.text ?? "").slice(0, 90)}…»`);
    }
  }
  // The short self-correction, cleaned by the default (the fastest available) at medium.
  if (engines.defaultCleanup) {
    await save({ engine: "codex", language: "it", cleanup: { enabled: true, level: "medium" } });
    const short = transcripts.codex?.correzione ?? previous.shortCleanup?.input ?? SENTENCES.correzione;
    t = performance.now();
    const body = await (await fetch(`${ready.url}/voice/clean`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ text: short }) })).json();
    report.shortCleanup = { input: short, ms: Math.round(performance.now() - t), ...body.result };
    note(`default (${body.result?.provider}) on the self-correction: «${body.result?.text}»`);
  }
} finally {
  child.kill("SIGTERM");
  await new Promise((done) => {
    const timer = setTimeout(() => (child.kill("SIGKILL"), done()), 8_000);
    child.once("exit", () => (clearTimeout(timer), done()));
  });
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}

/* -------------------------------------------------------------------- the table */
const cell = (value) => String(value ?? "").replaceAll("|", "\\|").replaceAll("\n", " ");
const lines = [
  `# Dettatura reale — ${report.at}`,
  "",
  `Voce sintetica: macOS \`say -v ${voice}\` → \`afconvert\` WAV 24 kHz mono 16 bit. \`dictation.engines\` in ${report.enginesMs} ms.`,
  "",
  "## Trascrizione",
  "",
  "| Motore | Frase | Audio s | ms | Testo / errore |",
  "| --- | --- | --- | --- | --- |",
  ...report.transcriptions.map((r) =>
    r.skipped ? `| ${r.engine} | — | — | — | non disponibile: ${cell(r.skipped)} |` : `| ${r.engine} | ${r.clip} | ${r.seconds} | ${r.ms} | ${r.error ? `✗ ${cell(r.error)}` : cell(r.text)} |`,
  ),
  "",
  "## Pulizia",
  "",
  `Testo grezzo (la frase lunga come l'ha sentita il primo motore): «${cell(report.cleanupInput)}»`,
  "",
  "| Chi | Modello | Livello | ms | Accettato | Testo / perché no | Uso |",
  "| --- | --- | --- | --- | --- | --- | --- |",
  ...report.cleanups.map((r) =>
    r.skipped
      ? `| ${r.provider} | — | — | — | — | non disponibile: ${cell(r.skipped)} | — |`
      : `| ${r.provider} | ${cell(r.model)} | ${r.level} | ${r.ms} | ${r.cleaned ? "sì" : "no"} | ${r.cleaned ? cell(r.text) : `${cell(r.kept)}: ${cell(r.reason ?? r.error)}`} | ${r.usage ? cell(`${r.usage.inputTokens ?? "?"} in / ${r.usage.outputTokens ?? "?"} out${r.usage.costUsd !== undefined ? ` / $${r.usage.costUsd.toFixed(5)}` : ""}`) : "—"} |`,
  ),
  ...(report.shortCleanup
    ? ["", `Autocorrezione, pulita dal predefinito (${report.shortCleanup.provider ?? "—"}, medio) in ${report.shortCleanup.ms} ms: «${cell(report.shortCleanup.input)}» → «${cell(report.shortCleanup.text)}»`]
    : []),
];
await mkdir(resolve(out, ".."), { recursive: true });
await writeFile(out, JSON.stringify(report, null, 2) + "\n");
await writeFile(out.replace(/\.json$/, ".md"), lines.join("\n") + "\n");
console.log(lines.join("\n"));

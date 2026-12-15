// «Ricordamelo» in the native window's notch (docs/notch.md; docs/sidebar.md «Per dopo»): the
// shell with its own helper and core on throwaway data (the diagnostic provider only, as
// avvisi-vero.mjs), two chats made through the core, one of them saved with a reminder a few
// seconds ahead and another chat in front; then pictures of the island saying it as it comes and
// once it rests, and, given where things are (window points, read off a first run's pictures):
//   apri=x,y            a press on the pill's «Apri»: the chat comes in front and leaves «Per dopo»;
//   carta=x,y tasto=x,y a press on the pill that opens its card, then on one of the card's buttons
//                       («Fra 1 ora»: the reminder an hour on; «Fatto»: the chat leaves «Per dopo»);
//   nota=x,y riga=n     before the reminder, the saved chat's row there right-clicked and its menu's
//                       row n chosen («Nota…»: 5 under «Apri in ›» and its rule, 3 without them):
//                       the overlay's layer `later.note`, the pages' own form.
// The core's document is read as soon as the shell says it pressed. Run it under the scene turn,
// after `pnpm build` and the release shell:
//
//   node scripts/shell/notch-later.mjs out=<new folder> [bin=target/release/cadrega-shell] [apri=x,y | carta=x,y tasto=x,y | nota=x,y]
//
// Pictures: <out>/arrivo-<ms>.png and arrivo.png (the card as it arrives), riposo.png (settled),
// dopo-apri.png / carta.png and dopo-tasto.png / nota.png, and the run's last picture fine.png.
import { createCheckData, launchShell } from "../check-shell.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const option = (name, fallback) => process.argv.slice(2).find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const out = resolve(option("out", ""));
const bin = resolve(option("bin", "target/release/cadrega-shell"));
const point = (name) => option(name, "").split(",").map(Number).filter((n) => Number.isFinite(n) && n > 0);
const [apri, carta, tasto, nota] = ["apri", "carta", "tasto", "nota"].map(point);
const riga = Number(option("riga", "3"));
const root = resolve(".");
/** When the reminder comes, from the moment the chats are made (later with `nota`: the menu is
 * opened first); when the pictures are taken, from the shell's start (its input runs from there):
 * the core is up within ~6 s. */
const LATER = nota.length === 2 ? 8_000 : 0;
const COMES_IN = 9_000 + LATER;
const SECS = 48 + LATER / 1000;

async function rpc(core, command) {
  const r = await fetch(core.url + "/rpc", {
    method: "POST",
    headers: { Authorization: `Bearer ${core.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(20_000),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || body.error) throw new Error(`${command.method}: ${JSON.stringify(body.error ?? r.status)}`);
  return body.result;
}
async function until(read, what, ms = 60_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read().catch(() => undefined);
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await delay(150);
  }
}
const say = (what, value) => console.log(`notch-later: ${what}${value === undefined ? "" : ` ${JSON.stringify(value)}`}`);

if (!option("out", "")) throw new Error("node scripts/shell/notch-later.mjs out=<new folder> [bin=…] [apri=x,y]");
mkdirSync(out, { recursive: true });
// A data folder the launcher made (it refuses any other), the core's other folders inside it.
const data = createCheckData();
mkdirSync(join(data, "workspace"), { recursive: true });
const coreFile = join(data, "core.txt");
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("CADREGA_") && k !== "CLAUDE_CONFIG_DIR"));
Object.assign(env, {
  CADREGA_DATA_DIR: data,
  CADREGA_WORKSPACE: join(data, "workspace"),
  CADREGA_BOTS_DIR: join(data, "bots"),
  CADREGA_CHATS_DIR: join(data, "chats"),
  CADREGA_ACCOUNTS_DIR: join(data, "codex-accounts"),
  CADREGA_CLAUDE_ACCOUNTS_DIR: join(data, "claude-accounts"),
  CADREGA_ROOT: root,
  CADREGA_DEMO: "1",
  CADREGA_USAGE: "demo",
  CADREGA_USAGE_RATES: "0",
  CADREGA_PULL_REQUESTS: "0",
  CADREGA_NATIVE_TIMELINE: "1",
  CADREGA_SHELL_CORE_FILE: coreFile,
  CADREGA_SHELL_SHIELD: "1",
  CADREGA_LOGIN_SHELL: "0",
  CADREGA_SHELL_SIZE: "1450x950",
});
// The pictures at the moments the reminder comes and rests; with `apri`, the press and after.
const press = (at, name) => [`move ${at[0]} ${at[1]}`, "wait 800", `click ${at[0]} ${at[1]}`, "wait 2500", `picture ${join(out, `${name}.png`)}`];
const pressed = apri.length === 2 ? [...press(apri, "dopo-apri"), "say after-apri"]
  : carta.length === 2 && tasto.length === 2 ? [...press(carta, "carta"), ...press(tasto, "dopo-tasto"), "say after-apri"] : [];
// The menu's «Nota…» (row 3 of a saved chat's menu) chosen on the saved chat's row, before the reminder.
const noted = nota.length === 2 ? [`move ${nota[0]} ${nota[1]}`, "wait 300", `rdown ${nota[0]} ${nota[1]}`, "wait 80", `rup ${nota[0]} ${nota[1]}`, "wait 800", `c3-choose ${riga}`, "wait 2500", `picture ${join(out, "nota.png")}`, "say nota", "key escape", "wait 600"] : [];
// Around the arrival: the card opens as it comes, then settles to its pill.
const around = [12500, 13500, 14500, 15500].map((at) => at + LATER).flatMap((at, i, all) => [`wait ${i ? at - all[i - 1] : at - (noted.length ? 13000 : 0)}`, `picture ${join(out, `arrivo-${at}.png`)}`]);
const input = [...(noted.length ? ["wait 9000", ...noted, "wait 1000"] : []), ...around, "wait 1000", `picture ${join(out, "arrivo.png")}`, "say arrival", "wait 7000", `picture ${join(out, "riposo.png")}`, "say rest", ...pressed].join("; ");
const began = Date.now();
const shell = launchShell(bin, ["--chat", crypto.randomUUID(), "--shot", join(out, "fine.png"), String(SECS), "--input", input, "--", "--use-mock-keychain"], { env: { CADREGA_SHELL_SHIELD: "1", ...env }, stdio: ["ignore", "ignore", "pipe"] });
const log = [];
shell.stderr.on("data", (c) => log.push(c));
const ended = new Promise((done) => shell.once("exit", done));
try {
  const core = await until(async () => {
    if (!existsSync(coreFile)) return undefined;
    const [url, token] = readFileSync(coreFile, "utf8").trim().split("\n");
    await rpc({ url, token }, { method: "bootstrap" });
    return { url, token };
  }, "the shell's core");
  const cwd = join(data, "workspace");
  const saved = await rpc(core, { method: "conversation.create", title: "Rivedere la bozza del lancio", cwd, provider: "demo" });
  const other = await rpc(core, { method: "conversation.create", title: "Un'altra chat", cwd, provider: "demo" });
  const now = Date.now();
  await rpc(core, { method: "sidebar.apply", ops: [
    { type: "chat.remind", id: saved.id, until: now + COMES_IN, at: now },
    { type: "chat.later.note", id: saved.id, note: "Prima di venerdì" },
  ] });
  say("saved with its reminder in ms", COMES_IN);
  // Another chat in front: the island speaks wherever the person is.
  await rpc(core, { method: "conversation.select", conversationId: other.id }).catch((e) => say("select (optional)", String(e)));
  const read = async () => (await rpc(core, { method: "sidebar.get" })).sidebar.later;
  say("later at the start", await read());
  // The core is the shell's: read the document as soon as the shell says it pressed «Apri», and
  // two seconds later (a take the window sent reaches the core in a batch).
  if (pressed.length) {
    await until(async () => Buffer.concat(log).toString().includes("say after-apri"), "the press on «Apri»", (SECS - 4) * 1000);
    say("later right after «Apri»", await read().catch((e) => String(e)));
    await delay(2000);
    say("later 2 s after «Apri»", await read().catch((e) => String(e)));
  } else {
    await delay(Math.max(0, began + (SECS - 4) * 1000 - Date.now()));
    say("later before the end", await read().catch((e) => String(e)));
  }
  await ended;
} catch (error) {
  say("failed", String(error));
  shell.kill("SIGTERM");
  await ended;
}
writeFileSync(join(out, "shell.log"), Buffer.concat(log));
for (const line of Buffer.concat(log).toString().split("\n").filter((l) => /^(say (nota|arrival|rest|after-apri)|c3\.choose)/.test(l))) say("shell", line.slice(0, 400));
say("pictures", ["nota.png", "arrivo.png", "riposo.png", "dopo-apri.png", "carta.png", "dopo-tasto.png", "fine.png"].filter((f) => existsSync(join(out, f))));

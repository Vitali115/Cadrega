// Pictures of «one window, every Computer» from the real window (guscio-centrale.md §22, §23), in the
// certified styles Fumé and Flat, dark and light, on the rig of guscio-check.mjs (kept by it, then
// taken again with `--from`): Portatile's own shell, its window's own picture (`picture` in `--input`;
// `--shot` where a popover is the subject: a tooltip, a menu), synthetic names only. For each look:
//
//   una-lista            the one list, a Studio chat in front with its native footer line;
//   suggerimento         the tooltip of Studio's mark;
//   per-computer-*       the «Per computer» view, in Projects and in Activity;
//   organizza-*          «Organizza chat» open on Raggruppa per, Filtra and Mostra;
//   nascosto*            Studio hidden from the sidebar, the menu that shows it again, Settings › Computer's tile;
//   non-raggiungibile*   Studio cut off the relay: its rows dimmed, the tooltip with when it was seen;
//   altra-versione*      Studio on another wire integer: its mark amber, the tooltip's words.
//
// Before the looks, Studio is given a chat that waits for the person («approval», the demo
// provider's) and one that started two chats through Orchestra, so its rows carry those marks.
//
//   node scripts/connect/guscio-pictures.mjs --from <rig folder> <out folder> [--look=fume-dark…] [--only=una-lista,…]
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { alive, computerPage, coreOf, coreUp, framesFor, freePort, heard, needs, press, quit, rig, rpcAt, settled, start, until } from "./guscio-rig.mjs";
throw new Error("This check is disabled until it has a shielded launcher: scripts/connect/passo1-check.mjs is the audited form of the S1 scene (docs/shield-checks.md)");

needs();
const argv = process.argv.slice(2);
const from = argv[argv.indexOf("--from") + 1];
const out = resolve(argv.filter((a, i) => !a.startsWith("--") && argv[i - 1] !== "--from")[0] ?? "guscio-pictures");
const olderWire = argv.find((a) => a.startsWith("--wire="))?.slice(7) ?? "2";
if (!["1", "2"].includes(olderWire)) throw new Error("--wire must be 1 or 2");
const chosen = argv.filter((a) => a.startsWith("--look=")).map((a) => a.slice(7));
const only = argv.find((a) => a.startsWith("--only="))?.slice(7).split(",");
const LOOKS = [["fume", "dark"], ["fume", "light"], ["flat", "dark"], ["flat", "light"]].filter(([s, t]) => !chosen.length || chosen.includes(`${s}-${t}`));
if (!from) {
  console.error("--from <rig folder>: the rig guscio-check.mjs kept (--keep)");
  process.exit(1);
}
mkdirSync(out, { recursive: true });
const r = await rig({ from });
const { a, b, gates, pin } = r;
const first = r.chats.studio[0];
const key = (chat) => `${pin}/chat/${chat.id}`;
const touch = (file) => writeFileSync(file, "");
/** Frames drawn on purpose (a covered window draws none by itself; a window's picture draws one). */
/** The pointer from a menu's row into its submenu as a person moves it: along the row, into the submenu, then to the item (a jump would leave the menu, which closes the submenu). */
const into = (row, item) => [[row.x + 120, row.y], [row.x + 200, row.y], [item.x - 30, row.y + 2], [item.x, item.y - 2], [item.x + 1, item.y]].map(([x, y]) => `move ${x} ${y}; wait 150`).join("; ");
/** The view as it starts for a look (one list, Projects), set in the window's own core once it is up. */
const oneList = async () => {
  const core = await coreUp(a);
  await rpcAt(core)({ method: "sidebar.apply", ops: [{ type: "view.set", view: { byComputer: false, groupBy: "project" } }] });
};
const frames_ = (n) => framesFor(a.dir, n);
let failed = 0;
const problem = (what) => {
  failed++;
  console.error(`  ${what}`);
};

/**
 * Where the pictures point, in the window's points (its default size, 1450 × 951; the sidebar 320
 * wide after the rail): the mark of the first row of Studio's (its folder, first by use), the
 * button of «Organizza chat» and its menus' items as they draw, and the sidebar as the mock-ups
 * show it. Read from the window's own pictures of this rig.
 */
const geometry = {
  mark: { x: 358, y: 160 },
  menu: {
    header: { x: 300, y: 120 },
    // The menu opens at (277, 106), 305 wide; «Mostra» opens its submenu at (581, 207).
    group: { x: 340, y: 127 },
    filter: { x: 340, y: 193 },
    show: { x: 340, y: 226 },
    showStudio: { x: 640, y: 302 },
  },
  sidebarCrop: [64, 50, 320, 560],
};

async function studio(env = {}) {
  const before = existsSync(b.coreFile) ? coreOf(b.coreFile) : undefined;
  start(b, [], { env });
  const core = await coreUp(b, before);
  await wait(3000);
  return core;
}

/**
 * One start of Portatile's window: `input` its script; with `shot`, the picture with its popovers
 * after `seconds`, then it quits; without, it is quit once `done` (a line of its log) is heard.
 */
async function window_(args, input, { shot, seconds = 40, done, port, during } = {}) {
  const s = start(a, [...args, "--input", input, ...(shot ? ["--shot", shot, String(seconds)] : [])], { port });
  if (during) await during(s);
  if (shot) {
    for (let i = 0; i < (seconds + 60) * 4 && alive(s.pid); i++) await wait(250);
  } else if (done) {
    await heard(s.log, done, (seconds + 60) * 1000);
  }
  await quit(a);
  return s;
}

/** A picture's sidebar alone, as the mock-ups show it: cut from the window's picture. */
function sidebarOf(file, wide = geometry.sidebarCrop[2]) {
  if (!existsSync(file)) return problem(`${file} was not taken`);
  const cut = file.replace(/\.png$/, "-barra.png");
  copyFileSync(file, cut);
  // The window's own picture is at its screen's scale: 2× on a Retina screen, 1× on another.
  const width = Number(/pixelWidth: (\d+)/.exec(execFileSync("sips", ["-g", "pixelWidth", file], { encoding: "utf8" }))?.[1] ?? 0);
  const scale = width > 2000 ? 2 : 1;
  const [x, y, w, h] = [geometry.sidebarCrop[0], geometry.sidebarCrop[1], wide, geometry.sidebarCrop[3]].map((n) => Math.round(n * scale));
  execFileSync("sips", ["--cropToHeightWidth", String(h), String(w), "--cropOffset", String(y), String(x), cut], { stdio: "ignore" });
}

try {
  // ---- Studio's rows with a waiting chat and an Orchestra one (once per rig).
  const marked = join(r.temp, "marked.json");
  if (!existsSync(marked)) {
    const core = await studio();
    const rpc = rpcAt(core);
    await rpc({ method: "orchestra.settings.patch", patch: { enabled: true } });
    const waiting = await rpc({ method: "conversation.create", cwd: b.workspace, provider: "demo" });
    await rpc({ method: "run.start", conversationId: waiting.id, text: "approval: posso pubblicare il nuovo menu?" });
    await rpc({ method: "conversation.rename", conversationId: waiting.id, title: "Pubblicare il nuovo menu" });
    const conductor = await rpc({ method: "conversation.create", cwd: b.workspace, provider: "demo" });
    await rpc({ method: "run.start", conversationId: conductor.id, text: "orchestra 2 4" });
    await settled(rpc, conductor.id);
    await rpc({ method: "conversation.rename", conversationId: conductor.id, title: "Riordinare le foto del raccolto" });
    await wait(12_000);
    writeFileSync(marked, JSON.stringify({ waiting: waiting.id, conductor: conductor.id }));
    await quit(b);
  }
  const ind = geometry.mark;
  const menu = geometry.menu;

  for (const [style, theme] of LOOKS) {
    const look = `${style}-${theme}`;
    const pic = (name) => join(out, `${name}-${look}.png`);
    const want = (name) => !only || only.includes(name);
    console.log(`${look}:`);
    // The look, saved in Portatile's own core as Settings saves it.
    start(a, []);
    const core = await coreUp(a);
    const rpc = rpcAt(core);
    const saved = await rpc({ method: "appearance.get" }).catch(() => null);
    await rpc({ method: "appearance.save", appearance: { ...(saved ?? {}), theme } });
    await rpc({ method: "style.activate", id: style });
    await rpc({ method: "sidebar.apply", ops: [{ type: "view.set", view: { byComputer: false, groupBy: "project" } }] });
    await quit(a);
    // Studio again, its chat waiting for the person again (a run that waited does not outlive its core).
    const coreB = await studio();
    const { waiting } = JSON.parse(readFileSync(marked, "utf8"));
    await rpcAt(coreB)({ method: "run.start", conversationId: waiting, text: "approval: posso pubblicare il nuovo menu?" }).catch((e) => problem(`the waiting chat: ${e.message}`));
    await wait(2000);

    // The one list, a Studio chat in front; then the mark's tooltip.
    if (want("una-lista")) {
      await window_(["--chat", key(first)], `${frames_(8)}; picture ${pic("una-lista")}; move ${ind.x} ${ind.y}; wait 300; move ${ind.x + 1} ${ind.y}`, { shot: pic("suggerimento"), seconds: 36 });
      sidebarOf(pic("una-lista"));
      sidebarOf(pic("suggerimento"), 640);
    }

    // «Per computer», in Projects and in Activity; «Organizza chat» on Raggruppa per.
    if (want("per-computer")) {
      const [f1, f2, f3] = ["pc1", "pc2", "pc3"].map((n) => join(r.temp, `${n}-${Date.now()}`));
      await window_([], `${frames_(6)}; await ${f1}; ${frames_(1)}; picture ${pic("per-computer-progetti")}; await ${f2}; ${frames_(1)}; picture ${pic("per-computer-activity")}; await ${f3}; ${frames_(1)}; move ${menu.header.x} ${menu.header.y}; wait 600; press sb-view-menu; wait 900; move ${menu.group.x} ${menu.group.y}; wait 300; move ${menu.group.x + 1} ${menu.group.y}`, {
        shot: pic("organizza-raggruppa"),
        seconds: 60,
        during: async () => {
          const core = await coreUp(a);
          const rpc = rpcAt(core);
          await wait(20_000);
          await rpc({ method: "sidebar.apply", ops: [{ type: "view.set", view: { byComputer: true, groupBy: "project" } }] });
          touch(f1);
          await wait(4000);
          await rpc({ method: "sidebar.apply", ops: [{ type: "view.set", view: { byComputer: true, groupBy: "status" } }] });
          touch(f2);
          await wait(4000);
          await rpc({ method: "sidebar.apply", ops: [{ type: "view.set", view: { byComputer: true, groupBy: "project" } }] });
          touch(f3);
        },
      });
      for (const name of ["per-computer-progetti", "per-computer-activity"]) sidebarOf(pic(name));
      sidebarOf(pic("organizza-raggruppa"), 720);
    }

    // «Organizza chat» on Filtra ▸ Computer.
    if (want("organizza")) {
      await window_([], `${frames_(8)}; move ${menu.header.x} ${menu.header.y}; wait 600; press sb-view-menu; wait 900; move ${menu.filter.x} ${menu.filter.y}; wait 300; move ${menu.filter.x + 1} ${menu.filter.y}`, { shot: pic("organizza-filtra"), seconds: 38, during: oneList });
      sidebarOf(pic("organizza-filtra"), 720);
    }

    // Studio hidden from «Mostra ▸ Studio»: the list without it, then the menu that shows it again.
    if (want("nascosto")) {
      await window_(
        [],
        `${frames_(8)}; move ${menu.header.x} ${menu.header.y}; wait 600; press sb-view-menu; wait 900; move ${menu.show.x} ${menu.show.y}; wait 300; move ${menu.show.x + 1} ${menu.show.y}; wait 900; ${into(menu.show, menu.showStudio)}; down ${menu.showStudio.x} ${menu.showStudio.y}; up ${menu.showStudio.x} ${menu.showStudio.y}; wait 2500; picture ${pic("nascosto")}; move ${menu.header.x} ${menu.header.y}; wait 600; press sb-view-menu; wait 900; move ${menu.show.x} ${menu.show.y}; wait 300; move ${menu.show.x + 1} ${menu.show.y}`,
        { shot: pic("nascosto-mostra"), seconds: 48, during: oneList },
      );
      sidebarOf(pic("nascosto"));
      sidebarOf(pic("nascosto-mostra"), 720);
      // Settings › Computer says it, and «Mostra» there brings Studio back to the sidebar.
      const port = await freePort();
      const back = join(r.temp, `back-${Date.now()}`);
      await window_(["--open", "settings:computer"], `${frames_(3)}; picture ${pic("nascosto-impostazioni")}; await ${back}; wait 2500; picture ${pic("nascosto-tornato")}; say back`, {
        port,
        done: /^say back: /,
        seconds: 90,
        during: async () => {
          const page = await computerPage(port);
          await until(page, `document.body.innerText.includes("Nascosto dalla barra laterale")`, 30_000, "«Nascosto dalla barra laterale»").catch((e) => problem(e.message));
          await wait(8000);
          await press(page, "Mostra").catch((e) => problem(e.message));
          await until(page, `!document.body.innerText.includes("Nascosto dalla barra laterale")`, 15_000, "Studio shown again").catch((e) => problem(e.message));
          await page.evaluate(`window.cadregaDesktop.shell.request({ action: "settings.close" }).catch(() => {}), true`).catch(() => {});
          page.close();
          touch(back);
        },
      });
    }

    // Studio cut off the relay: its rows dimmed, saying when it was last seen.
    if (want("non-raggiungibile")) {
      gates.b.cut();
      await quit(b);
      await window_([], `${frames_(9)}; picture ${pic("non-raggiungibile")}; move ${ind.x} ${ind.y}; wait 300; move ${ind.x + 1} ${ind.y}`, { shot: pic("non-raggiungibile-suggerimento"), seconds: 38, during: oneList });
      sidebarOf(pic("non-raggiungibile"));
      sidebarOf(pic("non-raggiungibile-suggerimento"), 640);
      gates.b.open();
    }

    // Studio on another wire integer: its mark amber.
    if (want("altra-versione")) {
      await quit(b);
      await studio({ CADREGA_TEST_WIRE: olderWire });
      const captured = await window_([], `${frames_(9)}; picture ${pic("altra-versione")}; move ${ind.x} ${ind.y}; wait 300; move ${ind.x + 1} ${ind.y}; wait 1000; beliefs versione`, { shot: pic("altra-versione-suggerimento"), seconds: 38, during: oneList });
      if (!readFileSync(captured.log, "utf8").split("\n").some((line) => line.startsWith("tip versione: computer:") && line.includes("versione diversa: aggiorna «Studio»"))) {
        problem(`${look}: the photographed tooltip did not name the Mac to update`);
      }
      sidebarOf(pic("altra-versione"));
      sidebarOf(pic("altra-versione-suggerimento"), 640);
    }
    await quit(b);
  }
} catch (error) {
  problem(error.stack ?? error.message);
} finally {
  for (const it of [a, b]) await quit(it, 10_000);
  await r.close();
  console.log(`${out}: ${failed ? `${failed} problems` : "all taken"}`);
  process.exit(failed ? 1 : 0);
}

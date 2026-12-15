// The window-wide layers the shell draws itself (apps/shell/src/overlay): ⌘K, the common
// dialogs and the image viewer, pictured in Flat and Fumé, dark and light. Staged scenes: no
// core, no helper, no page; the shell's window under the shield, with the live app's variables
// taken away.
//
//   cargo build -p cadrega-shell
//   node scripts/shell/overlay-nativo.mjs [out=.test-data/overlay-nativo] [bin=target/debug/cadrega-shell] [only=flat-scuro,…] [layers=cerca,rinomina,…]
//
// Writes <out>/<style>-<mode>-<layer>.png:
//
// - cerca: ⌘K with a query typed (`layer search`, then text through AppKit's input);
// - vuota: ⌘K with a query that finds nothing;
// - rinomina: «Rinomina la chat», its title selected in the field;
// - elimina: «Elimina» on a Bot, the confirmation that destroys;
// - errore: what went wrong, one button;
// - immagine: the viewer on an attachment no core serves («Immagine non disponibile»), its bar.
import { createCheckData, launchShellSync } from "../check-shell.mjs";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const option = (name, fallback) => process.argv.slice(2).find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const out = resolve(option("out", ".test-data/overlay-nativo"));
const bin = resolve(option("bin", "target/debug/cadrega-shell"));
const list = (name) => option(name, "").split(",").filter(Boolean);
const [only, layers] = [list("only"), list("layers")];
mkdirSync(out, { recursive: true });

const now = Date.parse("2026-12-06T10:30:00+01:00");
const min = 60_000;
const id = (name) => `00000000-0000-4000-8000-${Buffer.from(name).toString("hex").padEnd(12, "0").slice(0, 12)}`;
const chat = (name, title, cwd, ago, patch = {}) => ({ id: id(name), title, cwd, provider: "claude", model: "claude-opus-5-5", state: "completed", runId: null, updatedAt: now - ago * min, createdAt: now - 600 * min, ...patch });
const conversations = [
  chat("piano", "Piano del login con le passkey", "/fixture/progetti/cadrega", 3),
  chat("shell", "Shell senza Electron: le superfici native", "/fixture/progetti/cadrega", 12),
  chat("sito", "Pagina dei prezzi del sito", "/fixture/progetti/sito", 95),
  chat("note", "Note della riunione di lunedì", "/fixture/progetti/appunti", 60 * 26),
  chat("ada", "Ada", "/fixture/bots/ada", 40, { bot: { name: "Ada", label: "", description: "", shape: "cubo", color: "blue" } }),
];
const fume = JSON.parse(readFileSync(new URL("../../apps/shell/src/kit/data/certified-styles.json", import.meta.url), "utf8")).find((s) => s.id === "fume");
const scene = (style, theme) => ({
  now,
  bootstrap: { conversations, approvals: [], providers: [], defaultCwd: "/fixture/progetti/cadrega" },
  selected: id("piano"),
  appearance: { theme },
  ...(style ? { style } : {}),
});

const steps = {
  cerca: "wait 1500; layer search; wait 500; text log; wait 500",
  vuota: "wait 1500; layer search; wait 500; text nessuna cosa così; wait 500",
  rinomina: `wait 1500; layer rename ${id("piano")}; wait 700`,
  elimina: `wait 1500; layer bot.delete ${id("ada")}; wait 700`,
  errore: "wait 1500; layer error Il core non ha risposto in tempo: riprova tra poco.; wait 700",
  immagine: "wait 1500; viewer; wait 900",
};

// Without the live app's variables; shielded; data in a folder this launcher made.
const env = { ...process.env, CADREGA_SHELL_SIZE: "1450x950" };
for (const key of Object.keys(env)) if (key.startsWith("CADREGA_") && key !== "CADREGA_SHELL_SIZE") delete env[key];
delete env.CLAUDE_CONFIG_DIR;
process.env.TZ = "Europe/Rome";

for (const [style, doc] of [["flat", null], ["fume", fume]]) {
  for (const [mode, theme] of [["scuro", "dark"], ["chiaro", "light"]]) {
    const name = `${style}-${mode}`;
    if (only.length && !only.includes(name)) continue;
    const file = join(out, `scene-${name}.json`);
    writeFileSync(file, JSON.stringify(scene(doc, theme), null, 1));
    for (const [layer, input] of Object.entries(steps)) {
      if (layers.length && !layers.includes(layer)) continue;
      const picture = join(out, `${name}-${layer}.png`);
      const data = createCheckData(tmpdir());
      const r = launchShellSync(bin, ["--fixture", file, "--input", input, "--shot", picture, "4"], { env: { ...env, CADREGA_SHELL_SHIELD: "1", CADREGA_DATA_DIR: data }, encoding: "utf8", timeout: 60_000 });
      console.log(`${name}-${layer}: ${r.status === 0 ? picture : `failed (${r.status}) ${(r.stderr ?? "").slice(-600)}`}`);
    }
  }
}

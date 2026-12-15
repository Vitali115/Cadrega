// The sub-agents' marks in their account's shades, in the native timeline (docs/settings.md,
// Settings › Providers): one staged chat at work on a second Claude account (green), its three
// sub-agents, and a chat it started on a Codex account (blue) with two sub-agents of its own,
// pictured with the switch off and on, in the dark and in the light.
//
//   cargo build --release -p cadrega-shell
//   node scripts/shell/agenti-tinta.mjs [out=.test-data/agenti-tinta] [bin=target/release/cadrega-shell] [scene=grafite]
//
// Writes the scene to <out>/scene.json and <out>/{spento,acceso}-{scuro,chiaro}.png. Synthetic
// accounts and chats, no core, no provider: the switch and the accounts are the file's
// (`--worklog-view … --tint`), and the window takes neither the focus nor the pointer.
//
// `scene=grafite`: a chat on a Codex account in Graphite, its six sub-agents done (still
// shapes, whose centre turns dark where the shade is too light for white), switch on, in the
// dark and in the light: <out>/grafite-{scuro,chiaro}.png and <out>/grafite.json (what the web
// side draws beside it, scripts/shell/agenti-tinta-web.mjs).
import { launchShellSync } from "../check-shell.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const option = (name, fallback) => process.argv.slice(2).find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1) ?? fallback;
const out = resolve(option("out", ".test-data/agenti-tinta"));
const bin = resolve(option("bin", "target/release/cadrega-shell"));
mkdirSync(out, { recursive: true });

process.env.TZ = "Europe/Rome";
const now = Date.parse("2026-11-17T16:30:00+01:00");
const min = 60_000;
const id = (name) => `00000000-0000-4000-8000-${Buffer.from(name).toString("hex").padEnd(12, "0").slice(0, 12)}`;
const run = "run-dir";
const at = now - 6 * min;
const base = { conversationId: id("dir"), runId: run, turnId: "turn-dir", provider: "claude" };

// Three sub-agents of the chat's own (a Claude account: creatures), started together.
const subs = [
  ["sub-a", "Legge il flusso di login"],
  ["sub-b", "Cerca i test delle passkey"],
  ["sub-c", "Confronta le due API"],
];
const items = [
  { ...base, id: "u1", kind: "user", title: "", text: "Rifai il login con le passkey: tre subagenti leggono, una chat su Codex rivede.", status: "completed" },
  { ...base, id: "c1", kind: "assistant", title: "", text: "Avvio tre subagenti per leggere il codice, e una chat su Codex per la revisione.", status: "completed", responsePhase: "commentary" },
  ...subs.map(([name, title]) => ({ ...base, id: `row-${name}`, kind: "tool", title, text: "", status: "running", activity: { kind: "agent", agentId: id(name), agentStatus: "running" } })),
  {
    ...base,
    id: "row-rev",
    kind: "tool",
    title: "Revisione",
    text: "",
    status: "running",
    provider: "codex",
    activity: { kind: "agent", agentId: id("rev"), agentStatus: "running", resolution: "session", chat: { id: id("rev"), key: "rev", role: "revisione" } },
  },
].map((item, order) => ({ order: order + 1, seq: order + 1, createdAt: at + order * 1000, ...item }));

const executions = [
  ...subs.map(([name, title], i) => ({ id: id(name), kind: "agent", name: title, status: "running", startSeq: 3 + i, startedAt: at + 3000, provider: "claude", tokens: 12_000 + 3000 * i })),
  {
    id: id("rev"),
    kind: "agent",
    name: "Revisione",
    status: "running",
    startSeq: 6,
    startedAt: at + 5000,
    provider: "codex",
    // The started chat, on the second account, with two sub-agents of its own (shapes).
    chat: { id: id("rev"), key: "rev", title: "Revisione", provider: "codex", role: "revisione", state: "running", doing: "reading login.ts", agents: 2, agentsTotal: 2, running: [{ id: "codex-agent-1", kind: "agent" }, { id: "codex-agent-2", kind: "agent" }] },
  },
];
const turns = [{ id: "turn-dir", conversationId: id("dir"), runId: run, status: "running", startedAt: at, startSeq: 1, endSeq: items.length }];

const scene = {
  chat: id("dir"),
  now,
  timeZone: "Europe/Rome",
  items,
  turns,
  executions,
  diffs: {},
  history: {},
  conversations: [],
  attachments: null,
  // `--tint`: the accounts (models.list's), their colours (Settings › Providers), each chat's.
  catalog: {
    models: [],
    accounts: [
      { id: "claude:default", provider: "claude", label: "Claude" },
      { id: "claude:studio", provider: "claude", label: "Claude · studio" },
      { id: "codex:lavoro", provider: "codex", label: "Codex · lavoro" },
    ],
  },
  providers: { order: [], colors: { "claude:studio": "green", "codex:lavoro": "blue" }, hidden: [] },
  accounts: {
    [id("dir")]: { provider: "claude", providerInstanceId: "claude:studio" },
    [id("rev")]: { provider: "codex", providerInstanceId: "codex:lavoro" },
  },
};
// The Graphite account's chat: six sub-agents of its own, done.
const grafite = (() => {
  const base = { conversationId: id("gra"), runId: "run-gra", turnId: "turn-gra", provider: "codex" };
  const names = ["g-legge", "g-cerca", "g-misura", "g-scrive", "g-prova", "g-rivede"];
  const items = [
    { ...base, id: "u1", kind: "user", title: "", text: "Sei subagenti, uno per parte del login.", status: "completed" },
    { ...base, id: "c1", kind: "assistant", title: "", text: "Hanno finito tutti e sei: ecco cosa hanno trovato.", status: "completed", responsePhase: "commentary" },
    ...names.map((n, i) => ({ ...base, id: `row-${n}`, kind: "tool", title: `Parte ${i + 1}`, text: "", status: "completed", activity: { kind: "agent", agentId: id(n), agentStatus: "completed" } })),
  ].map((item, order) => ({ order: order + 1, seq: order + 1, createdAt: at + order * 1000, ...item }));
  return {
    ids: names.map(id),
    scene: {
      chat: id("gra"),
      now,
      timeZone: "Europe/Rome",
      items,
      turns: [{ id: "turn-gra", conversationId: id("gra"), runId: "run-gra", status: "completed", startedAt: at, endedAt: at + 60_000, startSeq: 1, endSeq: items.length }],
      executions: [],
      diffs: {},
      history: {},
      conversations: [],
      attachments: null,
      catalog: { models: [], accounts: [{ id: "codex:default", provider: "codex", label: "Codex" }, { id: "codex:grafite", provider: "codex", label: "Codex · grafite" }] },
      providers: { order: [], colors: { "codex:grafite": "graphite" }, hidden: [] },
      accounts: { [id("gra")]: { provider: "codex", providerInstanceId: "codex:grafite" } },
    },
  };
})();
const graphite = option("scene", "") === "grafite";
const file = join(out, graphite ? "scene-grafite.json" : "scene.json");
writeFileSync(file, JSON.stringify(graphite ? grafite.scene : scene, null, 1));
if (graphite) writeFileSync(join(out, "grafite.json"), JSON.stringify({ ids: grafite.ids, provider: "codex", preset: "graphite" }, null, 1));

// Without the live app's variables; shielded.
const env = { ...process.env, CADREGA_DATA_DIR: join(out, "data"), CADREGA_SHELL_SHIELD: "1" };
for (const key of Object.keys(env)) if (key.startsWith("CADREGA_") && !["CADREGA_DATA_DIR", "CADREGA_SHELL_SHIELD"].includes(key)) delete env[key];
delete env.CLAUDE_CONFIG_DIR;
for (const [name, tint] of graphite ? [["grafite", true]] : [["spento", false], ["acceso", true]]) {
  for (const [mode, theme] of [["scuro", "dark"], ["chiaro", "light"]]) {
    const picture = join(out, `${name}-${mode}.png`);
    const args = ["--timeline-proto", "--worklog-view", file, "--width", "760", "--theme", theme, ...(tint ? ["--tint"] : []), "--shot", picture, "2"];
    const r = launchShellSync(bin, args, { env: { CADREGA_SHELL_SHIELD: "1", ...env }, encoding: "utf8", timeout: 60_000 });
    console.log(`${name}-${mode}: ${r.status === 0 ? picture : `failed (${r.status}) ${r.stderr.slice(-400)}`}`);
  }
}

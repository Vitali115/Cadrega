/**
 * What the Rust client (crates/core-client) is checked against: for each zod schema it
 * mirrors, its JSON Schema, its defaults and a sample with every field set; and the certified
 * styles with the colours they resolve to in each mode. The Rust tests read every field of
 * the samples, every enum value of the schemas and every colour, so a contract that moves
 * without the client fails `cargo test`. `write-fixtures.mjs` writes them; a contracts test fails
 * when the written file is older than the contracts.
 */
import { z } from "zod";
import {
  CERTIFIED_STYLES,
  STYLE_COMPONENTS,
  STYLE_COMPONENT_IDS,
  STYLE_FAMILY_IDS,
  STYLE_MATERIAL_IDS,
  appearanceSchema,
  composerCommandsSchema,
  commandSchema,
  conversationGoalSchema,
  turnModeSchema,
  exceptionPaint,
  orchestraSettingsSchema,
  sidebarStateSchema,
  styleDocSchema,
  styleMaterials,
  workspaceStateSchema,
  type ChatPresence,
  type Conversation,
  type OrchestraAsk,
  type OrchestraTreeState,
  type StyleDoc,
  type StyleMaterial,
  type StylePaint,
  type TurnFailure,
} from "../../packages/contracts/src/index";

type Json = Record<string, unknown>;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const paint = (top: string): StylePaint => ({ top, middle: "#202020", at: 40, bottom: "#303030" });

const workspace = {
  browserHome: uuid(1),
  open: true,
  view: "full",
  swapped: true,
  width: 520.5,
  active: uuid(2),
  layouts: {
    new: { open: true, view: "full", active: "chat", used: 1_730_000_000_000, activity: false, lastReal: uuid(2) },
    [uuid(3)]: { open: false, view: "side", active: null, used: 1_730_000_000_001, activity: true, lastReal: uuid(2) },
  },
  floating: { anchor: "center", width: 700, height: 500.5, minimized: true },
  tabs: [
    {
      id: uuid(2),
      owner: uuid(3),
      pinned: true,
      // A virgin «+» tab's mark (the key the builds before it drop).
      virgin: true,
      type: "browser",
      title: "Docs",
      browser: { tabId: uuid(4), conversationId: uuid(3), url: "https://example.com/" },
      chat: { conversationId: uuid(5) },
      agents: { executionId: "exec-1" },
      spazio: { pageId: "page_1" },
      app: { kind: "package", appId: "pull-requests", version: "1.0.0" },
      canvas: { artifactId: uuid(6), page: "Home" },
      file: { cwd: "/work", path: "src/main.rs", preview: true },
      review: { scope: "branch", runId: "run-1", base: "main", path: "README.md" },
      voice: { mode: "transcript", callId: uuid(7), linkedChatId: uuid(8) },
      // In workspace.json the Widget tab is a new tab with this mark (workspace-state.ts).
      tool: "widgets",
      // And the Dispositivo tab with this one (a key the builds before it drop).
      device: true,
      // And the Artefatti tab with this one (a key the builds before it drop).
      artifacts: true,
    },
  ],
};

const sidebar = {
  pinned: [uuid(1)],
  projectOrder: ["/work"],
  collapsed: ["/work"],
  archived: [uuid(2)],
  bots: "sidebar",
  pinnedProjects: ["/work"],
  hiddenProjects: ["/old"],
  view: { groupBy: "status", sortBy: "title", direction: "asc", filter: "pull-request", metadata: false, emptyGroups: true, byComputer: true, later: true },
  collapsedGroups: ["running"],
  width: 312,
  hidden: true,
  openFamilies: [uuid(3)],
  later: [
    { id: uuid(4), at: 1_764_547_200_000, until: 1_764_576_000_000, note: "Riprendere dal piano, «passo 3»" },
    { id: uuid(5), at: 1_764_500_000_000, until: 1_764_500_060_000, note: "A line with emoji 🚀" },
  ],
};

const appearance = {
  theme: "system",
  language: "en",
  sidebar: { enabled: false, intensity: 10 },
  center: { enabled: true, intensity: 20 },
  panels: { enabled: true, intensity: 30.5 },
  menus: { enabled: false, intensity: 60 },
  font: "system",
  themes: {
    dark: { preset: "custom", accent: "#ff0000", surface: "#000000", ink: "#ffffff", contrast: 70 },
    light: { preset: "custom", accent: "#00ff00", surface: "#ffffff", ink: "#000000", contrast: 30 },
  },
  timelineIcons: true,
  autoTitles: false,
  titleWriter: { provider: "claude", account: "claude:abc", model: "claude-haiku-5-5" },
  canvasToolbar: "simple",
  doubleCommand: false,
  movesetWalk: "active",
  transcriptView: "detailed",
  transcriptViews: { [uuid(1)]: "reasoning" },
  providers: { order: ["claude:default"], colors: { "claude:default": "orange" }, hidden: ["grok:default"] },
};

/** A custom copy of Fumé with every field a style can hold. */
function styleSample(): StyleDoc {
  const fume = CERTIFIED_STYLES.find((style) => style.id === "fume")!;
  const full = (m: StyleMaterial): StyleMaterial => ({ ...m, fill: paint(m.fill.top), edge: paint("#404040"), ink: m.ink ?? "#eeeeee" });
  const materials = Object.fromEntries(STYLE_MATERIAL_IDS.map((id) => [id, full(fume.materials[id])])) as StyleDoc["materials"];
  return {
    ...fume,
    id: "custom-sample",
    name: "Sample",
    kind: "custom",
    basedOn: "fume",
    revision: 3,
    createdAt: 1_730_000_000_000,
    updatedAt: 1_730_000_000_500,
    updatedBy: { kind: "agent", conversationId: uuid(7) },
    materials,
    light: materials,
    families: Object.fromEntries(STYLE_FAMILY_IDS.map((id) => [id, { ...fume.families[id], radius: 12.5 }])) as StyleDoc["families"],
    exceptions: {
      composer: { material: "well", elevation: 3, radius: 18, fill: paint("#111111"), edge: paint("#222222"), light: { fill: paint("#eeeeee"), edge: paint("#dddddd") } },
    },
    shapes: { run: "joined", corners: "squircle", selection: "line", views: "titles" },
    botLight: { light: 0.3, blur: 40, colour: 2 },
  };
}

/** Where the sample leaves a field of the schema unset: a sample must hold every one. */
function unset(schema: Json, value: unknown, path: string, out: string[]) {
  if (value === null || value === undefined) return;
  const branches = (schema.anyOf ?? schema.oneOf) as Json[] | undefined;
  if (branches) {
    const live = branches.filter((branch) => branch.type !== "null");
    // A union of shapes stays JSON on the Rust side.
    if (live.length === 1) unset(live[0]!, value, path, out);
    return;
  }
  if (schema.type === "array" && schema.items) {
    const items = value as unknown[];
    if (!items.length) out.push(`${path}[] is empty`);
    for (const item of items) unset(schema.items as Json, item, `${path}[]`, out);
    return;
  }
  if (schema.type !== "object") return;
  const object = value as Json,
    properties = (schema.properties ?? {}) as Record<string, Json>;
  for (const [key, property] of Object.entries(properties)) {
    if (!(key in object)) out.push(`${path}.${key}`);
    else unset(property, object[key], `${path}.${key}`, out);
  }
  const record = schema.additionalProperties as Json | boolean | undefined;
  if (record && typeof record === "object" && Object.keys(record).length) {
    const keys = Object.keys(object).filter((key) => !(key in properties));
    if (!keys.length) out.push(`${path}{} is empty`);
    for (const key of keys) unset(record, object[key], `${path}{}`, out);
  }
}

/** Every enum of a schema by where it is: `tabs[].type`, `layouts{}.view`, `exceptions{key}`. */
function enums(schema: Json, path: string, out: Record<string, unknown[]>) {
  if (Array.isArray(schema.enum)) out[path] = schema.enum;
  for (const branch of [...((schema.anyOf ?? []) as Json[]), ...((schema.oneOf ?? []) as Json[]), ...((schema.allOf ?? []) as Json[])])
    enums(branch, path, out);
  if (schema.items) enums(schema.items as Json, `${path}[]`, out);
  for (const [key, property] of Object.entries((schema.properties ?? {}) as Record<string, Json>))
    enums(property, path ? `${path}.${key}` : key, out);
  if (schema.additionalProperties && typeof schema.additionalProperties === "object") enums(schema.additionalProperties as Json, `${path}{}`, out);
  if (schema.propertyNames) enums(schema.propertyNames as Json, `${path}{key}`, out);
}

function entry(name: string, schema: z.ZodType, sample: unknown, defaults: boolean) {
  const jsonSchema = z.toJSONSchema(schema, { unrepresentable: "any" }) as Json;
  const parsed = schema.parse(sample);
  const missing: string[] = [];
  unset(jsonSchema, parsed, name, missing);
  if (missing.length) throw new Error(`The ${name} sample leaves fields unset: ${missing.join(", ")}`);
  const found: Record<string, unknown[]> = {};
  enums(jsonSchema, "", found);
  return { ...(defaults ? { defaults: schema.parse({}) } : {}), sample: parsed, enums: found, jsonSchema };
}

/** A style's colours in a mode as the stylesheets resolve them: materials, and each component's own. */
function resolved(doc: StyleDoc, mode: "dark" | "light") {
  const materials = styleMaterials(doc, mode);
  const components = Object.fromEntries(
    STYLE_COMPONENT_IDS.map((id) => {
      const exception = doc.exceptions[id],
        family = doc.families[STYLE_COMPONENTS[id].family],
        fill = exceptionPaint(exception, "fill", mode),
        edge = exceptionPaint(exception, "edge", mode);
      return [id, { ...materials[exception?.material ?? family.material], ...(fill ? { fill } : {}), ...(edge ? { edge } : {}) }];
    }),
  );
  return { materials, components };
}

/**
 * Orchestra as the shell reads it (docs/orchestra.md): a first chat whose chats ask the
 * person and have used the tree's budget, a started chat with every field of its link, what
 * a started chat's presence says, and a tree's state. TypeScript interfaces, not schemas: the
 * samples are typed against them (`satisfies`), and the Rust tests read every field the shell
 * shows.
 */
const failure: TurnFailure = {
  class: "usage_limit",
  message: "You've hit your usage limit",
  code: "usageLimitExceeded",
  resetAt: 1_730_000_600_000,
  windows: ["five_hour"],
  evidence: "structured",
  retryable: false,
};
const ask: OrchestraAsk = { chat: uuid(21), at: 1_730_000_000_100, kind: "question", approval: uuid(22), question: "Quale branch uso?", offered: true };
const orchestra = {
  first: {
    id: uuid(20),
    title: "Direttore",
    cwd: "/work",
    provider: "claude",
    model: "claude-opus-5-5",
    state: "completed",
    runId: null,
    updatedAt: 1_730_000_000_000,
    orchestraMore: 8,
    orchestraFull: { at: 1_730_000_000_001 },
    orchestraBudget: 15,
    orchestraBudgetMore: 5,
    orchestraOver: { at: 1_730_000_000_002 },
    orchestraAsks: [ask, { chat: uuid(23), at: 1_730_000_000_200, kind: "permission", approval: uuid(24), question: "Bash: pnpm test" }],
    orchestraForked: {
      mode: "copy",
      chats: [
        { id: uuid(25), key: "review", title: "Revisione", copy: uuid(21), state: "running" },
        { id: uuid(26), key: "docs", title: "Documentazione", error: "its history could not be read" },
      ],
      told: true,
    },
    scores: [
      {
        id: "s",
        title: "Piano",
        onFailure: "continue",
        tell: "end",
        createdAt: 1_730_000_000_000,
        tasks: [
          { id: "a", title: "Analisi", prompt: "x", needs: [], state: "started", chat: uuid(21) },
          { id: "b", title: "Test", prompt: "y", needs: ["a"], state: "skipped", skippedFor: "a" },
        ],
      },
    ],
  } satisfies Conversation,
  started: {
    id: uuid(21),
    title: "Revisione",
    cwd: "/work",
    provider: "codex",
    model: "gpt-6.1-sol",
    state: "failed",
    runId: null,
    updatedAt: 1_730_000_000_000,
    orchestra: {
      parent: uuid(20),
      root: uuid(20),
      depth: 1,
      key: "review",
      role: "revisione",
      context: "prompt",
      report: { turnId: "t1", runId: "r1", status: "interrupted", reason: "fork", unstarted: true, startedAt: 1_730_000_000_000, at: 1_730_000_000_500, failure },
      priority: 1,
      budget: 5,
      overBudget: { at: 1_730_000_000_400, spent: 5.2 },
      copyOf: uuid(25),
    },
  } satisfies Conversation,
  presence: {
    id: uuid(21),
    key: "review",
    model: "gpt-6.1-sol",
    effort: "high",
    role: "revisione",
    depth: 1,
    detached: false,
    title: "Revisione",
    provider: "codex",
    state: "failed",
    doing: "running: pnpm test",
    agents: 1,
    agentsTotal: 3,
    jobs: 1,
    jobsTotal: 2,
    lingers: false,
    chats: 2,
    asks: true,
    question: "Quale branch uso?",
    files: { changed: 3, additions: 40, deletions: 2 },
    shown: false,
    unread: true,
    score: { id: "s", task: "a" },
    account: "Lavoro",
    notes: 2,
    stalled: 1_730_000_000_300,
    spent: { tokens: 412_000, cost: 1.84, unpriced: 1_200 },
    branch: { tokens: 980_000, cost: 5.2 },
    budget: 5,
    overBudget: true,
    priority: -1,
    failure,
    elsewhere: uuid(26),
    chatsAtWork: 2,
    settled: false,
    agentsFailed: 1,
    jobsFailed: 1,
    running: [
      { id: uuid(27), kind: "agent", name: "Rilegge il diff" },
      { id: uuid(28), kind: "background-command", name: "pnpm test --watch" },
    ],
    stop: { kind: "run", parent: uuid(20), runId: uuid(29) },
  } satisfies Required<ChatPresence>,
  tree: {
    chats: { used: 6, limit: 32, more: 8 },
    atOnce: { working: 2, queued: 1, limit: 4 },
    depth: { used: 2, limit: 2 },
    full: { at: 1_730_000_000_001 },
    spent: { tokens: 2_400_000, cost: 15.4, unpriced: 3_000 },
    budget: { limit: 20, more: 5, own: true, reached: { at: 1_730_000_000_002 } },
    asks: [ask],
    work: { startedAt: 1_730_000_000_000, chats: 6, atWork: 3, endedAt: 1_730_000_900_000 },
  } satisfies Required<OrchestraTreeState>,
};

const orchestraSettings = {
  enabled: true,
  size: "custom",
  parallel: 6,
  depth: 3,
  total: 40,
  wakes: 30,
  providers: ["claude", "codex"],
  shown: true,
  resume: false,
  answers: "starter",
  answersPerTurn: 2,
  accounts: "starter",
  accountsAllowed: { "codex:work": true },
  stallMinutes: 5,
  budget: 15,
  forkChats: "leave",
};

export function fixtures() {
  const custom = styleSample();
  return {
    goal: {
      set: commandSchema.parse({ method: "goal.set", conversationId: uuid(1), objective: "Ship", status: "paused" }),
      clear: commandSchema.parse({ method: "goal.clear", conversationId: uuid(1) }),
      answer: { goal: conversationGoalSchema.parse({ objective: "Ship", status: "usageLimited", createdAt: 1000, updatedAt: 5000, timeUsedSeconds: 4, tokensUsed: 200, tokenBudget: null, native: true }) },
      user: { id: uuid(2), kind: "user", status: "completed", modes: [turnModeSchema.parse("goal")] },
      assistant: { id: uuid(3), kind: "assistant", status: "completed", goalCompleted: { elapsedSeconds: 4 } },
    },
    composer: composerCommandsSchema.parse({
      provider: "claude",
      commands: [
        { id: "plan", command: "/plan", title: "Plan", description: "Plan first", kind: "mode", mode: "plan", provider: "claude", source: "cadrega", native: true },
        { id: "goal", command: "/goal", title: "Goal", description: "Finish the goal", kind: "mode", mode: "goal", source: "cadrega", native: false },
        { id: "review", command: "/review", title: "Review", description: "", kind: "native", source: "cli" },
        { id: "check", command: "/check", title: "Check", description: "", kind: "skill", source: "project" },
      ],
    }),
    schemas: {
      workspaceState: entry("workspaceState", workspaceStateSchema, workspace, true),
      sidebarState: entry("sidebarState", sidebarStateSchema, sidebar, true),
      appearance: entry("appearance", appearanceSchema, appearance, true),
      styleDoc: entry("styleDoc", styleDocSchema, custom, false),
      orchestraSettings: entry("orchestraSettings", orchestraSettingsSchema, orchestraSettings, true),
    },
    orchestra,
    styles: {
      materials: STYLE_MATERIAL_IDS,
      families: STYLE_FAMILY_IDS,
      components: Object.fromEntries(STYLE_COMPONENT_IDS.map((id) => [id, STYLE_COMPONENTS[id].family])),
      docs: [...CERTIFIED_STYLES, custom].map((doc) => ({
        doc: styleDocSchema.parse(doc),
        dark: resolved(doc, "dark"),
        light: resolved(doc, "light"),
      })),
    },
  };
}

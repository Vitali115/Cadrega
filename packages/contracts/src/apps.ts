import { z } from "zod";
import type { Provider } from "./index";

/**
 * Apps (docs/apps.md): what a person adds to or takes from Cadrega. A manifest says
 * where an app shows, what it lets an agent do and what it needs. Cadrega's own are
 * compiled in as data; a package on disk can never claim to be one of them.
 */

export const APP_PROVIDERS = ["claude", "codex", "grok", "meta", "antigravity", "opencode", "mistral"] as const satisfies readonly Provider[];

/** Where an app can show. Each maps to a place in the window, see docs/apps.md. */
export const appSurfacesSchema = z
  .object({
    /** A tab in the right panel: a tool type for Cadrega's own, a view for the others. */
    tab: z.object({ type: z.string().max(40).optional(), label: z.string().max(60).optional() }).optional(),
    /** A section of the Activity panel. Data only, so nothing of the app runs beside the chat. */
    activity: z.object({ title: z.string().max(60), tool: z.string().max(200).optional(), refreshSeconds: z.number().int().min(60).max(86400).default(300) }).optional(),
    /** A block in the conversation. */
    chat: z.boolean().optional(),
    /** The whole window. */
    page: z.string().max(60).optional(),
    /** Its own page in Settings. */
    settings: z.string().max(60).optional(),
    /** A way in from the composer. */
    composer: z.boolean().optional(),
  })
  .default({});
export type AppSurfaces = z.output<typeof appSurfacesSchema>;

export type AppAgentAccess = {
  /** The MCP server it comes through, and which of its tools when a server hosts several apps. */
  mcp?: string;
  tools?: readonly string[];
  /** A command agents run. */
  cli?: string;
};

export type AppNeeds = {
  /** Sign-ins it takes, any of them: "grok", "codex:chatgpt". */
  account?: readonly string[];
  /** Where its data lives. */
  storage?: string;
  /** It draws in a native window of the desktop app. */
  host?: "desktop";
  /** A program on this computer. */
  program?: string;
};

export type CertifiedApp = {
  id: string;
  name: string;
  description: string;
  /** What turning it off does; absent, it cannot be turned off here. */
  off?: "everything" | "agents";
  /** Its switch lives on another page of Settings, which stays the one place to change it. */
  managedIn?: string;
  surfaces: AppSurfaces;
  agent: AppAgentAccess;
  needs: AppNeeds;
  /** The providers it works with: every one, unless `needs` says otherwise. */
  providers: readonly Provider[];
};

const all = APP_PROVIDERS;
export const CERTIFIED_APPS: readonly CertifiedApp[] = [
  {
    id: "canvas",
    name: "Canvas",
    description: "Designs to iterate on, with boards and notes.",
    off: "everything",
    surfaces: { tab: { type: "canvas" } },
    agent: { mcp: "cadrega_canvas" },
    needs: { storage: "artifacts" },
    providers: all,
  },
  {
    id: "memory",
    name: "Memory",
    description: "Agents read earlier conversations through a command.",
    managedIn: "history",
    surfaces: { settings: "history", composer: true },
    agent: { cli: "history" },
    needs: { storage: "journal" },
    providers: all,
  },
  {
    id: "visual",
    name: "Visuals in chat",
    description: "Charts, tables and small pages inside the answer.",
    off: "agents",
    surfaces: { chat: true },
    agent: { mcp: "cadrega_canvas", tools: ["show_widget", "canvas_show"] },
    needs: {},
    providers: all,
  },
  {
    id: "pages",
    name: "Pages",
    description: "Documents made of blocks, beside the chat.",
    off: "everything",
    surfaces: { tab: { type: "page" } },
    agent: { mcp: "cadrega_canvas", tools: ["page_*"] },
    needs: { storage: "pages" },
    providers: all,
  },
  {
    id: "media",
    name: "Media",
    description: "Images and videos, made from a prompt with no agent turn.",
    off: "everything",
    surfaces: { tab: { type: "media" }, activity: { title: "Media", refreshSeconds: 300 }, page: "Immagini" },
    agent: {},
    needs: { account: ["grok", "codex:chatgpt"], storage: "media" },
    providers: [],
  },
  {
    id: "styles",
    name: "Styles",
    description: "Agents can restyle Cadrega. The page stays yours either way.",
    off: "agents",
    surfaces: { settings: "styles" },
    agent: { mcp: "cadrega_canvas", tools: ["style_*"] },
    needs: {},
    providers: all,
  },
  {
    id: "browser",
    name: "Browser",
    description: "Agents can use your pages. The browser stays yours either way.",
    off: "agents",
    surfaces: { tab: { type: "browser" } },
    agent: { mcp: "cadrega_browser" },
    needs: { host: "desktop" },
    providers: all,
  },
  {
    id: "terminal",
    name: "Terminal",
    description: "Dev servers that outlive a turn, visible and stoppable.",
    off: "everything",
    surfaces: { tab: { type: "terminal" }, activity: { title: "Environment", refreshSeconds: 300 } },
    agent: { cli: "environment" },
    needs: {},
    providers: all,
  },
  {
    id: "pull-requests",
    name: "Pull requests",
    description: "Each chat's pull requests and their live state.",
    off: "everything",
    surfaces: { activity: { title: "Pull requests", refreshSeconds: 300 } },
    agent: { mcp: "cadrega_pull_requests" },
    needs: { program: "gh" },
    providers: all,
  },
  {
    id: "plan",
    name: "Turn plan",
    description: "The agent keeps the steps of its work, which you follow in the Activity panel.",
    off: "agents",
    surfaces: { activity: { title: "Piano", refreshSeconds: 300 } },
    agent: { mcp: "cadrega_turn", tools: ["update_plan", "set_goals", "ask_async"] },
    needs: {},
    // All providers are offered `set_goals`; `update_plan` is offered to `TURN_PROVIDERS` while others show their own plan.
    providers: all,
  },
  {
    id: "bots",
    name: "Bots",
    description: "Chats can message your Bots.",
    managedIn: "bots",
    surfaces: { page: "Bot" },
    agent: { mcp: "cadrega_bots", tools: ["bots_list", "bots_send"] },
    needs: {},
    providers: all,
  },
  {
    id: "wallet",
    name: "Wallet",
    description: "One sign-in per service, and the way every app's tools reach an agent.",
    surfaces: { settings: "wallet" },
    agent: {},
    needs: { storage: "sealed" },
    providers: all,
  },
  {
    id: "voice",
    name: "Voice",
    description: "Talk to the agent, dictate in the composer.",
    managedIn: "voice",
    surfaces: { settings: "voice", composer: true },
    agent: {},
    needs: { account: ["codex:chatgpt"] },
    providers: [],
  },
];
export const CERTIFIED_APP_IDS = new Set(CERTIFIED_APPS.map((app) => app.id));
export const certifiedApp = (id: string) => CERTIFIED_APPS.find((app) => app.id === id);
/** Which app a tool type of the panel belongs to, for the ones that can be turned off. */
export const APP_OF_TAB: Readonly<Record<string, string>> = { canvas: "canvas", page: "pages", media: "media", terminal: "terminal" };

/** What only Cadrega reads in a package: `com.cadrega/app.json`, or `extensions["com.cadrega"]`. */
/** One thing Cadrega does to a page in its hidden window, in the frame. */
const appCheckStepSchema = z.union([
  z.object({ click: z.string().min(1) }).strict(),
  z.object({ type: z.tuple([z.string().min(1), z.string()]) }).strict(),
  z.object({ expect: z.object({ selector: z.string().min(1), text: z.string().optional() }).strict() }).strict(),
  z.object({ wait: z.number().int().min(0).max(3000) }).strict(),
  /** Closes the page and opens it again with the same data, for what has to last. */
  z.object({ reopen: z.literal(true) }).strict(),
]);
export const appCheckSchema = z.object({ id: z.string().min(1).max(80), steps: z.array(appCheckStepSchema).min(1).max(30) });
export const APP_STORE_CATEGORIES = ["creativity", "development", "productivity", "utilities"] as const;
export type AppStoreCategory = (typeof APP_STORE_CATEGORIES)[number];

const storeHttpsUrl = z.string().url().startsWith("https://").max(2000);
export const appStoreMediaSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("image"), src: z.string().min(1).max(400), caption: z.string().max(240).optional() }),
  z.object({ kind: z.literal("video"), src: z.string().min(1).max(400), poster: z.string().min(1).max(400).optional(), caption: z.string().max(240).optional() }),
]);
export const appStoreStorySchema = z.object({
  eyebrow: z.string().min(1).max(60),
  title: z.string().min(1).max(120),
  subtitle: z.string().max(200).optional(),
  art: z.string().min(1).max(400).optional(),
  body: z.string().min(1).max(400),
});
export const appStoreSchema = z
  .object({
    iconDark: z.string().min(1).max(400),
    composerIcon: z.string().min(1).max(400),
    brandColorDark: z.string().regex(/^#[0-9a-f]{6}$/i),
    author: z.string().trim().min(1).max(80),
    icon: z.string().min(1).max(400),
    tagline: z.string().min(1).max(80),
    category: z.enum(APP_STORE_CATEGORIES),
    description: z.string().min(1).max(400),
    media: z.array(appStoreMediaSchema).max(8),
    story: appStoreStorySchema,
    changelog: z.string().min(1).max(400),
    repository: storeHttpsUrl,
    homepage: storeHttpsUrl,
    docs: z.string().min(1).max(400),
    license: z.string().min(1).max(60),
    platforms: z.array(z.string().min(1).max(40)).max(12),
  })
  .partial();
export type AppStoreManifest = z.output<typeof appStoreSchema>;

/** Open Git-backed registry format (Zed Extensions style, Phase 2 ready). */
export const appRegistryEntrySchema = z.object({
  id: z.string().min(1).max(100),
  repository: storeHttpsUrl,
  path: z.string().min(1).max(400).optional(),
  rev: z.string().min(7).max(64),
  version: z.string().min(1).max(40),
  featured: z.boolean().optional(),
});
export const appRegistrySchema = z.object({
  version: z.literal(1),
  apps: z.array(appRegistryEntrySchema).max(500),
});
export type AppRegistry = z.output<typeof appRegistrySchema>;
export type AppRegistryEntry = z.output<typeof appRegistryEntrySchema>;

export const cadregaAppSchema = z.object({
  /** What Settings calls it, since a package's own name is a slug. */
  label: z.string().min(1).max(80).optional(),
  /** Its page asks to make peer connections. Off until the person allows it: see docs/apps.md. */
  peerConnections: z.boolean().optional(),
  /** Only these providers' agents get its tools and skills. Absent, all of them. */
  providers: z.array(z.enum(APP_PROVIDERS)).min(1).optional(),
  surfaces: z
    .object({
      /** A section of the Activity panel, filled by a read-only tool of the package: rows of data, no code. */
      activity: z
        .object({
          title: z.string().min(1).max(60),
          server: z.string().max(100).optional(),
          tool: z.string().min(1).max(200),
          refreshSeconds: z.number().int().min(60).max(86400).default(300),
          /**
           * In which chats' Activity panel the section shows, when the panel names its chat (see
           * `APP_ACTIVITY_VISIBILITY`). Absent, "active".
           */
          visibility: z.enum(["active", "tab", "always"]).optional(),
        })
        .optional(),
      /** A page of the package itself, shown as a tab. */
      tab: z.object({ entry: z.string().min(1).max(400), label: z.string().max(60).optional() }).optional(),
    })
    .default({}),
  /** What an agent-made app's page may reach, as MCP Apps declares it. */
  csp: z.object({ connectDomains: z.array(z.string().max(200)).max(50).default([]), resourceDomains: z.array(z.string().max(200)).max(50).default([]) }).optional(),
  /** Interactions that must keep working: the builder cannot drop them, see docs/apps.md. */
  checks: z.array(appCheckSchema).max(50).optional(),
  /** Optional Store listing metadata (icon, media, story, changelog, links). Missing files never fail install. */
  store: appStoreSchema.optional(),
}).partial({ surfaces: true });
export type CadregaApp = z.input<typeof cadregaAppSchema>;

export type AppStoreMedia =
  | { kind: "image"; src: string; caption?: string }
  | { kind: "video"; src: string; poster?: string; caption?: string };
export type AppStoreStory = {
  eyebrow: string;
  title: string;
  subtitle?: string;
  art?: string;
  body: string;
};
export type AppStoreChangelogEntry = {
  version: string;
  date?: string;
  notes: string;
};
export type AppStoreInfo = {
  icon?: string;
  iconDark?: string;
  composerIcon?: string;
  brandColorDark?: string;
  tagline?: string;
  /** The Cadrega category or the category declared by the external publisher. */
  category?: string;
  /** Sanitized Markdown description (plain text + safe Markdown, max 4 000 chars). */
  description?: string;
  media?: AppStoreMedia[];
  story?: AppStoreStory;
  changelog?: AppStoreChangelogEntry[];
  repository?: string;
  homepage?: string;
  docs?: string;
  license?: string;
  platforms?: string[];
  author?: string;
  keywords?: string[];
};

export type AppServerFact = { name: string; kind: "http" | "stdio"; address: string; missing: string[]; inClear: string[] };
export type AppVersion = { id: string; createdAt: number; version?: string; note?: string };

/** One tool an app gives agents, as its page lists it. */
export type AppTool = { name: string; text?: string; readOnly: boolean };

/** A Connect card associated with a mixed app (an app that also needs external credentials). */
export type AppWalletCardRef = { id: string; label: string; status: string };

export type AppEntry = {
  opensAs: "tab" | "chat" | "agents" | "none";
  /** Native certified tabs use surfaces.tab.type. Packaged and server tabs open through this target. */
  openTarget?: AppViewTarget;
  id: string;
  name: string;
  description: string;
  tier: "certified" | "installed" | "built";
  enabled: boolean;
  /** "agents" keeps the page and only takes it from agents; absent, no switch here. */
  off?: "everything" | "agents";
  managedIn?: string;
  surfaces: AppSurfaces;
  agent: { mcp?: string; tools?: readonly string[]; cli?: string; toolCount?: number; toolList?: readonly AppTool[]; skills?: string[]; data?: boolean };
  needs: AppNeeds & { wallet?: string[]; chatgpt?: boolean };
  providers: readonly Provider[];
  /** About how many tokens its instruction and tools take, when a provider loads them all. */
  tokens?: number;
  color?: string;
  /** Where it came from, as the person knows it. */
  source?: string;
  version?: string;
  current?: string | null;
  next?: string | null;
  versions?: AppVersion[];
  problems?: string[];
  /** What the version waiting reaches that the one in use does not. */
  nextWidens?: string[];
  /** The folder an agent-made app is built in. */
  sourcePath?: string;
  /** The addresses its page may reach, as it declares them. Cadrega enforces it. */
  reaches?: string[];
  /** Resource domains declared in CSP, shown in derived Permissions & Sandbox. */
  reachesResources?: string[];
  /** Servers declared by the package, derived directly from mcp.json (never self-declared). */
  servers?: AppServerFact[];
  /** Connect cards for mixed apps that require OAuth or secrets alongside local tools/UI. */
  walletCards?: AppWalletCardRef[];
  /** What published versions promised and every new one has to keep doing. */
  keptChecks?: string[];
  /** Present when its page asks for peer connections: whether the person allowed them. */
  peers?: boolean;
  /** Total on-disk package size in bytes (decimal MB shown in Store). */
  sizeBytes?: number;
  /** Resolved optional Store presentation metadata from com.cadrega/app.json + plugin.json. */
  store?: AppStoreInfo;
};

/** A package before it is installed: what it would bring, and what would run. */
export type AppPreview = {
  stagingId: string;
  name: string;
  description: string;
  version?: string;
  format: "agent-plugins" | "codex" | "claude";
  servers: AppServerFact[];
  skills: { name: string; description: string }[];
  surfaces: string[];
  chatgptOnly: boolean;
  problems: string[];
  /** An app with this id is installed: this would update it. */
  installed?: string;
  /** It says only these providers' agents get it. */
  providers?: string[];
  /** Its page asks for peer connections, which stay off until the person allows them. */
  peerConnections?: boolean;
  /** The file its page starts from, what that page may reach, and the tool the Activity panel calls. */
  page?: string;
  reaches: string[];
  activityTool?: string;
  sizeBytes?: number;
  store?: AppStoreInfo;
};

/** A package another app on this computer already has. */
export type AppCandidate = {
  problems?: string[];
  key: string;
  source: string;
  name: string;
  description: string;
  servers: number;
  skills: number;
  chatgptOnly: boolean;
  color?: string;
  installed?: string;
};

/** A section of the Activity panel an app fills. Data only: it is drawn by Cadrega. */
export const appActivityRowSchema = z.object({
  label: z.string().min(1).max(120),
  detail: z.string().max(200).optional(),
  status: z.enum(["on", "warn", "off"]).optional(),
  url: z.string().url().startsWith("https://").max(2000).optional(),
});
export type AppActivityRow = z.output<typeof appActivityRowSchema>;
export type AppActivitySection = { appId: string; title: string; rows: AppActivityRow[]; note?: string };
/**
 * Where an app's Activity section shows, asked for one chat (`apps.activity` with `conversationId`):
 * - "always": in every chat;
 * - "tab": only in a chat with the app's page in a tab, or whose agent called one of its tools;
 * - "active" (the default): as "tab", or wherever a row says something is going on (`on` or `warn`).
 *   Rows all `off` or with no status, or only a note, are an idle app: not shown beside unrelated chats.
 * Asked with no chat, every section is given, as before.
 */
export const APP_ACTIVITY_VISIBILITY = ["active", "tab", "always"] as const;
export type AppActivityVisibility = (typeof APP_ACTIVITY_VISIBILITY)[number];

/** What a page opens from: an entrypoint of a server, a package's own page, or a call an agent made. */
export const appViewTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("server"), connectionId: z.string().min(1).max(64), tool: z.string().min(1).max(200) }),
  z.object({ kind: z.literal("package"), appId: z.string().min(1).max(100), version: z.string().max(40).optional() }),
  z.object({ kind: z.literal("call"), callId: z.string().uuid() }),
]);
export type AppViewTarget = z.output<typeof appViewTargetSchema>;
/** Something that can open in a tab (thread) or the whole window (global). */
export type AppViewCard = { target: AppViewTarget; label: string; entrypoints: ("thread" | "global")[]; color?: string };
export type AppViewOpen = {
  viewId: string;
  /** The page's address on the core. It opens this page and nothing else. */
  path: string;
  title: string;
  toolInfo?: { id: string; tool: { name: string; inputSchema: { type: "object" } } };
  toolInput: Record<string, unknown>;
  toolResult?: unknown;
  prefersBorder?: boolean;
  permissions?: { clipboardWrite?: boolean };
  /** The person's theme, as MCP Apps passes it. */
  styles?: { variables: Record<string, string> };
  /** A version reaching more than the one in use, tried with its own data and no tools. */
  scratch?: boolean;
  /** The session it opens in, and the address of the contents around it, where there is a desktop. */
  partition?: string;
  hostPath?: string;
};

/** One gate of a version of an agent-made app, as `apps_check` reports it. */
export type AppGate = { gate: string; ok: boolean; detail?: string };

export type AppPush = {
  type: "apps";
  id?: string;
  /** Optional install/update progress emitted during package copy or activation. */
  phase?: "preparing" | "installing" | "updating" | "ready" | "error";
  progress?: number;
  /** An agent asked to show this page in its chat's panel. */
  open?: { target: AppViewTarget; title: string; conversationId: string };
};

const appId = z.string().min(1).max(100);
export const appSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("folder"), path: z.string().min(1).max(4096) }),
  z.object({ kind: z.literal("git"), url: z.string().url().startsWith("https://").max(2000) }),
  z.object({ kind: z.literal("found"), key: z.string().min(1).max(4400) }),
]);
export type AppSource = z.output<typeof appSourceSchema>;

export const appCommands = [
  z.object({ method: z.literal("apps.list") }),
  z.object({ method: z.literal("apps.setEnabled"), id: appId, enabled: z.boolean() }),
  z.object({ method: z.literal("apps.scan") }),
  z.object({ method: z.literal("apps.preview"), source: appSourceSchema }),
  z.object({ method: z.literal("apps.install"), stagingId: z.string().uuid() }),
  z.object({ method: z.literal("apps.update"), id: appId }),
  /** `version`: the one the person looked at, so a newer one does not go live in its place. */
  z.object({ method: z.literal("apps.publish"), id: appId, version: z.string().min(1).max(40).optional() }),
  z.object({ method: z.literal("apps.rollback"), id: appId, version: z.string().min(1).max(40) }),
  z.object({ method: z.literal("apps.remove"), id: appId }),
  /** `conversationId`: the chat whose Activity panel asks, so each app's `visibility` applies. Absent, every section. */
  z.object({ method: z.literal("apps.activity"), conversationId: z.string().min(1).max(64).optional() }),
  z.object({ method: z.literal("apps.views") }),
  z.object({ method: z.literal("apps.view.open"), target: appViewTargetSchema }),
  z.object({ method: z.literal("apps.view.call"), viewId: z.string().uuid(), request: z.string().min(1).max(100), params: z.record(z.string(), z.unknown()).default({}) }),
  z.object({ method: z.literal("apps.view.link"), viewId: z.string().uuid(), url: z.string().url().max(4000) }),
  z.object({ method: z.literal("apps.view.context"), viewId: z.string().uuid(), conversationId: z.string().min(1).max(64), content: z.unknown() }),
  z.object({ method: z.literal("apps.view.close"), viewId: z.string().uuid() }),
  /** The person lets an app's page make peer connections. Only its own manifest can ask, and only the person can answer. */
  z.object({ method: z.literal("apps.setPeers"), id: appId, allowed: z.boolean() }),
  /** The person says an agent-made app need no longer do this. */
  z.object({ method: z.literal("apps.retireCheck"), id: z.string().min(1), check: z.string().min(1) }),
  /** A new app and the folder its builder chat works in. */
  z.object({ method: z.literal("apps.create"), name: z.string().trim().min(1).max(60), description: z.string().trim().max(400).default("") }),
] as const;

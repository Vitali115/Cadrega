import { z } from "zod";

/**
 * The Wallet (docs/wallet.md): one sign-in per service, for every provider and
 * account. These types cross to the renderer, so nothing here holds a secret:
 * a connection only says which names it holds a value for.
 */

/** Agents see a Connect Wallet service as the MCP server `wallet_<slug>`. */
export const WALLET_SERVER_PREFIX = "wallet_";
/** Agents see an installed or agent-built app's MCP server as `app_<slug>`. */
export const APP_SERVER_PREFIX = "app_";
/** Where the browser comes back after a sign-in. Fixed, because a client registered with one redirect keeps working. */
export const WALLET_CALLBACK_PORT = 47318;
export const walletServerName = (slug: string) => `${WALLET_SERVER_PREFIX}${slug}`;
export const appServerName = (slug: string) => `${APP_SERVER_PREFIX}${slug}`;
/** MCP server name exposed to agents: `app_<slug>` for app-owned servers, `wallet_<slug>` for Connect services. */
export const connectionServerName = (connection: { slug: string; appId?: string }) =>
  connection.appId ? appServerName(connection.slug) : walletServerName(connection.slug);
/** Whether a connection is shown as a card in the Connect Wallet deck (external services or mixed apps needing credentials). */
export const isConnectCard = (connection: { appId?: string; auth: WalletAuth; missingSecrets?: readonly string[]; secretNames?: readonly string[] }) =>
  !connection.appId || connection.auth !== "none" || (connection.missingSecrets?.length ?? 0) > 0 || (connection.secretNames?.length ?? 0) > 0;

const url = z.string().url().max(2000);
export const walletTransportSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("http"), url }),
  z.object({
    kind: z.literal("stdio"),
    command: z.string().min(1).max(1000),
    args: z.array(z.string().max(4000)).max(100).default([]),
    /** A package's server runs in its own folder; otherwise, the chat's. */
    cwd: z.string().max(4096).optional(),
    /** Its variables that hold no secret, such as where its package is. */
    env: z.record(z.string().max(200), z.string().max(4096)).optional(),
  }),
]);
export type WalletTransport = z.output<typeof walletTransportSchema>;

/**
 * What a connection signs in with. `secrets` are values the person gave or
 * imported, named `header:<Name>`, `env:<NAME>`, `arg:<n>` or `url:<param>`.
 */
export const walletAuthSchema = z.enum(["oauth", "secrets", "none"]);
export type WalletAuth = z.output<typeof walletAuthSchema>;

export const walletToolSchema = z.object({
  name: z.string().max(200),
  title: z.string().max(200).optional(),
  description: z.string().max(4000).optional(),
  /** The server says so in its annotations; a server can be wrong. */
  readOnly: z.boolean().default(false),
  needsInput: z.boolean().optional(),
  /** Its page, as MCP Apps and the OpenAI extensions declare it. */
  ui: z
    .object({
      resourceUri: z.string().max(2000).optional(),
      /** Absent: both. A tool without "model" is the page's alone and no agent sees it. */
      visibility: z.array(z.enum(["model", "app"])).max(2).optional(),
      entrypoints: z.array(z.enum(["thread", "global"])).max(2).optional(),
    })
    .optional(),
});
export type WalletTool = z.output<typeof walletToolSchema>;

/** Saved on disk as it is here: no value of any secret. */
export const walletConnectionSchema = z.object({
  id: z.string().min(1).max(64),
  slug: z.string().regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/).max(40),
  label: z.string().min(1).max(80),
  /** Which account this card is, when there are two of one service: "Orione". */
  identity: z.string().max(80).optional(),
  transport: walletTransportSchema,
  auth: walletAuthSchema,
  secretNames: z.array(z.string().max(200)).max(100).default([]),
  /** Names a source only referred to (`${API_KEY}`): the value is still to be given. */
  missingSecrets: z.array(z.string().max(200)).max(100).default([]),
  enabled: z.boolean().default(true),
  /** Project folders it is limited to; empty means every chat. */
  roots: z.array(z.string().max(4096)).max(100).default([]),
  /** Bots get a connection only when the person says so. */
  bots: z.boolean().default(false),
  blockedTools: z.array(z.string().max(200)).max(2000).default([]),
  /** Only the tools the server marks read-only, now and whatever it adds later. */
  onlyRead: z.boolean().default(false),
  tools: z.array(walletToolSchema).max(2000).default([]),
  toolsAt: z.number().optional(),
  catalogId: z.string().max(64).optional(),
  color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
  /** The app it came with, and its name there: removing the app removes it. */
  appId: z.string().max(100).optional(),
  appServer: z.string().max(100).optional(),
  /** Only these providers' agents get it: an app's choice, or the person's when one already has the service on its own. */
  providers: z.array(z.string().max(40)).max(10).optional(),
  /** Where it was imported from, as the person knows it: "Claude Code". */
  source: z.string().max(120).optional(),
  /** Set when the sign-in stopped working; a new sign-in clears it. */
  needsLogin: z.boolean().default(false),
  /** What the last attempt said, in words for the person. */
  lastError: z.string().max(1000).optional(),
  /** The host that signed it in: what the person approved. */
  issuer: z.string().max(500).optional(),
  scope: z.string().max(2000).optional(),
  /** What an action asked for and the sign-in does not have: the next sign-in asks for it too. */
  wantedScope: z.string().max(2000).optional(),
  calls: z.number().int().min(0).default(0),
  lastUsedAt: z.number().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type WalletConnectionRecord = z.output<typeof walletConnectionSchema>;

export type WalletStatus =
  /** Agents get it. */
  | "ready"
  /** The browser is open on the service's consent page. */
  | "signing-in"
  | "needs-login"
  | "needs-secret"
  /** The person turned it off. */
  | "paused";
export type WalletConnection = WalletConnectionRecord & { status: WalletStatus };

export type WalletSnapshot = {
  /** Whether this machine can seal secrets (macOS Keychain and its likes). */
  available: boolean;
  connections: WalletConnection[];
};

/** What the sign-in needs, read from the server before anyone clicks. */
export type WalletProbe = {
  url: string;
  reachable: boolean;
  /**
   * `none`: it answers without credentials. `signin`: one click, the server
   * registers Cadrega by itself. `own-client`: it signs in with OAuth but wants a
   * client registered by hand, or a token. `token`: it wants a credential and says
   * nothing about how to get one.
   */
  access: "none" | "signin" | "own-client" | "token" | "unknown";
  issuer?: string;
  /** Why it could not be read, in words for the person. */
  detail?: string;
};

export type WalletCatalogEntry = {
  id: string;
  label: string;
  url: string;
  color: string;
  /**
   * Measured against the live servers (docs/wallet.md). `signin` advertises
   * self-registration. `own-client` has none: it takes a client of yours or a
   * token. `restricted` only admits the clients it approved.
   */
  access: "signin" | "own-client" | "restricted";
  hint?: string;
  category: WalletCategory;
  /** What it gives an agent, in a few words. */
  blurb: string;
};

const OWN_GOOGLE = "Google needs an OAuth client from your Cloud project.";
/** How the Wallet's catalog is grouped, in the order it shows. */
export const WALLET_CATEGORIES = [
  { id: "build", label: "Build and ship" },
  { id: "plan", label: "Plan the work" },
  { id: "write", label: "Docs and files" },
  { id: "talk", label: "People and time" },
  { id: "design", label: "Design" },
  { id: "sell", label: "Sell" },
  { id: "research", label: "Research" },
] as const;
export type WalletCategory = (typeof WALLET_CATEGORIES)[number]["id"];

export const WALLET_CATALOG: readonly WalletCatalogEntry[] = [
  { id: "linear", label: "Linear", url: "https://mcp.linear.app/mcp", category: "plan", blurb: "Issues and projects", color: "#5e6ad2", access: "signin" },
  { id: "notion", label: "Notion", url: "https://mcp.notion.com/mcp", category: "write", blurb: "Pages and databases", color: "#37352f", access: "signin" },
  { id: "sentry", label: "Sentry", url: "https://mcp.sentry.dev/mcp", category: "build", blurb: "Errors and performance", color: "#362d59", access: "signin" },
  { id: "vercel", label: "Vercel", url: "https://mcp.vercel.com", category: "build", blurb: "Deployments and projects", color: "#111111", access: "signin" },
  { id: "supabase", label: "Supabase", url: "https://mcp.supabase.com/mcp", category: "build", blurb: "Databases and auth", color: "#1f8f5f", access: "signin" },
  { id: "stripe", label: "Stripe", url: "https://mcp.stripe.com", category: "sell", blurb: "Payments and billing", color: "#635bff", access: "signin" },
  { id: "cloudflare", label: "Cloudflare", url: "https://mcp.cloudflare.com/mcp", category: "build", blurb: "Workers, DNS and storage", color: "#f38020", access: "signin" },
  { id: "atlassian", label: "Atlassian", url: "https://mcp.atlassian.com/v1/mcp/authv2", category: "plan", blurb: "Jira and Confluence", color: "#0c66e4", access: "signin" },
  { id: "asana", label: "Asana", url: "https://mcp.asana.com/v2/mcp", category: "plan", blurb: "Tasks and goals", color: "#f06a6a", access: "signin" },
  { id: "airtable", label: "Airtable", url: "https://mcp.airtable.com/mcp", category: "write", blurb: "Bases and records", color: "#fcb400", access: "signin" },
  { id: "clickup", label: "ClickUp", url: "https://mcp.clickup.com/mcp", category: "plan", blurb: "Tasks and docs", color: "#7b68ee", access: "signin" },
  { id: "monday", label: "monday.com", url: "https://mcp.monday.com/mcp", category: "plan", blurb: "Boards and workflows", color: "#ff3d57", access: "signin" },
  // The documented GA endpoint (https://api.canva.com/connect/v1/mcp) requires an OAuth app in the Developer Portal.
  { id: "canva", label: "Canva", url: "https://mcp.canva.com/mcp", category: "design", blurb: "Designs and brand kits", color: "#00a3a8", access: "signin" },
  { id: "dropbox", label: "Dropbox", url: "https://mcp.dropbox.com/mcp", category: "write", blurb: "Files and folders", color: "#0061ff", access: "signin" },
  { id: "datadog", label: "Datadog", url: "https://mcp.datadoghq.com/v1/mcp", category: "build", blurb: "Metrics, logs and traces", color: "#632ca6", access: "signin" },
  { id: "posthog", label: "PostHog", url: "https://mcp.posthog.com/mcp", category: "build", blurb: "Product analytics", color: "#f54e00", access: "signin" },
  { id: "granola", label: "Granola", url: "https://mcp.granola.ai/mcp", category: "talk", blurb: "Meeting notes", color: "#5c7a3a", access: "signin" },
  { id: "paypal", label: "PayPal", url: "https://mcp.paypal.com/mcp", category: "sell", blurb: "Payments and invoices", color: "#003087", access: "signin" },
  { id: "consensus", label: "Consensus", url: "https://mcp.consensus.app/mcp", category: "research", blurb: "Search scientific papers", color: "#2f6fed", access: "signin" },
  { id: "higgsfield", label: "Higgsfield", url: "https://mcp.higgsfield.ai/mcp", category: "design", blurb: "Images and video", color: "#2b2b2b", access: "signin" },
  { id: "shopify", label: "Shopify", url: "https://setup.shopify.com/mcp", category: "sell", blurb: "Stores and orders", color: "#5e8e3e", access: "own-client", hint: "Shopify only registers clients through a metadata document, which Cadrega does not publish yet." },
  { id: "github", label: "GitHub", url: "https://api.githubcopilot.com/mcp/", category: "build", blurb: "Repositories, issues and pull requests", color: "#24292f", access: "own-client", hint: "Paste a personal access token, or use an OAuth app of yours." },
  { id: "slack", label: "Slack", url: "https://mcp.slack.com/mcp", category: "talk", blurb: "Channels and messages", color: "#611f69", access: "own-client", hint: "Slack needs an app of yours with its MCP access turned on." },
  { id: "zoom", label: "Zoom", url: "https://mcp.zoom.us/mcp/meeting/streamable", category: "talk", blurb: "Meetings and recordings", color: "#0b5cff", access: "own-client", hint: "Zoom needs an OAuth app of yours." },
  { id: "gmail", label: "Gmail", url: "https://gmailmcp.googleapis.com/mcp/v1", category: "talk", blurb: "Mail", color: "#ea4335", access: "own-client", hint: OWN_GOOGLE },
  { id: "google-calendar", label: "Google Calendar", url: "https://calendarmcp.googleapis.com/mcp/v1", category: "talk", blurb: "Events and invitations", color: "#1a73e8", access: "own-client", hint: OWN_GOOGLE },
  { id: "google-drive", label: "Google Drive", url: "https://drivemcp.googleapis.com/mcp/v1", category: "write", blurb: "Files and documents", color: "#188038", access: "own-client", hint: OWN_GOOGLE },
  { id: "figma", label: "Figma", url: "https://mcp.figma.com/mcp", category: "design", blurb: "Designs and components", color: "#a259ff", access: "restricted", hint: "Figma only admits clients it approved. Use the Figma server inside Claude or Codex for now." },
];

/** A server another app on this computer knows. Names and shapes only: its values stay in its file until imported. */
export type WalletCandidate = {
  /** Identifies this entry for wallet.import. */
  key: string;
  /** "Claude Code", "Cursor"… */
  source: string;
  /** The file, for the person to recognise. */
  path: string;
  name: string;
  transport: WalletTransport;
  /** Secret values written out in the file. */
  secretsInClear: string[];
  /** Names it refers to without holding a value. */
  missing: string[];
  /** Variables of this computer's environment it would take with it. */
  fromEnv: string[];
  /** Turned off in its file: it comes in off. */
  disabled: boolean;
  /** The Wallet already has this server. */
  duplicateOf?: string;
  /** The provider that has this server on its own in every one of its accounts, so it needn't be given it again. */
  provider?: string;
  /** A file in a repository: someone else's writing. A program in it is shown and confirmed before it runs. */
  untrusted?: boolean;
  /** Importing can take the entry out of its file (a strict format Cadrega can rewrite safely). */
  removable: boolean;
};
/** What a provider itself says it has: a server, or a connector of its account, which lives in no file. */
export type WalletConnector = { name: string; account: boolean; connected: boolean; /** Every account of the provider has it. */ everywhere: boolean };
export type WalletImportResult = {
  imported: WalletConnection[];
  /** Files that lost an entry, each with the copy kept in the Wallet's folder. */
  cleaned: { path: string; backup: string; names: string[] }[];
  failed: { key: string; error: string }[];
};

export type WalletActivity = {
  at: number;
  connectionId: string;
  /** The tool called, never its arguments. Empty for what happened to the card itself. */
  tool: string;
  conversationId: string;
  outcome: "ok" | "blocked" | "needs-login" | "error";
  /** What happened to the card itself, when it is not a call. */
  event?: "added" | "signed-in" | "signed-out" | "paused" | "resumed";
};

export type WalletPush = { type: "wallet"; id?: string };

/** The access one provider session gets: a token that names it, never a service's credentials. */
export type WalletRunAccess = {
  token: string;
  servers: { name: string; label: string; url: string }[];
};

const id = z.string().min(1).max(64);
const secretName = z.string().min(1).max(200);
const secretValue = z.string().max(40_000);
const secretValues = z.record(secretName, secretValue);
export const walletNewConnectionSchema = z.object({
  label: z.string().trim().min(1).max(80),
  identity: z.string().trim().max(80).optional(),
  transport: walletTransportSchema,
  auth: walletAuthSchema,
  secrets: secretValues.optional(),
  catalogId: z.string().max(64).optional(),
  color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
});
export type WalletNewConnection = z.input<typeof walletNewConnectionSchema>;
export const walletPatchSchema = z
  .object({
    label: z.string().trim().min(1).max(80),
    identity: z.string().trim().max(80).nullable(),
    enabled: z.boolean(),
    roots: z.array(z.string().max(4096)).max(100),
    bots: z.boolean(),
    blockedTools: z.array(z.string().max(200)).max(2000),
    onlyRead: z.boolean(),
    /** Null gives it to every provider's agents again. */
    providers: z.array(z.string().max(40)).max(10).nullable(),
  })
  .partial();
export type WalletPatch = z.output<typeof walletPatchSchema>;

export const walletCommands = [
  z.object({ method: z.literal("wallet.snapshot") }),
  z.object({ method: z.literal("wallet.probe"), url }),
  z.object({ method: z.literal("wallet.add"), connection: walletNewConnectionSchema }),
  z.object({ method: z.literal("wallet.update"), id, patch: walletPatchSchema }),
  /** Write-only: a value goes in and no command ever reads one back. Null takes it out. */
  z.object({ method: z.literal("wallet.secrets"), id, secrets: z.record(secretName, secretValue.nullable()) }),
  /** Opens the service's consent page in the person's browser. */
  z.object({
    method: z.literal("wallet.signIn"),
    id,
    client: z.object({ clientId: z.string().trim().min(1).max(500), clientSecret: z.string().trim().max(2000).optional() }).optional(),
  }),
  z.object({ method: z.literal("wallet.cancelSignIn"), id }),
  z.object({ method: z.literal("wallet.signOut"), id }),
  z.object({ method: z.literal("wallet.tools"), id }),
  z.object({ method: z.literal("wallet.remove"), id }),
  z.object({ method: z.literal("wallet.scan") }),
  z.object({ method: z.literal("wallet.connectors") }),
  z.object({
    method: z.literal("wallet.import"),
    keys: z.array(z.string().max(4400)).min(1).max(200),
    /** Keys whose entry also leaves its file, after a backup. */
    remove: z.array(z.string().max(4400)).max(200).default([]),
    /** Providers that keep their own and aren't given it again. */
    except: z.array(z.string().max(40)).max(10).default([]),
  }),
  z.object({ method: z.literal("wallet.activity"), id: id.optional(), limit: z.number().int().min(1).max(500).default(100) }),
] as const;

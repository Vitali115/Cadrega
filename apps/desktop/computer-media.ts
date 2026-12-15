import { basename } from "node:path";
import { COMPUTER_MEDIA_VIEW, MEDIA_VIEW_REFUSALS, mediaReadOutcome, parseComputerMediaSurface, type MediaReadOutcome, type MediaViewRefusal } from "../../packages/contracts/src/computer-media";
import { CHAT_ID, COMPUTER_ID } from "../../packages/contracts/src/projects";
import { REMOTE_BOT_CHAT_TAB, REMOTE_BOT_TAB, parseBotCreateSurface, parseRemoteBotChatTabSurface, parseRemoteBotTabSurface } from "../../packages/contracts/src/shell";
import { workspacePanel, type WorkspaceDoc } from "../../packages/contracts/src/workspace-state";

/**
 * The Media of a chat of another Computer, as a view this window opens (docs/media-studio.md),
 * in that Computer's helper inside this Mac's window: whether a page for it may be made. Nothing
 * is read from or written to that Computer's workspace document; the helper asks its core one thing
 * through its door, the view's own read (`media.list` of that chat), before any window.
 */

/** What the core of that Computer says of a chat, by the view's own read (`mediaReadOutcome`, the page's rule too). */
export type ChatCheck = MediaReadOutcome;
/** How the helper asks it: through its door, as its pages do (`doorChatCheck`), or a test's. */
export type MediaCheck = (chat: string) => Promise<ChatCheck>;

/** How long the check may take before the view is refused as unreachable (the door's own deadline is 30 s). */
const CHECK_DEADLINE = 10_000;

/**
 * The check through that Computer's door (its origin and the token its link gave): `media.list` of
 * the chat, a read the helper's door admits, read by `mediaReadOutcome` from its status and its
 * answer's error: an answer is «listed»; «no such chat» (`NO_SUCH_CHAT`) «unlisted»; another
 * refusal «failed»; 503, 502, 504, a deadline or no answer, «unreachable».
 */
export function doorChatCheck(url: string, token: string, fetcher: typeof fetch = fetch): MediaCheck {
  return doorRead(url, token, "media.list", fetcher);
}

/**
 * The same check by another read of that chat (contract T1: `executions.list` for the Subagenti
 * tab and the Riepilogo's popover), read by the same rule (`mediaReadOutcome`).
 */
export function doorRead(url: string, token: string, method: "media.list" | "executions.list", fetcher: typeof fetch = fetch): MediaCheck {
  return async (chat) => {
    let status: number | undefined;
    let error: unknown;
    try {
      const response = await fetcher(`${url}/rpc`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ method, conversationId: chat }),
        signal: AbortSignal.timeout(CHECK_DEADLINE),
      });
      status = response.status;
      if (status === 200) await response.body?.cancel().catch(() => {});
      else error = ((await response.json().catch(() => null)) as { error?: unknown } | null)?.error;
    } catch {
      status = undefined;
    }
    return mediaReadOutcome(status, error);
  };
}

/** This helper's Computer by its pin: its pairing's file is `<pin>.json` (CADREGA_COMPUTER); none when it is not one. */
export function helperPin(pairing = process.env.CADREGA_COMPUTER): string | undefined {
  const name = basename(pairing ?? "").replace(/\.json$/, "");
  return COMPUTER_ID.test(name) ? name : undefined;
}

export type ViewQuery = { surface: string; tab?: string; conversation?: string; visit?: string };
/**
 * Whether an opening is this decision's at all: a tab, by its query or by its name, in another
 * Computer's helper inside this window. Every other opening is not (this Mac's pages, that
 * Computer's composer), and the helper opens it at once, as before, without waiting on anything.
 */
export function mediaViewAsked(inWindow: boolean, id: string, query: ViewQuery): boolean {
  return inWindow && (query.surface === "tab" || id.startsWith("tab@"));
}
/**
 * THE decision of a helper before it makes a page (shell-host.ts `openPage`): undefined to open
 * it, else why not (`MEDIA_VIEW_REFUSALS`, said as the `reason` of `surface.gone`).
 * - Not another Computer's helper inside this window, or not a tab by its query nor by its name:
 *   not this decision's (this Mac's tabs as before).
 * - Another Computer's helper: a tab there is only a Media view, by its name AND its query, both
 *   ways (`tab@<pin>/<chat>/media` with `{surface: "tab", tab: "media", conversation: <chat>}`);
 *   of this helper's own Computer (a pin unknown refuses all); of a chat that Computer has, by one
 *   read of its core; that read refused otherwise, or not answered, refused too (the page is not
 *   made blind).
 */
export async function mediaViewRefusal(inWindow: boolean, check: MediaCheck | undefined, pin: string | undefined, id: string, query: ViewQuery): Promise<MediaViewRefusal | undefined> {
  if (!mediaViewAsked(inWindow, id, query)) return undefined;
  const name = parseComputerMediaSurface(id);
  if (!name || query.surface !== "tab" || query.tab !== COMPUTER_MEDIA_VIEW || query.conversation !== name.chat) return MEDIA_VIEW_REFUSALS.name;
  if (!pin || name.pin !== pin) return MEDIA_VIEW_REFUSALS.computer;
  if (!check) return MEDIA_VIEW_REFUSALS.unreachable;
  const said = await check(name.chat);
  return said === "listed"
    ? undefined
    : said === "unlisted"
      ? MEDIA_VIEW_REFUSALS.chat
      : said === "failed"
        ? MEDIA_VIEW_REFUSALS.read
        : MEDIA_VIEW_REFUSALS.unreachable;
}

/**
 * THE REGISTRY of the pages another Computer's helper makes inside this window (contract T1,
 * t1-guscio-disegno.md «Nomi, vita e messaggi»): each kind with its name, the query it must agree
 * with, and the read of that Computer's core that proves the chat is served. Nothing else opens:
 * no free path, no unknown kind, and no view of a chat beside its mother (`tab@<pin>/<owner>/chat/<child>`
 * is only the shell's own id for the native band; it is never a page here).
 * - `media`: the Media view, EXACTLY as before (`mediaViewRefusal`: its check, its refusals
 *   `media-view:*`, its fixtures).
 * - `agents`: the Subagenti / Orchestra tab, `tab@<pin>/<owner>/agents` with
 *   `{surface: "tab", tab: "agents", conversation: <owner>}`, proved by `executions.list`.
 * - `activity`: the Riepilogo's popover, `activity@<pin>/<owner>` with
 *   `{surface: "activity", conversation: <owner>}`, proved by `executions.list`.
 * - `browser` (delivery 3): the viewer of one browser tab of that Computer,
 *   `tab@<pin>/<owner>/browser/<row>` with `{surface: "tab", tab: "browser/<row>", conversation:
 *   <owner>}` (the row's id on that Computer's workspace, a UUID): the chat proved by
 *   `executions.list`, then the row proved in THAT chat's panel by that Computer's own workspace
 *   (`workspace.get`); the site keeps living there, this page only watches it.
 * - `bot` (delivery 4): the panel of a Bot of that Computer, `tab@<pin>/<chat>/bot`; `bot-chat`
 *   (bot-remoto, rule 4): the page that draws that Bot's timeline in this window,
 *   `tab@<pin>/<chat>/bot-chat` with `{surface: "tab", tab: "bot-chat", conversation: <chat>}`. Both
 *   proved by that Computer's `bootstrap`: a live Bot's chat, or a group of Bots (rule 6), never a
 *   plain chat or a deleted Bot.
 * The generation `#<n>` the shell's line adds is read as Media's (a positive safe integer).
 */
export const REMOTE_PAGE_KINDS = ["media", "agents", "activity", "browser", "bot", "bot-chat", "bot-create"] as const;
export type RemotePageKind = (typeof REMOTE_PAGE_KINDS)[number];

/** Why a page of another kind than Media was not opened, as the `reason` of `surface.gone`, by the check's outcome. */
export const REMOTE_TAB_REFUSALS = {
  /** That Computer did not answer the check: transient, the shell may ask again. */
  unreachable: "remote-tab:unreachable",
  /** That Computer said there is no such chat (its «Conversation not found»). */
  gone: "remote-tab:gone",
  /** Anything else: a name, kind, query or pin that is not one of the registry's, or the read refused otherwise. */
  refused: "remote-tab:refused",
} as const;
export type RemoteTabRefusal = (typeof REMOTE_TAB_REFUSALS)[keyof typeof REMOTE_TAB_REFUSALS];

const AGENTS_PAGE = /^tab@([^/#]+)\/([^/#]+)\/agents(?:#([1-9][0-9]{0,15}))?$/;
const ACTIVITY_PAGE = /^activity@([^/#]+)\/([^/#]+)(?:#([1-9][0-9]{0,15}))?$/;
const BROWSER_PAGE = /^tab@([^/#]+)\/([^/#]+)\/browser\/([^/#]+)(?:#([1-9][0-9]{0,15}))?$/;
/** A browser tab's row on that Computer's workspace (workspace-state.ts `workspaceTabSchema`). */
const ROW_ID = /^[0-9a-f-]{36}$/;

export type RemotePage =
  | { kind: "agents" | "activity" | "bot" | "bot-chat"; pin: string; owner: string; generation?: number }
  | { kind: "browser"; pin: string; owner: string; row: string; generation?: number }
  | { kind: "bot-create"; pin: string; visit: number; generation?: number };
type PageParts =
  | { kind: "agents" | "activity" | "bot" | "bot-chat"; pin: string; owner: string }
  | { kind: "browser"; pin: string; owner: string; row: string }
  | { kind: "bot-create"; pin: string; visit: number };
/** A page name of the registry other than Media's, every part checked by the one rule of its kind; else null. */
export function parseRemotePage(name: string): RemotePage | null {
  const generationOf = (digits: string | undefined) => (digits ? Number(digits) : undefined);
  const botTab = parseRemoteBotTabSurface(name);
  if (botTab) return { kind: "bot", pin: botTab.pin, owner: botTab.chat, ...(botTab.generation !== undefined ? { generation: botTab.generation } : {}) };
  const botChat = parseRemoteBotChatTabSurface(name);
  if (botChat) return { kind: "bot-chat", pin: botChat.pin, owner: botChat.chat, ...(botChat.generation !== undefined ? { generation: botChat.generation } : {}) };
  const botCreate = parseBotCreateSurface(name);
  if (botCreate) return { kind: "bot-create", pin: botCreate.pin, visit: botCreate.visit, ...(botCreate.generation !== undefined ? { generation: botCreate.generation } : {}) };
  const browser = BROWSER_PAGE.exec(name);
  if (browser) {
    if (!COMPUTER_ID.test(browser[1]!) || !CHAT_ID.test(browser[2]!) || !ROW_ID.test(browser[3]!)) return null;
    const generation = generationOf(browser[4]);
    if (generation !== undefined && !Number.isSafeInteger(generation)) return null;
    return { kind: "browser", pin: browser[1]!, owner: browser[2]!, row: browser[3]!, ...(generation !== undefined ? { generation } : {}) };
  }
  for (const [kind, form] of [["agents", AGENTS_PAGE], ["activity", ACTIVITY_PAGE]] as const) {
    const m = form.exec(name);
    if (!m) continue;
    if (!COMPUTER_ID.test(m[1]!) || !CHAT_ID.test(m[2]!)) return null;
    const generation = generationOf(m[3]);
    if (generation !== undefined && !Number.isSafeInteger(generation)) return null;
    return { kind, pin: m[1]!, owner: m[2]!, ...(generation !== undefined ? { generation } : {}) };
  }
  return null;
}
/** The name of a page of the registry other than Media's (without the generation). */
export function remotePageName(page: PageParts): string | null {
  const name =
    page.kind === "agents"
      ? `tab@${page.pin}/${page.owner}/agents`
      : page.kind === "bot"
        ? `tab@${page.pin}/${page.owner}/${REMOTE_BOT_TAB}`
        : page.kind === "bot-chat"
          ? `tab@${page.pin}/${page.owner}/${REMOTE_BOT_CHAT_TAB}`
        : page.kind === "bot-create"
          ? `bot-create@${page.pin}/${page.visit}`
          : page.kind === "browser"
            ? `tab@${page.pin}/${page.owner}/browser/${page.row}`
            : `activity@${page.pin}/${page.owner}`;
  return parseRemotePage(name) ? name : null;
}
/** The query a page of the registry opens with (the shell's `surfaceQuerySchema`). */
export function remotePageQuery(
  page:
    | { kind: "agents" | "activity" | "bot" | "bot-chat"; owner: string }
    | { kind: "browser"; owner: string; row: string }
    | { kind: "bot-create"; visit: number },
): ViewQuery {
  return page.kind === "agents"
    ? { surface: "tab", tab: "agents", conversation: page.owner }
    : page.kind === "bot"
      ? { surface: "tab", tab: REMOTE_BOT_TAB, conversation: page.owner }
      : page.kind === "bot-chat"
        ? { surface: "tab", tab: REMOTE_BOT_CHAT_TAB, conversation: page.owner }
      : page.kind === "bot-create"
        ? { surface: "bot-create", visit: String(page.visit) }
        : page.kind === "browser"
          ? { surface: "tab", tab: `browser/${page.row}`, conversation: page.owner }
          : { surface: "activity", conversation: page.owner };
}

/** The reads of that Computer's core the registry's checks use. */
export interface RemoteChecks {
  /** `media.list`: Media's check, as before. */
  media?: MediaCheck;
  /** `executions.list`: the Subagenti tab's and the Riepilogo's, and the browser viewer's chat. */
  executions?: MediaCheck;
  /** `workspace.get`: whether a browser tab's row is in that chat's panel there now. */
  browserRow?: (owner: string, row: string) => Promise<"listed" | "unlisted" | "unreachable">;
  /** Delivery 4 and bot-remoto: `bootstrap` check that `owner` is a live Bot's chat, or a group of Bots, on that Computer. */
  bot?: MediaCheck;
}

/**
 * Whether an opening is the registry's at all: in another Computer's helper inside this window, a
 * tab, the Riepilogo's popover, or a «Nuovo Bot» modal visit (`bot-create`), by its query or by
 * its name. Every other opening is not (this Mac's pages, that Computer's composer) and goes on at
 * once, as before, without waiting.
 */
export function remotePageAsked(inWindow: boolean, id: string, query: ViewQuery): boolean {
  return (
    inWindow &&
    (query.surface === "tab" ||
      query.surface === "activity" ||
      query.surface === "bot-create" ||
      id.startsWith("tab@") ||
      id.startsWith("activity@") ||
      id.startsWith("bot-create@"))
  );
}

/** Media's opening, decided by Media's own rule as before: a Media name, or a query asking for the Media tab. */
const isMediaOpening = (id: string, query: ViewQuery) => !!parseComputerMediaSurface(id) || (query.surface === "tab" && query.tab === COMPUTER_MEDIA_VIEW);

/**
 * THE decision of another Computer's helper before it makes a tab page or the Riepilogo's popover
 * (shell-host.ts `openPage`): undefined to open it, else why not.
 * - Media's opening: `mediaViewRefusal`, unchanged.
 * - Otherwise a name of the registry (`agents`, `activity`) AND the query that agrees with it,
 *   both ways; of this helper's own Computer; of a chat that Computer serves, by one read of its
 *   core (`executions.list`): no answer `remote-tab:unreachable`, «no such chat» `remote-tab:gone`,
 *   any other refusal `remote-tab:refused`. Anything else (an unknown kind, a chat beside its
 *   mother, a free path, a mismatch): `remote-tab:refused`, before any read.
 */
export async function remotePageRefusal(
  inWindow: boolean,
  checks: RemoteChecks,
  pin: string | undefined,
  id: string,
  query: ViewQuery,
): Promise<MediaViewRefusal | RemoteTabRefusal | undefined> {
  if (!remotePageAsked(inWindow, id, query)) return undefined;
  if (isMediaOpening(id, query)) return mediaViewRefusal(inWindow, checks.media, pin, id, query);
  const page = parseRemotePage(id);
  if (!page) return REMOTE_TAB_REFUSALS.refused;
  const wanted = remotePageQuery(page);
  if (
    query.surface !== wanted.surface ||
    query.tab !== wanted.tab ||
    query.conversation !== wanted.conversation ||
    query.visit !== wanted.visit
  )
    return REMOTE_TAB_REFUSALS.refused;
  const allowedKeys = new Set(Object.keys(wanted));
  for (const [key, value] of Object.entries(query as Record<string, unknown>)) {
    if (value !== undefined && !allowedKeys.has(key)) return REMOTE_TAB_REFUSALS.refused;
  }
  if (!pin || page.pin !== pin) return REMOTE_TAB_REFUSALS.refused;
  // Delivery 4: «Nuovo Bot» modal visit on a paired Computer (`bot-create@<pin>/<visit>`):
  // no chat exists yet; matching pin, visit and query suffice to open the form page.
  if (page.kind === "bot-create") return undefined;
  // Delivery 4: remote Bot panel (`tab@<pin>/<botChat>/bot`), and bot-remoto's Bot chat page
  // (`tab@<pin>/<botChat>/bot-chat`): a live Bot's chat, or a group of Bots, on that Computer.
  if (page.kind === "bot" || page.kind === "bot-chat") {
    if (!checks.bot) return REMOTE_TAB_REFUSALS.unreachable;
    const botSaid = await checks.bot(page.owner);
    return botSaid === "listed"
      ? undefined
      : botSaid === "unlisted"
        ? REMOTE_TAB_REFUSALS.gone
        : botSaid === "failed"
          ? REMOTE_TAB_REFUSALS.refused
          : REMOTE_TAB_REFUSALS.unreachable;
  }
  if (!checks.executions) return REMOTE_TAB_REFUSALS.unreachable;
  const said = await checks.executions(page.owner);
  const chat =
    said === "listed"
      ? undefined
      : said === "unlisted"
        ? REMOTE_TAB_REFUSALS.gone
        : said === "failed"
          ? REMOTE_TAB_REFUSALS.refused
          : REMOTE_TAB_REFUSALS.unreachable;
  if (chat || page.kind !== "browser") return chat;
  // The viewer: the row in THAT chat's panel on that Computer now (a row it closed is gone).
  if (!checks.browserRow) return REMOTE_TAB_REFUSALS.unreachable;
  const row = await checks.browserRow(page.owner, page.row);
  return row === "listed" ? undefined : row === "unlisted" ? REMOTE_TAB_REFUSALS.gone : REMOTE_TAB_REFUSALS.unreachable;
}

/**
 * The browser viewer's row check through that Computer's door: its workspace (`workspace.get`), the
 * row among the browser tabs of that chat's panel (workspace-state.ts `workspacePanel`).
 */
export function doorBrowserRow(url: string, token: string, fetcher: typeof fetch = fetch): NonNullable<RemoteChecks["browserRow"]> {
  return async (owner, row) => {
    try {
      const response = await fetcher(`${url}/rpc`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ method: "workspace.get" }),
        signal: AbortSignal.timeout(CHECK_DEADLINE),
      });
      if (!response.ok) return response.status === 502 || response.status === 503 || response.status === 504 ? "unreachable" : "unlisted";
      const body = (await response.json().catch(() => null)) as { result?: { workspace?: WorkspaceDoc } } | null;
      const doc = body?.result?.workspace;
      if (!doc) return "unlisted";
      return workspacePanel(doc, owner).tabs.some((tab) => tab.id === row && tab.type === "browser") ? "listed" : "unlisted";
    } catch {
      return "unreachable";
    }
  };
}

/**
 * Delivery 4: checks through that Computer's door (`bootstrap`, an admitted read route) that
 * `chat` is a live Bot's chat of that Computer, never a plain chat or a deleted Bot. bot-remoto
 * (rule 6): a group of Bots (a chat with `bot` and `group`) is one too, as this Mac draws its own
 * groups with their pill, their page and their panel.
 */
export function doorBotCheck(url: string, token: string, fetcher: typeof fetch = fetch): MediaCheck {
  return async (chat) => {
    let status: number | undefined;
    try {
      const response = await fetcher(`${url}/rpc`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ method: "bootstrap" }),
        signal: AbortSignal.timeout(CHECK_DEADLINE),
      });
      status = response.status;
      if (status !== 200) {
        if (status === 502 || status === 503 || status === 504) return "unreachable";
        return "failed";
      }
      const body = (await response.json().catch(() => null)) as {
        result?: { conversations?: Array<{ id?: string; bot?: unknown; group?: unknown; botDeletedAt?: unknown }> };
      } | null;
      const list = body?.result?.conversations;
      if (!Array.isArray(list)) return "failed";
      return list.some((c) => c.id === chat && !!c.bot && !c.botDeletedAt) ? "listed" : "unlisted";
    } catch {
      return "unreachable";
    }
  };
}

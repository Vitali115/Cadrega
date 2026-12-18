import { subscribeLocale, t, useT } from "./i18n";
import { inOtherWindow } from "./inWindow";
import { useAskPanel } from "./remoteWindow";
import { useContext, useEffect, useState } from "react";
import type { Client } from "@cadrega/client";
import { modelMatches, type ChatPresence, type ExecutionSummary, type OrchestraScore, type OrchestraTreeState } from "@cadrega/contracts";
import type { ChildStopAnswer } from "../../../packages/contracts/src/continuity";
import type { ChatState } from "./orchestraWords";
import { presenceState, stateAtWork, type TreeChat } from "./orchestraTree";
import { ProviderMark } from "./ModelPicker";
import { OrchestraMark } from "./OrchestraMark";
import { catalogModelLabel, modelStore } from "./models";
import { Icon, useCell } from "./ui";
import { Popover } from "./Popover";
import { TabParked } from "./tabParked";
import { workspaceStore } from "./workspaceState";
import "./orchestra.css";

/**
 * Chats an agent started (Orchestra, docs/orchestra.md), as the pages show them: an
 * execution of the starter's with `chat` set. They read as its subagents do, with the
 * provider's mark in place of an avatar, and each opens as a chat of its own.
 */

export type { ChatState };

export const chatState = (e: ExecutionSummary): ChatState => presenceState(e.chat, e.status);

/** Working, waiting for a place, for its own chats, or for a person's answer: Stop has something to stop. */
export const chatAtWork = stateAtWork;

/**
 * A fork's memory of a chat that stayed with the original (`ChatPresence.elsewhere`): it shows
 * as it was at the fork and opens that chat, but it is not one of this chat's. Nothing on it
 * acts (stop, detach): those would reach the original's chat.
 */
export const isElsewhere = (e: ExecutionSummary) => !!e.chat?.elsewhere;

/**
 * A chat of this one's at work now: what the composer's «Ferma le chat avviate» and the pages'
 * clocks follow. A fork's memory of the original's chat keeps the state it had at the fork, so
 * it is never at work here.
 */
export const ownChatAtWork = (e: ExecutionSummary) => !!e.chat && !isElsewhere(e) && chatAtWork(chatState(e));

/**
 * What it is there for beside its title: its role, else the model it runs (the vocabulary's
 * «ruolo, altrimenti modello»), the first thing to give way on a narrow row.
 */
export function useRoleOrModel(client: Client, chat: ChatPresence | undefined) {
  const catalog = useCell(modelStore(client).catalog);
  if (!chat) return "";
  if (chat.role) return chat.role;
  const model = chat.model ? catalog.models.find((m) => m.provider === chat.provider && modelMatches(m, { provider: m.provider, providerInstanceId: m.providerInstanceId, model: chat.model! })) : undefined;
  return model ? catalogModelLabel(model) : (chat.model ?? "");
}

/** The providers whose mark the pages draw (ModelPicker's own). */
const MARKED = new Set(["claude", "codex", "grok", "meta", "antigravity", "opencode", "mistral", "cursor", "demo"]);

/**
 * The provider's own mark, in an avatar's place and size. A provider missing or unknown is
 * Orchestra's mark, never the diagnostic provider's: on 14 November the rows a fork had
 * inherited came without one and all read as diagnostic chats.
 */
export function ChatMark({ provider, size = 19 }: { provider?: string; size?: number }) {
  return (
    <span className="orchestra-mark" style={{ width: size, height: size }} aria-hidden="true">
      {provider && MARKED.has(provider) ? (
        <ProviderMark provider={provider} />
      ) : (
        <OrchestraMark size={Math.round(size * 0.84)} className="orchestra-mark-unknown" />
      )}
    </span>
  );
}

/**
 * How a page brings a chat in front. A surface of the native shell asks the window
 * (`conversation.select`, as the sidebar and a side chat's «open» do: surfaces/hooks.ts
 * puts it here); the app's own window puts its own (App.tsx).
 */
let opener: (id: string) => void = () => {};
export function setChatOpener(open: (id: string) => void) {
  opener = open;
}
/** «Porta davanti»: the chat itself in front, in place of its starter. */
export const openChat = (id: string) => opener(id);

/**
 * A started chat opened at the right of the chat that started it, as a side chat with its
 * own input (`chat.open` on the starter's panel), so the starter stays in view.
 */
export function openSideChat(client: Client, owner: string, id: string, title: string) {
  // Another Computer's page inside this Mac's window: its side would be that Computer's layout
  // (inWindow.ts); the chat comes in front instead.
  if (inOtherWindow()) return openChat(id);
  workspaceStore(client).openChat(id, title || "Chat", undefined, owner);
}

/**
 * How a row opens a started chat beside its mother, bound to what the row was drawn with. This
 * Mac's chats: `openSideChat`, and with ⌘ «Porta davanti» (`openChat`), as before. A page of
 * another Computer inside this window: `remote.panel {op: "child"}` with the panel as drawn
 * (remoteWindow.ts; the shell checks the child descends from the mother in front), ⌘ or not:
 * «Porta davanti» of a chat of another Computer is not part of this delivery. With no panel
 * shown, as before: the chat comes in front.
 */
export function useOpenSide(client: Client) {
  const ask = useAskPanel();
  const other = inOtherWindow();
  return (owner: string, id: string, title: string, front = false) => {
    if (!other) return front ? openChat(id) : openSideChat(client, owner, id, title);
    if (!ask) return openChat(id);
    void ask({ op: "child", child: id });
  };
}

/**
 * What a stop of ONE job came to, said to the person on its row; null when it was taken. `key` is
 * what the window scenes' look reads (check-t1-page.ts), never the words: `already` (a stop under
 * way), `gone` (nothing at work), `unavailable` (the provider cannot stop one subagent alone),
 * `refused` (the job changed since it was drawn, or another refusal: the core's or the door's words),
 * `moved` (on another Computer's page, the press was refused here before anything was sent: the list
 * changed under it, surfaces/arming.ts).
 */
export type StopKey = "already" | "gone" | "unavailable" | "refused" | "moved";
export type StopSaid = { key: StopKey; words: string } | null;
export let STOP_ALREADY = t("chat.shared.stopAlreadyRequestedStoppingNow");
export let STOP_GONE = t("chat.shared.itWasNoLongerRunningThereWas");
/** A press refused because the list changed under it (surfaces/arming.ts): nothing was sent. */
export let LIST_MOVED = t("chat.shared.theListChangedAsYouClickedTry");
export const stopSaid = (key: StopKey, words: string): StopSaid => ({ key, words });

/**
 * Stops ONE started chat and everything under it, as its row was drawn (delivery 1): `orchestra.stop`
 * with the subject the core published on the row (`ChatPresence.stop`: its parent and the state it
 * was drawn in), sent as drawn. The core checks it before any effect; a chat that is no longer what
 * was drawn is refused and nothing is stopped (its own words are said). The same on this Mac's
 * rows and on another Computer's page, where it is the only form its door lets through. A row with
 * no subject has nothing at work: nothing is sent.
 */
export async function stopStartedChat(client: Client, chat: Pick<ChatPresence, "id" | "stop">): Promise<StopSaid> {
  if (!chat.stop) return stopSaid("gone", STOP_GONE);
  try {
    const answer = await client.request<ChildStopAnswer>({ method: "orchestra.stop", conversationId: chat.id, subject: chat.stop });
    return answer.stop === "requested" ? null : answer.stop === "already" ? stopSaid("already", STOP_ALREADY) : stopSaid("gone", STOP_GONE);
  } catch (error) {
    // The core's refusal says itself (`state`: the job changed since it was drawn; `wrong_chat`), as does the door's.
    return stopSaid("refused", error instanceof Error ? error.message : String(error));
  }
}

/** «Ferma tutte» on a starter: every chat it started (the bare form, this Mac's own pages only). */
export async function stopChat(client: Client, id: string) {
  try {
    await client.request({ method: "orchestra.stop", conversationId: id });
  } catch (error) {
    client.error.set(String(error));
  }
}

/** A row of the sidebar too, or back under its starter only. */
export async function showChat(client: Client, id: string, shown: boolean) {
  try {
    await client.request({ method: "orchestra.show", conversationId: id, shown });
  } catch (error) {
    client.error.set(String(error));
  }
}

/** «Scollega»: the person's own chat from now on; its starter is told it is gone. */
export async function detachChat(client: Client, id: string) {
  try {
    await client.request({ method: "orchestra.detach", conversationId: id });
  } catch (error) {
    client.error.set(String(error));
  }
}

/**
 * A subagent of a started chat, as a Subagenti tab names it: the chat and the execution,
 * so the tab can read that chat's lane. One string, because a tab keeps one id.
 */
const NESTED = "@";
export const nestedId = (chatId: string, executionId: string) => `${chatId}${NESTED}${executionId}`;
export function parseNested(id: string | null) {
  const at = id ? id.indexOf(NESTED) : -1;
  return at > 0 ? { chatId: id!.slice(0, at), executionId: id!.slice(at + 1) } : null;
}

/** The last list read per chat, so a disclosure opened again shows it at once. */
const lists = new Map<string, ExecutionSummary[]>();
export const knownExecutions = (chatId: string) => lists.get(chatId);
/** A chat started further down, as the last list that held it says it. */
export function findKnownChat(chatId: string) {
  for (const list of lists.values()) {
    const found = list.find((e) => e.chat?.id === chatId)?.chat;
    if (found) return found;
  }
}

/**
 * What a started chat has going itself: its agents, its background work and the chats
 * it started, each of those with its presence. Read when it is shown, and again only when
 * `version` changes: `chatVersion` of its row, which moves when the core tells its starter
 * that the chat's state, its agents' count or its chats' count changed. Nothing is read
 * while it is shut or parked, and nothing on a clock.
 */
export function useChatExecutions(client: Client, id: string, open: boolean, version: unknown) {
  const parked = useContext(TabParked);
  const [list, setList] = useState<ExecutionSummary[] | null>(() => lists.get(id) ?? null);
  useEffect(() => {
    if (!open || parked) return;
    let cancelled = false;
    client
      .request<ExecutionSummary[]>({ method: "executions.list", conversationId: id })
      .then((executions) => {
        lists.set(id, executions);
        if (!cancelled) setList(executions);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [client, id, open, parked, version]);
  return list;
}

/**
 * What changes a deeper level of the tree, as the first level's presences say it: their states,
 * how many chats under each have not ended, whether each has settled, how much each runs, what
 * each branch used. The deeper chats are not rows of the chat in front, so their own changes
 * reach the pages only through these.
 */
const treeVersion = (chats: ExecutionSummary[]) =>
  chats
    .map((e) => {
      const c = e.chat;
      const used = c?.branch ?? c?.spent;
      return `${e.id}:${chatState(e)}:${c?.chatsAtWork ?? ""}:${c?.settled ? 1 : 0}:${c?.agents ?? 0}:${c?.jobs ?? 0}:${used ? Math.round(used.cost * 100) : ""}`;
    })
    .join(",");

/**
 * What `orchestra.chats` says: the whole tree under the chat with every chat's presence
 * (`chats`, each with the chats `under` it), the starter's scores, and where the tree stands
 * against the person's limits (`tree`). Read when the starter has started chats, and again only
 * when the first level says something below changed (`treeVersion`), when the tree's first
 * chat's budget, allowance or asks change (`also`), or the person allowed the tree more
 * (`reload`): never on a clock, never parked.
 */
export function useOrchestraTree(client: Client, conversationId: string, chats: ExecutionSummary[], also = "") {
  const parked = useContext(TabParked);
  const wanted = chats.some((e) => e.chat?.score);
  const version = `${treeVersion(chats)}|${also}`;
  const [answer, setAnswer] = useState<{ scores: OrchestraScore[]; tree?: OrchestraTreeState; chats: TreeChat[] | null }>({ scores: [], chats: null });
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (!chats.length || parked || !conversationId) return;
    let cancelled = false;
    client
      .request<{ scores?: OrchestraScore[]; tree?: OrchestraTreeState; chats?: TreeChat[] }>({ method: "orchestra.chats", conversationId })
      .then((read) => !cancelled && setAnswer({ scores: read.scores ?? [], tree: read.tree, chats: read.chats ?? null }))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // `chats` is in `version`.
  }, [client, conversationId, parked, version, asked]);
  return { scores: wanted ? answer.scores : [], tree: answer.tree, chats: answer.chats, reload: () => setAsked((n) => n + 1) };
}

/**
 * The tree's use beside the section's name, once it matters: «18 di 24 chat» from three
 * quarters of its limit. Nothing below that, nor from a core that does not say, nor for a tree
 * whose limit is 0: that is no limit at all («Senza limiti», `OrchestraTreeState`), never a
 * ceiling of zero, so there is no «34 di 0» to write and no part of it to be at.
 */
export function treeUse(tree: OrchestraTreeState | undefined) {
  if (!tree || tree.chats.limit <= 0 || tree.chats.used < tree.chats.limit * 0.75) return "";
  return t("orchestra.orchestraChats.ofChats", { used: tree.chats.used, limit: tree.chats.limit });
}

/**
 * What a full tree says: «L'albero è arrivato a 24 chat.», the limit it reached. A tree with no
 * limit is never said full by the core; were one to be (an older core, a setting changed between
 * two reads), the chats it holds are what it arrived at, never «0 chat».
 */
export function treeFull(tree: OrchestraTreeState) {
  return t("orchestra.orchestraChats.theTreeHasReachedChats", { value: tree.chats.limit > 0 ? tree.chats.limit : tree.chats.used });
}

/**
 * How many more chats «Concedi» allows: what the setting gives a tree (its limit now, less
 * what was allowed past it already), at least 8, at most what one request may ask.
 */
export function moreChats(tree: OrchestraTreeState) {
  return Math.min(500, Math.max(8, tree.chats.limit - tree.chats.more));
}

/** Allows the tree more chats once; the card reads the tree again after. */
export async function allowMore(client: Client, conversationId: string, chats: number) {
  try {
    await client.request({ method: "orchestra.more", conversationId, chats });
    return true;
  } catch (error) {
    client.error.set(String(error));
    return false;
  }
}

/**
 * A started chat's «⋯», at any depth of the tree: open it at the right (the row's own press
 * does it too), bring it in front, a row of the sidebar, detach it, stop it.
 */
export function ChatMenu({
  client,
  chat,
  owner,
  anchor,
  onClose,
}: {
  client: Client;
  chat: ChatPresence;
  /** The chat in front, whose panel opens it at the side. */
  owner: string;
  anchor: HTMLElement;
  onClose: () => void;
}) {
  const t = useT();
  const state = presenceState(chat);
  const title = chat.title || "Chat";
  // Another Computer's page inside this Mac's window: «Porta davanti» alone; the rest writes that
  // Computer's layout or its chats' lives (inWindow.ts, the helper's table).
  const other = inOtherWindow();
  const act = (fn: () => void) => () => {
    onClose();
    fn();
  };
  return (
    <Popover anchor={anchor} onClose={onClose} label={t("chat.shared.actionsFor", { title })} role="menu" placement="below" width={236}>
      {!other && (
        <button type="button" className="menu-item" role="menuitem" onClick={act(() => openSideChat(client, owner, chat.id, title))}>
          <Icon name="codexSideChat" />
          <span className="menu-label">{t("orchestra.orchestraChats.openBeside")}</span>
        </button>
      )}
      <button type="button" className="menu-item" role="menuitem" onClick={act(() => openChat(chat.id))}>
        <Icon name="cxBringFront" />
        <span className="menu-label">{t("orchestra.orchestraChats.bringToFront")}</span>
      </button>
      {state !== "detached" && !other && (
        <button type="button" className="menu-item" role="menuitem" onClick={act(() => void showChat(client, chat.id, !chat.shown))}>
          <Icon name="sidebar" />
          <span className="menu-label">{chat.shown ? t("orchestra.orchestraChats.removeFromSidebar") : t("orchestra.orchestraChats.showInSidebar")}</span>
        </button>
      )}
      {state !== "detached" && !other && (
        <button type="button" className="menu-item" role="menuitem" onClick={act(() => void detachChat(client, chat.id))}>
          <Icon name="link" />
          <span className="menu-label">{t("orchestra.orchestraChats.detach")}</span>
        </button>
      )}
      {chatAtWork(state) && !other && (
        <>
          <div className="menu-divider" />
          <button type="button" className="menu-item" role="menuitem" onClick={act(() => void stopChat(client, chat.id))}>
            <Icon name="stop" />
            <span className="menu-label">{t("chat.shared.stop")}</span>
          </button>
        </>
      )}
    </Popover>
  );
}


// Keep the public string bindings in sync for existing importers.
subscribeLocale(() => {
  STOP_ALREADY = t("chat.shared.stopAlreadyRequestedStoppingNow");
  STOP_GONE = t("chat.shared.itWasNoLongerRunningThereWas");
  LIST_MOVED = t("chat.shared.theListChangedAsYouClickedTry");
});

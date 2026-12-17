import type { IncomingMessage } from "node:http";
import type { CoreRoute, CoreRouteId } from "../../shared/src/core-routes";
import { capabilityRead, showsSecret, type Admission, type Admit } from "./door";
import { READER_ANSWER_DEADLINE, readPiece, TooMuch } from "./read";
import { sidebarFlagApplySchema } from "../../contracts/src/sidebar-state";
import { selectionSchema } from "../../contracts/src/accounts";
import { agentStopSubjectSchema, childStopSubjectSchema } from "../../contracts/src/continuity";
import { delegationStopSubjectSchema } from "../../contracts/src/delegation";
import { foldersCreateRequestSchema, foldersListRequestSchema, foldersRootsRequestSchema } from "../../contracts/src/folders";
import { BROWSER_DOOR_SCHEMAS } from "../../contracts/src/browser-door";
import { routineActionSchema } from "../../contracts/src/routines";
import { z } from "zod";
import { botCreateRequestSchema, botUpdateRequestSchema } from "../../contracts/src/bot-door";
import { embeddedLookWrite } from "../../contracts/src/unified-window";

/**
 * THE TABLE of what the single window's helper of another Computer may ask that Computer's core
 * (docs: connect-finestra-unica-gruppo2-p1a.md, «La tabella della porta dell'helper»): one row for
 * every route of the registry and for every method the `composer` page's code can ask, read by the
 * door of the client started for that helper (client.ts `helper`), and later by the broker's door
 * with a `helper` lease. Applied to the request as parsed, never to its text; what has no row, or
 * a row that refuses it, is refused before a byte reaches the Computer, and said in the log.
 *
 * It is a limit THIS Mac gives itself. The other Computer's core takes from the remote credential
 * every command but those in packages/core/src/remote-commands.ts and cannot tell the mirror window
 * from this helper: the table is not that Computer's defence against this Mac. It makes true, by
 * construction, «nothing I do from here moves the mini's screen», and keeps from starting what must
 * not start from here (another Computer's layout, terminals, settings, accounts, a new chat, the
 * voice). That the other Computer recognise and limit a narrower kind of actor is separate work.
 *
 * It reads the METHOD, not which chat (R3 of the door's reading, the conductor's D-c): from this
 * window, every permission of that Computer. `approval.resolve` of any of its requests by id, the
 * queue's any item, `run.start`, `timeline.page` and `permissions.configure` of any well-formed chat
 * id (one this window does not list too: a Bot, a group, a chat Orchestra started), as the mirror
 * window does already. The fence (only the chats of that Computer's catalog; for
 * `approval.resolve` and `run.start` only the chat in front) comes with the commands that name
 * their subject (wire 4), and is a condition for real accounts.
 *
 * The mirror window («Apri», the switch off) keeps its whole admission (client.ts).
 */

/** Why a row refuses: each a decision of the reviews, said in the refusal. */
export type Refusal =
  /** It would write the other Computer's layout: its tabs, panel, sidebar, chat views. */
  | "layout"
  /** A fork there: not from this window (a new chat by the launcher is `conversation.create`'s own row). */
  | "new-chat"
  /** The voice and dictation: a provider's secret or account of that Computer, used from here. */
  | "voice"
  /** A power not granted from this window (D-a): a permission level carried by a chat made from here. */
  | "powers"
  /** The activity card is read-only in P1a (D-b): its buttons are hidden. */
  | "card"
  /** Administering that Computer: terminals, processes, branches. */
  | "admin"
  /** Reachable from the page's code, never asked by the composer page in computer mode. */
  | "not-asked";

export type HelperRow =
  /** Read: what the page shows. */
  | { kind: "read" }
  /** Read, and the Computer works for it (a provider, GitHub, a watcher, a still): listed apart for the review. */
  | { kind: "work" }
  /** P1a's work: a reply in a chat that is there, its queue, its stop, its answers, its model, its permission level. */
  | { kind: "chat" }
  | { kind: "refused"; why: Refusal };

const read = { kind: "read" } as const;
const work = { kind: "work" } as const;
const chat = { kind: "chat" } as const;
const no = (why: Refusal) => ({ kind: "refused", why }) as const;

/** Every route of the registry (shared/src/core-routes.ts): one added there without a row here fails to compile. */
export const HELPER_ROUTES: Readonly<Record<CoreRouteId, HelperRow>> = {
  "connect.proof": no("not-asked"),
  // By method: HELPER_METHODS.
  rpc: chat,
  // A GET or the page's socket; never the directory (`catalog`), which is the broker's.
  events: read,
  // Delivery 3: a page's stream is never a route of the door: it goes by the door's own path
  // (browser-door.ts BROWSER_DOOR_PATH) on a session of its own, the host's CONNECT `page`.
  "browser.page": no("not-asked"),
  // Delivery 4: the road between two cores is a core's (its link), never a window's.
  "peer.call": no("not-asked"),
  "peer.pushes": no("not-asked"),
  history: no("not-asked"),
  environment: no("not-asked"),
  // A file's bytes for a message, never a path; its webp copy.
  "attachments.upload": chat,
  "attachments.import": no("not-asked"),
  "attachments.inline": chat,
  "attachments.thumb": read,
  "attachments.file": read,
  "voice.transcribe": no("voice"),
  "voice.clean": no("voice"),
  files: no("not-asked"),
  documents: no("not-asked"),
  "canvas.previews": no("not-asked"),
  // The activity card's posters.
  "canvas.posters": read,
  "canvas.assets": no("not-asked"),
  // Artefatti v3: downloads of this Mac's canvases and pages, its own pages only.
  "canvas.export": no("not-asked"),
  "spazio.export": no("not-asked"),
  "widgets.stream": no("not-asked"),
  "widgets.page": no("not-asked"),
  "widgets.poster": read,
  // A simulator of this Mac (Dispositivo, Fase A): its stream never crosses.
  "device.proxy": no("not-asked"),
  "app-views": no("not-asked"),
  "app-store.asset": no("not-asked"),
};

/**
 * Every method the composer page's code can ask (helper-table.test.ts reads its sources and fails on
 * one without a row). The page in computer mode hides each gesture whose method is refused: a
 * control that does nothing is not shown.
 */
export const HELPER_METHODS: Readonly<Record<string, HelperRow>> = {
  // ── Read ───────────────────────────────────────────────────────────────────────────────────
  bootstrap: read,
  "timeline.page": read,
  "executions.list": read,
  "appearance.get": read,
  "style.list": read,
  "style.get": read,
  "models.list": read,
  "composer.commands": read, // Built-ins only for a paired window.
  "loadout.get": read,
  "sidebar.get": read,
  "stash.get": read,
  "workspace.get": read,
  "voice.settings.get": read,
  "voice.engines": read,
  "dictation.engines": read,
  "git.summary": read,
  "git.branches": read,
  "media.list": read,
  "canvas.access": read,
  "widgets.list": read,
  "apps.activity": read,
  "orchestra.chats": read,
  // Delivery 4: the work a chat of that Computer entrusted to other Computers, as ITS core keeps it,
  // exactly `{conversationId}` (never another chat's, never a Computer's whole list).
  "delegation.list": read,
  "orchestra.settings.read": read,
  "pullRequests.context": read,
  // Which agent lanes the page's socket carries.
  "events.scopes": read,
  // ── Read, the Computer working for it ───────────────────────────────────────────────────────
  "usage.refresh": work,
  "context.refresh": work,
  "environment.list": work,
  "workspace.watch": work,
  "workspace.unwatch": work,
  "pullRequests.refresh": work,
  "widgets.still": work,
  // ── A chat that is there: P1a's work ────────────────────────────────────────────────────────
  "run.start": chat,
  "queue.add": chat,
  "queue.send": chat,
  "queue.edit": chat,
  "queue.remove": chat,
  "run.cancel": chat,
  "goal.set": chat,
  "goal.clear": chat,
  "run.resume": chat,
  "approval.resolve": chat,
  "question.reply": chat,
  "conversation.configure": chat,
  // A chat's permission level, changed from this window (the owner's ask, 22 November): only for a
  // chat that is there, named by its id, with the fields the page's picker sends
  // (`PERMISSION_FIELDS`, helperCommand). That Computer's core knows the request comes with the
  // remote credential, but does nothing different for this command and records nothing of where
  // the change came from; it validates the command, checks that the mode is one of the provider's
  // and that the chat exists, and serialises concurrent changes (engine.ts `permissions.configure`).
  // It does not tell this window from the mirror window, which could already: this row is this
  // Mac's own limit lifted, not a right that Computer grants apart. A chat made from here still never carries
  // a level (`conversation.create` below), and a single request is still decided only by a click
  // on its card (`approval.resolve`).
  "permissions.configure": chat,
  // The launcher (that Computer's new chat's page in this window): a chat made there, with only
  // the fields the page sends (`LAUNCHER_FIELDS`, helperCommand): never a permission level from
  // here (it is born at that Computer's own level), never another field. That Computer's core admits
  // its folder only inside its own workspaces, or (delivery 2) under a place it lets another Computer
  // choose (folder-rule.ts `admitRemotePlace`; the remote actor). Wire 4: always
  // with its attempt's `launchId` (and the model shown, `selection`), so a second Invio finds the
  // chat the first made (the recoverable creation).
  "conversation.create": chat,
  // Delivery 2, the other Computer's folders for this window (contracts/src/folders.ts): its roots
  // and one folder's subfolders (names only), and ONE new folder in an allowed place, exactly in
  // their fields; that Computer's core decides each by its own rule (core/folder-rule.ts
  // `admitRemotePlace`). Adding or removing a root is never from here: only on that Computer.
  "folders.roots": read,
  "folders.list": read,
  "folders.create": chat,
  // Delivery 3 (browser-door.ts): that Computer's browser, decided there at each use (its switch, the
  // page's chat, the hold where the page lives): the switch's read, the states of a chat's pages, the
  // copied text a page this window holds offered; take and release with the generation, navigate,
  // back, forward, reload, close, paste, «open a server of this chat». Each exactly in its fields.
  "browser.access": read,
  "browser.state": read,
  "browser.clipboard": read,
  "browser.take": chat,
  "browser.release": chat,
  "browser.navigate": chat,
  "browser.back": chat,
  "browser.forward": chat,
  "browser.reload": chat,
  "browser.close": chat,
  "browser.paste": chat,
  "browser.openServer": chat,
  // Wire 4, «letta»: the outcome the person was shown of a chat that is there (`through`), or
  // «Segna come non letta» (`unread: true`), exactly one, no other field (READ_FORMS).
  "conversation.read": chat,
  // Wire 4: a chat's pin or archive from its row's menu, an absolute value: exactly one op of the
  // two, no other field, no `clientId`, no `seq` (contracts `sidebarFlagApplySchema`). Every
  // other op of the arrangement stays refused (layout).
  "sidebar.apply": chat,
  // Wire 4, «Ferma le chat avviate» of a chat that is there: the chats IT started, at every level,
  // never the chat itself nor a run of its own (engine.ts `orchestra.stopStarted`); exactly
  // `{conversationId, turnId}` (the chat's last turn as the control was drawn: the core refuses
  // the press when the chat has moved on), no other field. A power this window did not have before
  // wire 4 (on 161a14ab every Orchestra command was refused here). The rest of Orchestra stays
  // refused: `orchestra.stop` (on a started chat it stops the chat too), the card's other buttons.
  "orchestra.stopStarted": chat,
  // Delivery 4 (bot-door.ts): a Bot made on that Computer from this window («Nuovo Bot», «Vive su»),
  // exactly `{createId, profile: {name, shape, color, description?}, selection}`: no permission and no
  // other field crosses, that Computer's own rule for Bots applies, and its core binds the attempt
  // to ONE Bot (the same `createId` asked again answers the same Bot). And a Bot of that Computer
  // changed from its panel here, exactly `{conversationId, expectedRevision, patch, selection?}`,
  // the patch only name, shape, colour and instructions, the selection its model and effort; that
  // core checks each against its own catalog and refuses a change made on an older revision.
  // Folder, what it reads, permissions, the photo, delete and restore stay at the Bot's Computer
  // (below: refused), as do groups' members and the Bots' settings.
  "bot.create": chat,
  "bot.update": chat,
  // Routine (docs/routine.md): the person's gestures on a routine of a chat that is there (sospendi,
  // riprendi, esegui ora, elimina, annulla l'ultima modifica), exactly {conversationId, routineId,
  // action}. Creating and changing routines stays with that chat's agent, there.
  "routine.action": chat,
  // bot-remoto (30 Nov): a Bot of that Computer drawn in this window as a Bot of this Mac. Its
  // timeline's page lets the person react to a message of that Bot's chat, exactly `{conversationId,
  // itemId, emoji, on}` (REACTION_FIELDS): a gesture in a chat that is there, as a reply is.
  "item.react": chat,
  // ...and its panel's Libreria reads the names of the files in the Bot's folder (`{cwd}` only), a
  // folder that Computer's core admits by its own rule (folder-rule.ts, its workspaces); a file opens
  // there, never from here.
  "files.list": read,
  // ── Refused ─────────────────────────────────────────────────────────────────────────────────
  "workspace.apply": no("layout"),
  "appearance.save": no("layout"),
  "orchestra.show": no("layout"),
  "fork.create": no("new-chat"),
  "voice.start": no("voice"),
  "voice.connect": no("voice"),
  "voice.realtime": no("voice"),
  "voice.text": no("voice"),
  "voice.stop": no("voice"),
  "voice.effort": no("voice"),
  "voice.settings.save": no("voice"),
  "voice.call.start": no("voice"),
  "voice.call.answer": no("voice"),
  "voice.call.update": no("voice"),
  "voice.call.decline": no("voice"),
  "voice.call.end": no("voice"),
  "voice.call.ring": no("voice"),
  "voice.call.get": no("voice"),
  "voice.call.list": no("voice"),
  "voice.call.frame": no("voice"),
  "voice.call.transcript": no("voice"),
  // Connect's mobile bridge and this Mac's local settings, never a desktop helper.
  "mobile.capabilities": no("not-asked"),
  "mobile.invite.current": no("voice"),
  "mobile.botVoice.update": no("voice"),
  "mobile.push.register": no("admin"),
  "mobile.push.confirm": no("admin"),
  "mobile.push.status": no("admin"),
  "mobile.push.unregister": no("admin"),
  "mobile.notice.seen": no("admin"),
  "mobile.push.devices": no("admin"),
  "mobile.push.configure": no("admin"),
  "mobile.push.remove": no("admin"),
  // Delivery 1, ONE job stopped from this window (the owner: «fermare selettivamente uno solo dei
  // due lavori»): a chat Orchestra started, named with the parent its row was drawn under and the
  // state it was drawn in (continuity.ts `childStopSubjectSchema`), exactly `{conversationId,
  // subject}`. The core checks the subject before any effect and stops that chat and what is under
  // it, never its parent nor the parent's other chats. The bare form (this Mac's «Ferma tutte» on a
  // starter: every chat it started) stays refused here.
  "orchestra.stop": chat,
  "orchestra.deliver": no("card"),
  "orchestra.resume": no("card"),
  "orchestra.detach": no("card"),
  "orchestra.more": no("card"),
  "orchestra.budget": no("card"),
  "pullRequests.dismiss": no("card"),
  "stash.save": no("card"),
  "terminal.open": no("admin"),
  "environment.stop": no("admin"),
  // Delivery 1: ONE subagent of a provider, exactly `{conversationId, executionId, subject: {kind:
  // "agent", activationId}}` (continuity.ts `agentStopSubjectSchema`): the core stops it only if it
  // is an agent of that chat at that activation, never a background command or task, never the
  // run. The bare form (any execution: commands and tasks too) stays an administrative power,
  // refused here.
  "execution.stop": chat,
  // Delivery 4: ONE job entrusted to another Computer, as its row was drawn, exactly
  // `{conversationId, subject: {kind: "job", parent, delegationId, phase, since}}` with the subject's
  // parent the chat named (delegation.ts `delegationStopSubjectSchema`): the asking core checks it
  // before any effect. «Ferma tutte» has no command of its own: one of these per job shown.
  "delegation.stop": chat,
  "git.checkout": no("admin"),
  "git.init": no("admin"),
  // Following the composer's imports also reaches the shared command schemas. Knowing
  // a command's shape grants the helper no access to the rest of the window's controls.
  // Local administration: projects, files, terminals, installed apps and settings.
  ...Object.fromEntries(
    [
      "provider.cli.update", "provider.cli.binary.set", "onboarding.status", "onboarding.complete",
      "project.id", "projects.candidates", "github.status", "files.write",
      "terminal.read", "terminal.write", "terminal.resize", "terminal.clear", "terminal.remove",
      "apps.scan", "apps.preview", "apps.install", "apps.update", "apps.publish", "apps.rollback",
      "apps.remove", "apps.setPeers", "apps.retireCheck", "apps.create",
      "orchestra.settings.get", "orchestra.settings.save", "import.settings",
    ].map((method) => [method, no("admin")]),
  ),
  // Artefatti v3: this Mac's pins and the pictures of its artifacts, refused from afar by the core too (remote-commands.ts).
  "artifacts.pins": no("not-asked"),
  "artifacts.pin": no("not-asked"),
  "artifacts.thumb": no("not-asked"),
  // Dispositivo (Fase A): this Mac's simulators and iPhones, refused from afar by the core too (remote-commands.ts).
  ...Object.fromEntries(
    ["device.status", "device.settings.get", "device.settings.set", "device.setup", "device.list", "device.open", "device.close", "device.action", "device.deployUsb", "device.ticket"].map((method) => [method, no("admin")]),
  ),
  ...Object.fromEntries(
    [
      // Full-window commands, including reads of files and documents and operations
      // on the Computer's own chats. The helper has no gesture for any of these.
      "workspace.diff", "jobs.offer", "review.bases", "review.remote",
      "files.read", "files.savedDigest", "files.listDir", "files.remoteUrl",
      "canvas.list", "canvas.get", "canvas.context", "canvas.check", "canvas.create",
      "canvas.save", "canvas.duplicate", "canvas.delete", "canvas.previews",
      "conversation.rename", "conversation.retitle", "chapters.list",
      "spazio.list", "spazio.get", "spazio.create", "spazio.edit", "spazio.pin", "spazio.trash",
      "spazio.restore", "spazio.delete", "spazio.history", "spazio.version", "spazio.revert",
      "imagine.get", "imagine.tag.rename", "pullRequests.link", "usage.snapshot", "usage.history",
      "accounts.add", "accounts.cancelLogin", "accounts.completeLogin", "accounts.list", "accounts.login", "accounts.loginStatus", "accounts.logout", "accounts.remove", "accounts.update",
      "antigravity.cancelLogin", "antigravity.completeLogin", "antigravity.install", "antigravity.login", "antigravity.loginStatus", "antigravity.status",
      "apps.list", "apps.setEnabled", "apps.view.call", "apps.view.close", "apps.view.context", "apps.view.link", "apps.view.open", "apps.views",
      "bot.delete", "bot.group.members", "bot.restore", "bots.settings.get", "bots.settings.save",
      // The timeline's (the native one reads through the broker), not the composer page's.
      "turns.list", "input.now", "input.withdraw", "history",
      "fork.get",
      "history.log", "history.map", "history.map.measure", "history.semantic.benchmark", "history.semantic.cancel", "history.semantic.forget", "history.semantic.rebuild", "history.semantic.status", "history.settings.get", "history.settings.save",
      "imagine.cancel", "imagine.delete", "imagine.generate", "imagine.library", "imagine.like", "imagine.list", "imagine.outputs.delete", "imagine.tag.assign", "imagine.tag.create", "imagine.tag.delete",
      "import.list", "import.plan", "import.resume", "import.start", "import.status", "import.stop", "import.thread",
      "loadout.save", "orchestra.settings.patch", "provider.versions", "app.update.status", "app.update.dismiss", "app.update.download", "app.update.cancel",
      // Settings › Notifiche are this Computer's own (what its island says, its mutes, its «Non disturbare»):
      // a page from afar neither reads nor changes them; it has its own.
      "notifications.settings.read", "notifications.settings.patch",
      // The island's ledger (what was said, grouped, dismissed; the limit cycles) is this Computer's too.
      "notifications.claim", "notifications.settle", "notifications.group", "notifications.dismiss", "notifications.limits",
      // Settings › Appearance's list of who writes chat titles; refused from afar by the core too (remote-commands.ts).
      "titles.engines",
      "review.contents", "review.patch", "review.summary",
      // Spazio page links open on this Computer only. A mirror cannot read or edit its pages.
      "spazio.list", "spazio.get", "spazio.create", "spazio.edit", "spazio.pin", "spazio.trash", "spazio.restore", "spazio.delete",
      "style.activate", "style.botLight", "style.create", "style.delete", "style.history", "style.name", "style.revert", "style.update",
      "usage.report", "visual.toCanvas", "visual.width",
      "wallet.activity", "wallet.add", "wallet.cancelSignIn", "wallet.connectors", "wallet.import", "wallet.probe", "wallet.remove", "wallet.scan", "wallet.secrets", "wallet.signIn", "wallet.signOut", "wallet.snapshot", "wallet.tools", "wallet.update",
    ].map((method) => [method, no("not-asked")]),
  ),
};

/** What a chat made by the launcher may carry (`conversation.create`): its attempt, a folder or no project, the provider, the model shown, the title. */
const LAUNCHER_FIELDS: ReadonlySet<string> = new Set(["method", "launchId", "cwd", "projectless", "nameHint", "provider", "providerInstanceId", "selection", "title"]);

/** bot-remoto: a reaction from a Bot's timeline page, its chat, its message and the emoji, nothing else. */
const REACTION_FIELDS: ReadonlySet<string> = new Set(["method", "conversationId", "itemId", "emoji", "on"]);
/** A message's id in a chat of that Computer (contracts `item.react`: a UUID). */
const ITEM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Wire 4: the commands that name their chat, and with it their object; never without it. */
const NAME_THEIR_CHAT: ReadonlySet<string> = new Set(["queue.send", "queue.edit", "queue.remove", "run.cancel", "goal.set", "goal.clear", "approval.resolve", "question.reply", "conversation.read", "orchestra.stopStarted", "orchestra.stop", "execution.stop", "delegation.list", "delegation.stop", "item.react"]);
/** Delivery 1's two stops of ONE job: their chat, the job and what was drawn, nothing else. */
const CHILD_STOP_FIELDS: ReadonlySet<string> = new Set(["method", "conversationId", "subject"]);
const AGENT_STOP_FIELDS: ReadonlySet<string> = new Set(["method", "conversationId", "executionId", "subject"]);
/** Wire 4's two forms of a reading: `through`, a whole number, or `unread: true`. */
const READ_FORMS: ReadonlyArray<ReadonlySet<string>> = [new Set(["method", "conversationId", "through"]), new Set(["method", "conversationId", "unread"])];
/** Wire 4's Stop: its chat and the object it names, nothing else. */
const STOP_FIELDS: ReadonlySet<string> = new Set(["method", "conversationId", "target"]);

/** What a chat's permission level carries from this window (`permissions.configure`): the chat, the provider, the mode. */
const PERMISSION_FIELDS: ReadonlySet<string> = new Set(["method", "conversationId", "provider", "mode"]);

/** A chat's id as the page names it: one chat of that Computer, never a key that names a Computer. */
const CHAT_ID = /^[A-Za-z0-9_-]{1,64}$/;

export type HelperCommand = { ok: true; method: string } | { ok: false; why: string };

/**
 * One `/rpc` body: a JSON command whose method has a row that admits it; a chat named only by an id
 * of the right form; no other chat attached (`chats`: a chat dragged from this Mac would carry an
 * id of this Mac to the Computer).
 */
export function helperCommand(body: Buffer): HelperCommand {
  let command: unknown;
  try {
    command = JSON.parse(body.toString("utf8"));
  } catch {
    return { ok: false, why: "not one JSON command" };
  }
  if (!command || typeof command !== "object" || Array.isArray(command)) return { ok: false, why: "not one JSON command" };
  const c = command as Record<string, unknown>;
  const method = c.method;
  if (typeof method !== "string" || !Object.hasOwn(HELPER_METHODS, method)) return { ok: false, why: `${typeof method === "string" ? method.slice(0, 80) : "a command"} has no row in the helper's table` };
  const row = HELPER_METHODS[method]!;
  if (row.kind === "refused") return { ok: false, why: `${method} is refused from this window (${row.why})` };
  if ("conversationId" in c && !(typeof c.conversationId === "string" && CHAT_ID.test(c.conversationId))) return { ok: false, why: `${method} names a chat by no id of its Computer` };
  if (NAME_THEIR_CHAT.has(method) && typeof c.conversationId !== "string") return { ok: false, why: `${method} names no chat of that Computer` };
  if ("chats" in c && !(Array.isArray(c.chats) && c.chats.length === 0)) return { ok: false, why: `${method} attaches other chats` };
  // Artefatti v3: an artifact names pages, canvases, widgets and files of THIS Mac: never to another Computer.
  if ("artifacts" in c && !(Array.isArray(c.artifacts) && c.artifacts.length === 0)) return { ok: false, why: `${method} attaches artifacts` };
  // The catalog as that Computer holds it is a read; asked anew it asks that Computer's providers
  // (its accounts), which the composer page never does (its refresh buttons are this Mac's
  // sidebar, layers and Settings): not from this window (R3).
  if (method === "models.list" && c.refresh !== undefined && c.refresh !== false) return { ok: false, why: "models.list asked anew is refused from this window (it asks that Computer's providers)" };
  if (method === "permissions.configure") {
    // A chat that is there, by its id: never a level without its chat, never another field.
    if (typeof c.conversationId !== "string") return { ok: false, why: "permissions.configure names no chat of that Computer" };
    const other = Object.keys(c).find((key) => !PERMISSION_FIELDS.has(key));
    if (other) return { ok: false, why: `permissions.configure takes no ${other.slice(0, 40)} from this window` };
  }
  if (method === "conversation.read") {
    const keys = Object.keys(c);
    const form = READ_FORMS.find((f) => f.size === keys.length && keys.every((key) => f.has(key)));
    if (!form || ("through" in c ? !(Number.isSafeInteger(c.through) && (c.through as number) >= 0) : c.unread !== true))
      return { ok: false, why: "conversation.read is {conversationId, through} or {conversationId, unread: true} from this window" };
  }
  if (method === "sidebar.apply") {
    const flag = sidebarFlagApplySchema.safeParse(c);
    if (!flag.success) return { ok: false, why: "sidebar.apply from this window is one chat.pin or one chat.archive, nothing else (layout)" };
    // The op's chat by an id of its Computer, as every row names it.
    if (!CHAT_ID.test(flag.data.ops[0].id)) return { ok: false, why: "sidebar.apply names a chat by no id of its Computer" };
  }
  if (method === "run.cancel") {
    const other = Object.keys(c).find((key) => !STOP_FIELDS.has(key));
    if (other) return { ok: false, why: `run.cancel takes no ${other.slice(0, 40)} from this window` };
    if (!c.target || typeof c.target !== "object" || Array.isArray(c.target)) return { ok: false, why: "run.cancel names no object to stop" };
  }
  if ((method === "approval.resolve" || method === "question.reply") && typeof c.runId !== "string") return { ok: false, why: `${method} names no run of its chat` };
  if (method === "orchestra.stopStarted") {
    const other = Object.keys(c).find((key) => key !== "method" && key !== "conversationId" && key !== "turnId");
    if (other) return { ok: false, why: `orchestra.stopStarted takes no ${other.slice(0, 40)} from this window` };
    if (typeof c.turnId !== "string" || c.turnId.length < 1 || c.turnId.length > 128) return { ok: false, why: "orchestra.stopStarted names no turn of its chat" };
  }
  // Delivery 2's folder commands: exactly their fields, by the contract's own strict schemas.
  if (method === "folders.roots" && !foldersRootsRequestSchema.safeParse(c).success) return { ok: false, why: "folders.roots takes no field from this window" };
  if (method === "folders.list" && !foldersListRequestSchema.safeParse(c).success) return { ok: false, why: "folders.list is {path}, an absolute folder, from this window" };
  if (method === "folders.create" && !foldersCreateRequestSchema.safeParse(c).success) return { ok: false, why: "folders.create is {parent, name}, one folder in an absolute parent, from this window" };
  // Delivery 3's browser commands: exactly their fields, by the contract's own strict schemas.
  if (method in BROWSER_DOOR_SCHEMAS && !BROWSER_DOOR_SCHEMAS[method as keyof typeof BROWSER_DOOR_SCHEMAS].safeParse(c).success)
    return { ok: false, why: `${method} takes exactly its own fields from this window (browser-door.ts)` };
  // Delivery 4's Bot commands: exactly their fields, by the contract's own strict schemas.
  if (method === "bot.create" && !botCreateRequestSchema.safeParse(c).success)
    return { ok: false, why: "bot.create from this window is {createId, profile: {name, shape, color, description?}, selection}, nothing else" };
  if (method === "bot.update" && !botUpdateRequestSchema.safeParse(c).success)
    return { ok: false, why: "bot.update from this window is {conversationId, expectedRevision, patch of name, shape, color or description, selection?}: the rest stays at the Bot's Computer" };
  if (method === "item.react") {
    const other = Object.keys(c).find((key) => !REACTION_FIELDS.has(key));
    if (other) return { ok: false, why: `item.react takes no ${other.slice(0, 40)} from this window` };
    if (!(typeof c.itemId === "string" && ITEM_ID.test(c.itemId)) || typeof c.emoji !== "string" || !c.emoji.trim() || c.emoji.length > 32 || typeof c.on !== "boolean")
      return { ok: false, why: "item.react is {conversationId, itemId, emoji, on} from this window" };
  }
  if (method === "files.list" && !(Object.keys(c).length === 2 && typeof c.cwd === "string" && c.cwd.startsWith("/") && c.cwd.length <= 4096))
    return { ok: false, why: "files.list is {cwd}, an absolute folder, from this window" };
  if (method === "routine.action" && !routineActionSchema.extend({ method: z.literal("routine.action") }).strict().safeParse(c).success)
    return { ok: false, why: "routine.action from this window is {conversationId, routineId, action}, nothing else" };
  if (method === "orchestra.stop") {
    const other = Object.keys(c).find((key) => !CHILD_STOP_FIELDS.has(key));
    if (other) return { ok: false, why: `orchestra.stop takes no ${other.slice(0, 40)} from this window` };
    // Only ONE started chat, as its row was drawn: the bare form («Ferma tutte») stays on this Mac's own pages.
    const subject = childStopSubjectSchema.safeParse(c.subject);
    if (!subject.success) return { ok: false, why: "orchestra.stop from this window names the started chat as its row was drawn (subject)" };
    if (!CHAT_ID.test(subject.data.parent)) return { ok: false, why: "orchestra.stop names a parent by no id of its Computer" };
  }
  if (method === "delegation.list") {
    const other = Object.keys(c).find((key) => key !== "method" && key !== "conversationId");
    if (other) return { ok: false, why: `delegation.list takes no ${other.slice(0, 40)} from this window` };
  }
  if (method === "delegation.stop") {
    const other = Object.keys(c).find((key) => !CHILD_STOP_FIELDS.has(key));
    if (other) return { ok: false, why: `delegation.stop takes no ${other.slice(0, 40)} from this window` };
    const subject = delegationStopSubjectSchema.safeParse(c.subject);
    if (!subject.success) return { ok: false, why: "delegation.stop from this window names one job as its row was drawn (subject)" };
    if (subject.data.parent !== c.conversationId) return { ok: false, why: "delegation.stop names a job of another chat than its own" };
  }
  if (method === "execution.stop") {
    const other = Object.keys(c).find((key) => !AGENT_STOP_FIELDS.has(key));
    if (other) return { ok: false, why: `execution.stop takes no ${other.slice(0, 40)} from this window` };
    if (typeof c.executionId !== "string" || c.executionId.length < 1 || c.executionId.length > 64) return { ok: false, why: "execution.stop names no execution of its chat" };
    // Only a subagent, at the activation drawn: commands and tasks stay this Mac's administrative power.
    if (!agentStopSubjectSchema.safeParse(c.subject).success) return { ok: false, why: "execution.stop from this window stops one subagent as its row was drawn (subject: kind agent, activationId)" };
  }
  if (method === "conversation.create") {
    // A chat made from here is born at that Computer's own level (D-a); a chat that is there
    // changes it with `permissions.configure`.
    if ("permissions" in c) return { ok: false, why: "conversation.create with a permission level is refused from this window (powers)" };
    const other = Object.keys(c).find((key) => !LAUNCHER_FIELDS.has(key));
    if (other) return { ok: false, why: `conversation.create takes no ${other.slice(0, 40)} from this window` };
    if ("cwd" in c && c.projectless === true) return { ok: false, why: "conversation.create names a folder and no project at once" };
    // Wire 4: a launch from here is always a recoverable attempt.
    if (typeof c.launchId !== "string") return { ok: false, why: "conversation.create from this window names its attempt (launchId)" };
    // The model shown, by the contract's own schema, nothing beside its fields.
    if ("selection" in c && !selectionSchema.strict().safeParse(c.selection).success) return { ok: false, why: "conversation.create's selection is no model of the contract" };
  }
  return { ok: true, method };
}

/** The page's socket and its stream: exactly the client's query (packages/client/src/index.ts), each key once; never the directory. */
export function helperEvents(url: URL): { ok: true } | { ok: false; why: string } {
  const keys = [...url.searchParams.keys()];
  for (const key of keys) if (!["token", "conversationId", "client", "leases"].includes(key)) return { ok: false, why: `the helper's events take no ${key}` };
  for (const key of new Set(keys)) if (url.searchParams.getAll(key).length !== 1) return { ok: false, why: `${key} given twice` };
  const chatId = url.searchParams.get("conversationId");
  if (chatId !== null && chatId !== "" && !CHAT_ID.test(chatId)) return { ok: false, why: "a chat by no id of its Computer" };
  const leases = url.searchParams.get("leases");
  if (leases !== null && leases !== "1") return { ok: false, why: "leases is 1 or absent" };
  return { ok: true };
}

/**
 * How long a request admitted at the helper's door may take, the wait for its answer's headers
 * included (R5 of the door's reading: «in flight» had no limit, and a page stuck on one was never
 * reopened): the reader's 30 s (read.ts `READER_ANSWER_DEADLINE`). Past it the door answers a clear
 * 504 and cuts the request (door.ts `answerLimit`), and it is in flight no more. An upload, whose
 * body crosses before any answer, has longer, never for ever.
 */
export type HelperDeadlines = { answer: number; upload: number };
export const HELPER_DEADLINES: HelperDeadlines = { answer: READER_ANSWER_DEADLINE, upload: 5 * 60_000 };
const UPLOADS: ReadonlySet<string> = new Set(["attachments.upload", "attachments.inline"]);

/**
 * What is IN FLIGHT at the helper's door, in one place (P1a, the shell's watch of another
 * Computer's composer page, apps/shell/src/computer_helpers.rs `DoorWatch`): a request the table
 * admitted and the Computer has not answered yet, for at most its deadline (`HELPER_DEADLINES`).
 * The page's event stream is not one: it stays open for the page's life and answers nothing.
 * `said` hears the count at each change.
 */
export function counted(admit: (req: IncomingMessage, ask: { route: CoreRoute; upgrade: boolean; local: string }) => Promise<Admission>, said: (inflight: number) => void, deadlines: HelperDeadlines = HELPER_DEADLINES) {
  let inflight = 0;
  return async (req: IncomingMessage, ask: { route: CoreRoute; upgrade: boolean; local: string }): Promise<Admission> => {
    const admitted = await admit(req, ask);
    if (admitted.refused || ask.route.id === "events") return admitted;
    said(++inflight);
    let ended = false;
    const done = admitted.done;
    return {
      ...admitted,
      answerLimit: admitted.answerLimit ?? { bytes: Number.MAX_SAFE_INTEGER, ms: UPLOADS.has(ask.route.id) ? deadlines.upload : deadlines.answer },
      done: () => {
        if (!ended) {
          ended = true;
          said(--inflight);
        }
        done?.();
      },
    };
  };
}

/**
 * The door's admission for the single window's helper (client.ts `helper`): this Mac's page by its
 * secret, or a frame's read by its capability, and then only what the table admits.
 */
export async function helperAdmission(req: IncomingMessage, ask: { route: CoreRoute; upgrade: boolean; local: string }, secret: string, log?: (line: string) => void): Promise<Admission> {
  const refuse = (status: 401 | 403 | 413, why: string): Admission => {
    log?.(`connect: refused ${why} (helper table)`);
    return { refused: status, error: `Cadrega Connect: ${why}` };
  };
  const id = ask.route.id as CoreRouteId;
  const row = HELPER_ROUTES[id];
  if (!showsSecret(req, ask.local, secret)) {
    // A frame's read of a poster: the resource its capability describes, for a route the table reads.
    const read = !ask.upgrade && (row.kind === "read" || row.kind === "work") ? capabilityRead(req, ask.local, secret) : undefined;
    return read ? { read } : { refused: 401, error: "Not this window's page" };
  }
  if (row.kind === "refused") return refuse(403, `the route ${id} is refused from this window (${row.why})`);
  if (id === "events") {
    const events = helperEvents(new URL(req.url ?? "/", ask.local));
    return events.ok ? {} : refuse(403, events.why);
  }
  if (ask.upgrade) return refuse(403, `the route ${id} is never a socket`);
  if (id !== "rpc") return {};
  let body: Buffer;
  try {
    body = await readPiece(req, "helperBody");
  } catch (error) {
    return error instanceof TooMuch ? refuse(413, "a command of the helper is at most 1 MiB") : refuse(403, "the request went");
  }
  const verdict = helperCommand(body);
  return verdict.ok ? { body } : refuse(403, verdict.why);
}

/** One `/rpc` body of an embedded page (contracts unified-window.ts `EMBEDDED_LOOK_WRITES`): refused when it writes that Computer's look; anything else goes on as the window's. */
export function embeddedCommand(body: Buffer): { ok: true } | { ok: false; why: string } {
  const method = embeddedLookWrite(body.toString("utf8"));
  return method ? { ok: false, why: `${method} is refused from a Computer shown inside this device's window (its look is this device's)` } : { ok: true };
}

/**
 * The door's admission for an embedded view's client (client.ts `embedded`): the window's own
 * (`admit`), and then, for a command it admitted, a clean 403 for a write of that Computer's look.
 */
export async function embeddedAdmission(req: IncomingMessage, ask: { route: CoreRoute; upgrade: boolean; local: string }, admit: Admit, log?: (line: string) => void): Promise<Admission> {
  const admitted = await admit(req, ask);
  if (admitted.refused || ask.upgrade || ask.route.id !== "rpc" || admitted.read || admitted.answered || admitted.body) return admitted;
  const refuse = (status: 403 | 413, why: string): Admission => {
    log?.(`connect: refused ${why} (embedded window)`);
    return { refused: status, error: `Cadrega Connect: ${why}` };
  };
  let body: Buffer;
  try {
    body = await readPiece(req, "helperBody");
  } catch (error) {
    return error instanceof TooMuch ? refuse(413, "a command of a Computer shown in this window is at most 1 MiB") : refuse(403, "the request went");
  }
  const verdict = embeddedCommand(body);
  return verdict.ok ? { ...admitted, body } : refuse(403, verdict.why);
}

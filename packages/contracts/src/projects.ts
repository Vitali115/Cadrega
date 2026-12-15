/**
 * Working on a project of another Computer (docs/connect.md, «Lavorare su un progetto di un altro
 * Computer»; N1, settled with GPT-6.2 Astra, 19 Nov). This file holds what both sides share:
 *
 * - QUALIFIED references: from a window on another Computer, a project or a chat is never named by
 *   a path or an id alone, but with the Computer it is on (`computerId`: that Computer's pinned
 *   key, connect/src/computer-file.ts). A local id means something only on its own Computer.
 * - The repository a project is a checkout of, normalised (GitHub only, for now): it only finds
 *   CANDIDATE checkouts on a Computer; a Computer may hold several of one repository.
 * - The intent «Lavora in → <Computer>» will carry (`WorkIntent`), and what a Computer answers about
 *   its checkouts (`CheckoutCandidate`). Nothing here switches a branch, resets or pulls.
 */

/** A Computer's pinned key (43 base64url characters, 32 bytes): how one Computer is named everywhere. */
export const COMPUTER_ID = /^[A-Za-z0-9_-]{43}$/;
/** A checkout's local id (packages/core/src/project-ids.ts): `p_` and 22 base64url characters. */
const PROJECT_ID = /^p_[A-Za-z0-9_-]{22}$/;
/** A chat's id, as the core makes them (a UUID) or as it brought them in: letters, digits, `-` and `_`. */
export const CHAT_ID = /^[A-Za-z0-9_-]{1,128}$/;

export interface ProjectRef {
  computerId: string;
  projectId: string;
}
export interface ChatRef {
  computerId: string;
  chatId: string;
}

export const isProjectId = (value: unknown): value is string => typeof value === "string" && PROJECT_ID.test(value);

/** A project of a Computer, written as text (`<computerId>/project/<projectId>`), or null if either part is not one. */
export function projectRefText(ref: ProjectRef): string | null {
  return COMPUTER_ID.test(ref.computerId) && PROJECT_ID.test(ref.projectId) ? `${ref.computerId}/project/${ref.projectId}` : null;
}
export function chatRefText(ref: ChatRef): string | null {
  return COMPUTER_ID.test(ref.computerId) && CHAT_ID.test(ref.chatId) ? `${ref.computerId}/chat/${ref.chatId}` : null;
}
/** The reference a text names, or null: exactly one form, nothing around it. */
export function parseRef(text: string): ({ kind: "project" } & ProjectRef) | ({ kind: "chat" } & ChatRef) | null {
  const parts = text.split("/");
  if (parts.length !== 3) return null;
  const [computerId, kind, id] = parts as [string, string, string];
  if (!COMPUTER_ID.test(computerId)) return null;
  if (kind === "project" && PROJECT_ID.test(id)) return { kind, computerId, projectId: id };
  if (kind === "chat" && CHAT_ID.test(id)) return { kind, computerId, chatId: id };
  return null;
}

// ── One window, every Computer: a chat named with its Computer ──────────────────────────────
/**
 * Where a chat runs, for the window that shows it (`.test-data/connect/guscio-centrale.md`, §6):
 * this Mac's own core (`here`) or a paired Computer, named by its pinned key. Never by a name, a
 * folder, a relay seat or what is in front: those change, a pin does not. `here` is not a pin (a
 * pin is 43 characters), so the two can never be taken for each other.
 */
export type Computer = { readonly kind: "here" } | { readonly kind: "paired"; readonly pin: string };
export const HERE: Computer = Object.freeze({ kind: "here" });
/** A paired Computer, or null when `pin` is not a pin's form. */
export function pairedComputer(pin: string): Computer | null {
  return typeof pin === "string" && COMPUTER_ID.test(pin) ? Object.freeze({ kind: "paired", pin }) : null;
}
export function sameComputer(a: Computer, b: Computer): boolean {
  return a.kind === "here" ? b.kind === "here" : b.kind === "paired" && a.pin === b.pin;
}

/**
 * A chat as the window keeps it: always with its Computer, «open this chat» included (Astra's
 * condition, consulto-astra.md §1). A local id means something only on its own Computer.
 */
export interface ChatKey {
  readonly computer: Computer;
  readonly id: string;
}
export function chatKey(computer: Computer, id: string): ChatKey | null {
  return typeof id === "string" && CHAT_ID.test(id) ? Object.freeze({ computer, id }) : null;
}
export function sameChat(a: ChatKey, b: ChatKey): boolean {
  return a.id === b.id && sameComputer(a.computer, b.computer);
}
/**
 * A chat key as text, where a string is needed (a surface's id, the shell's messages, what is
 * saved): the bare id for this Mac's own chats, `<pin>/chat/<id>` for a paired Computer's (the
 * form of `chatRefText`). A core's own ids never hold `/`, so every id this Mac ever saved is
 * already the text of its own chat: nothing to migrate.
 */
export function chatKeyText(key: ChatKey): string | null {
  if (!CHAT_ID.test(key.id)) return null;
  return key.computer.kind === "here" ? key.id : chatRefText({ computerId: key.computer.pin, chatId: key.id });
}
/**
 * The chat a text names, or null. Exactly two forms: a bare id (this Mac's) or `<pin>/chat/<id>`
 * (a paired Computer's). Anything else, a qualified text that is not one above all, is no chat:
 * never read as this Mac's.
 */
export function parseChatKey(text: string): ChatKey | null {
  if (typeof text !== "string") return null;
  if (!text.includes("/")) return chatKey(HERE, text);
  const ref = parseRef(text);
  if (ref?.kind !== "chat") return null;
  const computer = pairedComputer(ref.computerId);
  return computer && chatKey(computer, ref.chatId);
}

/**
 * A repository's identity, for finding its checkouts: `github.com/<owner>/<repo>`, owner and
 * repository in lower case (GitHub compares them so). Only GitHub, and only these spellings:
 * `git@github.com:owner/repo(.git)`, `ssh://git@github.com/owner/repo(.git)`,
 * `https://github.com/owner/repo(.git)` (a trailing `/` allowed). Anything else is no repository
 * here: credentials, a port, a query, a fragment, another host, `file://`, `ext::` or any other
 * transport, an option (`-…`), spaces or control characters. No rule of case is assumed for other
 * hosts: they are not matched at all, for now.
 */
export interface Repository {
  /** `github.com/<owner>/<repo>`, lower case: what two checkouts are compared by. */
  key: string;
  owner: string;
  repo: string;
}
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
export function githubRepository(url: string): Repository | null {
  if (typeof url !== "string" || url.length > 512 || /[\s\u0000-\u001f\u007f]/.test(url) || url.startsWith("-")) return null;
  let path: string;
  const scp = /^git@github\.com:([^/].*)$/i.exec(url);
  if (scp) path = scp[1]!;
  else {
    const ssh = /^ssh:\/\/git@github\.com\/(.*)$/i.exec(url);
    const https = /^https:\/\/github\.com\/(.*)$/i.exec(url);
    const rest = ssh?.[1] ?? https?.[1];
    if (rest === undefined) return null;
    path = rest;
  }
  if (/[?#@:\\%]/.test(path)) return null;
  const parts = path.replace(/\/$/, "").split("/");
  if (parts.length !== 2) return null;
  const owner = parts[0]!;
  const repo = parts[1]!.replace(/\.git$/i, "");
  if (!OWNER.test(owner) || !REPO.test(repo) || repo === "." || repo === ".." || repo.endsWith(".git")) return null;
  return { key: `github.com/${owner.toLowerCase()}/${repo.toLowerCase()}`, owner, repo };
}

/**
 * What «Lavora in → <Computer>» from a project of this Mac will ask of that Computer (N1(d), a
 * later round): the repository, the branch, and the commit this Mac published, if it did. The
 * Computer looks at what it has (`CheckoutCandidate`); it never switches a branch, resets or pulls
 * under a running turn.
 */
export interface WorkIntent {
  repository: string;
  branch: string;
  publishedCommit?: string;
}

/** A checkout of the asked repository on a Computer, as that Computer reads it now. */
export interface CheckoutCandidate {
  /** Its local id on that Computer; qualified with the Computer's id by whoever asked. */
  projectId: string;
  /** The checkout's folder name (never its path). */
  name: string;
  /** The branch checked out, or null on a detached head. */
  branch: string | null;
  /** The commit checked out, or null in a repository with none yet. */
  head: string | null;
  /** Changes not committed, tracked or not. */
  dirty: boolean;
  /** A chat of that Computer has a turn running in it. */
  busy: boolean;
}

/**
 * What the window from afar says when a Computer cannot clone (the owner's ask, 19 Nov: the choice is
 * made ON that Computer, once; the window says exactly what to switch on there and where).
 */
export const cloneNotAllowedSay = (computer: string, owner: string) =>
  `Su ${computer} apri Impostazioni › Computer e accendi «Gli altri computer possono clonare qui da GitHub» per ${owner}.`;
/** When gh, the one approved way to GitHub on those Macs, is missing or not logged in there. */
export function ghSay(computer: string, state: "gh-missing" | "gh-logged-out") {
  return state === "gh-missing"
    ? `Su ${computer} manca gh, lo strumento di GitHub: lì, nel Terminale, installalo (brew install gh), poi gh auth login e gh auth setup-git.`
    : `Su ${computer} GitHub non è collegato: lì, nel Terminale, gh auth login.`;
}

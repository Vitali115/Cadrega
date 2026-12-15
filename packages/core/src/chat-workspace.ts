import { basename, dirname, join, resolve, sep } from "node:path";
import { mkdir, lstat } from "node:fs/promises";
import { randomUUID } from "node:crypto";

/**
 * Chats without a project ("Recents") work in a folder of their own, as Codex
 * (~/Documents/Codex) and Synara (~/Documents/Synara) do: visible in Documents,
 * one folder per day, one per chat, outside the app's data and Bot folders.
 */
export function defaultChatsRoot(home: string): string {
  return join(home, "Documents", "Cadrega 3");
}

/**
 * Where new clones go when the person has not chosen (docs/connect.md, «Lavorare su un progetto di
 * un altro Computer»): beside the chats' folder, made at first use. The bundle's chats are in
 * `~/Documents/Cadrega Chat`, so its clones in `~/Documents/Cadrega Progetti`; a repository install's
 * chats are in `~/Documents/Cadrega 3`, so its clones in `~/Documents/Cadrega 3 Progetti`.
 */
export function defaultCloneDestination(chatsRoot: string): string {
  const name = basename(chatsRoot);
  return join(dirname(chatsRoot), name === "Cadrega Chat" ? "Cadrega Progetti" : `${name} Progetti`);
}

/**
 * Delivery 2: where the «Cadrega projects» folder is when the person has not chosen a clone
 * destination (core/folder-rule.ts `admitRemotePlace`). ONE owner: the installation's layout as the
 * core learns it, its chats' folder and its data folder (installation.rs passes them in the
 * environment); no environment name of its own. Never inside Cadrega's data.
 *
 * A CONTAINED installation, whose chats' folder lies inside its data folder (the Collaudo:
 * `<root>/data/chats`), keeps it inside its own root, the folder that holds its data: `<root>/progetti`,
 * beside its workspace (`<root>/workspace`), also for an older Collaudo whose workspace is still
 * `data/workspace`. `within` names that root: a destination chosen in its Settings outside it does not
 * count (folder-rule.ts `cadregaProjectsRoot`), since the bench writes and moves test folders there.
 *
 * Otherwise beside the chats' folder (`defaultCloneDestination`): the bundle's
 * `~/Documents/Cadrega Progetti`, a repository install's `~/Documents/Cadrega 3 Progetti`, a scene's
 * `<scene>/chats Progetti` beside the `chats` folder it names in its own folder (`CADREGA_CHATS_DIR`).
 * None when that place would be inside the data folder.
 */
export function projectsPlace(layout: { chatsRoot: string; dataDir: string }): { path: string | null; within: string | null } {
  const data = resolve(layout.dataDir);
  const under = (root: string, path: string) => path === root || path.startsWith(root === sep ? sep : root + sep);
  if (under(data, resolve(layout.chatsRoot))) {
    const within = dirname(data);
    return { path: within === data ? null : join(within, "progetti"), within };
  }
  const path = defaultCloneDestination(resolve(layout.chatsRoot));
  return { path: under(data, path) ? null : path, within: null };
}

/** The voice chat started from the pill has no words to name it after. */
export const VOICE_CHAT_FOLDER = "chat-vocale";
const FALLBACK = "nuova-chat";

/**
 * The folder name for a chat: the first six words of its first message, lower
 * case ASCII. Accents fold to their letter ("avrò" → "avro"), unlike Codex and
 * T3 Code, which drop the whole letter.
 */
export function chatFolderName(text: string): string {
  const words = text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .match(/[a-z0-9]+/g);
  const name = (words ?? []).slice(0, 6).join("-").slice(0, 60).replace(/-+$/, "");
  return name || FALLBACK;
}

/** Local calendar day, as the folder above each day's chats. */
export function chatDay(now: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

async function exists(path: string) {
  return lstat(path).then(
    () => true,
    (e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return false;
      throw e;
    },
  );
}

/**
 * Creates `<root>/<day>/<name>` with `outputs/` and `work/` inside, taking
 * `<name>-2` … `<name>-100` when the day already has one, then a random suffix.
 * The folder is made when the first message is sent, never while typing, so an
 * abandoned draft leaves nothing behind (Codex's drafts do).
 */
export async function createChatFolder(root: string, hint: string, now = new Date()): Promise<string> {
  const day = join(root, chatDay(now));
  await mkdir(day, { recursive: true });
  const base = chatFolderName(hint);
  const names = [base, ...Array.from({ length: 99 }, (_, i) => `${base}-${i + 2}`), `${base}-${randomUUID().slice(0, 8)}`];
  for (const name of names) {
    const dir = join(day, name);
    if (await exists(dir)) continue;
    try {
      await mkdir(dir);
    } catch (e) {
      // Another chat took the same name between the check and the mkdir.
      if ((e as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw e;
    }
    await mkdir(join(dir, "outputs"));
    await mkdir(join(dir, "work"));
    return dir;
  }
  throw new Error(`No free folder name for a new chat in ${day}`);
}

/** Told to the agent at every turn of a chat without a project. */
export function projectlessInstruction(cwd: string): string {
  return `\nThis chat has no project. Its working directory is ${cwd}, a folder Cadrega made for it. Put finished files the user should keep in outputs/ and drafts or scratch files in work/. Ask before writing anywhere else.`;
}

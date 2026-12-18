import { Cell } from "@cadrega/client";
import { permissionModes, type PermissionMode, type PermissionPreferences, type Provider } from "@cadrega/contracts";

/**
 * The level of permissions a NEW chat starts at, as the welcome asks it once («Permessi predefiniti»).
 *
 * The core keeps a chat's permissions on the chat (`permissions.configure` names a conversation), so
 * there is nothing to configure before the first chat exists: the choice is kept here, in
 * localStorage, which every page of the app shares, and a new chat's composer starts from it when its
 * draft has no level of its own (Composer.tsx). A chat that exists is never changed by it.
 */
export const DEFAULT_PERMISSION_LEVELS = ["ask", "acceptEdits", "fullAccess"] as const;
export type DefaultPermissionLevel = (typeof DEFAULT_PERMISSION_LEVELS)[number];

const KEY = "cadrega.defaultPermissions";
const PROVIDERS = ["codex", "claude", "grok", "meta", "antigravity", "opencode", "mistral"] as const satisfies readonly Provider[];
const isLevel = (value: unknown): value is DefaultPermissionLevel => DEFAULT_PERMISSION_LEVELS.includes(value as DefaultPermissionLevel);

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}
function read(): DefaultPermissionLevel {
  try {
    const saved = storage()?.getItem(KEY);
    return isLevel(saved) ? saved : "ask";
  } catch {
    return "ask";
  }
}

/** The level in use, followed by every composer of this page; another page's change arrives by `storage`. */
export const defaultPermissionLevel = new Cell<DefaultPermissionLevel>(read());
try {
  globalThis.addEventListener?.("storage", (event: StorageEvent) => {
    if (event.key === KEY) defaultPermissionLevel.set(read());
  });
} catch {
  /* A page with no window (a test): the level is the one read. */
}

export function saveDefaultPermissionLevel(level: DefaultPermissionLevel) {
  defaultPermissionLevel.set(level);
  try {
    if (level === "ask") storage()?.removeItem(KEY);
    else storage()?.setItem(KEY, level);
  } catch {
    /* Storage refused: the level holds for this page. */
  }
}

/** The level as a provider can take it: its own mode of that name, else «ask» (Codex and Muse have no «accept edits»). */
export function levelFor(provider: string, level: DefaultPermissionLevel): PermissionMode {
  return permissionModes(provider).some((mode) => mode.id === level) ? level : "ask";
}

/** A new chat's permissions at a level; nothing at «ask», which is every provider's own start. */
export function permissionsAt(level: DefaultPermissionLevel): PermissionPreferences | undefined {
  if (level === "ask") return undefined;
  return Object.fromEntries(PROVIDERS.map((provider) => [provider, levelFor(provider, level)])) as PermissionPreferences;
}

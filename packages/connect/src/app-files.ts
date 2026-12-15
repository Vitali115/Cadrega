import { createHash, randomBytes } from "node:crypto";
import { mkdir, readdir } from "node:fs/promises";
import { hostname } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { jsonFile } from "../../core/src/json-file";
import { computerName, NAME_RULE, readComputer, shownName, type Computer } from "./computer-file";
import { DEFAULT_RELAY_URL, relayOrigin } from "./room";

export { DEFAULT_RELAY_URL };

/**
 * Where Cadrega keeps Connect for the app (docs/connect.md, «Il Computer dall'app»), all under the
 * data folder's `connect/`, which exists only once the person has done something with it (turned
 * «Raggiungibile» on, set the bridge, paired): reading here never makes a file or a folder. Until
 * then the settings are the defaults: «Raggiungibile» off, and the bridge Cadrega's own relay
 * (`DEFAULT_RELAY_URL`), named and not dialled.
 *
 * - `connect/settings.json`: the switch, the bridge's address, this Mac's name for others;
 * - `connect/identity/`: this Mac's Connect key, its trust list (who may come in) and its room;
 * - `connect/computers/<key>.json`: the Computers this Mac pairs with (computer-file.ts);
 * - `connect/contacts/<key>.json`: when each was last reached, by which road, at which version
 *   (one file per Computer, written under its lock: contacts.ts);
 * - `computers/<key>/` (beside `connect/`): the window folder of a Computer opened from here,
 *   as the shell names it (apps/shell/src/core.rs): its browser profile, its consents.
 */
export const connectDir = (data: string) => join(data, "connect");
export const identityDir = (data: string) => join(data, "connect", "identity");
export const computersDir = (data: string) => join(data, "connect", "computers");
export const windowDir = (data: string, pin: string) => join(data, "computers", pin);

export interface ConnectSettings {
  /** «Raggiungibile»: the host, its supervisor and a core kept running. Off by default. */
  reachable: boolean;
  /**
   * The bridge's address (`wss://…`, `ws://` on loopback only), or none. A local setting. Cadrega's
   * own relay (`DEFAULT_RELAY_URL`) while nothing was ever saved for it; once saved it is what was
   * saved: an address of the person's stays theirs, and none stays none (`bridgeOf`).
   */
  bridge: string | null;
  /** The stored name. Use `thisMacName` when presenting it. */
  name: string | null;
  /**
   * The direct road on this Mac (docs/connect.md, «La strada diretta»): its listeners on this Mac's
   * private addresses while «Raggiungibile» is on, and its windows trying a Computer's private
   * addresses before the bridge. OFF unless the person switched it on, on this Mac (an older file
   * says nothing: off), so that no update makes a Mac listen on its network without its owner's gesture.
   */
  direct: boolean;
  /**
   * Which save this is (GPT-6.2 Astra's fourth reading, F1; the owner's rule 1): a NEW RANDOM id
   * made by the one writer at every save, in the same atomic write as the values. The core names
   * the revision it has applied in every word about its host (connect-host.ts `applied`), and the
   * page says a fact only when that is the revision saved now (apps/desktop/computers.ts
   * `stateOf`). Random, never a counter (a restored file could bring a number back) nor a hash of
   * the values (Off, On, Off again would be the same revision). A file of an older format, or no
   * file, has an identity derived from its values (`legacy-…`), and nothing is written on a read.
   */
  revision: string;
  /** Projects for the other Computers (docs/connect.md, «Lavorare su un progetto di un altro Computer», step 2). */
  projects: ProjectsSettings;
  /**
   * Delivery 3, «Browser da altri Computer»: whether paired Computers may see and use this
   * Computer's browser (its pages carry the owner's real sign-ins). OFF unless switched on here, by
   * this Computer's own window (an older file says nothing: off). The core reads it at every use
   * (packages/core/src/browser-remote.ts) and stops every picture and hold from elsewhere when it goes.
   */
  browserFromOthers: boolean;
  /**
   * Delivery 4, «Lavori da altri Computer» (t4-decisioni.md §1): whether paired Computers may start
   * and send jobs here (this Computer's accounts pay, its folders are worked in). OFF unless switched
   * on here, by this Computer's own window (an older file says nothing: off). The core reads it at
   * every gated call of the road (packages/core/src/peer-road.ts) and tells `peer.catalog`.
   */
  jobsFromOthers: boolean;
}

/**
 * What this Computer offers the other Computers to work on, chosen on its own page (Settings ›
 * Computer) and nowhere else. `destination`: where new clones go (null: the default,
 * core/chat-workspace.ts `defaultCloneDestination`, made at first use); it authorises nothing
 * inside it. `cloneOwners`: the GitHub owners or organisations whose repositories the other
 * Computers may clone here, once and for all (none by default: no clone).
 */
export interface ProjectsSettings {
  destination: string | null;
  /** The directory the destination was when it was chosen (its device and inode): one replaced since is refused (folder-rule.ts `admitDestination`). */
  destinationId: { dev: number; ino: number } | null;
  cloneOwners: string[];
  /**
   * Delivery 2, «Cartelle per gli altri computer»: the parent folders the owner added here, in which
   * a paired Computer may browse, choose and create folders (core/folder-rule.ts `admitRemotePlace`),
   * each with the directory it was when added (device and inode). None by default.
   */
  folderRoots: Array<{ path: string; dev: number; ino: number }>;
}
export const NO_PROJECTS: ProjectsSettings = { destination: null, destinationId: null, cloneOwners: [], folderRoots: [] };
/** The most parent folders added for the other Computers. */
export const FOLDER_ROOTS_ADDED_MAX = 64;
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
function projectsOf(value: unknown): ProjectsSettings {
  const v = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const destination = typeof v.destination === "string" && v.destination.startsWith("/") && v.destination.length <= 4096 && !/[\u0000-\u001f]/.test(v.destination) ? v.destination : null;
  const owners: string[] = [];
  for (const owner of Array.isArray(v.cloneOwners) ? v.cloneOwners : [])
    if (typeof owner === "string" && OWNER.test(owner) && !owners.some((o) => o.toLowerCase() === owner.toLowerCase()) && owners.length < 20) owners.push(owner);
  const id = v.destinationId as { dev?: unknown; ino?: unknown } | null | undefined;
  const destinationId = destination && id && typeof id.dev === "number" && typeof id.ino === "number" ? { dev: id.dev, ino: id.ino } : null;
  const folderRoots: ProjectsSettings["folderRoots"] = [];
  for (const root of Array.isArray(v.folderRoots) ? v.folderRoots : []) {
    const r = root as { path?: unknown; dev?: unknown; ino?: unknown } | null;
    if (!r || typeof r.path !== "string" || !r.path.startsWith("/") || r.path.length > 4096 || /[\u0000-\u001f]/.test(r.path)) continue;
    if (typeof r.dev !== "number" || typeof r.ino !== "number" || folderRoots.some((f) => f.path === r.path) || folderRoots.length >= FOLDER_ROOTS_ADDED_MAX) continue;
    folderRoots.push({ path: r.path, dev: r.dev, ino: r.ino });
  }
  return { destination, destinationId, cloneOwners: owners, folderRoots };
}

/** A revision as a save makes it: 128 random bits. */
const REVISION = /^[A-Za-z0-9_-]{22,64}$/;
const freshRevision = () => randomBytes(16).toString("base64url");
/** The identity of settings saved without a revision (an older format, or none saved): from their values, never written. */
const legacyRevision = (values: { reachable: boolean; bridge: string | null; name: string | null }) =>
  "legacy-" + createHash("sha256").update(JSON.stringify([values.reachable, values.bridge, values.name])).digest("base64url").slice(0, 32);

/**
 * The digest of the values the host depends on, normalised: the switch and the bridge (never the
 * name). The core names it with the revision in every word about its host (connect-host.ts
 * `values`), and the helper confirms only when both are those saved now (GPT-6.2 Astra's fifth
 * reading, V1: a file edited by hand under the same revision is not confirmed).
 */
export const appliedValues = (settings: { reachable: boolean; bridge: string | null; direct?: boolean }) =>
  "v2-" + createHash("sha256").update(JSON.stringify([settings.reachable, settings.bridge, settings.direct === true])).digest("base64url").slice(0, 32);

/**
 * With nothing saved: «Raggiungibile» off, so no host, no process and no connection, and the bridge
 * Cadrega's own relay, ready for the day the person turns the switch on or pairs.
 */
export const DEFAULT_SETTINGS: ConnectSettings = { reachable: false, bridge: DEFAULT_RELAY_URL, name: null, direct: false, revision: legacyRevision({ reachable: false, bridge: DEFAULT_RELAY_URL, name: null }), projects: NO_PROJECTS, browserFromOthers: false, jobsFromOthers: false };

/**
 * The bridge a settings file names. Three cases, kept apart on purpose:
 * - the file says NOTHING of a bridge (`undefined`: no file yet, or one that never held the field):
 *   Cadrega's own relay, `DEFAULT_RELAY_URL`;
 * - the file says `null`: the person took the bridge away, and it stays none («no-bridge»). Every
 *   save writes the field (`settingsOf` gives it always, and JSON keeps a null), so a bridge
 *   cleared once is never read as the default again;
 * - the file names an address: that one, as its origin, whatever it is. A relay of the person's is
 *   never replaced by ours. One that is no relay's address (not wss://, or ws:// elsewhere than this
 *   Mac) is none, as before: what was written there was never a wish for Cadrega's relay.
 */
function bridgeOf(value: unknown): string | null {
  if (value === undefined) return DEFAULT_RELAY_URL;
  if (typeof value !== "string") return null;
  try {
    return relayOrigin(value);
  } catch {
    return null;
  }
}

/** The settings as written. Keep the stored name intact when updating unrelated fields. */
function settingsOf(value: unknown): ConnectSettings {
  const v = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const values = { reachable: v.reachable === true, bridge: bridgeOf(v.bridge), name: typeof v.name === "string" ? v.name : null };
  return { ...values, direct: v.direct === true, revision: typeof v.revision === "string" && REVISION.test(v.revision) ? v.revision : legacyRevision(values), projects: projectsOf(v.projects), browserFromOthers: v.browserFromOthers === true, jobsFromOthers: v.jobsFromOthers === true };
}

const settingsFile = (data: string) => jsonFile(connectDir(data), "settings", { parse: settingsOf });

/**
 * This Mac's name for the other computers, from ONE place (docs/connect.md, «Il nome di questo
 * Mac»): what Settings › Computer shows as this Mac's name. The name saved there
 * (`connect/settings.json` `name`), else this Mac's own host name without «.local», as the page
 * proposes it (`hostMacName`). Read each time it is said: when a pairing is made (the helper's offer
 * and accept, the command line's), in the host's hello and its log; never kept in the identity
 * (identity.ts: an identity of before keeps a `name` that nothing reads any more).
 */
export async function thisMacName(data?: string): Promise<string> {
  const saved = data === undefined ? null : (await readConnectSettings(data).catch(() => DEFAULT_SETTINGS)).name;
  return saved === null ? hostMacName() : shownName(saved);
}
/** This Mac's host name without «.local», as the page proposes it when no name is saved. */
export const hostMacName = () => shownName(hostname().replace(/\.local$/, ""));
/**
 * The data folder an identity folder belongs to, when it is the app's (`<data>/connect/identity`):
 * so that the command line, given the app's identity, says the name the app's page shows.
 */
export const dataOfIdentity = (identity: string) => (basename(identity) === "identity" && basename(dirname(identity)) === "connect" ? dirname(dirname(identity)) : undefined);

/** What is saved, or the defaults; makes nothing. Anyone may read it (the core does). */
export async function readConnectSettings(data: string): Promise<ConnectSettings> {
  return (await settingsFile(data).read()).value ?? DEFAULT_SETTINGS;
}

/**
 * The one writer of the settings: the window's helper (apps/desktop/computers.ts), and nothing
 * else, by structure (app-files.test.ts fails if another module takes it). One writer is what
 * keeps two changes from overwriting each other: json-file.ts orders the writes of one process,
 * not of two (GPT-6.2 Astra's A16).
 */
export function connectSettingsWriter(data: string) {
  // One writer per data folder in this process, whoever asks for it: one queue of writes
  // (json-file.ts), never two that would each order only their own (GPT-6.2 Astra's eighth reading, D6).
  const key = resolve(data);
  const known = settingsWriters.get(key);
  if (known) return known;
  const file = settingsFile(data);
  const writer = {
    read: () => readConnectSettings(data),
    /**
     * One change of the fields given, applied to what the file holds now, with a new revision in the
     * same write. `projects` is changed field by field inside that write: a change of where clones go
     * never writes back the owners it did not change, nor the reverse (GPT-6.2 Astra's eighth
     * reading: a destination saved late put back an owner whose removal was saved meanwhile).
     */
    async patch(change: SettingsChange): Promise<ConnectSettings> {
      const { revision: _, projects, name, ...given } = change as SettingsChange & { revision?: string };
      // A field given as `undefined` is a field not given: it changes nothing. Above all the bridge,
      // where «nothing said» reads as Cadrega's own relay (`bridgeOf`): a change that does not name
      // one never puts ours in place of the person's, nor of none.
      const values = Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined));
      const validName = name == null ? name : computerName(name);
      if (name !== undefined && validName === undefined) throw new Error(`This Mac's name needs to be ${NAME_RULE}`);
      await mkdir(connectDir(data), { recursive: true, mode: 0o700 });
      return (
        await file.update((current) => {
          const now = current ?? DEFAULT_SETTINGS;
          return settingsOf({ ...now, ...values, name: validName === undefined ? now.name : validName, projects: { ...now.projects, ...projects }, revision: freshRevision() });
        })
      ).value;
    },
  };
  settingsWriters.set(key, writer);
  return writer;
}
/** A change of the settings: any of their fields, and of `projects` only the fields it names. */
export type SettingsChange = Partial<Omit<ConnectSettings, "revision" | "projects">> & { projects?: Partial<ProjectsSettings> };
const settingsWriters = new Map<string, { read(): Promise<ConnectSettings>; patch(change: SettingsChange): Promise<ConnectSettings> }>();

// The contacts (when each Computer was last reached) live in contacts.ts, beside the guarded record
// of a check's outcome; named here too, where the helper finds Connect's files.
export { contacts, pairingSeen, recordIfStillPaired, type Contact, type PairingSeen } from "./contacts";

/**
 * The Computers this Mac pairs with: every `<key>.json` of `connect/computers/` the reader takes;
 * one it refuses is listed with why (it is shown, so that the person can forget it), never skipped.
 */
export async function pairedComputers(data: string): Promise<Array<{ pin: string; file: string; computer?: Computer; error?: string }>> {
  let names: string[];
  try {
    names = await readdir(computersDir(data));
  } catch {
    return [];
  }
  const out: Array<{ pin: string; file: string; computer?: Computer; error?: string }> = [];
  for (const name of names.sort()) {
    const pin = /^([A-Za-z0-9_-]{43})\.json$/.exec(name)?.[1];
    if (!pin) continue;
    const file = join(computersDir(data), name);
    try {
      out.push({ pin, file, computer: await readComputer(file) });
    } catch (error) {
      out.push({ pin, file, error: (error as Error).message });
    }
  }
  return out;
}

/**
 * The checkouts of THIS Computer the person adopted for the other Computers, on its own page
 * (Settings › Computer, «Adotta un progetto per gli altri computer»): `connect/adopted.json`, written
 * by the window's helper alone, read by the core (core/offered.ts gives each its stable id). With the
 * checkouts Cadrega clones into the destination (step 3), the ONLY ones a window on another Computer
 * will pick from: never the rest of a folder.
 */
export interface AdoptedCheckout {
  path: string;
  /** Its repository, normalised (contracts/projects.ts `githubRepository`): `github.com/owner/repo`. */
  repository: string;
  adoptedAt: number;
}
function adoptedOf(value: unknown): { entries: AdoptedCheckout[] } {
  const list = (value as { entries?: unknown } | null)?.entries;
  return {
    entries: (Array.isArray(list) ? list : []).filter(
      (e): e is AdoptedCheckout => !!e && typeof e.path === "string" && e.path.startsWith("/") && typeof e.repository === "string" && /^github\.com\/[a-z0-9-]+\/[a-z0-9._-]+$/.test(e.repository) && typeof e.adoptedAt === "number",
    ),
  };
}
const adoptedFile = (data: string) => jsonFile(connectDir(data), "adopted", { parse: adoptedOf });
/** What was adopted (none when nothing was): read only, makes nothing. */
export async function readAdopted(data: string): Promise<AdoptedCheckout[]> {
  return (await adoptedFile(data).read()).value?.entries ?? [];
}
/** The one writer of the register: the window's helper (apps/desktop/computers.ts), as for the settings. */
export function adoptedWriter(data: string) {
  const key = resolve(data);
  const known = adoptedWriters.get(key);
  if (known) return known;
  const file = adoptedFile(data);
  const writer = {
    read: () => readAdopted(data),
    async adopt(entry: AdoptedCheckout) {
      await mkdir(connectDir(data), { recursive: true, mode: 0o700 });
      return (await file.update((current) => ({ entries: [...(current?.entries ?? []).filter((e) => e.path !== entry.path), entry] }))).value.entries;
    },
    async drop(path: string) {
      return (await file.update((current) => ({ entries: (current?.entries ?? []).filter((e) => e.path !== path) }))).value.entries;
    },
  };
  adoptedWriters.set(key, writer);
  return writer;
}
const adoptedWriters = new Map<string, { read(): Promise<AdoptedCheckout[]>; adopt(entry: AdoptedCheckout): Promise<AdoptedCheckout[]>; drop(path: string): Promise<AdoptedCheckout[]> }>();

import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { catalogRowsBytes, catalogRowSchema, CATALOG_MAX_BYTES, CATALOG_MAX_ROWS, PROJECTS_MAX_BYTES, readCatalogProjects, withoutLive, type CatalogProjects, type CatalogRow } from "../../contracts/src/catalog";
import { heldFor, type PublicationHold } from "./computer-locks";
import { writeComputerFile } from "./contacts";
import { removeInside } from "./inside";

/**
 * A paired Computer's catalog as this Mac last saw it live (`.test-data/connect/guscio-centrale.md`,
 * §5): `<data>/connect/catalogs/<K>.json`, 0600 in a 0700 folder, written only by the broker, only
 * under K's publication lock and only while K's pairing is the one it read (contacts.ts
 * `underPairing`, `writeComputerFile`), removed by «Dimentica» (forget.ts) after the contact and
 * before the mark. It holds the rows, how many chats there were, the last moment a healthy directory
 * stream vouched for them, and the pairing they belong to: shown only for that pairing.
 */
export interface SavedCatalog {
  /** The pairing file's identity when they were seen (`<device>:<inode>:<birth>`). */
  incarnation: string;
  seenAt: number;
  total: number;
  rows: CatalogRow[];
  /** Delivery 2: its projects in its owner's order, as last seen live (shown muted while it is away). */
  projects?: CatalogProjects;
}

/**
 * Delivery 2: a Computer's projects block as the broker keeps it: every item read again (one that
 * does not read is left out); `undefined` when there is none or it does not read; `false` when its
 * items take more than `PROJECTS_MAX_BYTES` (not what a core sends: the stream is cut).
 */
export function checkedProjects(value: unknown): CatalogProjects | undefined | false {
  if (value === undefined) return undefined;
  const projects = readCatalogProjects(value);
  if (!projects) return undefined;
  if (Buffer.byteLength(JSON.stringify(projects.items)) > PROJECTS_MAX_BYTES) return false;
  return projects;
}

// The row array has its own limit, the projects' items theirs. The rest is the JSON envelope for the bounded fields.
const CATALOG_FILE_MAX_BYTES = CATALOG_MAX_BYTES + PROJECTS_MAX_BYTES + 8 * 1024;
const INCARNATION = /^[0-9]{1,20}:[0-9]{1,20}:[0-9]{1,20}$/;
export const catalogsDir = (data: string) => join(data, "connect", "catalogs");

/** `pin`'s catalog saved, under its publication lock (`hold`), checked before it is written as it is when read. */
export async function writeCatalog(hold: PublicationHold, data: string, pin: string, saved: SavedCatalog) {
  await heldFor(hold, data, pin);
  const checked = catalogOf(saved);
  if (!checked) throw new Error("Cadrega Connect: not a catalog");
  await writeComputerFile(hold, data, pin, "catalogs", JSON.stringify(checked));
}

/** The saved catalog of `pin`, read and checked again row by row (a row that does not read is left out), or nothing. */
export async function readCatalog(data: string, pin: string): Promise<SavedCatalog | undefined> {
  try {
    const file = await open(join(catalogsDir(data), `${pin}.json`), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > CATALOG_FILE_MAX_BYTES) return undefined;
      // Read at most the checked size plus one, even if something grew the file after stat.
      const bytes = Buffer.allocUnsafe(info.size + 1);
      let length = 0;
      while (length < bytes.length) {
        const { bytesRead } = await file.read(bytes, length, bytes.length - length);
        if (!bytesRead) return catalogOf(JSON.parse(bytes.toString("utf8", 0, length)));
        length += bytesRead;
      }
    } finally {
      await file.close();
    }
  } catch {
    return undefined;
  }
}

function catalogOf(value: unknown): SavedCatalog | undefined {
  const v = value as Partial<SavedCatalog> | null;
  if (!v || typeof v !== "object" || typeof v.incarnation !== "string" || !INCARNATION.test(v.incarnation)) return undefined;
  if (typeof v.seenAt !== "number" || !Number.isFinite(v.seenAt) || !Number.isSafeInteger(v.total) || v.total! < 0 || !Array.isArray(v.rows)) return undefined;
  const rows: CatalogRow[] = [];
  for (const row of v.rows.slice(0, CATALOG_MAX_ROWS)) {
    const parsed = catalogRowSchema.safeParse(row);
    // Live state is never saved, and a file saved with it gives it back to nobody.
    if (parsed.success) rows.push(withoutLive(parsed.data));
  }
  if (catalogRowsBytes(rows) > CATALOG_MAX_BYTES) return undefined;
  const projects = checkedProjects(v.projects);
  return { incarnation: v.incarnation, seenAt: v.seenAt, total: v.total!, rows, ...(projects ? { projects } : {}) };
}

async function catalogStages(data: string, pin: string) {
  const names = await readdir(join(catalogsDir(data), ".staging")).catch((): string[] => []);
  const leftover = new RegExp(`^${pin.replace(/[-]/g, "\\-")}-[0-9a-f]{16}\\.json$`);
  return names.filter((name) => leftover.test(name));
}

/** Is there anything to clean even if the catalog did not read? The cleanup rechecks under the lock. */
export async function hasCatalogFiles(data: string, pin: string) {
  const names = await readdir(catalogsDir(data)).catch((): string[] => []);
  return names.includes(`${pin}.json`) || (names.includes(".staging") && (await catalogStages(data, pin)).length > 0);
}

/**
 * `pin`'s saved catalog removed, under its publication lock (`hold`): the file, and the temporary
 * files of its saves that a save cut short left (`catalogs/.staging/<pin>-<hex>.json`). Those lie
 * where only a holder of `pin`'s lock writes, so they are ours to remove under it (docs/shell.md,
 * «What Cadrega removes»); another Computer's never.
 */
export async function removeCatalog(hold: PublicationHold, data: string, pin: string) {
  await heldFor(hold, data, pin);
  await removeInside(data, "connect", "catalogs", `${pin}.json`);
  for (const name of await catalogStages(data, pin)) await removeInside(data, "connect", "catalogs", ".staging", name);
}

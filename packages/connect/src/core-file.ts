import { MACHINE_KINDS, type MachineKind } from "../../contracts/src/machine";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { request, type Agent } from "node:http";
import { join } from "node:path";
import { CONNECT_PROOF_PATH, connectProof, remoteCredentialOf } from "../../core/src/connect-proof";
import { readPiece } from "./read";

/** What a core running on its own writes in its data folder. */
export interface CoreFile {
  pid: number;
  /** The real path of the folder it holds, when the core says it (a resident core does). */
  dataDir?: string;
  url: string;
  token: string;
  link: { path: string; token: string } | null;
  build: string;
  /** The build as a person reads it (resident.ts `releaseOf`); a core of an earlier build says none. */
  release?: string;
  /** The version of the wire it speaks (packages/contracts/src/wire.ts); a core of an earlier build says none. */
  wire?: number;
  startedAt: number;
  /** The kind of Mac it runs on, as it found it (packages/core/src/machine.ts); a core of an earlier build says none. */
  machine?: MachineKind;
}

export const CORE_FILE = "core.json";

/** A kind of Mac, as a record or a hello says it (packages/core/src/machine.ts); anything else is no kind. */
export const machineOf = (value: unknown): value is MachineKind => typeof value === "string" && (MACHINE_KINDS as readonly string[]).includes(value);

/** A wire version as a record or a hello may say it: a whole number from 0, or nothing. */
export const wireOf = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 1_000_000;

/** The core is not there, or says where it is in a way the host does not take. */
export class CoreUnavailable extends Error {}

/** A core's address as Connect takes it: http on a port of 127.0.0.1, nothing else. */
export function isCoreUrl(url: unknown): url is string {
  const port = Number(/^http:\/\/127\.0\.0\.1:(\d{1,5})$/.exec(String(url))?.[1]);
  return port >= 1 && port <= 65535;
}

/**
 * A core's record as Connect takes it, whoever gives it (core.json, or the core itself on its
 * host's stdin): its address a port on 127.0.0.1 (the host forwards to its own computer's core
 * and nowhere else, whatever it is told), a pid, a token, a build and when it started. One rule
 * for both; anything else is refused.
 */
export function coreRecordOf(value: unknown): CoreFile {
  const parsed = (value && typeof value === "object" && !Array.isArray(value) ? value : null) as Partial<CoreFile> | null;
  if (
    !parsed ||
    !isCoreUrl(parsed.url) ||
    !Number.isInteger(parsed.pid) ||
    parsed.pid! <= 0 ||
    typeof parsed.token !== "string" ||
    !parsed.token ||
    typeof parsed.build !== "string" ||
    typeof parsed.startedAt !== "number" ||
    (parsed.dataDir !== undefined && typeof parsed.dataDir !== "string")
  )
    throw new CoreUnavailable("The other computer's core is named in a way the host does not take");
  const link = parsed.link as Partial<NonNullable<CoreFile["link"]>> | null | undefined;
  // The desktop link is the shell's and the helper's, never the host's: kept only as core.json says it.
  const record = { ...parsed, link: link && typeof link.path === "string" && typeof link.token === "string" ? { path: link.path, token: link.token } : null } as CoreFile;
  if (record.release !== undefined && (typeof record.release !== "string" || record.release.length > 80)) delete record.release;
  if (record.wire !== undefined && !wireOf(record.wire)) delete record.wire;
  if (record.machine !== undefined && !machineOf(record.machine)) delete record.machine;
  return record;
}

/** The record names this folder, as its real path: a core of another folder is not this one's. */
export async function sameFolder<T extends { dataDir?: string }>(core: T, dataDir: string): Promise<T> {
  if (core.dataDir === undefined || core.dataDir !== (await realpath(dataDir).catch(() => undefined)))
    throw new CoreUnavailable("The core named is not this folder's core");
  return core;
}

/** The core named by `<dataDir>/core.json` (a resident core writes it: packages/core/src/resident.ts). */
export async function readCoreFile(dataDir: string): Promise<CoreFile> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(join(dataDir, CORE_FILE), "utf8"));
  } catch {
    throw new CoreUnavailable("Cadrega's core is not running on the other computer");
  }
  let record: CoreFile;
  try {
    record = coreRecordOf(parsed);
  } catch {
    throw new CoreUnavailable("The other computer's core.json is not readable");
  }
  // A core.json copied with its folder names the folder it came from: not this one's core.
  if (record.dataDir !== undefined && record.dataDir !== (await realpath(dataDir).catch(() => undefined)))
    throw new CoreUnavailable("The other computer's core.json belongs to another folder: its core is not this folder's");
  return record;
}

/**
 * A core as the Connect host takes it, whichever road named it (the core itself on the host's
 * stdin, or core.json for the command-line host): where it runs, which run it is, and its REMOTE
 * credential only. The core's own token is never in it: the host forwards every request with the
 * remote credential (host.ts `toCore`), so what comes through it is the remote actor, whatever the
 * window showed (GPT-6.2 Astra's R1).
 */
export interface CoreForHost {
  url: string;
  pid: number;
  startedAt: number;
  build: string;
  release?: string;
  /** The version of the wire the core speaks (packages/contracts/src/wire.ts), said in the hello. */
  wire?: number;
  /** The real path of the folder it holds. */
  dataDir?: string;
  /** connect-proof.ts `remoteCredentialOf`: 64 hex characters. */
  remote: string;
  /** The kind of Mac the core runs on, as the core found it (packages/core/src/machine.ts). */
  machine?: MachineKind;
}
const HEX64 = /^[0-9a-f]{64}$/;

/** The record a core gives the host it starts, on its stdin (packages/core/src/connect-host.ts): checked, or refused. */
export function hostRecordOf(value: unknown): CoreForHost {
  const v = (value && typeof value === "object" && !Array.isArray(value) ? value : null) as Partial<CoreForHost> | null;
  if (!v || !isCoreUrl(v.url) || !Number.isInteger(v.pid) || v.pid! <= 0 || typeof v.remote !== "string" || !HEX64.test(v.remote) || typeof v.build !== "string" || typeof v.startedAt !== "number" || typeof v.dataDir !== "string")
    throw new CoreUnavailable("The core is named on stdin in a way the host does not take");
  return {
    url: v.url,
    pid: v.pid!,
    startedAt: v.startedAt,
    build: v.build,
    dataDir: v.dataDir,
    remote: v.remote,
    ...(typeof v.release === "string" && v.release.length <= 80 ? { release: v.release } : {}),
    ...(wireOf(v.wire) ? { wire: v.wire } : {}),
    ...(machineOf(v.machine) ? { machine: v.machine } : {}),
  };
}

/** The command-line host's road (a resident core's core.json): the remote credential derived from its token, which is kept nowhere. */
export async function hostCoreFromFile(dataDir: string): Promise<CoreForHost> {
  const { token, link: _link, ...rest } = await readCoreFile(dataDir);
  return { ...rest, remote: remoteCredentialOf(token) };
}

/** Read from the text: `URL` drops a port that is the scheme's default. */
export const corePort = (core: { url: string }) => Number(core.url.slice(core.url.lastIndexOf(":") + 1));

/** The same running core: a restarted one has another pid, start time, credential or address. */
export function sameCore(a: Pick<CoreForHost, "pid" | "startedAt" | "remote" | "url">, b: Pick<CoreForHost, "pid" | "startedAt" | "remote" | "url">) {
  return a.pid === b.pid && a.startedAt === b.startedAt && a.remote === b.remote && a.url === b.url;
}

/**
 * Whether the core at the record's address holds the record's remote credential: it must answer a
 * fresh nonce with its `remoteProof`, the HMAC keyed with that credential, for this folder and the
 * record's pid. A process that took the port of a core that crashed cannot; nor can a core of an
 * earlier build that knows no remote credential (it answers no `remoteProof`): refused. Undefined
 * when proven; else why not.
 */
export async function proveCore(dataDir: string, core: CoreForHost, agent?: Agent): Promise<string | undefined> {
  const failed = "The core at the other computer's address could not prove it is the one named";
  const nonce = randomBytes(32).toString("hex");
  const port = corePort(core);
  const folder = await realpath(dataDir).catch(() => undefined);
  if (!folder) return failed;
  return new Promise((resolve) => {
    const asked = request(
      { host: "127.0.0.1", port, path: `${CONNECT_PROOF_PATH}?nonce=${nonce}`, headers: { host: `127.0.0.1:${port}` }, agent, timeout: 3000 },
      (response) => {
        // The core's answer, read on demand and bounded in bytes (read.ts, LIMITS.proof): one that says more is not the core.
        void readPiece(response, "proof").then((bytes) => {
          let said: { remoteProof?: unknown; dataDir?: unknown; pid?: unknown };
          try {
            said = JSON.parse(bytes.toString("utf8"));
          } catch {
            return resolve(failed);
          }
          // The core answers for its own folder and pid: they must be this folder and the record's pid.
          if (said.dataDir !== folder || said.pid !== core.pid) return resolve(failed);
          const given = Buffer.from(String(said.remoteProof), "hex");
          const expected = Buffer.from(connectProof(core.remote, nonce, folder, core.pid), "hex");
          resolve(response.statusCode === 200 && given.length === expected.length && timingSafeEqual(given, expected) ? undefined : failed);
        }, () => {
          asked.destroy();
          resolve(failed);
        });
      },
    );
    asked.on("timeout", () => asked.destroy());
    asked.on("error", () => resolve(failed));
    asked.end();
  });
}

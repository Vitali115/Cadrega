// The person's environment, as data (docs/shell.md, "The app"): what their login shell said, or,
// started from a terminal, the environment they started it with. The shell hands it to the core on
// a private descriptor whose number is CADREGA_PERSON_ENVIRONMENT_FD (apps/shell/src/env.rs,
// installation.rs `private_channel`), never in the core's environment: the core reads it first
// (`takePersonEnvironment`, packages/core/src/person-environment.ts) and holds it. It is never
// written into the environment of the core, of the helper, or of any of Cadrega's own processes and
// workers, so nothing in it (NODE_OPTIONS, NODE_EXTRA_CA_CERTS, NODE_TLS_REJECT_UNAUTHORIZED, a
// proxy…) changes how Cadrega's own Node runs, trusts or reaches the network.
//
// `personEnv` is THE door for every program Cadrega runs on the person's behalf: a terminal, the
// agents' command line tools, git and gh in the person's projects (the list of branches, the search
// for checkouts, a pull request's remote and state), the downloads of the person's tools. A test
// (packages/shared/src/person-door.test.ts) fails on a process started without it that is not in its
// table of Cadrega's own. The reads of where the person's tools keep their homes (CODEX_HOME,
// CLAUDE_CONFIG_DIR, GROK_HOME…) ask `personEnvironment`. A worker that starts such processes is
// handed it (`heldPersonEnvironment`, `holdPersonEnvironment`). Without one held (a core started
// another way, the tests), the person's environment is the core's own, as it always was.
import { closeSync, fstatSync, readSync } from "node:fs";

export const PERSON_ENVIRONMENT_FD = "CADREGA_PERSON_ENVIRONMENT_FD";

let held: Readonly<Record<string, string>> | undefined;

/** A JSON object of names and string values, or nothing. */
function parse(raw: string): Record<string, string> | undefined {
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const out: Record<string, string> = {};
    for (const [name, text] of Object.entries(value)) if (typeof text === "string" && name && name !== PERSON_ENVIRONMENT_FD) out[name] = text;
    return out;
  } catch {
    return undefined;
  }
}

/** The most the person's environment may weigh: more, and none of it is taken. */
export const PERSON_ENVIRONMENT_LIMIT = 1 << 20;

/**
 * Read from its descriptor (named in `env`, the core's own, first thing) and held; its name taken
 * out of `env`. Only a pipe, as the shell makes it (installation.rs `private_channel`): a descriptor
 * that is anything else is neither read nor closed, and nothing is taken. At most
 * `PERSON_ENVIRONMENT_LIMIT` bytes: past it, nothing is taken. The pipe is closed once read.
 */
export function takePersonEnvironment(env: NodeJS.ProcessEnv = process.env, limit = PERSON_ENVIRONMENT_LIMIT) {
  const named = env[PERSON_ENVIRONMENT_FD];
  delete env[PERSON_ENVIRONMENT_FD];
  if (named === undefined || !/^\d{1,5}$/.test(named)) return;
  const fd = Number(named);
  if (fd < 3) return;
  try {
    if (!fstatSync(fd).isFIFO()) return;
  } catch {
    return;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = Buffer.alloc(64 * 1024);
      const read = readSync(fd, chunk, 0, chunk.length, null);
      if (read === 0) break;
      size += read;
      if (size > limit) return;
      chunks.push(chunk.subarray(0, read));
    }
  } catch {
    return;
  } finally {
    try {
      closeSync(fd);
    } catch {
      /* already closed */
    }
  }
  const person = parse(Buffer.concat(chunks).toString("utf8"));
  if (person) held = Object.freeze(person);
}

/** Held in a worker, from what its parent handed it. */
export function holdPersonEnvironment(person: Record<string, string> | undefined) {
  if (person) held = Object.freeze({ ...person });
}

/** What is held, to hand to a worker; nothing when none is. */
export function heldPersonEnvironment(): Record<string, string> | undefined {
  return held ? { ...held } : undefined;
}

/** The person's environment: a copy, for a read of where their tools keep their places. */
export function personEnvironment(): NodeJS.ProcessEnv {
  return { ...(held ?? process.env) };
}

/**
 * THE door: the environment of a program Cadrega runs on the person's behalf. The person's, without
 * what `leave` names (a terminal leaves out Cadrega's own marks of another process), and with what
 * the call adds (`extra`, which wins).
 */
export function personEnv(extra: NodeJS.ProcessEnv = {}, leave?: (name: string) => boolean): NodeJS.ProcessEnv {
  const person = personEnvironment();
  if (leave) for (const name of Object.keys(person)) if (leave(name)) delete person[name];
  return { ...person, ...extra };
}

import { readFile } from "node:fs/promises";
import { descendants, listeners, processes, run, sameProcess, type ProcessIdentity } from "./processes";

/**
 * The processes a chat's provider left under launchd, FOUND, never ended (26 Nov 2026, the
 * conductor's rule B): a provider that ended by itself leaves its children reparented, and nothing
 * says which it still held and which an agent detached on purpose (`nohup … &`). They are written
 * to the log, once, and counted. What the core itself closes is held.ts's (rule A).
 *
 * Found: its environment says CADREGA_PROCESS_OWNER=<this core's namespace>:<chat> (every provider
 * has it, server.ts; children inherit it) and no CADREGA_TERMINAL_ID (managed terminals are the
 * person's); from it up to launchd every parent carries the same mark (no live provider, core,
 * terminal or shell of the person above it); it does not listen on TCP. One `ps` of every
 * process, `ps eww` of the branches under launchd: never a name.
 */
export type Leftover = ProcessIdentity & { chat: string };
type Mark = { owner?: string; terminal: boolean };
const PS = process.platform === "darwin" ? "/bin/ps" : "ps";

/** The two marks of each process, read from its environment; nothing else of it is kept. */
async function marks(pids: number[]) {
  const out = new Map<number, Mark>();
  const read = (pid: number, env: string) =>
    out.set(pid, {
      owner: /(?:^|[\s\0])CADREGA_PROCESS_OWNER=([0-9a-f]{32}:[0-9a-f-]{36})(?=[\s\0]|$)/.exec(env)?.[1],
      terminal: /(?:^|[\s\0])CADREGA_TERMINAL_ID=/.test(env),
    });
  if (process.platform === "linux") {
    await Promise.all(
      pids.map(async (pid) => {
        try {
          read(pid, await readFile(`/proc/${pid}/environ`, "utf8"));
        } catch {
          /* gone, or not the person's */
        }
      }),
    );
    return out;
  }
  for (let i = 0; i < pids.length; i += 200) {
    const text = await run(PS, ["eww", "-o", "pid=,command=", "-p", pids.slice(i, i + 200).join(",")], true);
    for (const line of text.split("\n")) {
      const match = /^\s*(\d+)\s(.*)$/.exec(line);
      if (match) read(Number(match[1]), match[2]!);
    }
  }
  return out;
}

/** The leftovers of one chat, or of every chat of the namespace (after a start). */
export async function leftovers(
  namespace: string,
  options: { conversationId?: string; keep?: ProcessIdentity[]; busy?: (conversationId: string) => boolean } = {},
): Promise<Leftover[]> {
  if (process.platform === "win32") return [];
  const all = await processes();
  const byPid = new Map(all.map((p) => [p.pid, p]));
  const ours = (mark?: Mark) => {
    if (!mark?.owner || mark.terminal || !mark.owner.startsWith(namespace + ":")) return undefined;
    const chat = mark.owner.slice(namespace.length + 1);
    return options.conversationId && chat !== options.conversationId ? undefined : chat;
  };
  const roots = all.filter((p) => p.ppid === 1 && p.pid !== process.pid);
  const found = await marks(roots.map((p) => p.pid));
  const branches = roots.filter((root) => ours(found.get(root.pid)));
  const inside = [...new Map(branches.flatMap((root) => descendants(root, all)).map((p) => [p.pid, p])).values()];
  for (const [pid, mark] of await marks(inside.filter((p) => !found.has(p.pid)).map((p) => p.pid))) found.set(pid, mark);
  const orphanOf = (p: ProcessIdentity) => {
    const chat = ours(found.get(p.pid));
    if (!chat) return undefined;
    for (let q = p; q.ppid !== 1; ) {
      const up = byPid.get(q.ppid);
      if (!up || ours(found.get(up.pid)) !== chat) return undefined;
      q = up;
    }
    return chat;
  };
  const candidates = inside.flatMap((p) => {
    const chat = p.pid === process.pid ? undefined : orphanOf(p);
    return chat && !options.busy?.(chat) && !options.keep?.some((k) => sameProcess(k, p)) ? [{ ...p, chat }] : [];
  });
  if (!candidates.length) return [];
  const listening = await listeners();
  return candidates.filter((p) => !listening.has(p.pid));
}

/** Writes what `leftovers` finds, one line each and a count; returns the count. */
export async function reportLeftovers(
  namespace: string,
  why: string,
  options: Parameters<typeof leftovers>[1] & { say?: (line: string) => void } = {},
) {
  const found = await leftovers(namespace, options);
  const say = options.say ?? ((line: string) => console.warn(line));
  for (const p of found) say(`Cadrega: ${why} (chat ${p.chat}): pid ${p.pid}, ${p.command.split("/").pop() || p.command}, left running`);
  if (found.length) say(`Cadrega: ${found.length} process${found.length === 1 ? "" : "es"} ${why}, left running`);
  return found.length;
}

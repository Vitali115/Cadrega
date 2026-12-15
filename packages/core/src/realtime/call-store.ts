import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { voiceCallRecordSchema, voiceCallStateSchema, type VoiceCallRecord, type VoiceCallState } from "@cadrega/contracts";

export function stateOf({ entries, ...record }: VoiceCallRecord): VoiceCallState {
  return { ...record, entryCount: entries.length };
}

async function replace(path: string, value: string) {
  const temp = path + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temp, value, { mode: 0o600, flag: "wx" });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true }).catch(() => {});
  }
}

/** The index contains only completed calls. An unindexed file (including a
 * crash between the two renames) is read and reconciled at next startup. */
export class CallStore {
  private states = new Map<string, VoiceCallState>();
  private chats = new Map<string, Set<string>>();
  private memory = new Map<string, VoiceCallRecord>();
  private writes = Promise.resolve();
  constructor(private dir?: string) {}

  private index(state: VoiceCallState) {
    this.states.set(state.id, state);
    for (const id of [state.conversationId, state.linkedChatId])
      if (id) {
        const ids = this.chats.get(id) ?? new Set<string>();
        ids.add(state.id);
        this.chats.set(id, ids);
      }
  }

  async init() {
    if (!this.dir) return [];
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const files = await readdir(this.dir);
    const ids = new Set(files.filter((f) => /^[a-f0-9-]{36}\.json$/.test(f)).map((f) => f.slice(0, -5)));
    const cached = await readFile(join(this.dir, "index.json"), "utf8")
      .then((s) => voiceCallStateSchema.array().parse(JSON.parse(s)))
      .catch(() => []);
    for (const row of cached)
      if (ids.delete(row.id)) {
        this.index(row);
        this.committed.set(row.id, row);
      }
    const recover: VoiceCallRecord[] = [];
    for (const id of ids) {
      const call = await this.read(id).catch(() => undefined);
      if (!call) continue;
      this.index(stateOf(call));
      if (call.endedAt === undefined || call.summaryStatus === "pending") recover.push(call);
      else this.committed.set(id, stateOf(call));
    }
    return recover;
  }

  private async read(id: string) {
    const call = this.dir
      ? voiceCallRecordSchema.parse(JSON.parse(await readFile(join(this.dir, id + ".json"), "utf8")))
      : this.memory.get(id);
    if (!call || call.id !== id) throw new Error("Chiamata non trovata.");
    return call;
  }

  async get(id: string) {
    // IDs supplied on the wire never form a path unless indexed from a UUID file.
    if (!this.states.has(id)) throw new Error("Chiamata non trovata.");
    await this.writes;
    return structuredClone(await this.read(id));
  }

  list(chat: string, limit = 50) {
    return [...(this.chats.get(chat) ?? [])]
      .map((id) => this.states.get(id)!)
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, limit);
  }

  save(call: VoiceCallRecord) {
    this.index(stateOf(call));
    const dir = this.dir;
    if (!dir) {
      this.memory.set(call.id, structuredClone(call));
      return Promise.resolve();
    }
    const data = JSON.stringify(call);
    const state = stateOf(call);
    const completed = call.endedAt !== undefined && call.summaryStatus !== "pending";
    const write = this.writes.then(async () => {
      await replace(join(dir, call.id + ".json"), data);
      if (completed) {
        this.committed.set(call.id, state);
        await replace(join(dir, "index.json"), JSON.stringify([...this.committed.values()]));
      }
    });
    this.writes = write.catch(() => {});
    return write;
  }
  private committed = new Map<string, VoiceCallState>();
  drain() {
    return this.writes;
  }
}

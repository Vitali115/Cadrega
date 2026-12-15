import { open, realpath, stat } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { Item as MetaItem } from "@muse-code/sdk/dist/src/msp";
import type { MetaEvent } from "./meta-protocol";

/**
 * Muse 1.4.0 persists subagent_control v1/v2/v4 but omits those records from
 * its MSP item projection. Read ONLY identity/lifecycle records of sessions
 * this host opened; child transcript content still comes from MSP view/page.
 */
export class MetaNativeChildren {
  private files = new Map<
    string,
    { path: string; offset: number; carry: string; decoder: StringDecoder }
  >();
  private agents = new Map<string, MetaItem>();
  constructor(private museHome: string) {}
  async add(sessionId: string, path: string, fromEnd = false) {
    if (this.files.has(sessionId) || !path) return;
    const root = await realpath(resolve(this.museHome, "sessions"));
    const file = await realpath(path);
    const rel = relative(root, file);
    if (
      rel.startsWith("..") ||
      resolve(file) === root ||
      !file.endsWith("/session.jsonl") ||
      dirname(file).split("/").at(-1) !== sessionId
    )
      throw new Error("Meta Code returned an invalid native session log path");
    if (this.files.size >= 128)
      throw new Error("Meta Code exceeded 128 child sessions");
    this.files.set(sessionId, {
      path: file,
      offset: 0,
      carry: "",
      decoder: new StringDecoder("utf8"),
    });
    if (fromEnd) {
      // Rebuild only the native identity registry on resume, suppressing history.
      const size = (await stat(file)).size;
      if (size > 128_000_000)
        throw new Error(
          "Meta Code native identity history exceeded its budget",
        );
      while (this.files.get(sessionId)!.offset < size) await this.read();
    }
  }
  async read(): Promise<MetaEvent[]> {
    const events: MetaEvent[] = [];
    for (const [sessionId, file] of this.files) {
      const handle = await open(file.path, "r");
      try {
        const size = (await handle.stat()).size;
        if (size < file.offset)
          throw new Error("Meta Code native child journal was truncated");
        const length = Math.min(size - file.offset, 32_000_000);
        if (!length) continue;
        const buffer = Buffer.alloc(Math.min(length, 256_000));
        let remaining = length;
        while (remaining > 0) {
          const { bytesRead } = await handle.read(
            buffer,
            0,
            Math.min(buffer.length, remaining),
            file.offset,
          );
          if (!bytesRead) break;
          file.offset += bytesRead;
          remaining -= bytesRead;
          file.carry += file.decoder.write(buffer.subarray(0, bytesRead));
          let end: number;
          while ((end = file.carry.indexOf("\n")) >= 0) {
            const line = file.carry.slice(0, end);
            file.carry = file.carry.slice(end + 1);
            if (!line.includes('"subagent_control"')) continue;
            const record = JSON.parse(line);
            if (
              record.stream?.id !== sessionId ||
              record.payload?.kind !== "subagent_control"
            )
              continue;
            const event = this.fold(sessionId, record.payload.record);
            if (event) events.push(event);
          }
          if (file.carry.length > 32_000_000)
            throw new Error("Meta Code native record exceeded its budget");
        }
      } finally {
        await handle.close();
      }
    }
    return events;
  }
  /** Native identities and outcomes only: never infer a child from assistant prose. */
  fold(sessionId: string, r: any): MetaEvent | undefined {
    if (!r || typeof r.subagent_id !== "string") return;
    const key = `${sessionId}:${r.subagent_id}`;
    const old = this.agents.get(key);
    let item: MetaItem;
    if (r.kind === "spawn_accepted") {
      if (old || typeof r.task_id !== "string") return;
      item = {
        itemId: r.task_id,
        kind: "subagent",
        status: "inProgress",
        revision: 1,
        subagentId: r.subagent_id,
        role: r.role,
        objective: r.objective,
        depth: r.depth,
        agentPath: r.agent_path,
        turnId: r.parent_run_id,
      };
    } else {
      if (!old) return;
      item = { ...old, revision: old.revision + 1 };
      if (r.kind === "child_session_bound" || r.kind === "start_attested") {
        const id = r.child_session_id ?? r.subagent_session_id;
        if (!id || id === old.childSessionId) return;
        item.childSessionId = id;
      } else if (r.kind === "attempt_admitted") {
        const taskId = r.attempt_ref?.task_id;
        if (typeof taskId !== "string" || taskId === old.itemId) return;
        item.itemId = taskId;
        item.turnId = r.child_completion_contract?.parent_run_stream?.id;
        item.status = "inProgress";
        item.controlStatus = "running";
        delete item.result;
        delete item.durationMs;
      } else if (r.kind === "result_ready") {
        item.status =
          r.error_kind === "cancelled"
            ? "cancelled"
            : r.error_kind
              ? "failed"
              : "completed";
        item.controlStatus = "resultReady";
        item.result = {
          summary: r.summary ?? "",
          text: r.text,
          evidenceRefs: r.evidence_refs ?? [],
          artifactRefs: r.artifact_refs ?? [],
          ...(r.error_kind ? { errorKind: r.error_kind } : {}),
        };
      } else if (r.kind === "status_updated") {
        item.controlStatus = r.control_status;
        if (["stopped", "cancelled"].includes(r.control_status))
          item.status = "cancelled";
        if (r.control_status === "failed") item.status = "failed";
        if (r.control_status === "closed" && item.status === "inProgress")
          item.status = "cancelled";
      } else if (r.kind === "runtime_observed") item.durationMs = r.duration_ms;
      else return;
    }
    if (this.agents.size >= 10000 && !old)
      throw new Error("Meta Code exceeded the native child identity budget");
    this.agents.set(key, item);
    return { method: "meta/nativeChild", params: { sessionId, item } };
  }
}

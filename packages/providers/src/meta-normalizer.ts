import type { Item as MetaItem } from "@muse-code/sdk/dist/src/msp";
import type { Activity, ItemDetail } from "@cadrega/contracts";
import { TurnEmitter, type KnownAgent } from "./types";
import { part, json, toolActivity } from "./activity";
import type { MetaEvent } from "./meta-protocol";

export interface MetaChild {
  sessionId: string;
  parentSessionId: string;
  item: MetaItem;
}
const aliases: Record<string, string> = {
  run_command: "exec_command",
  read_file: "Read",
  write_file: "Write",
  edit_file: "Edit",
  list_files: "Glob",
  search_files: "Grep",
  spawn_subagent: "spawnagent",
  todo: "update_plan",
};
const parsed = (value?: string): Record<string, any> => {
  try {
    const result = JSON.parse(value ?? "{}");
    return result && typeof result === "object" ? result : {};
  } catch {
    return {};
  }
};
const failed = (status: string) =>
  status !== "inProgress" && status !== "completed";
/** One item identity per native session/item; the MSP stream is consumed serially. */
export class MetaNormalizer {
  private revisions = new Map<string, number>();
  private children = new Map<string, MetaChild>();
  private known = new Map<string, KnownAgent>();
  constructor(
    readonly emit: TurnEmitter,
    readonly sessionId: string,
    private model: string,
    agents: KnownAgent[] = [],
  ) {
    for (const a of agents)
      if (a.nativeThreadId) this.known.set(a.nativeThreadId, a);
  }
  key(sid: string, id: string) {
    return `${sid}:${id}`;
  }
  child(child: MetaChild, render = true) {
    this.children.set(child.sessionId, child);
    if (render) this.item(child.parentSessionId, child.item);
  }
  detail(sid: string): ItemDetail {
    const child = this.children.get(sid);
    if (!child) return {};
    if (
      !this.emit.items.has(this.key(child.parentSessionId, child.item.itemId))
    )
      this.item(child.parentSessionId, child.item);
    const parent = this.children.get(child.parentSessionId);
    return {
      agent: {
        id: this.known.get(sid)?.agentId ?? child.item.subagentId ?? sid,
        activationId: this.emit.id(
          this.key(child.parentSessionId, child.item.itemId),
        ),
        name: child.item.role ?? "Meta agent",
        nativeThreadId: sid,
        ...(parent
          ? { parentAgentId: parent.item.subagentId ?? parent.sessionId }
          : {}),
      },
      parentItemId: this.emit.id(
        this.key(child.parentSessionId, child.item.itemId),
      ),
    };
  }
  event(event: MetaEvent) {
    const p = event.params;
    if (
      !p ||
      (p.sessionId !== this.sessionId && !this.children.has(p.sessionId))
    )
      return;
    if (
      (event.method.startsWith("item/") ||
        event.method === "meta/nativeChild") &&
      p.item
    )
      this.item(p.sessionId, p.item);
    else if (event.method === "item/delta") {
      const key = this.key(p.sessionId, p.itemId);
      const field = p.field ?? "text";
      const descriptor = this.descriptor(key, field);
      this.emit.partDelta(key, descriptor, p.delta);
    } else if (
      event.method === "session/contextUsage" &&
      p.sessionId === this.sessionId
    ) {
      this.emit.observeContext({
        used: p.usedTokens,
        capacity: p.windowTokens ?? null,
        effectiveLimit: null,
        autoCompactThreshold: null,
        autoCompactEnabled: null,
        categories: {},
        method: "meta-context-usage",
        model: this.model,
      });
    } else if (event.method === "session/todoListChanged") {
      const key = this.key(p.sessionId, `plan:${p.viewCursor}`);
      this.emit.start(
        key,
        "tool",
        "Plan",
        "",
        { sessionId: p.sessionId },
        {
          ...this.detail(p.sessionId),
          activity: { kind: "plan", planActionable: false },
        },
      );
      this.emit.snapshot(
        key,
        part("plan", "plan", "json"),
        json(
          p.items.map((i: any) => ({
            step: i.content ?? i.text,
            status: i.status,
          })),
        ),
      );
      this.emit.complete(key);
    } else if (
      event.method === "session/modelChanged" &&
      p.sessionId === this.sessionId
    ) {
      this.model = p.modelId;
      this.emit.session(this.sessionId, p.modelId);
    }
  }
  private descriptor(key: string, field: string) {
    if (field === "text" || field === "output")
      return this.emit.descriptor(key);
    if (/^summary\.\d+$/.test(field)) return part(field, "reasoning");
    return part(field.slice(0, 100), "progress");
  }
  finish() {
    const last = [...this.emit.items.values()]
      .filter(
        (i) =>
          !i.detail.agent && i.detail.activity?.nativeType !== "reminderChild",
      )
      .at(-1);
    if (last?.kind === "assistant") {
      for (const [key, item] of this.emit.items)
        if (item === last) this.emit.update(key, { responsePhase: "final" });
    }
  }
  item(sid: string, item: MetaItem) {
    if (item.kind === "userMessage") return;
    const key = this.key(sid, item.itemId);
    if ((this.revisions.get(key) ?? 0) >= item.revision) return;
    if (this.revisions.size >= 10000 && !this.revisions.has(key))
      throw new Error("Meta Code exceeded 10,000 items in a turn");
    this.revisions.set(key, item.revision);
    const kind =
      item.kind === "agentMessage"
        ? "assistant"
        : item.kind === "reasoning"
          ? "reasoning"
          : "tool";
    const input = parsed(item.args);
    const tool =
      item.tool ?? (item.kind === "userShell" ? "exec_command" : item.kind);
    const activity: Activity = toolActivity(
      aliases[tool] ?? tool,
      item.commandText ? { command: item.commandText } : input,
    );
    if (item.kind === "subagent") {
      activity.kind = "agent";
      activity.agentId =
        this.known.get(item.childSessionId ?? "")?.agentId ??
        item.subagentId ??
        item.childSessionId ??
        item.itemId;
      activity.taskId = item.subagentId ?? item.taskId ?? item.itemId;
      activity.agentStatus =
        item.status === "inProgress"
          ? "running"
          : item.status === "cancelled"
            ? "stopped"
            : failed(item.status)
              ? "failed"
              : "completed";
      activity.background = true;
      activity.depth = item.depth;
      activity.resolution = "provider";
    } else if (item.kind === "compaction") activity.kind = "compaction";
    else if (item.kind === "reminderChild") {
      activity.kind = "notice";
      activity.nativeType = "reminderChild";
    } else if (item.kind !== "toolCall" && item.kind !== "userShell") {
      activity.kind = "unknown";
      activity.nativeType = item.kind;
    }
    if (item.background) {
      activity.background = true;
      activity.taskId ??= item.itemId;
    }
    if (item.durationMs !== undefined) activity.durationMs = item.durationMs;
    if (item.exitCode !== undefined) activity.exitCode = item.exitCode;
    const native = {
      sessionId: sid,
      threadId: item.kind === "subagent" ? (item.childSessionId ?? sid) : sid,
      itemId: item.itemId,
      ...(item.turnId ? { turnId: item.turnId } : {}),
    };
    this.emit.start(
      key,
      kind,
      kind === "assistant"
        ? "Meta Code"
        : kind === "reasoning"
          ? "Reasoning"
          : (item.role ?? tool),
      "",
      native,
      { ...this.detail(sid), ...(kind === "tool" ? { activity } : {}) },
    );
    if (item.args !== undefined)
      this.emit.snapshot(key, part("input", "input", "json"), item.args);
    if (item.objective)
      this.emit.snapshot(key, part("objective", "input"), item.objective);
    if (item.text !== undefined) this.emit.final(key, item.text);
    if (item.visibleOutput !== undefined)
      this.emit.final(key, item.visibleOutput);
    if (item.summary)
      item.summary.forEach((s, i) =>
        this.emit.snapshot(key, part(`summary.${i}`, "reasoning"), s),
      );
    if (item.result)
      this.emit.snapshot(
        key,
        part("result", "summary"),
        item.result.text ?? item.result.summary,
      );
    if (item.failureReason || item.reason)
      this.emit.snapshot(
        key,
        part("error", "error"),
        item.failureReason ?? item.reason!,
      );
    if (item.fallbackText || item.message)
      this.emit.snapshot(
        key,
        part("summary", "summary"),
        item.message ?? item.fallbackText!,
      );
    if (item.patchSummary)
      this.emit.snapshot(
        key,
        part("patch-summary", "metadata", "json"),
        json(item.patchSummary),
      );
    if (item.truncated)
      this.emit.snapshot(
        key,
        part("truncation", "metadata"),
        "Meta Code truncated this transcript surface; the full output remains in its native session.",
      );
    if (item.status !== "inProgress")
      this.emit.complete(
        key,
        item.status === "cancelled" ? "interrupted" : failed(item.status),
      );
  }
}

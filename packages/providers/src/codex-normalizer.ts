import { patchStats } from "@cadrega/contracts";
import type { Activity, AgentLane, ItemDetail } from "@cadrega/contracts";
import { TurnEmitter, type KnownAgent } from "./types";
import type { RpcMessage } from "./json-rpc";
import { json, part } from "./activity";
import { imageName, keepResultImages } from "./media";

/** Codex delivers questions on an assistant message, separately from blocking
 * requestUserInput calls. Keep the original text alone if the set is malformed
 * or too large to fit alongside the other metadata in the 32 kB item budget. */
function asyncQuestions(raw: unknown): ItemDetail["asyncQuestions"] {
  if (!Array.isArray(raw) || !raw.length || raw.length > 50) return;
  const questions: NonNullable<ItemDetail["asyncQuestions"]> = [];
  for (const q of raw) {
    if (typeof q?.title !== "string" || !q.title.trim()) return;
    const options = q.options ?? [];
    if (
      !Array.isArray(options) ||
      options.length > 50 ||
      !options.every((o) => typeof o === "string" && o.trim())
    ) return;
    questions.push({ title: q.title, ...(options.length ? { options } : {}) });
  }
  if (Buffer.byteLength(JSON.stringify(questions)) <= 24_000) return questions;
}

/**
 * One child thread. `fresh` accepts everything, as buffered frames may precede
 * the first native turn; `open` is a running native turn; `ended` accepts only
 * a new turn, so frames of a finished turn cannot reopen its rows; `closed` is
 * a thread the provider shut down.
 */
interface Lane {
  key: string;
  lane: AgentLane;
  state: "fresh" | "open" | "ended" | "closed";
}
const TERMINAL_AGENT_STATES = [
  "completed",
  "failed",
  "errored",
  "shutdown",
  "notFound",
  "stopped",
];
export class CodexNormalizer {
  private root = "";
  private lanes = new Map<string, Lane>();
  private waiting: RpcMessage[] = [];
  private waitingBytes = 0;
  /** Frames of an agent not yet placed were dropped past the bound, and the turn said so. */
  private unplacedSaid = false;
  private notice = 0;
  /** The parent's error Codex will not retry, until its turn ends. */
  terminalError?: { message?: string; codexErrorInfo?: unknown; additionalDetails?: string | null };
  private turns = new Map<string, string>();
  private retired = new Set<string>();
  private pendingTerminals = new Map<string, RpcMessage>();
  private goals = new Map<string, string>();
  /** Child threads the session already runs, from earlier turns: same agent, new activation. */
  private known = new Map<string, KnownAgent>();
  seed(agents: KnownAgent[]) {
    for (const agent of agents)
      if (agent.nativeThreadId) this.known.set(agent.nativeThreadId, agent);
  }
  private fileChanges(key: string, changes: any[]) {
    const files = [...(this.e.items.get(key)?.detail.activity?.files ?? [])];
    for (const file of changes) {
      const path = file.path ?? file.fileName ?? file.filePath;
      if (typeof path !== "string" || !path) continue;
      let index = files.findIndex((f) => f.path === path);
      if (index < 0) {
        if (files.length >= 32)
          throw new Error("File change exceeded 32 paths per activity");
        index = files.length;
        files.push({ path });
      }
      files[index] = {
        ...files[index]!,
        ...(file.kind
          ? {
              operation:
                typeof file.kind === "string" ? file.kind : file.kind.type,
            }
          : {}),
        ...(file.kind?.move_path || file.kind?.movePath
          ? { destination: file.kind.move_path ?? file.kind.movePath }
          : {}),
      };
      const diff = file.diff ?? file.patch;
      // Missing final diffs must not erase a previously observed patch. Part IDs
      // follow paths, so reordered final snapshots reconcile without duplication.
      if (typeof diff === "string") {
        files[index] = { ...files[index]!, diff: patchStats(diff) };
        this.e.snapshot(key, part(`diff-${index}`, "diff", "diff", path), diff);
      }
    }
    this.e.update(key, { activity: { kind: "file.change", files } });
  }
  rootWaiting = false;
  /** The native turn a child thread is running, for a targeted interrupt. */
  childTurn(thread: string) {
    const lane = this.lanes.get(thread);
    return lane && lane.state === "open" ? this.turns.get(thread) : undefined;
  }
  /** Child threads whose activation is still open: what a kept session goes on running. */
  get activeThreads() {
    return [...this.lanes.entries()]
      .filter(([, lane]) => {
        const item = this.e.items.get(lane.key);
        return item && !item.done && lane.state !== "closed";
      })
      .map(([thread]) => thread);
  }
  /** Children whose activation is still running; one waiting for input is idle, not active. */
  get hasActiveChildren() {
    return [...this.lanes.values()].some(({ key }) => {
      const item = this.e.items.get(key);
      return (
        item && !item.done && item.detail.activity?.agentStatus !== "waiting"
      );
    });
  }
  private openChildTools(thread: string) {
    return [...this.e.items.entries()].some(
      ([key, item]) =>
        key.startsWith(`${thread}:`) &&
        !item.done &&
        item.kind === "tool" &&
        item.detail.activity?.scope !== "turn" &&
        item.detail.activity?.kind !== "agent",
    );
  }
  private agentStatus(thread: string, status: Activity["agentStatus"]) {
    const lane = this.lanes.get(thread);
    if (!lane) return;
    const item = this.e.items.get(lane.key);
    if (!item || item.done) return;
    this.e.update(lane.key, {
      activity: { kind: "agent", agentStatus: status, resolution: "provider" },
    });
  }
  /**
   * A native turn of the child ended. Completion or failure ends the activation;
   * an interrupted turn only ends its rows: the provider interrupts a child to
   * deliver input, and the same activation continues with the next turn.
   * An explicit targeted stop instead closes the activation and its open rows.
   */
  private finishChild(thread: string, m: RpcMessage, requestedStop = false) {
    const lane = this.lanes.get(thread);
    if (!lane || lane.state === "closed") return;
    if (!requestedStop && this.openChildTools(thread)) {
      this.pendingTerminals.set(thread, m);
      return;
    }
    this.pendingTerminals.delete(thread);
    lane.state = "ended";
    const status =
      m.params?.turn?.status ??
      (m.method === "turn/completed" ? "completed" : "interrupted");
    const outcome =
      status === "failed"
        ? true
        : status === "completed"
          ? false
          : "interrupted";
    for (const [key, child] of this.e.items)
      if (
        child.detail.agent?.id === lane.lane.id &&
        !child.done &&
        key !== lane.key
      )
        this.e.complete(key, outcome);
    if (status === "completed" || status === "failed" || requestedStop) {
      const agentStatus =
        status === "completed"
          ? "completed"
          : status === "failed"
            ? "failed"
            : "stopped";
      this.e.update(lane.key, {
        activity: {
          kind: "agent",
          agentStatus,
          resolution: "provider",
        },
      });
      this.e.complete(lane.key, outcome);
      const row = this.e.items.get(lane.key);
      const finished = `${thread}:finished:${m.params?.turn?.id ?? this.turns.get(thread) ?? ++this.notice}`;
      this.e.start(
        finished,
        "tool",
        row?.title ?? lane.lane.name ?? "Agent",
        "",
        { threadId: this.root },
        {
          ...(row?.detail.agent ? { agent: row.detail.agent } : {}),
          ...(row?.detail.parentItemId
            ? { parentItemId: row.detail.parentItemId }
            : {}),
          activity: {
            kind: "tool",
            collaboration: {
              operation: "finished",
              receiverThreadIds: [thread],
            },
            agentId: lane.lane.id,
            agentStatus,
          },
        },
      );
      this.e.complete(finished);
    } else this.agentStatus(thread, "waiting");
  }
  /** The provider shut the thread down: nothing more can arrive from it. */
  private closeLane(thread: string) {
    const lane = this.lanes.get(thread);
    if (!lane || lane.state === "closed") return;
    lane.state = "closed";
    this.pendingTerminals.delete(thread);
    for (const [key, child] of this.e.items)
      if (
        child.detail.agent?.id === lane.lane.id &&
        !child.done &&
        key !== lane.key
      )
        this.e.complete(key, "interrupted");
    const item = this.e.items.get(lane.key);
    if (item && !item.done) {
      this.e.update(lane.key, {
        activity: {
          kind: "agent",
          agentStatus: "stopped",
          resolution: "provider",
        },
      });
      this.e.complete(lane.key, "interrupted");
    }
  }
  /**
   * Binds a child thread to the row that activates it. A thread already known
   * keeps its agent identity and gets a new activation; frames of its previous
   * native turn are retired.
   */
  private activate(
    thread: string,
    key: string,
    title: string,
    detail: ItemDetail,
    native: Record<string, string | undefined>,
    create: boolean,
    known?: KnownAgent,
  ) {
    const previous = this.lanes.get(thread);
    const agentLane: AgentLane = {
      id: known?.agentId ?? previous?.lane.id ?? this.e.id(key),
      activationId: this.e.id(key),
      name: title,
      nativeThreadId: thread,
      ...(detail.agent ? { parentAgentId: detail.agent.id } : {}),
    };
    if (create)
      this.e.start(key, "tool", title, "", native, {
        ...detail,
        activity: {
          kind: "agent",
          agentStatus: "running",
          // The lane's rows name this agent: a reactivation is the same execution.
          agentId: agentLane.id,
          ...(known ? { resolution: "session" } : {}),
        },
      });
    if (previous && previous.key !== key) {
      const previousTurn = this.turns.get(thread);
      if (previousTurn) this.retired.add(`${thread}:${previousTurn}`);
      this.turns.delete(thread);
      this.pendingTerminals.delete(thread);
    }
    this.lanes.set(thread, {
      key,
      lane: agentLane,
      state: previous && previous.key === key ? previous.state : "fresh",
    });
    this.e.update(key, { native: { agentThreadId: thread } });
    const waiting = this.waiting;
    this.waiting = [];
    this.waitingBytes = 0;
    for (const frame of waiting) {
      if (this.lanes.has(String(frame.params?.threadId))) this.accept(frame);
      else {
        this.waiting.push(frame);
        this.waitingBytes += Buffer.byteLength(JSON.stringify(frame));
      }
    }
  }
  private applyAgentStates(states: Record<string, unknown>, skip: string[]) {
    for (const [id, state] of Object.entries(states)) {
      if (skip.includes(id)) continue;
      const lane = this.lanes.get(id);
      if (!lane) continue;
      const value = typeof state === "string" ? state : (state as any)?.status;
      const item = this.e.items.get(lane.key);
      if (value === "shutdown" || value === "notFound") this.closeLane(id);
      else if (TERMINAL_AGENT_STATES.includes(value)) {
        if (item?.done) continue;
        this.finishChild(id, {
          method: "turn/completed",
          params: {
            turn: {
              status:
                value === "completed"
                  ? "completed"
                  : ["failed", "errored"].includes(value)
                    ? "failed"
                    : "interrupted",
            },
          },
        });
      } else if (value === "interrupted") this.agentStatus(id, "waiting");
      else if (value === "running" || value === "pendingInit")
        this.agentStatus(id, "running");
    }
  }
  constructor(private e: TurnEmitter) {}
  setRoot(id: string) {
    this.root = id;
  }
  accept(m: RpcMessage, requestedStop = false) {
    const p = m.params ?? {},
      thread = String(p.threadId ?? this.root),
      item = p.item ?? {},
      nativeId = String(p.itemId ?? item.id ?? "");
    if (this.root && thread !== this.root && !this.lanes.has(thread)) {
      const known = this.known.get(thread);
      if (known) {
        // An agent of an earlier turn speaks again: a new activation of the
        // same execution, opened where the previous activation was.
        this.activate(
          thread,
          `${thread}:activation:${p.turnId ?? p.turn?.id ?? "session"}`,
          known.name,
          {},
          { threadId: this.root },
          true,
          known,
        );
        this.lanes.get(thread)!.state = "open";
      } else {
        if (
          !/^(item\/|turn\/(started|completed|aborted|cancelled)$)/.test(
            m.method ?? "",
          )
        )
          return;
        // Kept until the agent's row places them (`activate`), up to 256 frames and 1 MB: a child's
        // frames come before its spawn's item for a few frames at most. Past that, the agent is
        // one this turn may never place (2026-10-28, a forked chat: a 26-minute parent turn failed
        // here on a child's frames): the frame is dropped and the turn goes on, said once.
        const size = Buffer.byteLength(JSON.stringify(m));
        if (this.waiting.length < 256 && this.waitingBytes + size < 1_000_000) {
          this.waiting.push(m);
          this.waitingBytes += size;
        } else if (!this.unplacedSaid) {
          this.unplacedSaid = true;
          this.e.start("unplaced-agent-events", "notice", "Attività di un agente non mostrata",
            "Un agente di Codex ha mandato più di 256 eventi prima che Cadrega potesse collegarlo al suo avvio: i successivi non sono mostrati in questa chat e il turno continua.");
          this.e.complete("unplaced-agent-events");
        }
        return;
      }
    }
    const lane = this.lanes.get(thread);
    if (lane?.state === "closed") return;
    const nativeTurn = p.turnId ?? p.turn?.id;
    if (nativeTurn && this.retired.has(`${thread}:${nativeTurn}`)) return;
    if (lane) {
      if (m.method === "turn/started") {
        const activation = this.e.items.get(lane.key);
        if (activation?.done) {
          // The thread runs again without a resume row: a new activation of
          // the same agent, placed where its previous activation was.
          const { agent, parentItemId } = activation.detail;
          this.activate(
            thread,
            `${thread}:activation:${nativeTurn ?? this.e.items.size}`,
            activation.title,
            {
              ...(agent ? { agent } : {}),
              ...(parentItemId ? { parentItemId } : {}),
            },
            {
              threadId: this.root,
              ...(nativeTurn ? { turnId: String(nativeTurn) } : {}),
            },
            true,
          );
        } else this.agentStatus(thread, "running");
        if (nativeTurn) this.turns.set(thread, nativeTurn);
        this.lanes.get(thread)!.state = "open";
        return;
      }
      if (lane.state === "ended" && m.method !== "thread/status/changed")
        return;
      if (nativeTurn) {
        const current = this.turns.get(thread);
        if (current && current !== nativeTurn) return;
        this.turns.set(thread, nativeTurn);
      }
    }
    const detail: ItemDetail = lane
      ? { agent: lane.lane, parentItemId: this.e.id(lane.key) }
      : {};
    const key = `${thread}:${nativeId}`;
    const native = {
      ...(nativeId ? { itemId: nativeId } : {}),
      ...(thread ? { threadId: thread } : {}),
      ...(p.turnId ? { turnId: String(p.turnId) } : {}),
    };
    if (
      ["turn/completed", "turn/aborted", "turn/cancelled"].includes(
        m.method ?? "",
      ) &&
      lane
    ) {
      this.finishChild(thread, m, requestedStop);
      return;
    }
    if (m.method === "thread/status/changed") {
      if (lane && p.status?.type === "active")
        this.agentStatus(thread, "running");
      return;
    }
    if (m.method === "item/started" || m.method === "item/completed") {
      if (item.type === "userMessage" || !nativeId) return;
      const done = m.method === "item/completed",
        type = String(item.type ?? "unknown");
      const kind =
        type === "agentMessage"
          ? "assistant"
          : type === "reasoning"
            ? "reasoning"
            : "tool";
      if (
        type === "agentMessage" &&
        ["commentary", "final_answer"].includes(item.phase)
      )
        detail.responsePhase =
          item.phase === "final_answer" ? "final" : "commentary";
      if (type === "agentMessage" && item.delivery === "async") {
        const questions = asyncQuestions(item.questions);
        if (questions) {
          detail.asyncQuestions = questions;
          detail.responsePhase = "commentary";
        }
      }
      const activity: Activity = { kind: "unknown", nativeType: type };
      let title = this.e.items.get(key)?.title ?? type;
      if (type === "commandExecution")
        (Object.assign(activity, {
          kind: "command",
          command: item.command?.slice(0, 4096),
          cwd: item.cwd,
          exitCode: item.exitCode ?? undefined,
          durationMs: item.durationMs ?? undefined,
        }),
          (title = item.command ?? this.e.items.get(key)?.title ?? "Command"));
      else if (type === "fileChange")
        (Object.assign(activity, {
          kind: "file.change",
          files:
            this.e.items.get(key)?.detail.activity?.files ??
            (item.changes ?? [])
              .slice(0, 32)
              .filter((f: any) => typeof f.path === "string")
              .map((f: any) => ({ path: f.path })),
        }),
          (title = "File changes"));
      else if (type === "fileRead")
        (Object.assign(activity, {
          kind: "file.read",
          files: [
            {
              path: item.path ?? item.filePath ?? item.fileName ?? "",
              operation: "read",
            },
          ],
        }),
          (title = "Read file"));
      else if (type === "mcpToolCall")
        (Object.assign(activity, {
          kind: "mcp",
          server: item.server,
          tool: item.tool,
        }),
          (title = `${item.server} · ${item.tool}`));
      else if (type === "dynamicToolCall")
        (Object.assign(activity, { kind: "tool", tool: item.tool }),
          (title = item.tool ?? "Tool"));
      else if (type === "webSearch")
        (Object.assign(activity, {
          kind: "web",
          queries: [item.query ?? item.action?.query].filter(Boolean),
          urls: [item.action?.url].filter(Boolean),
        }),
          (title = "Web search"));
      else if (type === "imageView" || type === "imageGeneration") {
        const path = item.path ?? item.savedPath ?? item.saved_path;
        (Object.assign(activity, {
          kind: "image",
          files:
            typeof path === "string" && path
              ? [
                  {
                    path,
                    operation: type === "imageView" ? "read" : "generated",
                  },
                ]
              : [],
        }),
          (title = type === "imageView" ? "View image" : "Generate image"));
      } else if (type === "contextCompaction")
        ((activity.kind = "compaction"), (title = "Context compaction"));
      else if (type === "plan")
        (Object.assign(activity, { kind: "plan", planActionable: true }),
          (title = "Plan"));
      else if (type === "collabAgentToolCall" || type === "subAgentActivity") {
        this.collaboration(thread, lane, key, item, done, native, detail);
        return;
      }
      const old = this.e.items.get(key);
      if (old?.detail.activity?.agentStatus && activity.agentStatus)
        activity.agentStatus = old.detail.activity.agentStatus;
      this.e.start(key, kind, title, "", native, {
        ...detail,
        ...(kind === "tool" ? { activity } : {}),
      });
      if (type === "agentMessage") {
        if (typeof item.text === "string") this.e.final(key, item.text);
      } else if (type === "reasoning") {
        for (const [i, text] of (item.summary ?? []).entries())
          this.e.snapshot(key, part(`summary-${i}`, "summary"), String(text));
        for (const [i, text] of (item.content ?? []).entries())
          this.e.snapshot(
            key,
            part(`reasoning-${i}`, "reasoning"),
            typeof text === "string" ? text : json(text),
          );
      } else if (type === "commandExecution") {
        if (typeof item.command === "string")
          this.e.snapshot(key, part("input", "input"), item.command);
        if (item.commandActions?.length)
          this.e.snapshot(
            key,
            part("actions", "metadata", "json", "Command actions"),
            json(item.commandActions),
          );
        if (typeof item.aggregatedOutput === "string")
          this.e.final(key, item.aggregatedOutput);
      } else if (type === "fileChange") {
        this.fileChanges(key, item.changes ?? []);
      } else if (type === "mcpToolCall" || type === "dynamicToolCall") {
        if (item.arguments !== undefined)
          this.e.snapshot(
            key,
            part("input", "input", "json"),
            json(item.arguments),
          );
        // An MCP result's images (a screenshot, a render) show on the activity.
        if (item.result !== undefined && item.result !== null) {
          const rest = keepResultImages(this.e, key, item.result.content);
          if (rest === null)
            this.e.snapshot(
              key,
              part("body", "output", "json"),
              json(item.result),
            );
          else if (rest) this.e.snapshot(key, part("body", "output"), rest);
        }
        if (item.contentItems) {
          const rest = keepResultImages(this.e, key, item.contentItems);
          if (rest === null)
            this.e.snapshot(
              key,
              part("body", "output", "json"),
              json(item.contentItems),
            );
          else if (rest) this.e.snapshot(key, part("body", "output"), rest);
        }
        if (item.error)
          this.e.snapshot(
            key,
            part("error", "error", "json"),
            json(item.error),
          );
      } else if (type === "plan") {
        if (item.text !== undefined)
          this.e.snapshot(key, part("plan", "plan"), String(item.text));
      } else if (type === "imageView" || type === "imageGeneration") {
        if (done) this.image(key, type, item);
      } else if (type !== "contextCompaction")
        this.e.snapshot(
          key,
          part(
            "details",
            activity.kind === "unknown" ? "metadata" : "output",
            "json",
          ),
          json(item),
        );
      if (done)
        this.e.complete(
          key,
          item.status === "interrupted"
            ? "interrupted"
            : ["failed", "declined"].includes(item.status) ||
                item.success === false,
        );
      const pending = this.pendingTerminals.get(thread);
      if (done && pending) this.finishChild(thread, pending);
      return;
    }
    const method = m.method ?? "";
    if (
      [
        "item/agentMessage/delta",
        "item/reasoning/summaryTextDelta",
        "item/reasoning/textDelta",
        "item/commandExecution/outputDelta",
        "item/fileChange/outputDelta",
        "item/plan/delta",
      ].includes(method)
    ) {
      if (!nativeId) return;
      if (!this.e.items.has(key))
        this.e.start(
          key,
          method.includes("agentMessage")
            ? "assistant"
            : method.includes("reasoning")
              ? "reasoning"
              : "tool",
          method.includes("reasoning")
            ? "Thinking"
            : method.includes("agentMessage")
              ? ""
              : "Command",
          "",
          native,
          detail,
        );
      if (method.includes("summaryTextDelta"))
        this.e.partDelta(
          key,
          part(`summary-${p.summaryIndex ?? 0}`, "summary"),
          String(p.delta ?? ""),
        );
      else if (method.includes("reasoning/textDelta"))
        this.e.partDelta(
          key,
          part(`reasoning-${p.contentIndex ?? 0}`, "reasoning"),
          String(p.delta ?? ""),
        );
      else if (method === "item/plan/delta")
        this.e.partDelta(key, part("plan", "plan"), String(p.delta ?? ""));
      else this.e.delta(key, String(p.delta ?? ""));
    } else if (method === "item/fileChange/patchUpdated") {
      if (!nativeId) return;
      this.e.start(key, "tool", "File changes", "", native, {
        ...detail,
        activity: { kind: "file.change" },
      });
      this.fileChanges(key, Array.isArray(p.changes) ? p.changes : [p]);
    } else if (
      method === "thread/goal/updated" ||
      method === "thread/goal/cleared"
    ) {
      const goal = p.goal ?? p;
      const cleared =
        method.endsWith("cleared") ||
        p.goal === null ||
        goal.status === "cleared";
      // Codex also sends an empty reset when no goal is active. It is state
      // synchronization, not a new user-visible goal activity.
      if (cleared && !this.goals.has(thread)) return;
      const k = cleared
        ? this.goals.get(thread)!
        : `${thread}:goal:${goal.id ?? goal.createdAt ?? "current"}`;
      if (cleared) this.goals.delete(thread);
      else this.goals.set(thread, k);
      const status = cleared ? "cleared" : String(goal.status ?? "unknown");
      this.e.start(k, "tool", "Goal", "", native, {
        ...detail,
        activity: { kind: "goal", scope: "turn", goalStatus: status },
      });
      const previous = this.e.items.get(k)?.parts.get("goal")?.text;
      this.e.snapshot(
        k,
        part("goal", "progress", "json", "Goal"),
        json(
          cleared
            ? { ...(previous ? JSON.parse(previous) : {}), status }
            : goal,
        ),
      );
    } else if (method === "item/mcpToolCall/progress") {
      if (!nativeId) return;
      if (!this.e.items.has(key))
        this.e.start(key, "tool", "MCP tool", "", native, detail);
      this.e.snapshot(
        key,
        part("progress", "progress"),
        String(p.message ?? ""),
      );
    } else if (method === "turn/plan/updated") {
      const k = `${thread}:plan:${p.turnId ?? "turn"}`;
      this.e.start(k, "tool", "Plan", "", native, {
        ...detail,
        activity: { kind: "plan", scope: "turn", planActionable: false },
      });
      this.e.snapshot(
        k,
        part("plan", "plan", "json"),
        json({ explanation: p.explanation, steps: p.plan ?? [] }),
      );
    } else if (method === "turn/diff/updated") {
      const k = `${thread}:diff:${p.turnId ?? "turn"}`;
      this.e.start(k, "tool", "Turn diff", "", native, {
        ...detail,
        activity: { kind: "file.change", scope: "turn" },
      });
      this.e.snapshot(k, part("diff", "diff", "diff"), String(p.diff ?? ""));
    } else if (
      method === "error" &&
      p.willRetry === false &&
      thread === this.root
    ) {
      // The parent's final error: the failed turn reports it, classified,
      // once. Kept for a turn that ends any other way.
      this.terminalError = p.error ?? { message: String(p.message ?? "") };
    } else if (method === "warning" || method === "error") {
      const k = `${thread}:notice:${++this.notice}`;
      this.e.start(
        k,
        "notice",
        // Codex retries on its own: the request goes on.
        method === "error" && p.willRetry ? "Retrying" : method,
        String(p.message ?? p.error?.message ?? "Provider error"),
        native,
        detail,
      );
      this.e.complete(k, method === "error" && !p.willRetry);
    }
    if (
      thread === this.root &&
      this.terminalError &&
      ((method === "turn/completed" && p.turn?.status !== "failed") ||
        method === "turn/aborted" ||
        method === "turn/cancelled")
    ) {
      const k = `${thread}:notice:${++this.notice}`;
      this.e.start(k, "notice", "error", String(this.terminalError.message ?? "Provider error"), native, detail);
      this.e.complete(k, true);
      this.terminalError = undefined;
    }
  }
  /**
   * Agent operations arrive in two forms: `collabAgentToolCall` names the tool
   * (`spawnAgent`, `sendInput`, `wait`, ...) with `senderThreadId` and
   * `receiverThreadIds`; `subAgentActivity` reports `started`, `interacted`,
   * `interrupted` or `completed` for `agentThreadId`. Spawns and resumes are
   * activations; the rest are collaboration rows or state changes.
   */
  /**
   * A picture Codex looked at (imageView: a path) or made (imageGeneration: its
   * bytes, and where Codex saved them). It shows on the activity; the bytes
   * never reach the output, which keeps the prompt Codex actually used.
   */
  private image(key: string, type: string, item: any) {
    const path = item.path ?? item.savedPath ?? item.saved_path,
      file = typeof path === "string" && path ? path : undefined,
      bytes =
        typeof item.result === "string" && item.result
          ? item.result.replace(/^data:[^,]{0,100},/, "")
          : undefined;
    if (type === "imageView" && file)
      this.e.media(
        key,
        [{ block: `path:${file}`, keep: (sink) => sink.file(file) }],
        "read",
      );
    else if (type === "imageGeneration" && (bytes || file))
      this.e.media(
        key,
        [
          {
            block: "result",
            keep: (sink) =>
              (bytes &&
                sink.bytes(
                  Buffer.from(bytes, "base64"),
                  imageName(file, 0, 1),
                )) ||
              (file ? sink.file(file) : null),
          },
        ],
        "generated",
      );
    if (typeof item.revisedPrompt === "string" && item.revisedPrompt)
      this.e.snapshot(
        key,
        part("prompt", "input", "text", "Prompt"),
        item.revisedPrompt,
      );
    this.e.snapshot(
      key,
      part("details", "metadata", "json"),
      json(
        bytes
          ? { ...item, result: `[image data: ${bytes.length} characters]` }
          : item,
      ),
    );
  }
  private collaboration(
    thread: string,
    lane: Lane | undefined,
    key: string,
    item: any,
    done: boolean,
    native: Record<string, string>,
    detail: ItemDetail,
  ) {
    const activityForm = item.type === "subAgentActivity";
    const operation = activityForm
      ? String(item.kind ?? "started")
      : String(item.tool ?? item.name ?? "agent");
    const receivers = [
      ...new Set(
        [
          item.agentThreadId,
          item.receiverThreadId,
          ...(item.receiverThreadIds ?? []),
        ].filter((v): v is string => typeof v === "string" && !!v),
      ),
    ];
    const sender: string | undefined = item.senderThreadId ?? thread;
    const spawn = activityForm
      ? operation === "started"
      : /^(spawn_?agent|resume_?agent)$/i.test(operation);
    if (
      activityForm &&
      (operation === "completed" || operation === "interrupted")
    ) {
      // State of another thread, reported here: no row of its own.
      for (const id of receivers)
        if (operation === "completed")
          this.finishChild(id, {
            method: "turn/completed",
            params: { turn: { status: "completed" } },
          });
        else this.agentStatus(id, "waiting");
      return;
    }
    const name = activityForm
      ? String(item.agentPath ?? "")
          .split("/")
          .filter(Boolean)
          .at(-1) || "Agent"
      : (item.agentNickname ?? "Agent");
    const title = spawn
      ? name
      : `Agents · ${operation === "interacted" ? "message" : operation}`;
    const collaboration = {
      operation,
      ...(sender ? { senderThreadId: sender } : {}),
      ...(receivers.length ? { receiverThreadIds: receivers } : {}),
    };
    const old = this.e.items.get(key);
    const activity: Activity = {
      kind: spawn ? "agent" : "tool",
      nativeType: item.type,
      tool: operation,
      collaboration,
      ...(spawn
        ? { agentStatus: old?.detail.activity?.agentStatus ?? "running" }
        : {}),
    };
    if (!lane && operation === "wait") {
      this.rootWaiting = !done;
      this.e.phase(done ? "working" : "waiting_for_agents");
    }
    this.e.start(key, "tool", title, "", native, { ...detail, activity });
    if (item.prompt) this.e.snapshot(key, part("input", "input"), item.prompt);
    if (item.agentsStates && Object.keys(item.agentsStates).length)
      this.e.snapshot(
        key,
        part("states", "metadata", "json", "Agent states"),
        json(item.agentsStates),
      );
    if (spawn)
      for (const [i, id] of receivers.entries()) {
        const agentKey = i ? `${key}:child:${i}` : key;
        this.activate(id, agentKey, title, detail, { threadId: id }, i > 0);
      }
    if (item.agentsStates ?? item.statuses)
      this.applyAgentStates(
        item.agentsStates ?? item.statuses,
        spawn ? receivers : [],
      );
    if (done && /^close_?agent$/i.test(operation))
      for (const id of receivers) this.closeLane(id);
    if (
      done &&
      spawn &&
      !["failed", "declined", "interrupted"].includes(item.status)
    )
      return;
    if (done)
      this.e.complete(
        key,
        item.status === "interrupted"
          ? "interrupted"
          : ["failed", "declined"].includes(item.status) ||
              item.success === false,
      );
    const pending = this.pendingTerminals.get(thread);
    if (done && pending) this.finishChild(thread, pending);
  }
}
const instances = new WeakMap<TurnEmitter, CodexNormalizer>();
export function normalizeCodex(m: RpcMessage, e: TurnEmitter, root?: string) {
  let n = instances.get(e);
  if (!n) instances.set(e, (n = new CodexNormalizer(e)));
  if (root) n.setRoot(root);
  n.accept(m);
}

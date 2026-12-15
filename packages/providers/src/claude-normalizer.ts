import { CLAUDE_SHELL_TASK_ID, structuredPatchStats } from "@cadrega/contracts";
import type { ItemDetail } from "@cadrega/contracts";
import { TurnEmitter, type KnownAgent } from "./types";
import { json, outputText, part, toolActivity } from "./activity";
import { keepResultImages } from "./media";
import { claudeFailure, ProviderFailure, type ClaudeLimitInfo, type Credential } from "./failure";
/**
 * One streamed content block. While a response streams, the CLI emits one
 * `assistant` snapshot per completed block, each carrying only that block in
 * `message.content` under the same `message.id`: the snapshot's array index is
 * not the block's stream index. Non-tool blocks are therefore reconciled by
 * type, in stream order, within their scope.
 */
interface StreamBlock {
  key: string;
  tool: boolean;
  type: string;
  messageId: string;
  index: number;
  stopped?: boolean;
  reconciled?: boolean;
}
/**
 * A heartbeat of a running Agent call (Claude Code 2.1.321): `heartbeat: true`, and an id of
 * its own made from the call's, "<call id>-heartbeat-N", the call in parent_tool_use_id.
 */
export const heartbeat = (m: {
  heartbeat?: boolean;
  tool_use_id?: string;
  parent_tool_use_id?: string | null;
}) =>
  typeof m.parent_tool_use_id === "string" &&
  (m.heartbeat === true ||
    String(m.tool_use_id).startsWith(`${m.parent_tool_use_id}-heartbeat-`));
export class ClaudeNormalizer {
  private messages = new Map<string, string>();
  private blocks = new Map<string, StreamBlock>();
  /** Non-tool blocks per scope, in stream order, awaiting their snapshot. */
  private streamed = new Map<string, StreamBlock[]>();
  /** Blocks seen so far of messages that only arrive as snapshots, per scope and message. */
  private snapshotBlocks = new Map<string, number>();
  private seen = new Set<string>();
  private tasks = new Map<string, string>();
  private agentAliases = new Map<string, string>();
  /** Task outcomes use the activating call, while child output follows the current lane. */
  private taskTools = new Map<string, string>();
  /** Agents the session already runs, by task id and by the tool calls that activated them. */
  private known = new Map<string, KnownAgent>();
  seed(agents: KnownAgent[]) {
    for (const agent of agents) {
      if (agent.taskId) this.known.set(`task:${agent.taskId}`, agent);
      for (const id of agent.toolUseIds) this.known.set(`tool:${id}`, agent);
    }
  }
  private compactions = new Map<string, string>();
  private ordinal = 0;
  private lastAssistantUuid?: string;
  /** The model the session last said it answers on: at its start, then as answers come. */
  private answering?: string;
  /**
   * The parent's last assistant frame, when a transcript can end there: no
   * tool call left without its result. A failed turn's fork starts here.
   */
  private boundary?: string;
  /** The error of the parent's last assistant frame, and whether the CLI wrote it. */
  private assistantError?: { error: string; synthetic: boolean };
  /** The session's latest rate-limit windows, read when a turn fails. */
  limits: () => Iterable<ClaudeLimitInfo> = () => [];
  resultSeen = false;
  /** A native result can pause the parent while this logical run hosts its children. */
  continue() {
    this.resultSeen = false;
  }
  /** The source of the key the CLI reported at this turn's start (`system/init` `apiKeySource`). */
  private keySource?: string;
  /**
   * `credential`: what the session signs in with, ascertained when a refusal comes (failure.ts
   * `claudeCredential`), given the key source the CLI reported; unknown: a refusal needs nothing named.
   */
  constructor(
    private e: TurnEmitter,
    private credential?: (keySource?: string) => Credential | undefined,
  ) {}
  private lane(m: any): ItemDetail {
    if (!m.parent_tool_use_id) return {};
    let key =
      this.agentAliases.get(m.parent_tool_use_id) ??
      `tool:${m.parent_tool_use_id}`;
    const known = this.known.get(`tool:${m.parent_tool_use_id}`);
    // A child of an agent started in an earlier turn keeps that agent's
    // identity, and one activation row per turn: a row already opened for
    // the same task (by its start, or by another of its tool calls) is it.
    const existing = known?.taskId ? this.tasks.get(known.taskId) : undefined;
    if (
      !this.e.items.has(key) &&
      existing &&
      !this.e.items.get(existing)?.done
    ) {
      this.agentAliases.set(m.parent_tool_use_id, existing);
      key = existing;
    }
    if (!this.e.items.has(key)) {
      if (known?.taskId) {
        this.tasks.set(known.taskId, key);
        for (const id of known.toolUseIds) this.agentAliases.set(id, key);
      }
      this.e.start(
        key,
        "tool",
        known?.name ?? m.subagent_type ?? "Agent",
        "",
        { itemId: m.parent_tool_use_id },
        {
          activity: {
            kind: "agent",
            agentStatus: "running",
            ...(known
              ? {
                  agentId: known.agentId,
                  ...(known.taskId ? { taskId: known.taskId } : {}),
                  resolution: "session",
                }
              : {}),
          },
        },
      );
    }
    const parent = this.e.items.get(key)!;
    return {
      parentItemId: parent.id,
      agent: {
        id: parent.detail.activity?.agentId ?? parent.id,
        activationId: parent.id,
        name: m.description ?? parent.title,
        ...(parent.detail.agent
          ? { parentAgentId: parent.detail.agent.id }
          : {}),
      },
    };
  }
  /** Record the observed model reported on a subagent's own message frames (never synthetic). */
  private recordSubagentModel(m: any, model: unknown) {
    if (
      !m.parent_tool_use_id ||
      typeof model !== "string" ||
      !model ||
      model === "<synthetic>"
    )
      return;
    this.lane(m);
    const key =
      this.agentAliases.get(m.parent_tool_use_id) ??
      `tool:${m.parent_tool_use_id}`;
    const parent = this.e.items.get(key);
    if (!parent) return;
    if (parent.detail.activity?.model === model) return;
    this.e.update(key, {
      activity: {
        ...(parent.detail.activity ?? { kind: "agent" as const }),
        model,
      },
    });
  }
  private startTool(id: string, name: string, input: any, m: any) {
    const key = `tool:${id}`,
      activity = toolActivity(name, input);
    const old = this.e.items.get(key);
    // A task_started frame can promote a SendMessage to an activation before
    // its assistant snapshot arrives. Keep that identity and its useful name.
    if (old?.detail.activity?.kind === "agent")
      Object.assign(activity, old.detail.activity);
    if (activity.kind === "agent")
      activity.agentStatus = old?.detail.activity?.agentStatus ?? "running";
    this.e.start(
      key,
      "tool",
      old?.detail.activity?.kind === "agent" ? old.title : name,
      "",
      { itemId: id, messageId: m.message?.id, assistantMessageId: m.uuid },
      { ...this.lane(m), activity },
    );
    if (input !== undefined)
      this.e.snapshot(key, part("input", "input", "json"), json(input));
    if (input?.old_string !== undefined || input?.new_string !== undefined) {
      if (input.old_string !== undefined)
        this.e.snapshot(
          key,
          part("before", "diff", "diff", "Before"),
          String(input.old_string),
        );
      if (input.new_string !== undefined)
        this.e.snapshot(
          key,
          part("after", "diff", "diff", "After"),
          String(input.new_string),
        );
    }
    if (activity.kind === "plan" && input?.todos)
      this.e.snapshot(key, part("plan", "plan", "json"), json(input.todos));
    if (activity.planActionable && typeof input?.plan === "string")
      this.e.snapshot(key, part("plan", "plan"), input.plan);
    return key;
  }
  accept(m: any) {
    if (this.resultSeen) return;
    if (typeof m.uuid === "string") {
      if (this.seen.has(m.uuid)) return;
      if (this.seen.size >= 200000)
        throw new Error("Claude exceeded the native event identity budget");
      this.seen.add(m.uuid);
    }
    if (m.type === "system" && m.subtype === "init") {
      if (typeof m.apiKeySource === "string") this.keySource = m.apiKeySource;
      this.answering = m.model;
      this.e.session(m.session_id, m.model);
      return;
    }
    if (m.type === "stream_event") {
      const ev = m.event,
        scope = m.parent_tool_use_id ?? "root";
      if (ev.type === "message_start") {
        this.messages.set(scope, ev.message.id);
        if (m.parent_tool_use_id) this.recordSubagentModel(m, ev.message?.model);
        return;
      }
      const messageId = this.messages.get(scope) ?? `pending:${scope}`,
        blockId = `${scope}:${messageId}:${ev.index}`;
      const register = (key: string, tool: boolean, type: string) => {
        const block: StreamBlock = {
          key,
          tool,
          type,
          messageId,
          index: ev.index,
        };
        this.blocks.set(blockId, block);
        if (!tool) {
          const list = this.streamed.get(scope) ?? [];
          if (!this.streamed.has(scope)) this.streamed.set(scope, list);
          list.push(block);
        }
        return block;
      };
      if (ev.type === "content_block_start") {
        const b = ev.content_block,
          tool = b.type === "tool_use",
          key = tool ? `tool:${b.id}` : `${scope}:${messageId}:${ev.index}`;
        const previous = this.blocks.get(blockId);
        if (previous && previous.key !== key) this.e.alias(previous.key, key);
        register(key, tool, String(b.type));
        if (tool)
          this.startTool(b.id, b.name, undefined, {
            ...m,
            uuid: undefined,
            message: { id: messageId },
          });
        else
          this.e.start(
            key,
            b.type === "thinking" || b.type === "redacted_thinking"
              ? "reasoning"
              : "assistant",
            b.type === "text" ? "" : "Thinking",
            "",
            { messageId, itemId: String(ev.index) },
            this.lane(m),
          );
        if (b.text || b.thinking) this.e.final(key, b.text ?? b.thinking);
        if (tool && b.input && Object.keys(b.input).length)
          this.e.snapshot(key, part("input", "input", "json"), json(b.input));
        if (b.type === "redacted_thinking")
          this.e.snapshot(
            key,
            part("redacted", "metadata"),
            "Thinking content was not exposed by the provider.",
          );
      } else if (ev.type === "content_block_delta") {
        let block = this.blocks.get(blockId);
        if (!block) {
          const tool = ev.delta.partial_json !== undefined;
          block = register(
            `${scope}:${messageId}:${ev.index}`,
            tool,
            tool
              ? "tool_use"
              : ev.delta.thinking !== undefined
                ? "thinking"
                : "text",
          );
          this.e.start(
            block.key,
            block.tool
              ? "tool"
              : ev.delta.thinking !== undefined
                ? "reasoning"
                : "assistant",
            block.tool ? "Tool" : "",
            "",
            { messageId, itemId: String(ev.index) },
            this.lane(m),
          );
        }
        if (ev.delta.partial_json !== undefined)
          this.e.partDelta(
            block.key,
            part("input", "input", "json"),
            ev.delta.partial_json,
          );
        else if (ev.delta.text !== undefined || ev.delta.thinking !== undefined)
          this.e.delta(block.key, ev.delta.text ?? ev.delta.thinking);
        // Signatures are protocol data, not thought text.
      } else if (ev.type === "content_block_stop") {
        // The stream of a thought or of prose is over: the block closes now. Its
        // authoritative snapshot follows and may still revise the text once. A
        // tool block waits for its result instead.
        const block = this.blocks.get(blockId);
        if (block && !block.tool) {
          block.stopped = true;
          this.e.complete(block.key);
        }
      } else if (ev.type === "message_stop") {
        for (const block of this.streamed.get(scope) ?? [])
          if (block.messageId === messageId && !block.stopped) {
            block.stopped = true;
            this.e.complete(block.key);
          }
      }
    } else if (m.type === "assistant") {
      if (m.parent_tool_use_id) this.recordSubagentModel(m, m.message?.model);
      if (!m.parent_tool_use_id && typeof m.uuid === "string") {
        this.lastAssistantUuid = m.uuid;
        // The model that answered, said again when it is not the one the session started on
        // (a fallback): the core says it on the turn, and the chat keeps its own model.
        const answered = m.message?.model;
        if (typeof answered === "string" && answered && answered !== "<synthetic>" && answered !== this.answering && typeof m.session_id === "string") {
          this.answering = answered;
          this.e.session(m.session_id, answered);
        }
        const content: any[] = m.message?.content ?? [];
        this.boundary = content.some((b) => b?.type === "tool_use")
          ? undefined
          : m.uuid;
        this.assistantError =
          typeof m.error === "string"
            ? { error: m.error, synthetic: m.message?.model === "<synthetic>" }
            : undefined;
        this.e.nativeTurn({
          assistantMessageId: m.uuid,
          messageId: m.message.id,
        });
        // The CLI's own quota message ("You've hit your session limit") ends
        // the turn: its failure notice says it, once, with the reset time.
        if (
          this.assistantError?.synthetic &&
          this.assistantError.error === "rate_limit"
        )
          return;
      }
      const scope = m.parent_tool_use_id ?? "root",
        streamed = this.streamed.get(scope) ?? [];
      const ofMessage = (block: StreamBlock) =>
        block.messageId === m.message.id ||
        block.messageId === `pending:${scope}`;
      const hasStream = streamed.some(ofMessage);
      for (const b of m.message.content ?? []) {
        if (b.type === "tool_use") this.startTool(b.id, b.name, b.input, m);
        else {
          const match = hasStream
            ? streamed.find(
                (block) =>
                  !block.reconciled &&
                  block.type === b.type &&
                  ofMessage(block),
              )
            : undefined;
          if (match) match.reconciled = true;
          // A message that never streamed (a subagent's, by default) still arrives
          // one block per snapshot: number its blocks as they are seen, never by
          // the snapshot's own array index.
          const unstreamed = `${scope}:${m.message.id}`;
          const n = this.snapshotBlocks.get(unstreamed) ?? 0;
          if (!match) this.snapshotBlocks.set(unstreamed, n + 1);
          const key = match
            ? match.key
            : `${scope}:${m.message.id}:${hasStream ? "snapshot:" : ""}${n}`;
          this.e.start(
            key,
            b.type === "thinking" || b.type === "redacted_thinking"
              ? "reasoning"
              : "assistant",
            b.type === "text" ? "" : "Thinking",
            "",
            {
              messageId: m.message.id,
              assistantMessageId: m.uuid,
              itemId: String(match?.index ?? n),
            },
            this.lane(m),
          );
          if (b.text !== undefined || b.thinking !== undefined)
            this.e.final(key, b.text ?? b.thinking);
          else
            this.e.snapshot(
              key,
              part("details", "metadata", "json"),
              b.type === "redacted_thinking"
                ? json({ type: b.type, available: false })
                : json(b),
            );
          this.e.complete(key, !!m.error);
        }
      }
      // Blocks of earlier messages in this scope will not be snapshotted any more.
      const first = streamed.findIndex(ofMessage);
      if (first > 0)
        for (const block of streamed.splice(0, first))
          if (!block.stopped) {
            block.stopped = true;
            this.e.complete(block.key);
          }
    } else if (m.type === "user") {
      for (const b of m.message.content ?? [])
        if (b.type === "tool_result") {
          const key = `tool:${b.tool_use_id}`;
          if (!this.e.items.has(key))
            this.e.start(
              key,
              "tool",
              "Tool",
              "",
              { itemId: b.tool_use_id },
              this.lane(m),
            );
          const result = m.tool_use_result;
          const fileActivity = this.e.items.get(key)?.detail.activity;
          // Use the tool's result, not proposed old/new input or repository-wide gitDiff.
          if (
            !b.is_error &&
            fileActivity?.kind === "file.change" &&
            result &&
            typeof result.filePath === "string"
          ) {
            const patchDiff = structuredPatchStats(result.structuredPatch);
            let diff = patchDiff;
            if (
              result.type === "create" &&
              result.originalFile === null &&
              typeof result.content === "string"
            ) {
              diff = {
                additions:
                  result.content === ""
                    ? 0
                    : result.content.split("\n").length -
                      (result.content.endsWith("\n") ? 1 : 0),
                deletions: 0,
              };
            }
            this.e.update(key, {
              activity: {
                ...fileActivity,
                files: [
                  {
                    path: result.filePath,
                    operation: result.type ?? fileActivity.tool,
                    diff,
                  },
                ],
              },
            });
            if (patchDiff && result.structuredPatch.length) {
              const patch = result.structuredPatch
                .map(
                  (h: any) =>
                    `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@\n${h.lines.join("\n")}`,
                )
                .join("\n");
              this.e.snapshot(
                key,
                part("file-diff", "diff", "diff", result.filePath),
                patch,
              );
            }
          }
          if (
            result &&
            typeof result === "object" &&
            (typeof result.stdout === "string" ||
              typeof result.stderr === "string")
          ) {
            if (typeof result.stdout === "string")
              this.e.snapshot(
                key,
                part("stdout", "output", "text", "Standard output"),
                result.stdout,
              );
            if (typeof result.stderr === "string")
              this.e.snapshot(
                key,
                part("stderr", "output", "text", "Standard error"),
                result.stderr,
              );
            const activity = this.e.items.get(key)?.detail.activity ?? {
              kind: "tool" as const,
            };
            this.e.update(key, {
              activity: {
                ...activity,
                ...(typeof result.exitCode === "number"
                  ? { exitCode: result.exitCode }
                  : {}),
                ...(typeof result.durationMs === "number"
                  ? { durationMs: result.durationMs }
                  : {}),
              },
            });
          } else {
            // A Read of a picture, a screenshot: its images show on the activity.
            const rest = keepResultImages(
              this.e,
              key,
              b.content,
              this.e.items.get(key)?.detail.activity?.kind === "file.read"
                ? "read"
                : "created",
            );
            if (rest === null) this.e.final(key, outputText(b.content ?? ""));
            else if (rest) this.e.final(key, rest);
          }
          const activity = this.e.items.get(key)?.detail.activity;
          if (activity?.taskId) continue;
          if (activity?.kind === "agent") {
            this.e.update(key, {
              activity: {
                ...activity,
                agentStatus: b.is_error ? "failed" : "completed",
                resolution: "tool",
              },
            });
          }
          this.e.complete(key, !!b.is_error);
        }
    } else if (m.type === "tool_progress") {
      // Progress belongs to a tool or an agent already on the timeline, and never makes one.
      // Claude Code 2.1.321 sends a heartbeat every 30 s while an Agent call runs, with an id of
      // its own each time ("<the Agent call's id>-heartbeat-N", heartbeat: true, the call in
      // parent_tool_use_id): taken for a new tool, each became a row «Agent · Running · 30s»,
      // and the owner saw twenty false sub-agents under a chat that ran one (2026-11-16).
      const own = `tool:${m.tool_use_id}`;
      const beat = heartbeat(m);
      const key = this.e.items.has(own)
        ? own
        : beat
          ? (this.agentAliases.get(m.parent_tool_use_id) ??
            `tool:${m.parent_tool_use_id}`)
          : undefined;
      const item = key ? this.e.items.get(key) : undefined;
      if (!key || !item || item.done) return;
      // Only time, heartbeat or not: journaled as always, but no news of the turn, which stays
      // silent while nothing else is heard (types.ts `TurnEmitter.beat`, core silence.ts).
      this.e.beat(() => {
        this.e.update(key, {
          activity: {
            ...(item.detail.activity ?? toolActivity(m.tool_name)),
            elapsedMs: Math.round(m.elapsed_time_seconds * 1000),
          },
        });
        // An agent's progress says what it is doing (task_progress): the heartbeat only times it.
        if (!beat || !item.parts.has("progress"))
          this.e.snapshot(
            key,
            part("progress", "progress"),
            `Running · ${m.elapsed_time_seconds}s`,
          );
      });
    } else if (
      m.type === "system" &&
      [
        "task_started",
        "task_progress",
        "task_updated",
        "task_notification",
      ].includes(m.subtype)
    ) {
      let key =
        (m.subtype === "task_notification" && m.tool_use_id
          ? this.taskTools.get(m.tool_use_id)
          : undefined) ??
        this.tasks.get(m.task_id) ??
        (m.tool_use_id ? `tool:${m.tool_use_id}` : `task:${m.task_id}`);
      if (
        m.tool_use_id &&
        key.startsWith("task:") &&
        !this.e.items.has(`tool:${m.tool_use_id}`)
      ) {
        this.e.alias(key, `tool:${m.tool_use_id}`);
        key = `tool:${m.tool_use_id}`;
      }
      const previous = this.e.items.get(key);
      if (m.subtype === "task_started" && previous?.done) {
        const canonical = previous.detail.activity?.agentId ?? previous.id;
        const prior = key;
        key =
          m.tool_use_id && `tool:${m.tool_use_id}` !== prior
            ? `tool:${m.tool_use_id}`
            : `${key}:activation:${m.uuid ?? ++this.ordinal}`;
        this.e.start(
          key,
          "tool",
          m.description ?? m.subagent_type ?? previous.title,
          "",
          { itemId: m.tool_use_id ?? m.task_id },
          {
            ...previous.detail,
            activity: {
              kind: previous.detail.activity?.kind ?? "agent",
              ...(previous.detail.activity?.kind === "agent"
                ? { agentStatus: "running" as const }
                : {}),
              taskId: m.task_id,
              agentId: canonical,
              activationId: this.e.id(key),
            },
          },
        );
        if (previous.native.itemId)
          this.agentAliases.set(previous.native.itemId, key);
        for (const [alias, target] of this.agentAliases)
          if (target === prior) this.agentAliases.set(alias, key);
      }
      if (m.tool_use_id) this.agentAliases.set(m.tool_use_id, key);
      if (m.subtype !== "task_notification" || !this.tasks.has(m.task_id))
        this.tasks.set(m.task_id, key);
      if (m.subtype === "task_started" && m.tool_use_id)
        this.taskTools.set(m.tool_use_id, key);
      const seeded =
        this.known.get(`task:${m.task_id}`) ??
        (m.tool_use_id ? this.known.get(`tool:${m.tool_use_id}`) : undefined);
      const old = this.e.items.get(key);
      // A task reported without its start (an orphan of an earlier process)
      // brings no type: Claude Code's own id says it, "b" for a shell.
      const orphanShell =
        !old &&
        !seeded &&
        !m.task_type &&
        typeof m.task_id === "string" &&
        CLAUDE_SHELL_TASK_ID.test(m.task_id);
      const activity = {
        ...(old?.detail.activity ?? {}),
        kind:
          (m.task_type === "local_agent" || seeded?.kind === "agent"
            ? ("agent" as const)
            : old?.detail.activity?.kind) ??
          (m.task_type === "local_bash" ||
          seeded?.kind === "command" ||
          orphanShell
            ? ("command" as const)
            : ("agent" as const)),
        ...(orphanShell ? { background: true } : {}),
        taskId: m.task_id,
        ...(seeded ? { agentId: seeded.agentId } : {}),
        ...(m.task_type ? { taskType: m.task_type } : {}),
      };
      if (!old && m.subtype === "task_notification" && seeded?.activationId)
        // The outcome of an agent this turn never ran (it was sealed at a
        // restart or a failure): the end of its latest activation, said late.
        // Not a new activation, so not a new start.
        this.e.adopt(key, seeded.activationId, "tool", seeded.name, {
          activity: { ...activity, agentId: seeded.agentId },
        });
      else if (!old) {
        const known =
          this.known.get(`task:${m.task_id}`) ??
          (m.tool_use_id ? this.known.get(`tool:${m.tool_use_id}`) : undefined);
        this.e.start(
          key,
          "tool",
          // The description names the agent ("Subagent Alfa"); the type is a fallback.
          m.description ??
            known?.name ??
            m.subagent_type ??
            (orphanShell ? "Background command" : "Agent"),
          "",
          { itemId: m.tool_use_id ?? m.task_id },
          {
            ...this.lane(m),
            activity: {
              ...activity,
              agentStatus: "running",
              ...(known ? { agentId: known.agentId } : {}),
            },
          },
        );
      }
      this.e.update(key, {
        // A row opened by forwarded child output was named after the type;
        // task_started brings the description.
        ...(old &&
        m.subtype === "task_started" &&
        m.description &&
        old.title !== m.description
          ? { title: m.description }
          : {}),
        activity: {
          ...activity,
          // The initial flag arrives on task_started; a later move to the
          // background arrives as a patch. Depth counts nested spawns.
          ...(typeof m.is_backgrounded === "boolean"
            ? { background: m.is_backgrounded }
            : typeof m.patch?.is_backgrounded === "boolean"
              ? { background: m.patch.is_backgrounded }
              : {}),
          ...(typeof m.spawn_depth === "number"
            ? { depth: m.spawn_depth }
            : {}),
          ...(m.usage?.duration_ms !== undefined
            ? { durationMs: m.usage.duration_ms }
            : {}),
          ...(typeof m.usage?.total_tokens === "number"
            ? { tokens: m.usage.total_tokens }
            : {}),
        },
      });
      if (activity.kind === "agent") {
        const row = this.e.items.get(key)!;
        const agent: KnownAgent = {
          agentId: row.detail.activity?.agentId ?? row.id,
          name: m.description ?? seeded?.name ?? row.title,
          taskId: m.task_id,
          kind: "agent",
          toolUseIds: [
            ...new Set([
              ...(seeded?.toolUseIds ?? []),
              ...(m.tool_use_id ? [m.tool_use_id] : []),
            ]),
          ],
        };
        this.seed([agent]);
        // Forwarded child messages keep the ORIGINAL Agent tool id even when
        // SendMessage supplies a new id for this activation.
        if (this.tasks.get(m.task_id) === key)
          for (const id of agent.toolUseIds) this.agentAliases.set(id, key);
      }
      if (m.prompt) this.e.snapshot(key, part("prompt", "input"), m.prompt);
      if (m.summary ?? m.description ?? m.patch?.description)
        this.e.snapshot(
          key,
          part("progress", "progress"),
          m.summary ?? m.description ?? m.patch.description,
        );
      if (m.usage)
        this.e.snapshot(
          key,
          part("usage", "metadata", "json", "Agent usage"),
          json(m.usage),
        );
      if (m.subtype === "task_notification") {
        this.e.update(key, {
          activity: {
            ...activity,
            agentStatus:
              m.status === "stopped"
                ? "stopped"
                : m.status === "failed"
                  ? "failed"
                  : "completed",
            resolution: "provider",
          },
        });
        if (m.summary)
          this.e.snapshot(key, part("summary", "summary"), m.summary);
        this.e.complete(
          key,
          m.status === "stopped" ? "interrupted" : m.status === "failed",
        );
        // The end of the work is an event of its own in the caller's thread,
        // where the chat shows it: "Agente due: fine del lavoro".
        if (activity.kind === "agent") {
          const row = this.e.items.get(key);
          // A stopped agent may never send results for its in-flight tools.
          // Close only this activation's lane, as soon as its outcome arrives.
          for (const [childKey, child] of this.e.items)
            if (
              !child.done &&
              child.detail.activity?.kind !== "agent" &&
              child.detail.agent?.activationId === row?.id
            )
              this.e.complete(
                childKey,
                m.status === "failed"
                  ? true
                  : m.status === "stopped" || child.kind === "tool"
                    ? "interrupted"
                    : false,
              );
          const finished = `${key}:finished:${m.uuid ?? ++this.ordinal}`;
          this.e.start(
            finished,
            "tool",
            row?.title ?? m.subagent_type ?? "Agent",
            "",
            { itemId: m.tool_use_id ?? m.task_id },
            {
              ...(row?.detail.agent ? { agent: row.detail.agent } : {}),
              ...(row?.detail.parentItemId
                ? { parentItemId: row.detail.parentItemId }
                : {}),
              activity: {
                kind: "tool",
                collaboration: { operation: "finished" },
                agentId: row?.detail.activity?.agentId ?? row?.id,
                agentStatus:
                  m.status === "stopped"
                    ? "stopped"
                    : m.status === "failed"
                      ? "failed"
                      : "completed",
              },
            },
          );
          this.e.complete(finished);
        }
      }
      // task_updated's terminal-looking status precedes task_notification in the SDK.
    } else if (m.type === "tool_use_summary") {
      for (const id of m.preceding_tool_use_ids ?? []) {
        const key = `tool:${id}`;
        this.e.snapshot(
          key,
          part("summary", "summary"),
          String(m.summary ?? ""),
        );
      }
    } else if (
      m.type === "system" &&
      ["compact_boundary", "status"].includes(m.subtype)
    ) {
      if (m.subtype === "status" && m.status !== "compacting") return;
      const detail = this.lane(m),
        scope = detail.parentItemId ?? "root";
      let key = this.compactions.get(scope);
      if (!key || this.e.items.get(key)?.done) {
        key = `compaction:${scope}:${++this.ordinal}`;
        this.compactions.set(scope, key);
      }
      this.e.start(
        key,
        "tool",
        "Context compaction",
        "",
        {},
        { ...detail, activity: { kind: "compaction" } },
      );
      if (m.compact_metadata)
        this.e.snapshot(
          key,
          part("details", "metadata", "json"),
          json(m.compact_metadata),
        );
      if (m.subtype === "compact_boundary") this.e.complete(key);
    } else if (m.type === "result") {
      this.resultSeen = true;
      if (m.is_error || m.subtype !== "success")
        throw new ProviderFailure(
          claudeFailure(m, {
            assistantError: this.assistantError?.error,
            synthetic: this.assistantError?.synthetic,
            limits: this.limits(),
            credential: this.credential?.(this.keySource),
          }),
          // The transcript ends at the failure only when nothing is pending.
          this.boundary && this.boundary === this.lastAssistantUuid
            ? { kind: "claude-assistant", id: this.boundary }
            : undefined,
        );
      if (this.lastAssistantUuid)
        this.e.nativeTurn(
          { assistantMessageId: this.lastAssistantUuid },
          { kind: "claude-assistant", id: this.lastAssistantUuid },
        );
    } else if (
      m.type === "system" &&
      ["api_retry", "local_command_output"].includes(m.subtype)
    ) {
      const key = `notice:${++this.ordinal}`;
      this.e.start(
        key,
        "notice",
        m.subtype,
        outputText(m.content ?? m.error ?? m),
        {},
        { activity: { kind: "notice" } },
      );
      this.e.complete(key);
    }
  }
}

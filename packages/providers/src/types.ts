import { createHash, randomUUID } from "node:crypto";
import { replyImages } from "./reply-images";
import {
  MAX_ITEM_LENGTH,
  type Approval,
  type PermissionMode,
  type TurnMode,
  type ConversationGoal,
  type Answers,
  type Attachment,
  type Event,
  type ItemKind,
  type Provider,
  type Session,
  type NativeReferences,
  type Turn,
  MAX_PARTS,
  MAX_ITEM_MEDIA,
  type MediaRef,
  type PartDescriptor,
  type ItemDetail,
  type ContextObservation,
  isVisualTool,
  isAppOrWalletTool,
  isToolsGateCall,
  toolsGateActivity,
  toolsGateCall,
  ToolsGateInput,
  visualOfResult,
  type Activity,
  type VisualRef,
} from "@cadrega/contracts";
import { scrubSecrets } from "../../shared/src/secrets";
/**
 * The text a turn holds open at once, in characters (UTF-16 units), over all its items: what the
 * emitter keeps until an item completes. The engine lets as much of it wait for the archive
 * without meeting a chat's pending bound (engine.ts `CHAT_PENDING_BYTES`).
 */
export const MAX_ACTIVE_TEXT = 32_000_000;
/**
 * Why the native session a turn was to resume is gone for good (D5): its resume answer is larger
 * than Cadrega reads, or the provider no longer has it. Nothing else ever counts as lost.
 */
export type SessionLostReason = "frame_too_large" | "not_found";
/** What `ProviderContext.sessionLost` is told. */
export interface SessionLostDetail {
  reason: SessionLostReason;
  /** The native call that failed: `thread/resume`, `sdk.resume`, `session/resume`, `session/load`, `GET /session/:id`. */
  method: string;
  /** `frame_too_large`: the answer's size and what Cadrega reads, in bytes. */
  bytes?: number;
  limit?: number;
  /**
   * The provider's own words, on one line, at most `SESSION_LOST_SAID` code points, keys and tokens
   * already masked (`scrubSecrets`). Only for `not_found`.
   */
  said?: string;
}
/** The core's word on a lost session: the turn goes on in a fresh one. */
export interface SessionLostRecovery {
  /** The instruction the fresh native session starts with, in place of `ProviderContext.instruction`. */
  instruction: string;
  /**
   * What takes the place of `ProviderContext.bridgePrefix` at the head of `text` (`sessionLostText`):
   * the old bridge is cut, never kept beside the new one. `""` drops it; undefined leaves `text` as it was.
   */
  textPrefix?: string;
}
/** The longest `SessionLostDetail.said`, in code points. */
export const SESSION_LOST_SAID = 300;
/** The provider's words for `SessionLostDetail.said`: one line, masked, bounded. */
export function sessionLostSaid(said: string): string {
  const line = scrubSecrets(said).replace(/\s+/g, " ").trim();
  const points = Array.from(line);
  return points.length > SESSION_LOST_SAID ? points.slice(0, SESSION_LOST_SAID - 1).join("") + "…" : line;
}
/**
 * The turn's one question about a lost session (`ProviderContext.sessionLost`): asked at most once,
 * whatever the adapter meets after, so a fresh session that fails in turn never loops. Without
 * `sessionLost` an oversized answer still reaches the older `sessionUnreadable`; a `not_found`
 * never does (its notice speaks of sizes). Undefined: the resume's failure stands.
 */
export function sessionLostAsker(
  c: Pick<ProviderContext, "sessionLost" | "sessionUnreadable" | "signal">,
): (detail: SessionLostDetail) => SessionLostRecovery | undefined {
  let asked = false;
  return (detail) => {
    if (asked || c.signal.aborted) return undefined;
    asked = true;
    const told: SessionLostDetail = { ...detail, ...(detail.said !== undefined ? { said: sessionLostSaid(detail.said) } : {}) };
    if (c.sessionLost) return c.sessionLost(told);
    if (told.reason !== "frame_too_large" || !c.sessionUnreadable || told.bytes === undefined || told.limit === undefined) return undefined;
    const answer = c.sessionUnreadable({ method: told.method, bytes: told.bytes, limit: told.limit });
    return answer ? { instruction: answer.instruction } : undefined;
  };
}
/** `text` without the head the core wrote for the model alone (`bridgePrefix`): the person's own words, and what follows them. */
export function turnWords(c: Pick<ProviderContext, "text" | "bridgePrefix">): string {
  return c.bridgePrefix && c.text.startsWith(c.bridgePrefix) ? c.text.slice(c.bridgePrefix.length) : c.text;
}
/** The turn's text for the fresh session that replaces a lost one: the new bridge in place of the old. */
export function sessionLostText(c: Pick<ProviderContext, "text" | "bridgePrefix">, recovery: SessionLostRecovery): string {
  return recovery.textPrefix === undefined ? c.text : recovery.textPrefix + turnWords(c);
}
/**
 * The turn as the fresh session sees it: no session to resume, the core's instruction and text, and
 * nothing more to ask (the question was the turn's only one).
 */
export function sessionLostContext(c: ProviderContext, recovery: SessionLostRecovery): ProviderContext {
  return {
    ...c,
    session: null,
    runtime: undefined,
    instruction: recovery.instruction,
    text: sessionLostText(c, recovery),
    bridgePrefix: recovery.textPrefix ?? c.bridgePrefix,
    sessionLost: undefined,
    sessionUnreadable: undefined,
  };
}
export type GoalChange = { objective?: string; status?: "active" | "paused" | "complete" };
export interface GoalControl {
  setGoal(change: GoalChange): Promise<ConversationGoal>;
  clearGoal(): Promise<void>;
}
export interface ProviderContext {
  /** The person's goal, without history bridges or other context. */
  goalObjective?: () => string | undefined;
  /** A fresh /goal on a thread whose previous native goal still exists. */
  replaceGoal?: boolean;
  goalUpdated?: (goal: ConversationGoal | null) => void;
  registerGoalControl?: (control: GoalControl) => () => void;
  codexLaunch?: import("./codex-instance").CodexLaunch;
  claudeLaunch?: import("./claude-instance").ClaudeLaunch;
  /** Enables the simplified Bot interaction capabilities for this turn. */
  bot?: boolean;
  /**
   * This turn is a JOB's, entrusted by another Computer (delivery 4, point 1): its session inherits
   * nothing of this Mac's owner's provider settings (job-session.ts). Only an adapter that can keep
   * that is ever given one (core/jobs.ts `jobRunner`): today Claude and the diagnostic provider.
   * `memory`: the folder of THIS job's own the core made for the provider's memory (29 Nov, the third
   * security reading), never the person's; none made, a Claude job does not start.
   */
  job?: { memory?: string };
  browser?: import("../../contracts/src/browser").BrowserRunAccess;
  /** The canvas artifacts' MCP authority for this run. */
  canvas?: { url: string; token: string };
  /**
   * The input of a show_widget or canvas_show call as it streams, whole each
   * time, then null when the call ends: the core draws the page while the agent
   * writes it, on a channel of its own (packages/core/src/widget-stream.ts).
   */
  visualStream?: (itemId: string, input: string | null) => void;
  /**
   * The visual the core showed for a call with this input, for a provider that
   * does not hand the tool's result back (Antigravity's ACP reports a title).
   */
  visualOf?: (input: string) => VisualRef | undefined;
  /** The page of a Wallet tool this activity called, if it has one (docs/apps.md). */
  appCallOf?: (activity: string) => VisualRef | undefined;
  /** Messages to the person's other Bots; the token names this conversation as the sender. */
  bots?: { url: string; token: string };
  /** The cadrega_orchestra MCP tools: chats this session's agent may start (docs/orchestra.md). */
  orchestra?: { url: string; token: string };
  /**
   * The cadrega_computers MCP tools (delivery 4): work this session's agent may entrust to another
   * Computer paired through Connect. Never a group's, never a job's from afar.
   */
  computers?: { url: string; token: string };
  /** The chat's pull requests (cadrega_pull_requests): the token names this chat. */
  pullRequests?: { url: string; token: string };
  /** Chats of other apps brought into Cadrega (cadrega_import, docs/import.md): the person's own chats only. */
  imports?: { url: string; token: string };
  /** This Mac's iOS Simulators and USB iPhones (cadrega_devices): only while Dispositivo and its agent access are on. */
  devices?: { url: string; token: string };
  /**
   * Session-scoped cadrega_turn access. The core offers a provider-specific subset of
   * turn plans, durable goals and non-blocking questions while the plan app is on.
   */
  turn?: { url: string; token: string };
  /**
   * The person's Wallet (docs/wallet.md): loopback servers and one token for this
   * session. It lasts as long as the session, so unlike the rest it needs no bridge.
   */
  wallet?: import("@cadrega/contracts").WalletRunAccess;
  conversationId: string;
  runId: string;
  turnId: string;
  provider: Provider;
  cwd: string;
  model: string;
  effort?: string;
  fastTier?: string;
  modes?: TurnMode[];
  permissionMode?: PermissionMode;
  permissionsReady?(mode: PermissionMode): void;
  /** Return false when a native process restart (the next turn) is required. */
  registerPermissionControl?(
    set: (mode: PermissionMode) => Promise<boolean>,
  ): () => void;
  attachments?: ResolvedAttachment[];
  /** The attachment store: Claude reads the files there without asking. */
  attachmentsRoot?: string;
  /** Keeps the images agents read and make, beside the attachments. */
  media?: MediaSink;
  text: string;
  /**
   * The head of `text` the core wrote for the model alone, before the person's words (the session
   * bridge): `text` starts with it, and nothing else is ever cut from `text` for it. Only a fresh
   * session that replaces a lost one changes it: `SessionLostRecovery.textPrefix` takes its place
   * (`sessionLostText`), so the turn never carries two bridges. Absent: `text` has no such head.
   */
  bridgePrefix?: string;
  instruction: string;
  session: Session | null;
  /**
   * `session` cannot be resumed, for good (D5): its resume answer is larger than Cadrega reads
   * (`frame_too_large`, json-rpc.ts `ProviderFrameTooLarge`), or the provider says definitively
   * that it no longer has it (`not_found`: deleted, moved, another account's home). Never asked
   * for auth, network, quota, rate limits, an unknown model or any other refusal; never once the
   * turn's model has spoken; at most once a turn (`sessionLostAsker`). The core may let the turn
   * go on in a fresh native session: it has then said so on the chat, binds the fresh session's id
   * as the next generation, and answers with the instruction that session starts with and,
   * optionally, the bridge that replaces `bridgePrefix`. Undefined: the resume's failure stands.
   */
  sessionLost?: (detail: SessionLostDetail) => SessionLostRecovery | undefined;
  /**
   * @deprecated The `frame_too_large` half of `sessionLost`, kept while the core still passes it:
   * asked only when `sessionLost` is absent, and only for an oversized resume answer
   * (docs/limits.md › «Frame dei provider»). Undefined: the resume's failure stands.
   */
  sessionUnreadable?: (detail: { method: string; bytes: number; limit: number }) => { instruction: string } | undefined;
  /** A live session of this conversation to attach to instead of starting one. */
  runtime?: SessionRuntime;
  /** A turn the session opened by itself: no prompt is sent. */
  continuation?: boolean;
  /** Agents the session still runs, for identity across turns. */
  agents?: KnownAgent[];
  /** Hands the session back to the core at turn end instead of closing it. */
  keepRuntime?(runtime: SessionRuntime): void;
  signal: AbortSignal;
  env: Record<string, string>;
  /**
   * `how`, given only with a beat (`TurnEmitter.beat`): the event only re-times a running tool or
   * agent. Journaled and streamed as any event; the core does not count it as the run heard
   * (packages/core/src/silence.ts).
   */
  emit(event: Event, how?: EmitHow): void;
  /** The account's subscription windows moved during the turn (sparse). Never journaled. */
  usage?(update: import("./usage").LimitsUpdate): void;
  registerContextReader?(read: () => Promise<void>): () => void;
  registerSteer?(send: (input: SteerInput) => Promise<SteerResult>): () => void;
  /** Withdraw or hurry the steered messages the provider still holds. */
  registerInputControl?(control: InputControl): () => void;
  /**
   * What became of a steered message the provider holds: queued (it waits and
   * can be withdrawn or hurried), seen (the model took it), withdrawn (taken
   * back by the person), dropped (it will never reach the model: the run
   * ended, or the provider refused it).
   */
  inputState?(
    id: string,
    state: "queued" | "seen" | "withdrawn" | "dropped",
    at: number,
  ): void;
  /** This run hosts a realtime voice session from its start: no prompt is sent. */
  voice?: VoiceStart;
  /** The session can take a voice session during this run (Codex only). */
  registerVoice?(control: VoiceControl): () => void;
  /** What happened to the voice session, for the conversation's state. */
  voiceEvent?(event: VoiceEvent): void;
  /** Stops one agent or background task by its native identity; false when nothing to stop was found. */
  registerExecutionControl?(
    stop: (native: { taskId?: string; threadId?: string }) => Promise<boolean>,
  ): () => void;
  approve(
    request: Omit<Approval, "id" | "conversationId" | "runId">,
    signal?: AbortSignal,
  ): Promise<{
    allow: boolean;
    answers?: Answers;
    optionId?: string;
    interrupted?: boolean;
  }>;
}
/** An agent the provider session already runs, so a later turn keeps its identity. */
export interface KnownAgent {
  agentId: string;
  name: string;
  taskId?: string;
  toolUseIds: string[];
  /** A background command keeps its classification when it reports later. */
  kind?: "agent" | "command";
  /** Codex: the child thread this agent runs in. */
  nativeThreadId?: string;
  /** The row of its latest activation, in an earlier turn: a late outcome updates it. */
  activationId?: string;
}
/**
 * A provider session that outlives the turn which started it, because agents or
 * background work of that session are still running. The core keeps it, opens a
 * continuation turn when it speaks again, and closes it explicitly.
 */
export interface SessionRuntime {
  goalControl?: GoalControl;
  /**
   * Provider, workspace, model and policy, as the session itself writes them. The
   * core attaches a turn by the key it computed when it kept the session, not by
   * this one: the two were written differently and never met for a chat started by
   * Orchestra (engine `runtimes`, 2026-11-14).
   */
  key: string;
  /**
   * Why the session asked for a turn of its own, since a turn last held it: an
   * agent or a background task reported ("report"), its background work asks
   * something only a turn can give, a tool of Cadrega or a permission
   * ("request"), or it worked on by itself ("work"). The core says it in plain
   * words: on 2026-11-14 «un agente in background ha riportato il suo esito»
   * was said when no agent had reported anything.
   */
  wakeCause?(): "report" | "request" | "work" | undefined;
  /**
   * The chat's permissions changed while the session was kept: the session
   * takes the new mode alive, or says it cannot (false), and the core retires
   * it. Never wider than it was launched with.
   */
  setPermissionMode?(mode: import("@cadrega/contracts").PermissionMode): Promise<boolean>;
  /**
   * The chat's model, effort or Fast changed on the same account while the session was kept
   * with work in background: the session tries to take them alive, and answers what it is on
   * after the attempt, or undefined when that is not known. The core never presumes: the
   * turn's line comes from what the provider reports. Its work is never ended for a model
   * (docs/settings.md › «Modello della chat»).
   */
  setModel?(selection: { model: string; effort?: string; fast?: boolean }): Promise<{ model: string; effort: string } | undefined>;
  liveTasks(): number;
  stopTask(taskId: string): Promise<void>;
  close(): Promise<void>;
  onContinuation?: () => void;
  onExit?: (error?: Error) => void;
  /** True when the session already spoke with nobody attached: the core opens a turn at once. */
  pendingActivity?(): boolean;
}
/** An attachment on disk. `inline` is the provider-sized copy of an image
 * the renderer derived when the original is too large to send as pixels. */
export type ResolvedAttachment = Attachment & {
  path: string;
  inline?: { path: string; type: string; size: number };
};
/** An image kept as the chat's own file: an attachment with its pixel size.
 * `attached` when it is the person's attachment, read back by the agent. */
export type KeptImage = Attachment & {
  width: number;
  height: number;
  attached?: boolean;
};
/** A sink may validate bytes synchronously, but a successful reference must
 * identify a fully written file. Provider adapters drain pending media at turn end. */
export type MediaResult = KeptImage | null | Promise<KeptImage | null>;
export interface MediaSink {
  bytes(data: Buffer, name: string, path?: string): MediaResult;
  file(path: string): MediaResult;
  /** Keeps an image under the id given: the same id finds the same image (imported chats). */
  keepAs?(id: string, data: Buffer, name: string): MediaResult;
}
export interface SteerInput {
  id: string;
  text: string;
  attachments: ResolvedAttachment[];
}
export interface SteerResult {
  delivery: "provider" | "input_channel";
  /** The provider queued it and will report when it takes it (`inputState`). */
  awaiting?: boolean;
}
/** A steered message the provider holds: withdraw it, or send it now. False: it was already taken. */
export interface InputControl {
  withdraw(id: string): Promise<boolean>;
  now(id: string): Promise<boolean>;
}
/** A realtime voice session asked of the provider session (WebRTC offer in, answer out). */
export interface VoiceStart {
  sdp: string;
  voice?: string;
  /** Developer instructions for the voice model when the session starts. */
  instructions?: string;
}
export interface VoiceControl {
  start(params: VoiceStart): Promise<{ sdp: string }>;
  stop(): Promise<void>;
  text(text: string): Promise<void>;
  /** The effort of the turns the voice hands to the session from now on. */
  effort(effort: string): Promise<void>;
}
export type VoiceEvent =
  | { type: "sdp"; sdp: string }
  | { type: "active" }
  | { type: "closed"; reason?: string }
  | { type: "error"; message: string }
  | { type: "transcript"; role: "user" | "assistant"; text: string };
/** A proven pre-delivery rejection; other failures leave delivery unconfirmed. */
export class SteerUnavailable extends Error {
  /**
   * @param closing The turn is ending well and nobody is left to read this:
   * the message can open the next turn once the run has closed.
   */
  constructor(
    message: string,
    readonly closing = false,
  ) {
    super(message);
  }
}
export class ProviderInterrupted extends Error {}
export type Adapter = (context: ProviderContext) => Promise<void>;
interface EmittedPart {
  descriptor: PartDescriptor;
  text: string;
  revision: number;
  length: number;
  authoritative?: boolean;
  carry?: string;
  /** Fingerprint of the text released at completion: a late snapshot equal to it is not rewritten. */
  digest?: string;
}
const digest = (text: string) =>
  createHash("sha256").update(text).digest("base64");
/** Streamed prose or thought: the provider's final snapshot may still revise it after the block closed. */
const isBody = (item: EmittedItem, descriptor: PartDescriptor) =>
  (item.kind === "assistant" || item.kind === "reasoning") &&
  (descriptor.kind === "text" || descriptor.kind === "reasoning");
interface EmittedItem {
  id: string;
  text: string;
  kind: ItemKind;
  title: string;
  done: boolean;
  interrupted?: boolean;
  detail: ItemDetail;
  native: NativeReferences;
  parts: Map<string, EmittedPart>;
  /** The native blocks whose images are already kept: a repeated snapshot adds none. */
  media?: Set<string>;
  /** A row of an earlier turn this one reports on: metadata updates only, no parts. */
  adopted?: boolean;
  /**
   * A call of the tools gate's `call` (visual.ts `isToolsGateCall`): its input as it is read, its
   * activity as the provider reported it, and the call it makes once its input names it. The
   * item's activity then reads as that call, whatever the provider reports again (`update`).
   */
  gate?: { input?: ToolsGateInput; own?: Activity; call?: { server: string; tool: string } };
}
/** How an event is emitted, beside it (`ProviderContext.emit`). */
export interface EmitHow {
  /** It only re-times a running tool or agent: no news (packages/core/src/silence.ts). */
  beat?: true;
}
const BEAT: EmitHow = Object.freeze({ beat: true as const });
export class TurnEmitter {
  contextEpoch = 0;
  /** Set while `beat` runs. */
  private beating = false;
  private effectiveModel: string | null = null;
  private retained = 0;
  private native: NativeReferences = {};
  private reserved = new Map<string, string>();
  private sealed = false;
  readonly items = new Map<string, EmittedItem>();
  constructor(private context: ProviderContext) {}
  /**
   * What `fn` emits only re-times a running tool or agent: a provider's progress beat (Claude's
   * tool_progress, its 30 s heartbeat of an Agent call), elapsed time and its «Running · Ns» line.
   * Journaled and streamed exactly as any event, but no news: a turn that only beats stays silent
   * (packages/core/src/silence.ts). Whatever else is emitted counts.
   */
  beat(fn: () => void) {
    const was = this.beating;
    this.beating = true;
    try {
      fn();
    } finally {
      this.beating = was;
    }
  }
  /** Every event of the emitter leaves here; the second argument only with a beat. */
  private send(event: Event) {
    if (this.beating) this.context.emit(event, BEAT);
    else this.context.emit(event);
  }
  phase(phase: "working" | "waiting_for_agents") {
    if (!this.sealed)
      this.send({
        type: "turn.phase",
        conversationId: this.context.conversationId,
        turnId: this.context.turnId,
        phase,
      });
  }
  id(key: string) {
    let id = this.reserved.get(key);
    if (!id) {
      if (this.reserved.size >= 10000)
        throw new Error("Provider exceeded 10,000 activities in one turn");
      this.reserved.set(key, (id = randomUUID()));
    }
    return id;
  }
  /**
   * The lane of the activity a provider request refers to, by its native
   * identity: a child's approval or question belongs to the child's scope.
   */
  owner(native: NativeReferences): ItemDetail {
    if (!native.itemId) return {};
    for (const item of this.items.values())
      if (
        item.native.itemId === native.itemId &&
        (!native.threadId ||
          !item.native.threadId ||
          item.native.threadId === native.threadId) &&
        item.detail.activity?.kind !== "approval"
      )
        return {
          ...(item.detail.agent ? { agent: item.detail.agent } : {}),
          ...(item.detail.parentItemId
            ? { parentItemId: item.detail.parentItemId }
            : {}),
        };
    return {};
  }
  /**
   * A finished row of an earlier turn, by its id: this turn may update its
   * metadata (a late outcome) without starting, completing or writing parts.
   */
  adopt(key: string, id: string, kind: ItemKind, title: string, detail: ItemDetail) {
    if (this.sealed || this.items.has(key)) return;
    this.items.set(key, {
      id,
      text: "",
      kind,
      title: title.slice(0, 512),
      done: true,
      adopted: true,
      detail,
      native: {},
      parts: new Map(),
    });
    this.reserved.set(key, id);
  }
  alias(from: string, to: string) {
    const item = this.items.get(from);
    if (!item || this.items.has(to) || from === to) return;
    this.items.delete(from);
    this.items.set(to, item);
    this.reserved.set(to, item.id);
  }
  start(
    key: string,
    kind: ItemKind,
    title: string,
    text = "",
    native: NativeReferences = {},
    detail: ItemDetail = {},
  ) {
    const previous = this.items.get(key);
    if (this.sealed) return previous;
    if (previous) {
      this.update(key, { ...(title ? { title } : {}), native, ...detail });
      return previous;
    }
    const item: EmittedItem = {
      id: this.id(key),
      text: "",
      kind,
      title: title.slice(0, 512),
      done: false,
      detail,
      native: {
        sessionId: this.native.sessionId,
        threadId: this.native.threadId,
        turnId: this.native.turnId,
        ...native,
      },
      parts: new Map(),
    };
    this.items.set(key, item);
    // A call through the gate is the call it makes, once its input names it (`input`).
    if (isToolsGateCall(detail.activity))
      item.gate = { input: new ToolsGateInput(), own: detail.activity };
    // A visual tool's page is asked for as soon as its item shows: its stream is announced here,
    // before the item is, so the core makes a stream only for a name it was given (widget-stream.ts).
    if (isVisualTool(detail.activity)) this.context.visualStream?.(item.id, "");
    if (
      detail.activity?.kind === "compaction" &&
      !detail.agent &&
      !detail.parentItemId
    )
      this.invalidateContext();
    const c = this.context;
    this.send({
      type: "item.start",
      item: {
        id: item.id,
        conversationId: c.conversationId,
        runId: c.runId,
        turnId: c.turnId,
        native: {
          sessionId: this.native.sessionId,
          threadId: this.native.threadId,
          turnId: this.native.turnId,
          ...native,
        },
        ...detail,
        kind,
        title: item.title,
        text: "",
        provider: c.provider,
        status: "running",
      },
    });
    if (text) this.delta(key, text);
    return item;
  }
  update(
    key: string,
    patch: ItemDetail & { title?: string; native?: NativeReferences },
  ) {
    const item = this.items.get(key);
    if (!item || this.sealed) return;
    patch = JSON.parse(JSON.stringify(patch));
    const { native: patchNative, title: patchTitle, ...detailPatch } = patch;
    const nextDetail = {
      ...item.detail,
      ...detailPatch,
      ...(patch.activity
        ? { activity: { ...item.detail.activity, ...patch.activity } }
        : {}),
      ...(patch.agent
        ? { agent: { ...item.detail.agent, ...patch.agent } }
        : {}),
    };
    // A call through the gate reads as the call it makes, whatever the provider reports again: by
    // the activity it tells, which may name no server and so not undo the one read (Mistral Vibe's
    // mcp_cadrega_tools.call), and by the activity that results.
    const told = patch.activity;
    let resolvedByCaller = false;
    if (
      told &&
      (isToolsGateCall({ ...told, kind: told.kind ?? "mcp" }) || isToolsGateCall(nextDetail.activity))
    ) {
      const call = item.gate?.call;
      const read = call && toolsGateActivity(nextDetail.activity, call);
      if (read) nextDetail.activity = read;
      else item.gate ??= { input: new ToolsGateInput(), own: nextDetail.activity };
    } else if (told && item.gate && !item.gate.call) {
      // The normalizer itself resolved the gate call into the inner tool's activity (and will
      // snapshot the inner tool's own input): stop parsing input as the gate's wrapper.
      resolvedByCaller = true;
    }
    const native = { ...item.native, ...patchNative };
    const title = patchTitle?.slice(0, 512) ?? item.title;
    if (
      JSON.stringify(nextDetail) === JSON.stringify(item.detail) &&
      JSON.stringify(native) === JSON.stringify(item.native) &&
      title === item.title
    )
      return;
    if (Buffer.byteLength(JSON.stringify(nextDetail)) > 32000)
      throw new Error("Activity metadata exceeded its budget");
    if (resolvedByCaller) item.gate = undefined;
    // A page's stream is announced before the item reads as its tool: the core makes one only
    // for a name it was given (widget-stream.ts). A call that turns out not to show one ends it.
    if (!item.done) {
      const was = isVisualTool(item.detail.activity),
        page = isVisualTool(nextDetail.activity);
      if (page && !was) this.context.visualStream?.(item.id, "");
      if (was && !page) this.context.visualStream?.(item.id, null);
    }
    item.detail = nextDetail;
    item.native = native;
    item.title = title;
    this.send({
      type: "item.update",
      conversationId: this.context.conversationId,
      itemId: item.id,
      patch: { ...nextDetail, native, title },
    });
  }
  private pendingMedia = new Set<Promise<void>>();
  private reply?: { key: string; text: string };
  private generated?: Set<EmittedItem>;
  // Keep at most one bounded answer past complete(), including a late corrected snapshot.
  private rememberReply(key: string, item: EmittedItem) {
    if (!this.context.media || this.context.job || item.kind !== "assistant" || item.detail.agent || item.detail.parentItemId) return;
    this.reply = item.text.length <= 65_536 && item.text.includes("![") ? { key, text: item.text } : undefined;
  }
  async flushMedia() {
    await Promise.all([...this.pendingMedia]);
    const reply = this.reply;
    this.reply = undefined;
    if (!reply || this.sealed || this.context.signal.aborted) return;
    const item = this.items.get(reply.key);
    if (!item || item.detail.responsePhase === "commentary") return;
    // Tools have drained: an exact path can reuse their saved picture, even outside the project.
    const media = await replyImages(this.context, reply.text, this.items.values()).catch(() => []);
    if (!media.length || this.context.signal.aborted) return;
    this.addReplyMedia(reply.key, media);
  }
  private addReplyMedia(key: string, extra: MediaRef[]) {
    const detail = this.items.get(key)!.detail;
    const all = [...(detail.media ?? []), ...extra].slice(0, MAX_ITEM_MEDIA);
    if (Buffer.byteLength(JSON.stringify({ ...detail, media: all })) <= 32_000) this.update(key, { media: all });
  }
  /** A generation is a result for the person, even when the provider sends no prose.
   * Reuse the saved ids on the answer after it, leaving the model's words intact. */
  private finishGenerated() {
    if (!this.generated?.size || this.context.job || this.context.signal.aborted) return;
    const images = new Map<string, MediaRef>();
    let answer: string | undefined;
    for (const [key, item] of this.items) {
      if (item.detail.agent || item.detail.parentItemId || item.adopted || item.interrupted) continue;
      if (item.kind === "assistant" && item.detail.responsePhase !== "commentary") answer = key;
      if (!this.generated.has(item)) continue;
      for (const file of item.detail.media ?? []) {
        if (file.action !== "generated") continue;
        images.set(file.id, file);
        answer = undefined;
      }
    }
    if (answer !== undefined) {
      for (const shown of this.items.get(answer)!.detail.media ?? []) images.delete(shown.id);
      if (images.size) this.addReplyMedia(answer, [...images.values()]);
    } else if (images.size && this.reserved.size < 10_000) {
      const key = randomUUID();
      this.start(key, "assistant", "", "", {}, { responsePhase: "final", media: [...images.values()].slice(0, MAX_ITEM_MEDIA) });
      this.complete(key);
    }
  }
  /** Deduplicates immediately; publishes only committed files, in source order. */
  media(key: string, images: { block: string; keep: (sink: MediaSink) => MediaResult }[], action: MediaRef["action"]) {
    const item = this.items.get(key), sink = this.context.media;
    if (!item || this.sealed || !sink) return false;
    const seen = (item.media ??= new Set<string>());
    const jobs: Array<{ block: string; result: Promise<KeptImage | null> }> = [];
    for (const image of images) {
      if (seen.has(image.block)) continue;
      if (seen.size >= MAX_ITEM_MEDIA) break;
      try {
        const result = image.keep(sink);
        if (!result) continue;
        seen.add(image.block);
        // Observe rejection immediately, including when another image takes longer.
        const observed = Promise.resolve(result);
        void observed.catch(() => {});
        jobs.push({ block: image.block, result: observed });
      } catch (error) { this.mediaError(key, error); }
    }
    if (jobs.length) {
      if (action === "generated" && item.kind === "tool") (this.generated ??= new Set()).add(item);
      const work = (async () => {
        for (const job of jobs) {
          try {
            const kept = await job.result;
            if (!kept) { seen.delete(job.block); continue; }
            const { attached, ...file } = kept;
            this.update(key, { media: [...(item.detail.media ?? []), { ...file, origin: attached ? "user" : "agent", action }] });
          } catch (error) {
            seen.delete(job.block);
            this.mediaError(key, error);
          }
        }
      })();
      this.pendingMedia.add(work);
      void work.then(() => this.pendingMedia.delete(work), () => this.pendingMedia.delete(work));
    }
    return seen.size > 0;
  }
  private mediaError(key: string, error: unknown) {
    const notice = `${key}:media-error:${randomUUID()}`;
    this.start(notice, "notice", "Image could not be saved", error instanceof Error ? error.message : String(error));
    this.complete(notice, true);
  }
  descriptor(key: string): PartDescriptor {
    const kind = this.items.get(key)?.kind;
    return {
      id: "body",
      kind:
        kind === "tool"
          ? "output"
          : kind === "reasoning"
            ? "reasoning"
            : "text",
      format: "text",
    };
  }
  delta(key: string, text: string) {
    this.partDelta(key, this.descriptor(key), text);
  }
  final(key: string, text: string) {
    this.snapshot(key, this.descriptor(key), text);
  }
  partDelta(key: string, descriptor: PartDescriptor, text: string) {
    const item = this.items.get(key);
    if (!item || item.done || this.sealed) return;
    let p = item.parts.get(descriptor.id);
    if (!p) {
      if (item.parts.size >= MAX_PARTS) throw new Error("Too many item parts");
      p = { descriptor, text: "", revision: 0, length: 0 };
      item.parts.set(descriptor.id, p);
    }
    text = (p.carry ?? "") + text;
    p.carry = "";
    p.authoritative = false;
    const last = text.charCodeAt(text.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) {
      p.carry = text.slice(-1);
      text = text.slice(0, -1);
    }
    this.write(key, descriptor, text, "append");
  }
  snapshot(key: string, descriptor: PartDescriptor, text: string) {
    const item = this.items.get(key);
    if (!item || this.sealed || item.adopted) return;
    const old = item.parts.get(descriptor.id);
    // Full tool input or a summary may arrive after its result, and a block closed at
    // the end of its stream may still receive its authoritative text; hydrate once,
    // without reopening the activity or accepting late output/progress.
    if (item.done) {
      // Cancellation is a hard boundary for parts, including late task summaries.
      // Metadata can still report the provider's outcome without reopening output.
      if (item.interrupted) return;
      const body = isBody(item, descriptor);
      if (
        (!["input", "summary"].includes(descriptor.kind) && !body) ||
        old?.authoritative
      )
        return;
      if (body && (old ? old.digest === digest(text) : !text)) {
        if (old) old.authoritative = true;
        return;
      }
      this.write(key, descriptor, text, "replace", true);
      const current = item.parts.get(descriptor.id);
      if (current) current.authoritative = true;
      return;
    }
    if (old) old.carry = "";
    if (old?.text !== text) {
      if (old && text.startsWith(old.text))
        this.write(key, descriptor, text.slice(old.text.length), "append");
      else this.write(key, descriptor, text, "replace");
    }
    const current = item.parts.get(descriptor.id);
    if (current) current.authoritative = true;
  }
  private write(
    key: string,
    descriptor: PartDescriptor,
    text: string,
    operation: "append" | "replace",
    hydrate = false,
  ) {
    const item = this.items.get(key);
    if (
      !item ||
      this.sealed ||
      (item.done && !hydrate) ||
      (operation === "append" && !text)
    )
      return;
    let part = item.parts.get(descriptor.id);
    if (!part) {
      if (item.parts.size >= MAX_PARTS) throw new Error("Too many item parts");
      part = { descriptor, text: "", revision: 0, length: 0 };
      item.parts.set(descriptor.id, part);
    }
    const difference =
      text.length - (operation === "replace" ? part.text.length : 0);
    const size = [...item.parts.values()].reduce(
      (n, p) => n + p.text.length,
      0,
    );
    if (size + difference > MAX_ITEM_LENGTH)
      throw new Error("Provider item exceeded 8 MB");
    if (this.retained + difference > MAX_ACTIVE_TEXT)
      throw new Error("Provider exceeded the active text memory budget");
    this.retained += difference;
    part.text = operation === "replace" ? text : part.text + text;
    part.length = part.text.length;
    if (!hydrate && descriptor.kind === "input") this.input(key, item, part.text);
    item.text = item.parts.get("body")?.text ?? "";
    // Replacements are explicit revisions. Split transport frames at valid UTF-16 boundaries.
    let offset = 0;
    do {
      let end = Math.min(offset + 16384, text.length);
      const last = text.charCodeAt(end - 1);
      if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
      this.send({
        type: "item.part",
        conversationId: this.context.conversationId,
        itemId: item.id,
        part: descriptor,
        operation: offset === 0 ? operation : "append",
        baseRevision: part.revision,
        revision: ++part.revision,
        text: text.slice(offset, end),
      });
      offset = end;
    } while (offset < text.length);
    if (hydrate) {
      if (descriptor.id === "body") this.rememberReply(key, item);
      this.retained -= part.text.length;
      part.text = "";
      item.text = "";
    }
  }
  /**
   * An input as written so far, whole: the page a visual tool draws from it while it is written
   * and, for a call through the gate, the call it makes as soon as the input names it, whose
   * arguments then draw the page (a model may send them as JSON text).
   */
  private input(key: string, item: EmittedItem, text: string) {
    const gate = item.gate;
    if (!gate?.input) {
      if (isVisualTool(item.detail.activity)) this.context.visualStream?.(item.id, text);
      return;
    }
    const read = gate.input.read(text);
    if (!gate.call && read.server !== undefined && read.tool !== undefined)
      this.gated(key, item, { server: read.server, tool: read.tool });
    if (gate.call) {
      if (isVisualTool(item.detail.activity)) {
        if (read.arguments) this.context.visualStream?.(item.id, read.arguments);
      } else {
        // Non-visual gate calls do not stream arguments; settleGate verifies the final input.
        gate.input = undefined;
      }
    }
  }
  /** The call a call through the gate makes: its activity reads as that call from now on. */
  private gated(key: string, item: EmittedItem, call: { server: string; tool: string }) {
    const activity = toolsGateActivity(item.detail.activity, call);
    if (!activity) return;
    item.gate!.call = call;
    this.update(key, { activity });
  }
  /**
   * A call through the gate ends: the call its whole input makes stands, should its server and
   * tool have been read before they were final (a key written twice), and none if the call it
   * makes is no call the gate reads (`toolsGateActivity`) or its whole input is no longer valid.
   */
  private settleGate(key: string, item: EmittedItem) {
    const gate = item.gate!;
    gate.input = undefined;
    const call = [...item.parts.values()]
      .filter((p) => p.descriptor.kind === "input")
      .map((p) => toolsGateCall(p.text))
      .find(Boolean);
    const activity = call && toolsGateActivity(item.detail.activity, call);
    if (activity) {
      if (call.server !== gate.call?.server || call.tool !== gate.call?.tool)
        this.gated(key, item, call);
      return;
    }
    if (!gate.call) return;
    gate.call = undefined;
    // Back to the gate's own call; a server it did not name is none (an update keeps what it omits).
    this.update(key, { activity: { ...item.detail.activity, server: "", ...gate.own } as Activity });
  }
  complete(key: string, failed: boolean | "interrupted" = false) {
    const item = this.items.get(key);
    if (!item || item.done || this.sealed) return;
    if (item.gate) this.settleGate(key, item);
    if (isVisualTool(item.detail.activity))
      this.context.visualStream?.(item.id, null);
    // A page canvas_show put in the chat: the timeline gets its reference once,
    // here, and loads the page itself; nothing of it streams with the turn.
    // A tool with a page, of an installed App or Connect Wallet service: the proxy saw the call, so the core knows.
    if (!failed && isAppOrWalletTool(item.detail.activity) && !item.detail.visual) {
      const { server, tool } = item.detail.activity as { server?: string; tool?: string };
      const visual = this.context.appCallOf?.(`${server ?? ""} ${tool ?? ""}`.trim());
      if (visual) this.update(key, { visual });
    }
    if (!failed && isVisualTool(item.detail.activity) && !item.detail.visual) {
      const parts = [...item.parts.values()];
      const visual =
        parts
          .filter((p) => p.descriptor.kind === "output")
          .map((p) => visualOfResult(p.text))
          .find(Boolean) ??
        parts
          .filter((p) => p.descriptor.kind === "input")
          .map((p) => this.context.visualOf?.(p.text))
          .find(Boolean);
      if (visual) this.update(key, { visual });
    }
    if (!failed) this.rememberReply(key, item);
    else this.generated?.delete(item);
    item.done = true;
    item.interrupted = failed === "interrupted";
    if (
      item.detail.activity?.kind === "compaction" &&
      !item.detail.agent &&
      !item.detail.parentItemId
    )
      this.invalidateContext();
    for (const p of item.parts.values()) {
      if (isBody(item, p.descriptor)) p.digest = digest(p.text);
      this.retained -= p.text.length;
      p.text = "";
    }
    item.text = "";
    this.send({
      type: "item.complete",
      conversationId: this.context.conversationId,
      itemId: item.id,
      status:
        failed === "interrupted"
          ? "interrupted"
          : failed
            ? "failed"
            : "completed",
    });
  }
  seal(
    status: "completed" | "failed" | "interrupted",
    /** Agent rows the provider session keeps running past this turn. */
    keepAlive?: (item: {
      detail: ItemDetail;
      native: NativeReferences;
    }) => boolean,
  ) {
    if (this.sealed) return;
    for (const [key, item] of this.items) {
      const kept = !!keepAlive?.(item);
      if (
        item.detail.activity?.kind === "agent" &&
        [undefined, "running", "waiting"].includes(
          item.detail.activity.agentStatus,
        )
      )
        this.update(key, {
          activity: {
            ...item.detail.activity,
            ...(kept
              ? { agentStatus: "running", resolution: "session" }
              : {
                  agentStatus:
                    status === "interrupted" ? "stopped" : "unobserved",
                  resolution: "run-boundary",
                }),
          },
        });
      else if (kept && item.detail.activity && !item.done)
        // A background command the session goes on running.
        this.update(key, {
          activity: {
            ...item.detail.activity,
            agentStatus: "running",
            resolution: "session",
          },
        });
      if (!item.done)
        this.complete(
          key,
          // A row kept alive by the session ended with its turn, not by force.
          kept
            ? false
            : status === "failed"
              ? true
              : status === "interrupted" ||
                  (item.kind === "tool" &&
                    item.detail.activity?.scope !== "turn")
                ? "interrupted"
                : false,
        );
    }
    if (status === "completed") this.finishGenerated();
    this.sealed = true;
  }
  session(nativeId: string, model?: string) {
    if (this.sealed) return;
    this.native.sessionId = nativeId;
    this.effectiveModel = model ?? null;
    this.send({
      type: "session",
      conversationId: this.context.conversationId,
      provider: this.context.provider,
      nativeId,
      watermark: 0,
      ...(model ? { model } : {}),
    });
  }
  observeContext(
    measurement: Pick<
      ContextObservation,
      | "used"
      | "capacity"
      | "effectiveLimit"
      | "autoCompactThreshold"
      | "autoCompactEnabled"
      | "categories"
      | "method"
    > & { model?: string },
  ) {
    if (this.sealed || !this.native.sessionId || this.context.signal.aborted)
      return;
    this.send({
      type: "context.updated",
      conversationId: this.context.conversationId,
      observation: {
        ...measurement,
        status: "observed",
        source: "provider",
        measuredAt: Date.now(),
        model: measurement.model ?? this.effectiveModel,
        nativeSessionId: this.native.sessionId,
        ...(this.native.turnId ? { nativeTurnId: this.native.turnId } : {}),
      },
    });
  }
  private invalidateContext() {
    ++this.contextEpoch;
    if (this.sealed || !this.native.sessionId) return;
    this.send({
      type: "context.updated",
      conversationId: this.context.conversationId,
      observation: {
        status: "invalidated",
        source: "unknown",
        method: "compaction",
        measuredAt: Date.now(),
        model: this.effectiveModel,
        nativeSessionId: this.native.sessionId,
        ...(this.native.turnId ? { nativeTurnId: this.native.turnId } : {}),
        used: null,
        capacity: null,
        effectiveLimit: null,
        autoCompactThreshold: null,
        autoCompactEnabled: null,
        categories: {},
      },
    });
  }
  nativeTurn(
    native: NativeReferences,
    checkpoint?: NonNullable<Turn["checkpoint"]>,
  ) {
    if (
      this.sealed ||
      (!checkpoint &&
        Object.entries(native).every(
          ([key, value]) =>
            this.native[key as keyof NativeReferences] === value,
        ))
    )
      return;
    this.native = { ...this.native, ...native };
    this.send({
      type: "turn.native",
      conversationId: this.context.conversationId,
      turnId: this.context.turnId,
      native,
      checkpoint,
    });
  }
}

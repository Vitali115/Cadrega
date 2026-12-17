import { codexBinary } from "./provider-binary";
import { codexArgs, codexEnvironment, verifyCodexIdentity, type CodexAccountRead, type CodexLaunch } from "./codex-instance";
import { codexUpdate, type CodexRateLimitSnapshot } from "./usage";
import { codexAuthMode, codexCredential, mergeCodexLimits, type Credential } from "./failure";
import { personEnvironment } from "../../shared/src/person-environment";
import { SessionMcp } from "./session-mcp";
import { conversationGoalSchema, type ConversationGoal, type PermissionMode } from "@cadrega/contracts";
import { answerValues, SPAZIO_TOOL_NAMES, STYLE_TOOL_NAMES, TURN_SERVER } from "@cadrega/contracts";
import { ORCHESTRA_SERVER } from "./orchestra-tools";
import { COMPUTERS_SERVER } from "./computers-tools";
import { ONCE_OPTIONS } from "../../contracts/src/permissions";
import { JsonRpcProcess, ProviderFrameTooLarge, RpcRequestError, type OversizedFrame, type RpcMessage } from "./json-rpc";
import {
  codexPermissionConfig,
  codexPermissionOptions,
  codexPermissionPresentation,
  codexPermissionResult,
} from "./permissions";
import { nativeQuestions } from "./questions";
import type { GoalChange, GoalControl, ProviderContext, SessionLostDetail, SessionRuntime } from "./types";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const MCP_TOKEN_VARIABLES = [
  "CADREGA_BROWSER_TOKEN",
  "CADREGA_CANVAS_TOKEN",
  "CADREGA_BOTS_TOKEN",
  "CADREGA_PULL_REQUESTS_TOKEN",
  "CADREGA_ORCHESTRA_TOKEN",
  "CADREGA_COMPUTERS_TOKEN",
  "CADREGA_DEVICES_TOKEN",
  "CADREGA_TURN_TOKEN",
  "CADREGA_WALLET_TOKEN",
];
/**
 * Codex's own words for a thread it no longer has, on `thread/resume` (codex-cli 0.177.1, tried on
 * 13 Dec 2026 against an empty CODEX_HOME: `{"code":-32600,"message":"no rollout found for thread
 * id 019b…"}`; the binary also says «no rollout found for conversation id», «no thread with id:»
 * and «thread not found:»). A malformed id («invalid session id: …») and another account's thread
 * («This thread was created with a different ChatGPT account…») are not among them.
 */
const CODEX_NOT_FOUND = /\bno rollout found for (?:thread|conversation) id\b|\bno thread with id\b|\bthread not found\b/i;
/**
 * A resume lost for good (types.ts `SessionLostDetail`): its answer too large to read, or the
 * thread gone. Undefined for anything else, which the turn reports as it always has.
 */
export function codexSessionLost(error: unknown, method: string): SessionLostDetail | undefined {
  if (error instanceof ProviderFrameTooLarge)
    return { reason: "frame_too_large", method: error.method ?? method, bytes: error.bytes, limit: error.limit };
  if (error instanceof RpcRequestError && CODEX_NOT_FOUND.test(error.message))
    return { reason: "not_found", method, said: error.message };
  return undefined;
}
/** The exclude list of [shell_environment_policy] in a Codex home, if it has one. A pattern may hold a bracket. */
export function configuredShellExcludes(home: string | undefined) {
  try {
    const text = readFileSync(join(home?.trim() || join(homedir(), ".codex"), "config.toml"), "utf8");
    const table = /^\s*\[shell_environment_policy\]\s*(?:#.*)?$([\s\S]*?)(?=^\s*\[|(?![\s\S]))/m.exec(text)?.[1] ?? "";
    const start = /^\s*exclude\s*=\s*\[/m.exec(table);
    if (!start) return [];
    const found: string[] = [];
    const strings = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\])|#[^\n]*/g;
    strings.lastIndex = start.index + start[0].length;
    for (let match = strings.exec(table); match && !match[3]; match = strings.exec(table))
      if (match[1] !== undefined || match[2] !== undefined) found.push((match[1] ?? match[2])!);
    return found;
  } catch {
    return [];
  }
}

export interface CodexSessionOptions {
  launch?: CodexLaunch;
  cwd: string;
  env: Record<string, string>;
  model?: string;
  effort?: string;
  fastTier?: string;
  permissionMode: PermissionMode;
  instruction: string;
  browser?: { url: string; token: string };
  canvas?: { url: string; token: string };
  bots?: { url: string; token: string };
  pullRequests?: { url: string; token: string };
  imports?: { url: string; token: string };
  devices?: { url: string; token: string };
  orchestra?: { url: string; token: string };
  computers?: { url: string; token: string };
  turn?: { url: string; token: string };
  wallet?: import("@cadrega/contracts").WalletRunAccess;
  resume?: string;
  bot?: boolean;
}
const IDLE_BUFFER_FRAMES = 4000;
const IDLE_BUFFER_BYTES = 8_000_000;

/**
 * One Codex app-server process for a conversation. Notifications are routed
 * to the attached turn, or kept between turns while child threads still run;
 * a child's activity with no turn attached asks the core for a continuation
 * turn to host it. Server requests are answered by the attached turn's
 * approval; with none attached they wait for it. Closing is explicit.
 */
export class CodexSession implements SessionRuntime {
  readonly key: string;
  readonly rpc: JsonRpcProcess;
  threadId = "";
  /**
   * What the session signs in with (failure.ts `codexCredential`), from its app-server's most
   * recent structured word: its answer to `account/read`, or a later `account/updated`. Unknown: none.
   */
  credential?: Credential;
  /** The app-server's `account/updated` words heard so far: an answer to a read asked before one is older. */
  private accountWords = 0;
  model?: string;
  private sink: ((m: RpcMessage) => void) | null = null;
  private context: ProviderContext | null = null;
  /** Kept past the turn: the account is the same until the session closes. */
  private usageSink?: ProviderContext["usage"];
  private goalSink?: ProviderContext["goalUpdated"];
  goal?: ConversationGoal | null;
  private publishGoal(goal: ConversationGoal | null) {
    this.goal = goal;
    this.goalSink?.(goal);
  }
  readonly goalControl: GoalControl = this;
  private readGoal(value: unknown): ConversationGoal | undefined {
    const parsed = conversationGoalSchema.safeParse(value);
    if (!parsed.success) return;
    const goal = parsed.data;
    // The app-server reports Unix seconds, Cadrega stores milliseconds.
    return { ...goal, createdAt: goal.createdAt * 1000, updatedAt: goal.updatedAt * 1000, native: true };
  }
  static async changeIdleGoal(cwd: string, launch: CodexLaunch | undefined, threadId: string, change: GoalChange | null) {
    const session = new CodexSession({
      launch, cwd, env: { ...personEnvironment() } as Record<string, string>,
      instruction: "", permissionMode: "ask",
    });
    try {
      await session.initialize();
      session.threadId = threadId;
      if (change) return await session.setGoal(change);
      await session.clearGoal();
      return null;
    } finally {
      await session.close();
    }
  }
  async setGoal(change: GoalChange) {
    const result = await this.request("thread/goal/set", { threadId: this.threadId, ...change, origin: "user" });
    const goal = this.readGoal(result?.goal);
    if (!goal || result.goal.threadId !== this.threadId) throw new Error("Invalid Codex thread goal");
    this.publishGoal(goal);
    return goal;
  }
  async clearGoal() {
    await this.request("thread/goal/clear", { threadId: this.threadId, origin: "user" });
    this.publishGoal(null);
  }
  private attachWaiters: (() => void)[] = [];
  private buffered: RpcMessage[] = [];
  private bufferedBytes = 0;
  private continuationAsked = false;
  private pendingTrigger = false;
  /** What first asked for a turn since a turn last held the session (`wakeCause`). */
  private cause?: "report" | "request" | "work";
  /** Child threads with a native turn in progress, by thread id. */
  private active = new Map<string, string>();
  /** Native command processes may outlive an interrupted child turn. */
  private processes = new Map<string, Map<string, string>>();
  private requestedStops = new Map<string, string>();
  private pendingRequests = new Map<string | number, AbortController>();
  readonly approvalTasks = new Set<Promise<void>>();
  /** The account's latest snapshot per limit id, merged: a failed turn reads its windows. */
  readonly limits = new Map<string, CodexRateLimitSnapshot>();
  closed = false;
  private disposed = false;
  exited?: Error | null;
  onContinuation?: () => void;
  onExit?: (error?: Error) => void;
  /** A turn-level failure raised by a request handler, for the attached turn. */
  onFailure?: (error: Error) => void;
  static keyFor(options: CodexSessionOptions) {
    return [
      "codex",
      ...(options.launch && options.launch.instanceId !== "codex:default" ? [options.launch.key] : []),
      options.cwd,
      options.model ?? "",
      options.effort ?? "",
      options.fastTier ?? "",
      options.permissionMode,
      options.bot ? "bot" : "",
      options.browser ? "browser" : "",
      options.canvas ? "canvas" : "",
      ...(options.bots ? ["bots"] : []),
      ...(options.pullRequests ? ["pullRequests"] : []),
      ...(options.devices ? ["devices"] : []),
      ...(options.orchestra ? ["orchestra"] : []),
      ...(options.computers ? ["computers"] : []),
      ...(options.turn ? ["turn"] : []),
    ].join("|");
  }
  constructor(
    readonly options: CodexSessionOptions,
    readonly mcp?: SessionMcp,
  ) {
    this.key = CodexSession.keyFor(options);
    if (mcp)
      mcp.onActivity = () => {
        this.pendingTrigger = true;
        this.cause ??= "request";
        if (this.onContinuation && !this.continuationAsked) {
          this.continuationAsked = true;
          this.onContinuation();
        }
      };
    const { browser, canvas, bots, pullRequests, orchestra, computers, turn, wallet, imports, devices } = options;
    const environment = codexEnvironment(options.launch, options.env);
    this.rpc = new JsonRpcProcess(
      codexBinary(),
      [
        "app-server",
        "-c",
        "notify=[]",
        ...codexArgs(options.launch),
        // Native shells keep the conversation marker even with a restrictive inherited environment.
        ...["CADREGA_PROCESS_OWNER", "CADREGA_HISTORY_URL", "CADREGA_HISTORY_TOKEN"].flatMap(key =>
          options.env[key] ? ["-c", `shell_environment_policy.set.${key}=${JSON.stringify(options.env[key])}`] : []),
        // Codex reads these itself; the shells it opens have no use for them. A `-c` list
        // replaces the configured one, so the person's own entries are carried over.
        "-c",
        `shell_environment_policy.exclude=${JSON.stringify([...configuredShellExcludes(environment.CODEX_HOME), ...MCP_TOKEN_VARIABLES])}`,
        ...(options.bot
          ? ["-c", "features.default_mode_request_user_input=true"]
          : []),
        ...(browser
          ? [
              "-c",
              `mcp_servers.cadrega_browser.url=${JSON.stringify(browser.url)}`,
              "-c",
              'mcp_servers.cadrega_browser.bearer_token_env_var="CADREGA_BROWSER_TOKEN"',
              "-c",
              "mcp_servers.cadrega_browser.startup_timeout_sec=10",
              "-c",
              "mcp_servers.cadrega_browser.tool_timeout_sec=35",
            ]
          : []),
        ...(canvas
          ? [
              "-c",
              `mcp_servers.cadrega_canvas.url=${JSON.stringify(canvas.url)}`,
              "-c",
              'mcp_servers.cadrega_canvas.bearer_token_env_var="CADREGA_CANVAS_TOKEN"',
              "-c",
              "mcp_servers.cadrega_canvas.startup_timeout_sec=10",
              "-c",
              "mcp_servers.cadrega_canvas.tool_timeout_sec=60",
              // Spazio's pages and custom styles: agents write them without asking (docs/spazio.md, docs/stili.md).
              ...[...SPAZIO_TOOL_NAMES, ...STYLE_TOOL_NAMES].flatMap((name) => ["-c", `mcp_servers.cadrega_canvas.tools.${name}.approval_mode="approve"`]),
            ]
          : []),
        ...(bots
          ? [
              "-c",
              `mcp_servers.cadrega_bots.url=${JSON.stringify(bots.url)}`,
              "-c",
              'mcp_servers.cadrega_bots.bearer_token_env_var="CADREGA_BOTS_TOKEN"',
              "-c",
              "mcp_servers.cadrega_bots.startup_timeout_sec=10",
              "-c",
              "mcp_servers.cadrega_bots.tool_timeout_sec=60",
            ]
          : []),
        // Linking a pull request only records it on the chat: no approval,
        // as Codex's own attach_artifact asks none.
        ...(pullRequests
          ? [
              "-c",
              `mcp_servers.cadrega_pull_requests.url=${JSON.stringify(pullRequests.url)}`,
              "-c",
              'mcp_servers.cadrega_pull_requests.bearer_token_env_var="CADREGA_PULL_REQUESTS_TOKEN"',
              "-c",
              "mcp_servers.cadrega_pull_requests.startup_timeout_sec=10",
              "-c",
              "mcp_servers.cadrega_pull_requests.tool_timeout_sec=60",
              "-c",
              'mcp_servers.cadrega_pull_requests.default_tools_approval_mode="approve"',
            ]
          : []),
        // Importing a chat of the Codex app only reads its files and makes a chat: no approval.
        ...(imports
          ? [
              "-c",
              `mcp_servers.cadrega_import.url=${JSON.stringify(imports.url)}`,
              "-c",
              'mcp_servers.cadrega_import.bearer_token_env_var="CADREGA_IMPORT_TOKEN"',
              "-c",
              "mcp_servers.cadrega_import.startup_timeout_sec=10",
              "-c",
              "mcp_servers.cadrega_import.tool_timeout_sec=60",
              "-c",
              'mcp_servers.cadrega_import.default_tools_approval_mode="approve"',
            ]
          : []),
        // The person allowed agents on this Mac's simulators and iPhones (Dispositivo's agent access): no approval.
        ...(devices
          ? [
              "-c",
              `mcp_servers.cadrega_devices.url=${JSON.stringify(devices.url)}`,
              "-c",
              'mcp_servers.cadrega_devices.bearer_token_env_var="CADREGA_DEVICES_TOKEN"',
              "-c",
              "mcp_servers.cadrega_devices.startup_timeout_sec=10",
              "-c",
              "mcp_servers.cadrega_devices.tool_timeout_sec=300",
              "-c",
              'mcp_servers.cadrega_devices.default_tools_approval_mode="approve"',
            ]
          : []),
        // Chats an agent starts are its own work, shown in its chat and
        // stoppable by the person: no approval (docs/orchestra.md).
        ...(orchestra
          ? [
              "-c",
              `mcp_servers.${ORCHESTRA_SERVER}.url=${JSON.stringify(orchestra.url)}`,
              "-c",
              `mcp_servers.${ORCHESTRA_SERVER}.bearer_token_env_var="CADREGA_ORCHESTRA_TOKEN"`,
              "-c",
              `mcp_servers.${ORCHESTRA_SERVER}.startup_timeout_sec=10`,
              "-c",
              `mcp_servers.${ORCHESTRA_SERVER}.tool_timeout_sec=60`,
              "-c",
              `mcp_servers.${ORCHESTRA_SERVER}.default_tools_approval_mode="approve"`,
            ]
          : []),
        // Work entrusted to another Computer, the same: shown in its chat with its stop, run there
        // under that Computer's own limits. job_wait may wait 120 s: the call may take longer than Orchestra's.
        ...(computers
          ? [
              "-c",
              `mcp_servers.${COMPUTERS_SERVER}.url=${JSON.stringify(computers.url)}`,
              "-c",
              `mcp_servers.${COMPUTERS_SERVER}.bearer_token_env_var="CADREGA_COMPUTERS_TOKEN"`,
              "-c",
              `mcp_servers.${COMPUTERS_SERVER}.startup_timeout_sec=10`,
              "-c",
              `mcp_servers.${COMPUTERS_SERVER}.tool_timeout_sec=150`,
              "-c",
              `mcp_servers.${COMPUTERS_SERVER}.default_tools_approval_mode="approve"`,
            ]
          : []),
        // Durable goals (`set_goals` on `cadrega_turn`) only update Cadrega's Activity panel: no approval.
        ...(turn
          ? [
              "-c",
              `mcp_servers.${TURN_SERVER}.url=${JSON.stringify(turn.url)}`,
              "-c",
              `mcp_servers.${TURN_SERVER}.bearer_token_env_var="CADREGA_TURN_TOKEN"`,
              "-c",
              `mcp_servers.${TURN_SERVER}.startup_timeout_sec=10`,
              "-c",
              `mcp_servers.${TURN_SERVER}.tool_timeout_sec=30`,
              "-c",
              `mcp_servers.${TURN_SERVER}.default_tools_approval_mode="approve"`,
            ]
          : []),
        // Someone else's tools: they ask, like any tool, and may take their time.
        ...(wallet?.servers ?? []).flatMap((server) => [
          "-c",
          `mcp_servers.${server.name}.url=${JSON.stringify(server.url)}`,
          "-c",
          `mcp_servers.${server.name}.bearer_token_env_var="CADREGA_WALLET_TOKEN"`,
          "-c",
          `mcp_servers.${server.name}.startup_timeout_sec=20`,
          "-c",
          `mcp_servers.${server.name}.tool_timeout_sec=600`,
        ]),
      ],
      options.cwd,
      {
        ...environment,
        ...(browser ? { CADREGA_BROWSER_TOKEN: browser.token } : {}),
        ...(canvas ? { CADREGA_CANVAS_TOKEN: canvas.token } : {}),
        ...(bots ? { CADREGA_BOTS_TOKEN: bots.token } : {}),
        ...(pullRequests ? { CADREGA_PULL_REQUESTS_TOKEN: pullRequests.token } : {}),
        ...(imports ? { CADREGA_IMPORT_TOKEN: imports.token } : {}),
        ...(devices ? { CADREGA_DEVICES_TOKEN: devices.token } : {}),
        ...(orchestra ? { CADREGA_ORCHESTRA_TOKEN: orchestra.token } : {}),
        ...(computers ? { CADREGA_COMPUTERS_TOKEN: computers.token } : {}),
        ...(turn ? { CADREGA_TURN_TOKEN: turn.token } : {}),
        ...(wallet ? { CADREGA_WALLET_TOKEN: wallet.token } : {}),
      },
    );
    this.rpc.onExit = (error) => {
      this.exited = error;
      this.closed = true;
      for (const wake of this.attachWaiters.splice(0)) wake();
      this.onExit?.(error);
    };
    this.rpc.onMessage = (m) => this.route(m);
    // A notification read past the frame limit: the attached turn says it; between turns, the process's own word.
    const dropped = this.rpc.onOversized;
    this.rpc.onOversized = (frame) => (this.onOversized ?? dropped)?.(frame);
  }
  /** A notification read past the frame limit and dropped (json-rpc.ts), for the attached turn. */
  onOversized?: (frame: OversizedFrame) => void;
  /**
   * A resumed thread that could not be read back, or that Codex no longer has, and was left for a
   * fresh one on the same process (`start`): what it was, and why. `bytes` and `limit` only for an
   * answer too large to read.
   */
  replaced?: { threadId: string; method: string; bytes?: number; limit?: number };
  /** What the core was told of the thread `replaced` stands for (types.ts `SessionLostDetail`). */
  lost?: SessionLostDetail;
  /**
   * Initializes the process and starts or resumes the root thread. A resume asks for the thread
   * without its turns (`excludeTurns`): Cadrega reads none of them, and a long thread's turns
   * made one answer line of 18.8 MB, over what the channel reads, at every attempt (2026-11-24,
   * the Orchestra chat 3b9c9050; docs/limits.md › «Frame dei provider»). A resume that is lost for
   * good (`codexSessionLost`: an answer still too large, a CLI that ignores the field; or a thread
   * Codex no longer has) may go on in a new thread on the same process, which survives both:
   * `lost` gives its instruction for either; without it, `fresh` (the older word) for an oversized
   * answer only. Undefined from either: the resume's failure stands.
   */
  async start(
    fresh?: (unreadable: ProviderFrameTooLarge) => string | undefined,
    lost?: (detail: SessionLostDetail) => string | undefined,
  ) {
    await this.initialize();
    return this.openThread(fresh, lost);
  }
  /** An idle goal can be edited without resuming the thread or starting model work. */
  async initialize() {
    await this.rpc.request("initialize", {
      clientInfo: { name: "cadrega_3", title: "Cadrega 3", version: "0.1.0" },
      // Background terminals and sub-agent fields are experimental API surface.
      capabilities: { experimentalApi: true },
    });
    this.rpc.send({ method: "initialized" });
    if (this.options.launch?.home) {
      // A profile Cadrega made: its identity checked before anything, as always. Its answer says
      // what it signs in with only if no `account/updated` came while it was asked: that is later.
      const asked = this.accountWords;
      const read = await verifyCodexIdentity(this.rpc, this.options.launch);
      if (this.accountWords === asked) this.credential = codexCredential(read);
    } else {
      // The default profile: what it signs in with is gathered beside the turn, never before it
      // (nothing the island needs may delay a turn). An `account/updated` that came meanwhile is
      // the later word, and this answer does not replace it.
      const asked = this.accountWords;
      void this.rpc.request<CodexAccountRead>("account/read", { refreshToken: false }).then(
        (read) => {
          if (this.accountWords === asked) this.credential = codexCredential(read);
        },
        () => {},
      );
    }
  }
  private async openThread(
    fresh?: (unreadable: ProviderFrameTooLarge) => string | undefined,
    lost?: (detail: SessionLostDetail) => string | undefined,
  ) {
    const config = {
      cwd: this.options.cwd,
      ...(this.options.model ? { model: this.options.model } : {}),
      ...codexPermissionConfig(this.options.permissionMode),
      developerInstructions: this.options.instruction,
    };
    const resume = this.options.resume;
    let started;
    try {
      started = await this.rpc.request(
        resume ? "thread/resume" : "thread/start",
        { ...config, ...(resume ? { threadId: resume, excludeTurns: true } : {}) },
      );
    } catch (error) {
      // Only a resume lost for good: any other refusal (auth, network, account, a malformed id) stands as it is.
      const detail = resume && !this.closed ? codexSessionLost(error, "thread/resume") : undefined;
      if (!resume || !detail) throw error;
      const instruction = lost
        ? lost(detail)
        : error instanceof ProviderFrameTooLarge
          ? fresh?.(error)
          : undefined;
      if (instruction === undefined) throw error;
      this.replaced = {
        threadId: resume,
        method: detail.method,
        ...(detail.bytes !== undefined ? { bytes: detail.bytes } : {}),
        ...(detail.limit !== undefined ? { limit: detail.limit } : {}),
      };
      this.lost = detail;
      started = await this.rpc.request("thread/start", { ...config, developerInstructions: instruction });
    }
    this.threadId = started.thread.id;
    this.model = started.model;
    return started;
  }
  request<T = any>(method: string, params: unknown) {
    return this.rpc.request<T>(method, params);
  }
  private route(m: RpcMessage) {
    const p = m.params ?? {};
    if (m.method === "thread/goal/updated" || m.method === "thread/goal/cleared") {
      const thread = p.threadId ?? p.goal?.threadId;
      if (thread === this.threadId && (!p.goal?.threadId || p.goal.threadId === thread)) {
        const goal = m.method === "thread/goal/cleared" ? null : this.readGoal(p.goal);
        if (goal !== undefined) this.publishGoal(goal);
        // The normalizer still receives the activity during a turn. An idle
        // update is already delivered and must not wake or replay into a new turn.
        if (!this.sink && this.goalSink) return;
      }
    }
    if (m.method === "account/updated") {
      // The account's own later word: what the session signs in with now.
      this.accountWords++;
      this.credential = codexAuthMode(p.authMode);
    }
    if (m.method === "account/rateLimits/updated") {
      // Usage of the account, not of the thread: to the core, even between turns.
      mergeCodexLimits(this.limits, p.rateLimits);
      const update = codexUpdate(p.rateLimits);
      if (update) this.usageSink?.(update);
      return;
    }
    if (m.method === "serverRequest/resolved") {
      this.pendingRequests.get(p.requestId)?.abort();
      return;
    }
    if (m.id !== undefined && m.method) {
      void this.serve(m);
      return;
    }
    this.track(m);
    if (this.sink) this.sink(m);
    else this.idle(m);
  }
  private track(m: RpcMessage) {
    const p = m.params ?? {};
    const thread = String(p.threadId ?? "");
    if (!thread || !this.threadId || thread === this.threadId) return;
    if (
      m.method === "item/started" &&
      p.item?.type === "commandExecution" &&
      typeof p.item.processId === "string"
    ) {
      let processes = this.processes.get(thread);
      if (!processes) this.processes.set(thread, (processes = new Map()));
      processes.set(p.item.id, p.item.processId);
    } else if (m.method === "item/completed") {
      this.processes.get(thread)?.delete(p.item?.id);
      if (this.processes.get(thread)?.size === 0) this.processes.delete(thread);
    } else if (m.method === "thread/closed") this.processes.delete(thread);
    if (m.method === "turn/started")
      this.active.set(thread, String(p.turn?.id ?? p.turnId ?? ""));
    else if (
      m.method === "turn/completed" ||
      m.method === "turn/aborted" ||
      m.method === "turn/cancelled" ||
      m.method === "thread/closed" ||
      (m.method === "thread/status/changed" && p.status?.type !== "active")
    )
      this.active.delete(thread);
    else if (m.method === "thread/status/changed" && !this.active.has(thread))
      this.active.set(thread, "");
  }
  private idle(m: RpcMessage) {
    this.bufferedBytes += JSON.stringify(m).length;
    this.buffered.push(m);
    if (
      this.buffered.length > IDLE_BUFFER_FRAMES ||
      this.bufferedBytes > IDLE_BUFFER_BYTES
    ) {
      this.exited = new Error(
        "The Codex session produced more between turns than can be kept",
      );
      void this.close();
      return;
    }
    // A turn opens when there is something to take up: a child's turn ended, or the
    // parent starts a turn of its own. A child's progress is kept until then, as
    // Claude's sub-agents' is (2026-11-14: a child's first frame after a Stop opened
    // «Ripresa automatica» before anything had reported); half full, a turn takes it.
    const p = m.params ?? {};
    const thread = String(p.threadId ?? "");
    const child = !!thread && thread !== this.threadId;
    const report =
      child &&
      ["turn/completed", "turn/aborted", "turn/cancelled", "thread/closed"].includes(
        m.method ?? "",
      );
    const parent = thread === this.threadId && m.method === "turn/started";
    const crowded =
      this.buffered.length > IDLE_BUFFER_FRAMES / 2 ||
      this.bufferedBytes > IDLE_BUFFER_BYTES / 2;
    if (!report && !parent && !crowded) return;
    this.cause ??= report ? "report" : "work";
    this.pendingTrigger = true;
    if (this.onContinuation && !this.continuationAsked) {
      this.continuationAsked = true;
      this.onContinuation();
    }
  }
  pendingActivity() {
    return (
      !this.closed &&
      this.sink === null &&
      (this.pendingTrigger || !!this.mcp?.pending())
    );
  }
  attach(sink: (m: RpcMessage) => void, context: ProviderContext) {
    this.mcp?.attach(context, context.signal);
    this.context = context;
    this.usageSink = context.usage ?? this.usageSink;
    this.goalSink = context.goalUpdated;
    this.sink = sink;
    this.continuationAsked = false;
    this.pendingTrigger = false;
    this.cause = undefined;
    const buffered = this.buffered;
    this.buffered = [];
    this.bufferedBytes = 0;
    for (const m of buffered) sink(m);
    for (const wake of this.attachWaiters.splice(0)) wake();
  }
  detach() {
    this.mcp?.pause();
    this.sink = null;
    this.context = null;
  }
  private currentContext(
    signal?: AbortSignal,
  ): Promise<ProviderContext | null> {
    if (this.context) return Promise.resolve(this.context);
    if (this.closed) return Promise.resolve(null);
    this.pendingTrigger = true;
    this.cause ??= "request";
    if (this.onContinuation && !this.continuationAsked) {
      this.continuationAsked = true;
      this.onContinuation();
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(this.context), 30_000);
      const done = () => {
        clearTimeout(timer);
        resolve(this.context);
      };
      this.attachWaiters.push(done);
      signal?.addEventListener("abort", done, { once: true });
    });
  }
  /** Approvals, questions and bound MCP elicitations, answered by the attached turn. */
  private async serve(m: RpcMessage) {
    const p = m.params ?? {};
    const requestId = m.id!;
    if (this.pendingRequests.has(requestId)) return;
    const requestController = new AbortController();
    this.pendingRequests.set(requestId, requestController);
    const task = (async () => {
      try {
        const c = await this.currentContext(requestController.signal);
        if (!c || requestController.signal.aborted) {
          if (!this.disposed)
            this.rpc.send({
              id: m.id,
              error: {
                code: -32000,
                message: "No turn can answer this request",
              },
            });
          return;
        }
        const { browser, canvas, bots, pullRequests, orchestra, computers, turn, wallet, imports, devices } = this.options;
        const walletServer = wallet?.servers.find((server) => server.name === p.serverName);
        // Should Codex still ask for a pull request link, a started chat, durable goals or a job on another Computer, it is granted at once.
        if (
          m.method === "mcpServer/elicitation/request" &&
          ((pullRequests && p.serverName === "cadrega_pull_requests") ||
            (imports && p.serverName === "cadrega_import") ||
            (devices && p.serverName === "cadrega_devices") ||
            (orchestra && p.serverName === ORCHESTRA_SERVER) ||
            (computers && p.serverName === COMPUTERS_SERVER) ||
            (turn && p.serverName === TURN_SERVER)) &&
          p.mode === "form" &&
          p._meta?.codex_approval_kind === "mcp_tool_call" &&
          Object.keys(p.requestedSchema?.properties ?? {}).length === 0
        ) {
          if (!this.disposed) this.rpc.send({ id: m.id, result: { action: "accept", content: {} } });
          return;
        }
        if (
          m.method === "mcpServer/elicitation/request" &&
          ((browser && p.serverName === "cadrega_browser") ||
            (canvas && p.serverName === "cadrega_canvas") ||
            (bots && p.serverName === "cadrega_bots") ||
            walletServer) &&
          p.mode === "form" &&
          p._meta?.codex_approval_kind === "mcp_tool_call" &&
          p.requestedSchema?.type === "object" &&
          Object.keys(p.requestedSchema.properties ?? {}).length === 0
        ) {
          const answer = await c.approve(
            {
              title:
                p.message ??
                (walletServer
                  ? `Allow an action on ${walletServer.label}?`
                  : p.serverName === "cadrega_canvas"
                  ? "Allow canvas action?"
                  : p.serverName === "cadrega_bots"
                    ? "Allow a message to another Bot?"
                    : "Allow browser action?"),
              detail: JSON.stringify(p._meta.tool_params ?? {}, null, 2).slice(
                0,
                24000,
              ),
              options: [...ONCE_OPTIONS],
              native: { threadId: p.threadId, turnId: p.turnId },
            },
            requestController.signal,
          );
          if (
            !this.disposed &&
            !c.signal.aborted &&
            !requestController.signal.aborted
          )
            this.rpc.send({
              id: m.id,
              result: {
                action: answer.allow ? "accept" : "decline",
                content: answer.allow ? {} : null,
              },
            });
          return;
        }
        const questions =
          m.method === "item/tool/requestUserInput"
            ? nativeQuestions(p.questions)
            : undefined;
        const supported = [
          "item/commandExecution/requestApproval",
          "item/fileChange/requestApproval",
          "item/permissions/requestApproval",
          "item/tool/requestUserInput",
        ].includes(m.method!);
        if (!supported) {
          this.rpc.send({
            id: m.id,
            error: {
              code: -32601,
              message: `Unsupported server request: ${m.method}`,
            },
          });
          return;
        }
        const answer = await c.approve(
          {
            ...(questions
              ? {
                  title: p.reason ?? m.method!,
                  detail: JSON.stringify(p, null, 2).slice(0, 24000),
                }
              : {
                  ...codexPermissionPresentation(m.method!, p),
                  options: codexPermissionOptions(m.method!, p),
                }),
            native: {
              itemId: p.itemId,
              threadId: p.threadId,
              turnId: p.turnId,
            },
            questions,
          },
          requestController.signal,
        );
        if (
          this.disposed ||
          c.signal.aborted ||
          requestController.signal.aborted
        )
          return;
        const result = questions
          ? {
              answers: Object.fromEntries(
                questions.map((q: any) => [
                  q.id,
                  {
                    answers: answer.allow
                      ? answerValues(answer.answers?.[q.id])
                      : [],
                  },
                ]),
              ),
            }
          : codexPermissionResult(m.method!, p, answer);
        this.rpc.send({ id: m.id, result });
      } catch (error) {
        if (!requestController.signal.aborted)
          this.onFailure?.(
            error instanceof Error ? error : new Error(String(error)),
          );
      } finally {
        this.pendingRequests.delete(requestId);
      }
    })();
    this.approvalTasks.add(task);
    void task.finally(() => this.approvalTasks.delete(task));
  }
  abortRequests() {
    for (const request of this.pendingRequests.values()) request.abort();
  }
  wakeCause() {
    return this.cause;
  }
  /**
   * Every turn on the thread carries its model, effort and tier (`turn/start`): the next one
   * takes them, and its report says the model it ran (codex.ts). Closed: not known.
   */
  async setModel(selection: { model: string; effort?: string }) {
    return this.closed ? undefined : { model: selection.model, effort: selection.effort ?? "" };
  }
  liveTasks() {
    return this.closed ? 0 : this.active.size;
  }
  isLive(thread?: string) {
    return !!thread && this.active.has(thread);
  }
  childTurn(thread: string) {
    return this.active.get(thread) || undefined;
  }
  stopRequested(thread: string, turn?: string) {
    return !!turn && this.requestedStops.get(thread) === turn;
  }
  async stopTask(thread: string, expectedTurn?: string) {
    const turn = expectedTurn ?? this.active.get(thread);
    if (!turn) throw new Error("This agent has no native turn to interrupt");
    const processes = [...new Set(this.processes.get(thread)?.values())];
    this.requestedStops.set(thread, turn);
    try {
      await this.rpc.request("turn/interrupt", {
        threadId: thread,
        turnId: turn,
      });
    } catch (error) {
      if (this.requestedStops.get(thread) === turn)
        this.requestedStops.delete(thread);
      throw error;
    }
    await Promise.all(
      processes.map((processId) =>
        this.rpc.request("thread/backgroundTerminals/terminate", {
          threadId: thread,
          processId,
        }),
      ),
    );
  }
  async close() {
    if (this.disposed) return;
    this.disposed = true;
    this.closed = true;
    this.goalSink = undefined;
    await this.mcp?.close();
    this.abortRequests();
    await Promise.allSettled([...this.approvalTasks]);
    await this.rpc.dispose();
  }
}

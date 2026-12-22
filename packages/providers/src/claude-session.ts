import { SessionMcp } from "./session-mcp";
import { claudeUpdate } from "./usage";
import type { ClaudeLimitInfo } from "./failure";
import type {
  HookCallback,
  Options,
  Query,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { claudeSdk, loadedClaudeSdk } from "./claude-sdk";
import { DEVICES_TOOL_NAMES, SPAZIO_TOOL_NAMES, STYLE_TOOL_NAMES, type PermissionMode } from "@cadrega/contracts";
import { ORCHESTRA_SERVER, ORCHESTRA_TOOLS } from "./orchestra-tools";
import { COMPUTERS_SERVER, COMPUTERS_TOOLS } from "./computers-tools";
import { TURN_QUESTION_TOOL, TURN_GOALS_TOOL, TURN_PLAN_TOOL, TURN_SERVER, TURN_SUBAGENT } from "@cadrega/contracts";
import { InputChannel } from "./input-channel";
import { nativeQuestions, claudeAnswers } from "./questions";
import {
  claudePermissionConfig,
  claudePermissionOptions,
  claudePermissionPresentation,
} from "./permissions";
import type { ProviderContext, SessionRuntime } from "./types";
import { verifyClaudeIdentity, type ClaudeLaunch } from "./claude-instance";
import { holdTree, ownerChat } from "../../terminal/src/held";
import { reportLeftovers } from "../../terminal/src/leftovers";

/**
 * The turn plan's tool, decided before it runs (docs/piano-di-turno.md): the CLI names a sub-agent in
 * the hook's `agent_id` («present only when the hook fires from within a subagent»). The list is the
 * main agent's: a sub-agent's call is denied with a short sentence; the main thread's is allowed.
 */
export const turnPlanHook: HookCallback = async (input) => ({
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    ...("agent_id" in input && input.agent_id ? { permissionDecision: "deny" as const, permissionDecisionReason: TURN_SUBAGENT } : { permissionDecision: "allow" as const }),
  },
});

export interface ClaudeSessionOptions {
  accountKey?: string;
  launch?: ClaudeLaunch;
  cwd: string;
  env: Record<string, string>;
  model?: string;
  effort?: string;
  fastTier?: string;
  permissionMode: PermissionMode;
  plan?: boolean;
  instruction: string;
  browser?: { url: string; token: string };
  canvas?: { url: string; token: string };
  bots?: { url: string; token: string };
  pullRequests?: { url: string; token: string };
  imports?: { url: string; token: string };
  devices?: { url: string; token: string };
  orchestra?: { url: string; token: string };
  computers?: { url: string; token: string };
  /** The turn plan's tool (cadrega_turn, docs/piano-di-turno.md). */
  turn?: { url: string; token: string };
  wallet?: import("@cadrega/contracts").WalletRunAccess;
  resume?: string;
  bot?: boolean;
  /**
   * A job's session: an ordinary chat's of this Mac, but its auto memory in `memory`, a folder of the
   * job's own, never the person's (claude.ts, engine.ts `jobMemory`).
   */
  job?: { memory: string };
  /** Read without a permission prompt: the files the user attached. */
  attachmentsRoot?: string;
}
/** Frames a session may receive between turns without anyone reading them. */
const IDLE_BUFFER_FRAMES = 4000;
const IDLE_BUFFER_BYTES = 8_000_000;
/**
 * One Claude CLI process for a conversation. The query is pumped once, for
 * its whole life: while a turn is attached its frames go to that turn; between
 * turns they are kept in order and the core is asked for a continuation turn,
 * because with its input open the CLI resumes by itself when a background
 * agent reports. Closing is explicit and ends every task the session runs.
 */
export class ClaudeSession implements SessionRuntime {
  readonly key: string;
  readonly controller = new AbortController();
  readonly channel = new InputChannel<SDKUserMessage>();
  readonly q: Query;
  readonly mode: PermissionMode;
  private sink: ((m: SDKMessage) => void) | null = null;
  private context: ProviderContext | null = null;
  /** Kept past the turn: the account is the same until the session closes. */
  private usageSink?: ProviderContext["usage"];
  private attachWaiters: (() => void)[] = [];
  private buffered: SDKMessage[] = [];
  private bufferedBytes = 0;
  private continuationAsked = false;
  /** A turn-opening frame arrived with nobody attached and nobody yet listening. */
  private pendingTrigger = false;
  /** What first asked for a turn since a turn last held the session (`wakeCause`). */
  private cause?: "report" | "request" | "work";
  /** Tool calls sub-agents made, and the tasks they became: a sub-agent's progress, not reports. */
  private subAgentCalls = new Set<string>();
  private subAgentTasks = new Set<string>();
  /** Live tasks by id, from the roster when the CLI sends one, else from the edge frames. */
  private roster = new Map<string, string>();
  private rosterAuthoritative = false;
  private pumping?: Promise<void>;
  private authenticated: Promise<void> = Promise.resolve();
  /** No more frames will come: the process ended, or close() was called. */
  closed = false;
  /**
   * The latest `rate_limit_event` per window, for the session's whole life:
   * the CLI repeats an unchanged state rarely, and a failed turn reads it.
   */
  readonly limits = new Map<string, ClaudeLimitInfo>();
  /**
   * The default profile's account as its CLI reports it (`accountInfo`): what it signs in with
   * (failure.ts `claudeCredential`). A profile Cadrega made is known by its launch instead.
   */
  account?: { apiProvider?: string; apiKeySource?: string; tokenSource?: string; email?: string };
  private disposed = false;
  /** The CLI's process, as the SDK's spawn names it (`onProcessSpawned`), and when: held at the close (held.ts). */
  private cliPid?: number;
  private cliSpawnedAt?: number;
  private closing?: Promise<void>;
  /** `<namespace>:<chat>` (CADREGA_PROCESS_OWNER), for what the CLI leaves. */
  private readonly owner?: string;
  exited?: Error | null;
  readonly approvalTasks = new Set<Promise<unknown>>();
  onContinuation?: () => void;
  onExit?: (error?: Error) => void;
  static keyFor(options: ClaudeSessionOptions) {
    return [
      "claude",
      ...(options.accountKey ? [options.accountKey] : []),
      options.cwd,
      options.model ?? "",
      options.effort ?? "",
      options.fastTier ?? "",
      options.plan ? "plan" : options.permissionMode,
      options.bot ? "bot" : "",
      options.browser ? "browser" : "",
      options.canvas ? "canvas" : "",
      ...(options.bots ? ["bots"] : []),
      ...(options.pullRequests ? ["pullRequests"] : []),
      ...(options.imports ? ["imports"] : []),
      ...(options.devices ? ["devices"] : []),
      ...(options.orchestra ? ["orchestra"] : []),
      ...(options.computers ? ["computers"] : []),
      ...(options.turn ? ["turn"] : []),
      ...(options.job ? ["job"] : []),
    ].join("|");
  }
  /**
   * A session, once Claude's SDK is loaded: it loads at the first session (never at the Core's
   * boot) and rejects with `ClaudeSdkUnavailableError` when the SDK is not installed. The
   * constructor itself needs the SDK already loaded (`loadedClaudeSdk`).
   */
  static async open(
    options: ClaudeSessionOptions,
    initial: string | AsyncIterable<SDKUserMessage>,
    mcp?: SessionMcp,
  ): Promise<ClaudeSession> {
    await claudeSdk();
    return new ClaudeSession(options, initial, mcp);
  }
  constructor(
    readonly options: ClaudeSessionOptions,
    initial: string | AsyncIterable<SDKUserMessage>,
    readonly mcp?: SessionMcp,
  ) {
    this.key = ClaudeSession.keyFor(options);
    if (mcp)
      mcp.onActivity = () => {
        this.pendingTrigger = true;
        this.cause ??= "request";
        if (this.onContinuation && !this.continuationAsked) {
          this.continuationAsked = true;
          this.onContinuation();
        }
      };
    this.mode = options.permissionMode;
    const channel = this.channel;
    let acceptIdentity!: () => void;
    let rejectIdentity!: (error: unknown) => void;
    const authenticated = new Promise<void>((resolve, reject) => {
      acceptIdentity = resolve;
      rejectIdentity = reject;
    });
    const prompt = (async function* () {
      await authenticated;
      if (typeof initial === "string")
        yield {
          type: "user",
          session_id: options.resume ?? "",
          parent_tool_use_id: null,
          message: { role: "user", content: initial },
        } as SDKUserMessage;
      else yield* initial;
      // Stays open: later turns and steering come through the channel.
      yield* channel;
    })();
    const permission = claudePermissionConfig(options.permissionMode, options.plan);
    this.owner = typeof options.env.CADREGA_PROCESS_OWNER === "string" ? options.env.CADREGA_PROCESS_OWNER : undefined;
    const sdkOptions: Options = {
      // Read by the SDK's own spawn (verified in 0.3.354: `onProcessSpawned: m?.onProcessSpawned`), not in
      // its types: the CLI's pid, so that what it still holds at the close does not outlive it.
      ...({ onProcessSpawned: (pid: number) => void ((this.cliPid = pid), (this.cliSpawnedAt = Date.now())) } as Partial<Options>),
      cwd: options.cwd,
      // A job neither reads nor writes the person's auto memory of the project (29 Nov, the third
      // security reading): the CLI's own switch, set last so nothing of the person's environment
      // can force it on (the CLI reads it as «off» when true, «forced_on» when false).
      env: options.job ? { ...options.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" } : options.env,
      ...(options.attachmentsRoot
        ? { additionalDirectories: [options.attachmentsRoot] }
        : {}),
      ...(options.browser || options.canvas || options.bots || options.pullRequests || options.imports || options.devices || options.orchestra || options.computers || options.turn || options.wallet
        ? {
            mcpServers: {
              ...Object.fromEntries(
                (options.wallet?.servers ?? []).map((server) => [
                  server.name,
                  {
                    type: "http" as const,
                    url: server.url,
                    headers: { Authorization: `Bearer ${options.wallet!.token}` },
                  },
                ]),
              ),
              ...(options.pullRequests
                ? {
                    cadrega_pull_requests: {
                      type: "http" as const,
                      url: options.pullRequests.url,
                      headers: {
                        Authorization: `Bearer ${options.pullRequests.token}`,
                      },
                    },
                  }
                : {}),
              ...(options.imports
                ? {
                    cadrega_import: {
                      type: "http" as const,
                      url: options.imports.url,
                      headers: { Authorization: `Bearer ${options.imports.token}` },
                    },
                  }
                : {}),
              ...(options.devices
                ? {
                    cadrega_devices: {
                      type: "http" as const,
                      url: options.devices.url,
                      headers: { Authorization: `Bearer ${options.devices.token}` },
                    },
                  }
                : {}),
              ...(options.orchestra
                ? {
                    [ORCHESTRA_SERVER]: {
                      type: "http" as const,
                      url: options.orchestra.url,
                      headers: {
                        Authorization: `Bearer ${options.orchestra.token}`,
                      },
                    },
                  }
                : {}),
              ...(options.computers
                ? {
                    [COMPUTERS_SERVER]: {
                      type: "http" as const,
                      url: options.computers.url,
                      headers: {
                        Authorization: `Bearer ${options.computers.token}`,
                      },
                    },
                  }
                : {}),
              ...(options.turn
                ? {
                    [TURN_SERVER]: {
                      type: "http" as const,
                      // Its tool is in the prompt from the first message, never behind tool search:
                      // the first update_plan rides with the turn's very first tool call.
                      alwaysLoad: true,
                      url: options.turn.url,
                      headers: {
                        Authorization: `Bearer ${options.turn.token}`,
                      },
                    },
                  }
                : {}),
              ...(options.bots
                ? {
                    cadrega_bots: {
                      type: "http" as const,
                      url: options.bots.url,
                      headers: {
                        Authorization: `Bearer ${options.bots.token}`,
                      },
                    },
                  }
                : {}),
              ...(options.browser
                ? {
                    cadrega_browser: {
                      type: "http" as const,
                      url: options.browser.url,
                      headers: {
                        Authorization: `Bearer ${options.browser.token}`,
                      },
                    },
                  }
                : {}),
              ...(options.canvas
                ? {
                    cadrega_canvas: {
                      type: "http" as const,
                      url: options.canvas.url,
                      headers: {
                        Authorization: `Bearer ${options.canvas.token}`,
                      },
                    },
                  }
                : {}),
            },
          }
        : {}),
      abortController: this.controller,
      includePartialMessages: true,
      forwardSubagentText: true,
      // Cadrega stops tasks one at a time from its panel: an interrupt only aborts the turn.
      perTaskStopAffordance: true,
      ...(options.effort
        ? {
            effort: options.effort as
              | "low"
              | "medium"
              | "high"
              | "xhigh"
              | "max",
          }
        : {}),
      // A job's session is an ordinary chat's of this Mac (the owner's change of course, 29 Nov): its
      // setting sources, hooks, servers and environment. One thing apart, kept as it was built: the
      // AUTO MEMORY, which lives in a folder of the job's own (sdk.d.ts: «Custom directory path for
      // auto-memory storage. […] When unset, defaults to ~/.claude/projects/<sanitized-cwd>/memory/.»),
      // off both ways («Enable auto-memory for this project. When false, Claude will not read from or
      // write to the auto-memory directory.») and with no background consolidation. Set in the flag
      // tier, which outranks the user's, project's and local settings files (sdk.d.ts `settings`:
      // «the "flag settings" layer, which has the highest priority among user-controlled settings»).
      settings: options.job
        ? { fastMode: !!options.fastTier, autoMemoryEnabled: false, autoDreamEnabled: false, autoMemoryDirectory: options.job.memory }
        : { fastMode: !!options.fastTier },
      settingSources: ["user", "project", "local"],
      ...(options.resume ? { resume: options.resume } : {}),
      ...(options.model ? { model: options.model } : {}),
      systemPrompt: {
        type: "preset",
        preset: "claude_code",
        append: options.instruction,
      },
      ...permission,
      // The turn plan is the one list the person follows (docs/piano-di-turno.md): Claude Code's own
      // to-do tools would keep a second one beside it.
      ...(options.turn
        ? {
            disallowedTools: ["TodoWrite", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet"],
            // Who calls is decided before the call runs, where the CLI knows it: in every permission
            // mode, the main thread's update_plan/set_goals run at once, never asked; a sub-agent's is denied.
            hooks: {
              PreToolUse: [
                { matcher: `mcp__${TURN_SERVER}__${TURN_PLAN_TOOL}`, hooks: [turnPlanHook] },
                { matcher: `mcp__${TURN_SERVER}__${TURN_GOALS_TOOL}`, hooks: [turnPlanHook] },
                { matcher: `mcp__${TURN_SERVER}__${TURN_QUESTION_TOOL}`, hooks: [turnPlanHook] },
              ],
            },
          }
        : {}),
      // Linking a pull request only records it on the chat: no prompt, as
      // Codex's own attach_artifact asks none. Spazio's pages the same: they
      // keep a Cestino (docs/spazio.md). Styles too: custom ones keep every
      // version, certified ones refuse (docs/stili.md).
      // Chats an agent starts are its own work, shown in its chat and
      // stoppable by the person: no prompt (docs/orchestra.md). So is work entrusted to another
      // Computer: shown in its chat with its stop, run there under that Computer's own limits.
      ...(options.pullRequests || options.imports || options.devices || options.orchestra || options.computers || options.turn || options.canvas || options.wallet?.servers.some((server) => server.name === "cadrega_apps" || server.name === "cadrega_routines")
        ? {
            allowedTools: [
              // An installed app's skills are only read: no prompt, as the file reads they stand for.
              // A routine's reading tools and its run's own ending: no prompt. Creating, changing and deleting ask as any action.
              ...(options.wallet?.servers.some((server) => server.name === "cadrega_routines") ? ["routines_catalog", "routines_list", "routines_get", "routines_preview", "routines_history", "routine_finish"].map((name) => `mcp__cadrega_routines__${name}`) : []),
              ...(options.wallet?.servers.some((server) => server.name === "cadrega_apps") ? ["mcp__cadrega_apps__apps_list", "mcp__cadrega_apps__apps_skill", "mcp__cadrega_apps__apps_data_get", "mcp__cadrega_apps__apps_preview", "mcp__cadrega_apps__apps_versions"] : []),
              ...(options.pullRequests
                ? [
                    "mcp__cadrega_pull_requests__link_pull_request",
                    "mcp__cadrega_pull_requests__list_pull_requests",
                    "mcp__cadrega_pull_requests__unlink_pull_request",
                  ]
                : []),
              ...(options.imports ? ["mcp__cadrega_import__import_chat", "mcp__cadrega_import__importable_chats"] : []),
              // The person allowed agents on this Mac's simulators and iPhones (Dispositivo's agent access): no prompt.
              ...(options.devices ? DEVICES_TOOL_NAMES.map((name) => `mcp__cadrega_devices__${name}`) : []),
              ...(options.orchestra ? ORCHESTRA_TOOLS.map((name) => `mcp__${ORCHESTRA_SERVER}__${name}`) : []),
              ...(options.computers ? COMPUTERS_TOOLS.map((name) => `mcp__${COMPUTERS_SERVER}__${name}`) : []),
              // The turn plan and durable goals only update Cadrega's Activity panel: no prompt.
              ...(options.turn ? [`mcp__${TURN_SERVER}__${TURN_PLAN_TOOL}`, `mcp__${TURN_SERVER}__${TURN_GOALS_TOOL}`, `mcp__${TURN_SERVER}__${TURN_QUESTION_TOOL}`] : []),
              ...(options.canvas ? [...SPAZIO_TOOL_NAMES, ...STYLE_TOOL_NAMES].map((name) => `mcp__cadrega_canvas__${name}`) : []),
            ],
          }
        : {}),
      canUseTool: async (name, input, toolOptions) => {
        const questions =
          name === "AskUserQuestion"
            ? nativeQuestions(input.questions)
            : undefined;
        if (questions && !questions.length)
          return {
            behavior: "deny",
            message: "AskUserQuestion did not contain valid questions",
          };
        // A request from a background agent between turns is activity: the
        // core opens a continuation turn, and the request waits for it.
        const context = await this.currentContext(toolOptions.signal);
        if (!context)
          return {
            behavior: "deny" as const,
            message: "No turn can answer this request",
          };
        const permissionOptions = claudePermissionOptions(
          name,
          toolOptions.suggestions,
        );
        const signal = toolOptions.signal
          ? AbortSignal.any([toolOptions.signal, this.controller.signal])
          : this.controller.signal;
        const task = context.approve(
          {
            ...(questions
              ? {
                  title: name,
                  detail: JSON.stringify(input, null, 2).slice(0, 24000),
                  questions,
                }
              : {
                  ...claudePermissionPresentation(
                    name,
                    input,
                    (toolOptions as { decisionReason?: string }).decisionReason,
                  ),
                  options: permissionOptions.options,
                }),
            native: { itemId: toolOptions.toolUseID },
          },
          signal,
        );
        this.approvalTasks.add(task);
        let decision: Awaited<typeof task>;
        try {
          decision = await task;
        } finally {
          this.approvalTasks.delete(task);
        }
        if (signal.aborted || decision.interrupted)
          return { behavior: "deny" as const, message: "Request expired" };
        if (
          decision.optionId === "remember" &&
          (!permissionOptions.remembered || questions)
        )
          return {
            behavior: "deny" as const,
            message: "Unsupported remembered permission",
          };
        return decision.allow
          ? {
              behavior: "allow" as const,
              ...(!questions &&
              decision.optionId === "remember" &&
              permissionOptions.remembered
                ? { updatedPermissions: [permissionOptions.remembered] }
                : {}),
              updatedInput: questions
                ? {
                    ...input,
                    answers: claudeAnswers(questions, decision.answers),
                  }
                : input,
            }
          : { behavior: "deny" as const, message: "Declined by user" };
      },
    };
    this.q = loadedClaudeSdk().query({ prompt, options: sdkOptions });
    this.authenticated = authenticated;
    if (options.launch?.home) {
      void verifyClaudeIdentity(this.q, options.launch).then(acceptIdentity, rejectIdentity);
      // The reader and input stream both observe this rejection.
      void this.authenticated.catch(() => this.q.close());
    } else {
      acceptIdentity();
      if (typeof this.q.accountInfo === "function")
        void this.q.accountInfo().then(
          (account) => (this.account = account),
          () => {},
        );
    }
  }
  start() {
    this.pumping ??= this.pump();
    return this.pumping;
  }
  private async pump() {
    try {
      await this.authenticated;
      for await (const m of this.q) {
        if (m.type === "rate_limit_event") {
          // The account's windows, one at a time: to the core, even between turns.
          this.limits.set(
            m.rate_limit_info.rateLimitType ?? "unknown",
            m.rate_limit_info,
          );
          const update = claudeUpdate(m.rate_limit_info);
          if (update) this.usageSink?.(update);
          continue;
        }
        this.track(m);
        if (this.sink) this.sink(m);
        else this.idle(m);
      }
      this.exited = null;
    } catch (error) {
      this.exited = error instanceof Error ? error : new Error(String(error));
    } finally {
      // Ended by itself (no close of ours): its children are launchd's now, held or detached
      // nobody can say. They are written to the log and counted, never ended (rule B).
      if (!this.disposed && this.owner)
        void reportLeftovers(this.owner.slice(0, this.owner.indexOf(":")), "left by a session that ended by itself", { conversationId: ownerChat({ CADREGA_PROCESS_OWNER: this.owner }) }).catch(() => {});
      this.closed = true;
      this.channel.close();
      const waiters = this.attachWaiters.splice(0);
      for (const wake of waiters) wake();
      this.onExit?.(this.exited ?? undefined);
    }
  }
  private track(m: SDKMessage) {
    if (m.type === "assistant" && m.parent_tool_use_id)
      for (const block of m.message.content)
        if (block.type === "tool_use") this.subAgentCalls.add(block.id);
    if (m.type !== "system") return;
    // A long tool call of a sub-agent becomes a task of its own, with no
    // parent_tool_use_id: known by the call that started it.
    if (
      m.subtype === "task_started" &&
      m.tool_use_id &&
      this.subAgentCalls.has(m.tool_use_id)
    )
      this.subAgentTasks.add(m.task_id);
    if (m.subtype === "background_tasks_changed") {
      this.rosterAuthoritative = true;
      this.roster = new Map(
        m.tasks.filter((t) => !t.ambient).map((t) => [t.task_id, t.task_type]),
      );
    } else if (m.subtype === "task_started") {
      if (!m.ambient && !m.skip_transcript)
        this.roster.set(m.task_id, m.task_type ?? "task");
    } else if (m.subtype === "task_notification") this.roster.delete(m.task_id);
  }
  private idle(m: SDKMessage) {
    this.bufferedBytes += JSON.stringify(m).length;
    this.buffered.push(m);
    if (
      this.buffered.length > IDLE_BUFFER_FRAMES ||
      this.bufferedBytes > IDLE_BUFFER_BYTES
    ) {
      this.exited = new Error(
        "The Claude session produced more between turns than can be kept",
      );
      void this.close();
      return;
    }
    // A turn opens when there is something to take up: a task reported, or the parent
    // works again by itself. A sub-agent's own progress (its frames carry the Agent
    // call's id) is kept until then: on 2026-11-14 its first frame after a Stop opened
    // «Ripresa automatica» at once, before anything had reported, and the Stop seemed
    // not to have stopped anything. Kept only while there is room: half full, a turn
    // takes it, rather than the session being closed for what it said.
    // A task starting is not news to take up either: on 2026-11-14 a sub-agent's Bash,
    // announced as a task with no parent_tool_use_id, opened a turn right after a Stop.
    const ofSubAgent = !!(m as { parent_tool_use_id?: string | null })
      .parent_tool_use_id;
    const report =
      m.type === "system" &&
      m.subtype === "task_notification" &&
      !this.subAgentTasks.has(m.task_id);
    const parent =
      !ofSubAgent &&
      (m.type === "assistant" ||
        m.type === "stream_event" ||
        m.type === "user" ||
        m.type === "tool_progress" ||
        m.type === "result" ||
        (m.type === "system" && m.subtype === "init"));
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
  /** A turn takes the frames from here on, and the ones kept while nobody read. */
  attach(sink: (m: SDKMessage) => void, context: ProviderContext) {
    this.mcp?.attach(context, context.signal);
    this.context = context;
    this.usageSink = context.usage ?? this.usageSink;
    this.sink = sink;
    this.continuationAsked = false;
    this.pendingTrigger = false;
    this.cause = undefined;
    const buffered = this.buffered;
    this.buffered = [];
    this.bufferedBytes = 0;
    for (const m of buffered) {
      // A result can detach while draining. The remaining frames must be
      // queued for the next reader rather than discarded by the old one.
      if (this.sink) this.sink(m);
      else this.idle(m);
    }
    for (const wake of this.attachWaiters.splice(0)) wake();
  }
  detach() {
    this.mcp?.pause();
    this.sink = null;
    this.context = null;
  }
  get attached() {
    return this.sink !== null;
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
  wakeCause() {
    return this.cause;
  }
  /**
   * The chat's permissions changed while nobody held the session (2026-11-14:
   * a continuation ran with Full Access while the chat said «ask»). Not to
   * Full Access unless launched with it, and not to Auto, which only a launch
   * can confirm; an unconfirmed change closes the session.
   */
  /**
   * The model and effort the live query is on, as far as its acknowledgements tell: its
   * launch's, then each acknowledged change. Unknown (undefined) after a change that was
   * neither acknowledged nor refused: it may still land.
   */
  private running?: { model: string; effort: string } | null;
  /**
   * A live query takes another model (`setModel`) and effort (`applyFlagSettings`), one after
   * the other: the answer is what the query is on after the attempt, as acknowledged (a model
   * taken and an effort refused says so), or undefined when that is not known (closed, or an
   * acknowledgement that timed out). Fast is a launch's: a change of it changes nothing.
   */
  async setModel(selection: { model: string; effort?: string; fast?: boolean }): Promise<{ model: string; effort: string } | undefined> {
    if (this.running === undefined) this.running = { model: this.options.model ?? "", effort: this.options.effort ?? "" };
    if (this.closed) return undefined;
    // What is known (null: not known, after a change left unanswered): then both are asked
    // again, so no path leaves the switch stuck.
    const known = this.running;
    if (!!selection.fast !== !!this.options.fastTier) return known ? { ...known } : undefined;
    const now = known ? { ...known } : undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let late = false;
    const acknowledged = <T>(p: Promise<T>) =>
      Promise.race([
        p,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => { late = true; reject(new Error("Model change acknowledgement timed out")); }, 15_000);
        }),
      ]).finally(() => clearTimeout(timer));
    // An answer after the timeout, of either kind, settles what was known: taken, or where it
    // was. What was not known before stays not known, and the next pick asks again.
    const settle = (change: Promise<unknown>, taken?: { model: string; effort: string }, before?: { model: string; effort: string }) =>
      void change.then(
        () => { if (late && this.running === null && taken) this.running = taken; },
        () => { if (late && this.running === null && before) this.running = before; },
      );
    try {
      if (!now || selection.model !== now.model) {
        const change = this.q.setModel(selection.model || undefined);
        settle(change, now && { ...now, model: selection.model }, now && { ...now });
        await acknowledged(change);
        if (now) now.model = selection.model;
      }
      if (!now || (selection.effort ?? "") !== now.effort) {
        const change = this.q.applyFlagSettings({ effortLevel: (selection.effort || null) as never });
        settle(change, now && { ...now, effort: selection.effort ?? "" }, now && { ...now });
        await acknowledged(change);
        if (now) now.effort = selection.effort ?? "";
      }
      this.running = { model: selection.model, effort: selection.effort ?? "" };
    } catch {
      // Refused: the query is where the acknowledgements left it. Unanswered: not known.
      this.running = late ? null : (now ?? null);
    }
    return this.closed || !this.running ? undefined : { ...this.running };
  }
  async setPermissionMode(mode: PermissionMode) {
    if (this.closed || mode === "auto") return false;
    if (mode === "fullAccess" && this.mode !== "fullAccess") return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.q.setPermissionMode(claudePermissionConfig(mode).permissionMode),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("Permission change acknowledgement timed out")),
            15_000,
          );
        }),
      ]);
      return !this.closed;
    } catch {
      void this.close();
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
  liveTasks() {
    return this.closed ? 0 : this.roster.size;
  }
  isLive(taskId?: string) {
    return !!taskId && this.roster.has(taskId);
  }
  get rosterKnown() {
    return this.rosterAuthoritative;
  }
  async stopTask(taskId: string) {
    await this.q.stopTask(taskId);
  }
  /**
   * `priority`: "next" (the default) reaches the model at its next step;
   * "now" ends the current step and starts with this message.
   */
  async send(
    input: string | AsyncIterable<SDKUserMessage>,
    uuid?: string,
    priority?: "now" | "next",
  ) {
    const stamp = {
      ...(uuid ? { uuid } : {}),
      ...(priority ? { priority } : {}),
    };
    if (typeof input === "string")
      await this.channel.send({
        type: "user",
        ...stamp,
        session_id: this.options.resume ?? "",
        parent_tool_use_id: null,
        message: { role: "user", content: input },
      } as SDKUserMessage);
    else
      for await (const message of input)
        await this.channel.send({ ...message, ...stamp } as SDKUserMessage);
  }
  /** Once: a second call waits for the first (an independent reading, 26 Nov 2026). */
  close() {
    return (this.closing ??= this.closeOnce());
  }
  private async closeOnce() {
    this.disposed = true;
    // Before its first signal (stdin's end, then the SDK's own kill): the CLI's tree, recorded only
    // while its stream is open and its row is this core's child started when the SDK said.
    const pid = this.cliPid;
    const release =
      pid && !this.closed && this.owner
        ? await holdTree(pid, ownerChat({ CADREGA_PROCESS_OWNER: this.owner }), {}, { alive: () => !this.closed, spawnedAt: this.cliSpawnedAt })
        : undefined;
    this.closed = true;
    await this.mcp?.close();
    this.channel.close();
    this.controller.abort();
    await Promise.allSettled([...this.approvalTasks]);
    // Also after the process ended by itself: the SDK releases what it holds.
    try {
      this.q.close();
    } catch {
      /* already gone */
    }
    // Once the CLI has gone (the SDK ends it within about 7 s; not waited for longer), what it held goes too.
    if (typeof release === "function" && pid) void release(gone(pid, 8_000));
  }
}

/** The process is there (signal 0). */
function running(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
/** Resolves once the process has gone, or after `ms` (the hold then ends what is left of its tree). */
async function gone(pid: number, ms: number) {
  for (const end = Date.now() + ms; running(pid) && Date.now() < end; )
    await new Promise((resolve) => setTimeout(resolve, 100));
}

import { personEnvironment } from "../../shared/src/person-environment";
import { MspError, type SpawnedMspConnection } from "@muse-code/sdk";
import type {
  Item as MetaItem,
  SessionReadResult,
  SessionStartResult,
  ViewPageResult,
} from "@muse-code/sdk/dist/src/msp";
import {
  metaControl,
  metaHost,
  metaMcp,
  metaPermissionMode,
  type MetaEvent,
} from "./meta-protocol";
import { MetaNativeChildren } from "./meta-native-children";
import { SessionMcp } from "./session-mcp";
import type { ProviderContext, SessionRuntime } from "./types";
import type { MetaChild } from "./meta-normalizer";

/** Owns one Muse host, including its child subscriptions and per-turn MCP lease. */
export class MetaSession implements SessionRuntime {
  readonly key: string;
  host?: SpawnedMspConnection;
  sessionId = "";
  model = "";
  activeTurnId: string | null = null;
  readonly children = new Map<string, MetaChild>();
  readonly tasks = new Map<string, { sessionId: string; item: MetaItem }>();
  closed = false;
  onContinuation?: () => void;
  onExit?: (error?: Error) => void;
  onFailure?: (error: Error) => void;
  private mcp?: SessionMcp;
  private nativeChildren?: MetaNativeChildren;
  private poll?: NodeJS.Timeout;
  private leaseActive = false;
  private pollingChildren = new Set<string>();
  private pageCursors = new Map<string, string>();
  private awaitingWake = false;
  private sink?: (event: MetaEvent) => void;
  private buffered: MetaEvent[] = [];
  private bytes = 0;
  private queued = 0;
  private queuedBytes = 0;
  private processing = Promise.resolve();
  private ready = false;
  private startup: MetaEvent[] = [];
  private seen = new Set<string>();
  private followed = new Set<string>();
  private followAttempts = new Map<string, number>();
  private taskRevisions = new Map<string, number>();
  private error?: Error;
  constructor(private initial: ProviderContext) {
    this.key = [
      "meta",
      initial.cwd,
      initial.model,
      initial.effort ?? "",
      initial.fastTier ?? "",
      initial.permissionMode ?? "ask",
      initial.bot ? "bot" : "",
      initial.browser ? "browser" : "",
      initial.canvas ? "canvas" : "",
      ...(initial.bots ? ["bots"] : []),
      ...(initial.pullRequests ? ["pullRequests"] : []),
      ...(initial.imports ? ["imports"] : []),
      ...(initial.devices ? ["devices"] : []),
      ...(initial.orchestra ? ["orchestra"] : []),
      ...(initial.computers ? ["computers"] : []),
    ].join("|");
  }
  async open() {
    const c = this.initial;
    const bridge = await SessionMcp.open(c, c.signal);
    this.mcp = bridge?.bridge;
    this.leaseActive = true;
    if (this.mcp) this.mcp.onActivity = () => this.onContinuation?.();
    this.sessionId = c.session?.nativeId ?? "";
    this.host = await metaHost(
      c.cwd,
      { ...personEnvironment(), ...c.env },
      c.permissionMode,
      {
        notify: (event) => this.enqueue(event),
        request: async (event) => {
          this.enqueue({
            method:
              event.method === "approval/request"
                ? "approval/requested"
                : "userInput/requested",
            params: event.params,
          });
          return {};
        },
        failure: (error) => this.fail(error),
      },
    );
    if (this.closed) {
      await this.host.close();
      throw this.error ?? new Error("Meta Code closed during initialization");
    }
    void this.host.exited.then(() => {
      if (!this.closed)
        this.fail(new Error("Meta Code host exited before the session closed"));
    });
    if (
      (bridge || c.wallet) &&
      !this.host.initializeResult.grantedCapabilities.includes("sessionMcp")
    )
      throw new Error(
        "Meta Code does not grant sessionMcp; update the CLI to use Browser, Canvas and Bots",
      );
    const config = metaMcp({ ...bridge?.access, ...(c.wallet ? { wallet: c.wallet } : {}) });
    const opened = (await this.command(
      this.sessionId ? "session/resume" : "session/start",
      this.sessionId
        ? { sessionId: this.sessionId, excludeItems: true, config }
        : {
            workspaceRoot: c.cwd,
            providerId: "meta",
            ...(c.model ? { modelId: c.model } : {}),
            approvalMode: metaPermissionMode(c.permissionMode),
            config,
          },
    )) as unknown as SessionStartResult;
    if (
      !opened.session?.sessionId ||
      (this.sessionId && opened.session.sessionId !== this.sessionId)
    )
      throw new Error("Meta Code did not acknowledge the expected session");
    if (opened.session.workspaceRoot !== c.cwd)
      throw new Error("Meta Code resumed a session in a different workspace");
    this.sessionId = opened.session.sessionId;
    if (
      this.host.initializeResult.serverInfo?.version === "1.4.0" &&
      opened.session.path
    ) {
      this.nativeChildren = new MetaNativeChildren(
        this.host.initializeResult.museHome,
      );
      await this.nativeChildren.add(this.sessionId, opened.session.path, true);
      this.poll = setInterval(() => {
        if (this.liveTasks())
          this.enqueue({
            method: "meta/poll",
            params: { sessionId: this.sessionId },
          });
      }, 300);
      this.poll.unref();
    }
    this.model = opened.session.modelId ?? c.model;
    if (opened.session.activeTurnId)
      throw new Error(
        "Meta Code has an unfinished native turn; resume it in the CLI before sending a new turn",
      );
    // Resume inherits native state: always apply the selected policy and model explicitly.
    await this.command("session/setApprovalMode", {
      sessionId: this.sessionId,
      mode: metaPermissionMode(c.permissionMode),
    });
    if (c.model && this.model !== c.model) {
      await this.command("session/setModel", {
        sessionId: this.sessionId,
        model: { modelId: c.model, providerId: "meta" },
      });
      this.model = c.model;
    }
    this.ready = true;
    for (const e of this.startup.splice(0)) this.enqueue(e);
    await this.flush();
  }
  command(method: string, params: Record<string, unknown>) {
    if (!this.host || this.closed)
      return Promise.reject(new Error("Meta Code session closed"));
    return metaControl(
      this.host.connection.command(method, params, { maxAttempts: 1 }),
      method,
    );
  }
  request(method: string, params: Record<string, unknown>) {
    if (!this.host || this.closed)
      return Promise.reject(new Error("Meta Code session closed"));
    return metaControl(this.host.connection.request(method, params), method);
  }
  private fail(error: Error) {
    if (this.closed || this.error) return;
    this.error = error;
    this.onFailure?.(error);
    this.onExit?.(error);
    void this.close();
  }
  private enqueue(event: MetaEvent) {
    if (this.closed) return;
    const size = JSON.stringify(event).length;
    if (++this.queued > 4000 || (this.queuedBytes += size) > 8_000_000) {
      this.fail(new Error("Meta Code exceeded the event buffer"));
      return;
    }
    if (!this.ready) {
      if (this.startup.length >= 1000) {
        this.fail(new Error("Meta Code exceeded the startup buffer"));
        return;
      }
      this.startup.push(event);
      this.queued--;
      this.queuedBytes -= size;
      return;
    }
    this.processing = this.processing
      .then(async () => {
        this.queued--;
        this.queuedBytes -= size;
        if (!this.closed) await this.process(event);
      })
      .catch((error) =>
        this.fail(error instanceof Error ? error : new Error(String(error))),
      );
  }
  private async process(event: MetaEvent) {
    if (this.nativeChildren && !event.method.startsWith("meta/"))
      for (const child of await this.nativeChildren.read())
        await this.process(child);
    if (event.method === "meta/poll") {
      for (const child of (await this.nativeChildren?.read()) ?? [])
        await this.process(child);
      for (const child of this.children.values())
        if (!this.followed.has(child.sessionId)) await this.follow(child);
      for (const id of this.pollingChildren)
        await this.page(id, this.pageCursors.get(id));
      return;
    }
    const p = event.params;
    if (
      !p ||
      (p.sessionId !== this.sessionId && !this.children.has(p.sessionId))
    )
      return;
    if (event.method === "view/gap") {
      await this.page(p.sessionId, p.after, p.next);
      return;
    }
    if (event.method === "session/viewHealthChanged" && p.health !== "healthy")
      throw new Error("Meta Code lost the native session view");
    const cursor = p.viewCursor
      ? `${p.sessionId}:${p.viewCursor}:${event.method}`
      : undefined;
    if (cursor) {
      if (this.seen.has(cursor)) return;
      if (this.seen.size >= 100000)
        throw new Error("Meta Code session exceeded the event identity budget");
      this.seen.add(cursor);
    }
    if (p.sessionId === this.sessionId) {
      if (event.method === "turn/started") {
        this.activeTurnId = p.turnId;
        this.awaitingWake = false;
      }
      if (event.method === "turn/completed" && this.activeTurnId === p.turnId)
        this.activeTurnId = null;
      if (event.method === "session/modelChanged") this.model = p.modelId;
    }
    const item: MetaItem | undefined = p.item;
    let follow: MetaChild | undefined;
    if (item) {
      if (
        event.method === "meta/nativeChild" &&
        item.controlStatus === "resultReady" &&
        item.childSessionId
      ) {
        // The result is queued for its native parent, which starts its own turn.
        if (
          p.sessionId === this.sessionId &&
          !this.activeTurnId &&
          item.status !== "cancelled"
        )
          this.awaitingWake = true;
        try {
          await this.page(
            item.childSessionId,
            this.pageCursors.get(item.childSessionId),
            undefined,
            true,
          );
        } catch (error) {
          // Stop can win before the child creates a durable session at all.
          if (item.status !== "cancelled" || !this.childNotReady(error))
            throw error;
        }
      }
      const taskKey = `${p.sessionId}:${item.itemId}`;
      if (item.revision > (this.taskRevisions.get(taskKey) ?? 0)) {
        this.taskRevisions.set(taskKey, item.revision);
        if (
          item.status === "inProgress" &&
          (item.kind === "subagent" || item.background)
        )
          this.tasks.set(taskKey, { sessionId: p.sessionId, item });
        else this.tasks.delete(taskKey);
      }
      if (item.kind === "subagent" && item.childSessionId) {
        const child = {
          sessionId: item.childSessionId,
          parentSessionId: p.sessionId,
          item,
        };
        const held = this.children.get(child.sessionId);
        if (!held || item.revision > held.item.revision)
          this.children.set(child.sessionId, child);
        if (!this.followed.has(child.sessionId)) follow = child;
      }
    }
    this.publish(event);
    if (follow) await this.follow(follow);
  }
  private childNotReady(error: unknown) {
    return (
      !!this.nativeChildren &&
      error instanceof MspError &&
      ["sessionNotFound", "sessionNotLoaded"].includes(error.kind)
    );
  }
  private async follow(follow: MetaChild) {
    this.followed.add(follow.sessionId);
    try {
      // Subscribe from an observed head, then page the prefix. The serial pump
      // holds live frames until the prefix is normalized, including nested children.
      const read = (await this.request("session/read", {
        sessionId: follow.sessionId,
        excludeItems: true,
      })) as unknown as SessionReadResult;
      if (this.nativeChildren && read.session?.path)
        await this.nativeChildren.add(follow.sessionId, read.session.path);
      try {
        await this.request("view/subscribe", {
          sessionId: follow.sessionId,
          after: read.viewCursor,
        });
      } catch (error) {
        // 1.4.0 children are readable but not registered in the host subscription map.
        if (
          !this.nativeChildren ||
          !(error instanceof MspError) ||
          !["sessionNotFound", "sessionNotLoaded"].includes(error.kind)
        )
          throw error;
        this.pollingChildren.add(follow.sessionId);
      }
      await this.page(follow.sessionId);
      this.followAttempts.delete(follow.sessionId);
    } catch (error) {
      if (!this.childNotReady(error)) throw error;
      if (follow.item.status === "cancelled") return;
      // start_attested can precede journal registration. Retry from the existing
      // native identity on the next poll, never create or resume the child here.
      const attempt = (this.followAttempts.get(follow.sessionId) ?? 0) + 1;
      if (attempt >= 30)
        throw new Error("Meta Code child session did not become readable");
      this.followAttempts.set(follow.sessionId, attempt);
      this.followed.delete(follow.sessionId);
    }
  }
  private async page(
    sessionId: string,
    cursor?: string,
    stop?: string,
    settled = false,
  ) {
    for (let i = 0; i < 100; i++) {
      const page = (await this.request("view/page", {
        sessionId,
        limit: 200,
        ...(cursor ? { cursor } : {}),
      })) as unknown as ViewPageResult;
      for (const event of page.events) {
        const params = event.params as any;
        // 1.4.0 synthesizes a terminal at the current journal tail while the
        // child is still running. That cursor is reused for the real result.
        // Do not consume/dedupe it until a durable outcome exists.
        if (
          this.nativeChildren &&
          !settled &&
          (params.item?.failureReason === "incomplete" ||
            params.item?.reason === "incomplete" ||
            (event.method === "turn/completed" &&
              params.reason === "incomplete"))
        )
          return;
        await this.process(event as MetaEvent);
        this.pageCursors.set(sessionId, (event.params as any).viewCursor);
        if ((event.params as any).viewCursor === stop) return;
      }
      if (!page.nextCursor) {
        if (stop)
          throw new Error("Meta Code could not fill the reported event gap");
        return;
      }
      if (cursor === page.nextCursor)
        throw new Error("Meta Code child history stopped advancing");
      cursor = page.nextCursor;
    }
    throw new Error("Meta Code child history exceeded the paging budget");
  }
  private publish(event: MetaEvent) {
    if (this.sink) {
      this.sink(event);
      return;
    }
    this.bytes += JSON.stringify(event).length;
    if (this.buffered.length >= 4000 || this.bytes > 8_000_000)
      throw new Error("Meta Code exceeded the idle activity buffer");
    this.buffered.push(event);
    this.onContinuation?.();
  }
  async attach(c: ProviderContext, sink: (event: MetaEvent) => void) {
    if (this.error) throw this.error;
    if (!this.leaseActive) this.mcp?.attach(c, c.signal);
    this.leaseActive = true;
    this.sink = sink;
    const pending = this.buffered.splice(0);
    this.bytes = 0;
    for (const e of pending) sink(e);
  }
  detach() {
    this.sink = undefined;
    this.leaseActive = false;
    this.mcp?.pause();
  }
  async flush() {
    await this.processing;
    if (this.error) throw this.error;
  }
  liveTasks() {
    return this.tasks.size + (this.awaitingWake ? 1 : 0);
  }
  pendingActivity() {
    return this.buffered.length > 0 || this.queued > 0 || !!this.mcp?.pending();
  }
  async stopTask(id: string) {
    const task = [...this.tasks.values()].find(
      (t) =>
        t.item.itemId === id ||
        t.item.subagentId === id ||
        t.item.childSessionId === id,
    );
    if (!task) throw new Error("Meta Code execution is no longer live");
    await this.command(task.item.subagentId ? "subagent/stop" : "task/stop", {
      sessionId: task.sessionId,
      ...(task.item.subagentId
        ? { subagentId: task.item.subagentId }
        : { taskId: task.item.itemId }),
    });
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.poll);
    this.sink = undefined;
    this.buffered = [];
    this.startup = [];
    await this.mcp?.close();
    await this.host?.close();
  }
}

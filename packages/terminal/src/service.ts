import { person } from "../../shared/src/processes";
import { personEnvironment } from "../../shared/src/person-environment";
import { randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile, stat, chmod } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { IPty } from "node-pty";
import type {
  EnvironmentResource,
  EnvironmentSnapshot,
  ParsedCommand,
  TerminalOutput,
} from "@cadrega/contracts";
import { OutputRing } from "./output";
import {
  descendants,
  listeners,
  processes,
  processOwner,
  sameProcess,
  stopProcesses,
  usage,
  type ProcessIdentity,
} from "./processes";
import { judge, sum, type Usage } from "./usage";
import { reportLeftovers } from "./leftovers";
import { windowsTerminalShell } from "./windows";

type Session = {
  info: EnvironmentResource;
  pty: IPty;
  output: OutputRing;
  identity?: ProcessIdentity;
  stopping?: Promise<void>;
  descendants: Map<number, ProcessIdentity>;
};
type Observed = { info: EnvironmentResource; identity: ProcessIdentity };
export type TerminalCommand = Extract<
  ParsedCommand,
  { method: `terminal.${string}` | `environment.${string}` }
>;
const require = createRequire(import.meta.url);

/** Core-owned PTYs: no timeout, no renderer ownership, no output in the event journal. */
export class TerminalService {
  private sessions = new Map<string, Session>();
  private observed = new Map<string, Observed>();
  /** Delivery 3: when each server was first seen listening on each port (`<id>:<port>` → ms), for its row's «since». */
  private listeningSince?: Map<string, number>;
  /** What each terminal and server costs as of the last scan, and since when its CPU is high. */
  private usages = new Map<string, Usage>();
  private highSince = new Map<string, number>();
  private owners = new Map<
    number,
    {
      identity: ProcessIdentity;
      owner?: {
        conversationId: string;
        terminalId?: string;
        source: "user" | "agent";
      };
      checked: number;
    }
  >();
  private scanning?: Promise<void>;
  private timer?: ReturnType<typeof setInterval>;
  private discoveryError?: string;
  private closed = false;
  private pending = new Set<Promise<unknown>>();
  private constructor(readonly namespace: string) {}
  /**
   * Once after a start: what this namespace's providers left under launchd (a core that crashed,
   * sessions that ended by themselves) is written to the log and counted, never ended
   * (leftovers.ts). The chats at work are skipped: what their sessions detach is theirs.
   */
  reportOrphans(busy?: (conversationId: string) => boolean) {
    if (process.platform === "win32") return Promise.resolve(0);
    const keep = [...this.sessions.values()].flatMap((s) => [...s.descendants.values(), ...(s.identity ? [s.identity] : [])]);
    return reportLeftovers(this.namespace, "found at the start, left by an earlier session or core", { keep, busy }).catch((error) => {
      console.warn("Cadrega: leftovers could not be checked:", String(error));
      return 0;
    });
  }
  /** Every terminal's process and the servers it watches: never ended as what a session held (held.ts). */
  ownProcesses() {
    return [
      ...[...this.sessions.values()].flatMap((s) => [...s.descendants.values(), ...(s.identity ? [s.identity] : [])]),
      ...[...this.observed.values()].map((o) => o.identity),
    ];
  }
  static async create(dataDir: string) {
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    const path = join(dataDir, "process-namespace");
    let namespace: string;
    try {
      namespace = (await readFile(path, "utf8")).trim();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      namespace = randomBytes(16).toString("hex");
      await writeFile(path, namespace, { mode: 0o600, flag: "wx" });
    }
    if (!/^[0-9a-f]{32}$/.test(namespace))
      throw new Error("Invalid process namespace");
    return new TerminalService(namespace);
  }
  /**
   * Between reads the scan serves the terminals alone: it remembers their descendants, which
   * may outlive their shell and must still be found to be stopped. Every reader scans for
   * itself (`list`, `stop`, `close`), so with no terminal to follow nothing runs: on a clock
   * it was a `ps` and an `lsof` every three seconds for the whole life of the core.
   */
  private follow() {
    if (this.timer || this.closed) return;
    this.timer = setInterval(() => {
      const needed = [...this.sessions.values()].some(
        (s) => s.info.status !== "exited" || s.descendants.size,
      );
      if (needed) return void this.scan();
      clearInterval(this.timer);
      this.timer = undefined;
    }, 3000);
    this.timer.unref();
  }
  env(conversationId: string) {
    return { CADREGA_PROCESS_OWNER: `${this.namespace}:${conversationId}` };
  }
  private session(conversationId: string, id: string) {
    const s = this.sessions.get(id);
    if (!s || s.info.conversationId !== conversationId)
      throw new Error("Terminale non trovato in questa conversazione.");
    return s;
  }
  async request(
    cmd: TerminalCommand,
    cwd: string,
    source: "user" | "agent" = "user",
  ) {
    if (this.closed) throw new Error("I terminali si stanno chiudendo.");
    const task = this.handle(cmd, cwd, source);
    this.pending.add(task);
    try {
      return await task;
    } finally {
      this.pending.delete(task);
    }
  }
  private async handle(
    cmd: TerminalCommand,
    cwd: string,
    source: "user" | "agent",
  ) {
    if (cmd.method === "terminal.open") return this.open(cmd, cwd, source);
    if (cmd.method === "environment.list") return this.list(cmd.conversationId);
    if (cmd.method === "environment.stop")
      return this.stop(cmd.conversationId, cmd.id);
    const s = this.session(cmd.conversationId, cmd.id);
    switch (cmd.method) {
      case "terminal.read":
        return {
          // A tail is read to be drawn again: at the terminal's own size, lines
          // wrap and overwrite where they did on screen.
          ...(cmd.tail
            ? { ...s.output.tail(cmd.tail), cols: s.pty.cols, rows: s.pty.rows }
            : s.output.read(cmd.offset)),
          status: s.info.status,
        } satisfies TerminalOutput;
      case "terminal.clear":
        s.output.clear();
        return { offset: s.output.offset };
      case "terminal.remove":
        if (s.info.status !== "exited")
          throw new Error("Ferma il terminale prima di rimuoverlo.");
        this.sessions.delete(cmd.id);
        return { removed: true };
      case "terminal.write":
        if (s.info.status !== "running")
          throw new Error("Terminale terminato.");
        s.pty.write(cmd.data);
        return { written: true };
      case "terminal.resize":
        if (s.info.status === "running") s.pty.resize(cmd.cols, cmd.rows);
        return { resized: true };
    }
  }
  private async open(
    cmd: Extract<TerminalCommand, { method: "terminal.open" }>,
    cwd: string,
    source: "user" | "agent",
  ) {
    if (!(await stat(cwd)).isDirectory())
      throw new Error("Cartella di lavoro non disponibile.");
    const pty = require("node-pty") as typeof import("node-pty");
    // Some package managers strip the executable bit from node-pty's helper. Windows has none:
    // node-pty runs ConPTY there.
    if (process.platform !== "win32") {
      const root = dirname(require.resolve("node-pty/package.json"));
      for (const dir of [
        "build/Release",
        `prebuilds/${process.platform}-${process.arch}`,
      ])
        await chmod(join(root, dir, "spawn-helper"), 0o755).catch(() => {});
    }
    if (this.closed) throw new Error("I terminali si stanno chiudendo.");
    // Limits never silently stop live work. Finished histories are evicted first.
    const active = [...this.sessions.values()].filter(
      (s) => s.info.status !== "exited",
    );
    if (
      active.length >= 64 ||
      active.filter((s) => s.info.conversationId === cmd.conversationId)
        .length >= 16
    )
      throw new Error(
        "Limite raggiunto: ferma un terminale prima di aprirne un altro (16 per chat, 64 totali).",
      );
    while (this.sessions.size >= 96) {
      const oldest = [...this.sessions.values()].find(
        (s) => s.info.status === "exited",
      );
      if (!oldest) break;
      this.sessions.delete(oldest.info.id);
    }
    // The person's terminal: their environment (packages/shared/src/person-environment.ts),
    // without Cadrega's own marks of another process, nor Node's start options of the core's.
    // Windows: PowerShell 7, Windows PowerShell, COMSPEC or cmd, one command given encoded (windows.ts).
    const id = randomUUID();
    const windows =
      process.platform === "win32"
        ? windowsTerminalShell(personEnvironment(), existsSync, cmd.command)
        : undefined;
    const shell =
      windows?.file ??
      (personEnvironment().SHELL ||
        (process.platform === "darwin" ? "/bin/zsh" : "/bin/bash"));
    const child = person.pty(
      pty,
      shell,
      windows ? windows.args : cmd.command ? ["-lc", cmd.command] : ["-l"],
      {
        name: "xterm-256color",
        cols: cmd.cols,
        rows: cmd.rows,
        cwd,
        env: {
          ...this.env(cmd.conversationId),
          CADREGA_TERMINAL_ID: id,
          CADREGA_PROCESS_SOURCE: source,
          PWD: cwd,
          TERM: "xterm-256color",
        },
      },
      (key) => /^(ELECTRON_|CADREGA_|NODE_OPTIONS$)/.test(key),
    );
    const info: EnvironmentResource = {
      id,
      terminalId: id,
      conversationId: cmd.conversationId,
      kind: "terminal",
      source,
      title:
        cmd.title || (cmd.command ? cmd.command.slice(0, 100) : "Terminale"),
      command: cmd.command,
      cwd,
      pid: child.pid,
      status: "running",
      startedAt: Date.now(),
      ports: [],
    };
    const s: Session = {
      info,
      pty: child,
      output: new OutputRing(),
      descendants: new Map(),
    };
    this.sessions.set(id, s);
    this.follow();
    const data = child.onData((chunk) => s.output.append(chunk));
    const exit = child.onExit((event) => {
      s.info.status = "exited";
      s.info.exitCode = event.exitCode;
      data.dispose();
      exit.dispose();
    });
    // Capture before a fast command can exit; no stale PID is used for signals.
    try {
      s.identity = (await processes()).find((p) => p.pid === child.pid);
    } catch (error) {
      child.kill();
      this.sessions.delete(id);
      throw error;
    }
    return { ...s.info };
  }
  async scan() {
    if (this.scanning) return this.scanning;
    this.scanning = this.discover()
      .catch((error) => {
        this.discoveryError = String(error);
      })
      .finally(() => {
        this.scanning = undefined;
      });
    return this.scanning;
  }
  private async discover() {
    const [all, ports, costs] = await Promise.all([processes(), listeners(), usage().catch(() => undefined)]);
    const now = new Map(all.map((p) => [p.pid, p]));
    for (const session of this.sessions.values()) {
      // Remember descendants even if the shell exits and they become reparented.
      const roots = [
        ...session.descendants.values(),
        ...(session.identity ? [session.identity] : []),
      ];
      session.descendants = new Map(
        roots
          .filter((p) => sameProcess(p, now.get(p.pid)))
          .flatMap((p) => descendants(p, all))
          .map((p) => [p.pid, p]),
      );
    }
    const found = new Map<string, Observed>();
    for (const [pid, listening] of ports) {
      const identity = now.get(pid);
      if (!identity) continue;
      let cached = this.owners.get(pid);
      if (
        // Windows: by descent, as this scan found it, so read again each time (it costs nothing).
        process.platform === "win32" ||
        !cached ||
        !sameProcess(cached.identity, identity) ||
        (!cached.owner && Date.now() - cached.checked > 30000)
      ) {
        const owner =
          process.platform === "win32"
            ? this.ownerByDescent(pid)
            : await processOwner(pid, this.namespace).catch(() => undefined);
        cached = { identity, owner, checked: Date.now() };
        this.owners.set(pid, cached);
      }
      if (!cached.owner) continue;
      const { conversationId, terminalId } = cached.owner;
      const session = terminalId ? this.sessions.get(terminalId) : undefined;
      const id = `process:${pid}:${Date.parse(identity.started)}`;
      const seenAt = Date.now();
      const since = (this.listeningSince ??= new Map());
      found.set(id, {
        identity,
        info: {
          id,
          conversationId,
          terminalId: session?.info.id,
          kind: "server",
          source: session?.info.source ?? cached.owner.source,
          title: session?.info.command
            ? session.info.title
            : identity.command.split("/").at(-1) || "Server locale",
          pid,
          status: "running",
          startedAt: Date.parse(identity.started) || Date.now(),
          ports: listening,
          // Delivery 3: who started it, plainly (a terminal of the chat, or one of its agents
          // directly: both carry the chat's mark), and since when it listens on each port. Read from
          // what the process holds (lsof): no port is ever connected to.
          startedBy: session ? "terminal" : "agent",
          listening: listening.map((port) => {
            const key = `${id}:${port}`;
            const first = since.get(key) ?? seenAt;
            since.set(key, first);
            return { port, since: first };
          }),
        },
      });
    }
    this.observed = found;
    for (const key of [...(this.listeningSince?.keys() ?? [])]) {
      const [kind, pid, started, port] = key.split(":");
      if (!found.get(`${kind}:${pid}:${started}`)?.info.ports.includes(Number(port))) this.listeningSince?.delete(key);
    }
    // What each costs: the command and everything it started, as the row says it (usage.ts).
    if (costs) {
      const at = Date.now();
      const usages = new Map<string, Usage>();
      const weigh = (id: string, owned: ProcessIdentity[]) => {
        const u = sum(owned, costs);
        const { heavy, highSince } = judge(u.memoryMb, u.cpu, this.highSince.get(id), at);
        if (highSince === undefined) this.highSince.delete(id);
        else this.highSince.set(id, highSince);
        usages.set(id, { ...u, ...(heavy ? { heavy } : {}) });
      };
      // Only processes whose identity holds (the PID and its start, against this scan's
      // snapshot, and again against the reading of the use, `sum`): a PID the system gave to
      // another process is not the terminal's. Its descendants were checked the same way above,
      // and still count once its shell has ended.
      for (const session of this.sessions.values()) {
        const root = session.identity && sameProcess(session.identity, now.get(session.identity.pid)) ? [session.identity] : [];
        if (session.info.status !== "exited" || session.descendants.size) weigh(session.info.id, [...root, ...session.descendants.values()]);
      }
      for (const [id, o] of found) weigh(id, descendants(o.identity, all));
      for (const id of this.highSince.keys()) if (!usages.has(id)) this.highSince.delete(id);
      this.usages = usages;
    }
    for (const [pid] of this.owners) if (!now.has(pid)) this.owners.delete(pid);
    this.discoveryError = undefined;
  }
  /**
   * Windows: whose a listening process is, by descent alone (no reading of another process's
   * environment there): one of a terminal's descendants, as this scan found them, is that
   * terminal's. A server an agent started outside a terminal is not shown on Windows.
   */
  private ownerByDescent(pid: number) {
    for (const session of this.sessions.values())
      if (session.descendants.has(pid))
        return {
          conversationId: session.info.conversationId,
          terminalId: session.info.id,
          source: session.info.source,
        };
    return undefined;
  }
  async list(conversationId: string): Promise<EnvironmentSnapshot> {
    await this.scan();
    const cost = (id: string) => {
      const u = this.usages.get(id);
      return u ? { usage: u } : {};
    };
    const servers = [...this.observed.values()]
      .filter((p) => p.info.conversationId === conversationId)
      .map((p) => ({ ...p.info, ...cost(p.info.id) }));
    const terminals = [...this.sessions.values()]
      .filter((s) => s.info.conversationId === conversationId)
      .map((s) => ({
        ...s.info,
        ...cost(s.info.id),
        ports: [
          ...new Set(
            servers
              .filter((p) => p.terminalId === s.info.id)
              .flatMap((p) => p.ports),
          ),
        ],
        startedBy: "terminal" as const,
        listening: servers
          .filter((p) => p.terminalId === s.info.id)
          .flatMap((p) => p.listening ?? [])
          .filter((l, i, all) => all.findIndex((o) => o.port === l.port) === i),
      }));
    return {
      resources: [...terminals, ...servers],
      ...(this.discoveryError ? { discoveryError: this.discoveryError } : {}),
    };
  }
  private async stop(
    conversationId: string,
    id: string,
  ): Promise<void | { stopped: boolean }> {
    const s = this.sessions.get(id);
    if (s && s.info.conversationId === conversationId) {
      if (s.stopping) return s.stopping;
      s.stopping = this.stopSession(s).finally(() => {
        s.stopping = undefined;
      });
      return s.stopping;
    }
    await this.scan();
    const server = this.observed.get(id);
    if (!server || server.info.conversationId !== conversationId)
      throw new Error("Processo non trovato in questa conversazione.");
    const all = await processes();
    const terminal = server.info.terminalId
      ? this.sessions.get(server.info.terminalId)
      : undefined;
    if (terminal?.info.command)
      return this.stop(conversationId, terminal.info.id);
    let root = server.identity;
    // In an interactive shell, stop the foreground job's wrapper (npm/python), preserving the shell.
    if (
      terminal?.identity &&
      sameProcess(
        terminal.identity,
        all.find((p) => p.pid === terminal.info.pid),
      )
    ) {
      const visited = new Set<number>();
      while (root.ppid !== terminal.info.pid && !visited.has(root.ppid)) {
        visited.add(root.ppid);
        const parent = all.find((p) => p.pid === root.ppid);
        if (!parent || !terminal.descendants.has(parent.pid)) break;
        root = parent;
      }
    }
    if (
      sameProcess(
        root,
        all.find((p) => p.pid === root.pid),
      )
    )
      await stopProcesses(descendants(root, all));
    await this.scan();
    return { stopped: true };
  }
  private async stopSession(s: Session) {
    const previous = s.info.status;
    s.info.status = "stopping";
    try {
      await this.scan();
      const all = await processes();
      const roots = [...this.observed.values()]
        .filter((p) => p.info.terminalId === s.info.id)
        .map((p) => p.identity);
      roots.push(...s.descendants.values());
      if (s.identity) roots.push(s.identity);
      const targets = roots
        .filter((root) =>
          sameProcess(
            root,
            all.find((p) => p.pid === root.pid),
          ),
        )
        .flatMap((root) => descendants(root, all));
      await stopProcesses([
        ...new Map(targets.map((p) => [p.pid, p])).values(),
      ]);
      s.info.status = "exited";
      await this.scan();
    } catch (error) {
      if (s.info.status === "stopping") s.info.status = previous;
      throw error;
    }
  }
  async close() {
    this.closed = true;
    clearInterval(this.timer);
    await Promise.allSettled([...this.pending]);
    await this.scan();
    const all = await processes();
    // One shared capture/escalation for shutdown, even with dozens of terminals.
    const roots = [
      ...[...this.sessions.values()].flatMap((s) => [
        ...s.descendants.values(),
        ...(s.identity ? [s.identity] : []),
      ]),
      ...[...this.observed.values()].map((s) => s.identity),
    ];
    const targets = roots
      .filter((root) =>
        sameProcess(
          root,
          all.find((p) => p.pid === root.pid),
        ),
      )
      .flatMap((root) => descendants(root, all));
    await stopProcesses([...new Map(targets.map((p) => [p.pid, p])).values()]);
    for (const s of this.sessions.values()) s.info.status = "exited";
  }
}

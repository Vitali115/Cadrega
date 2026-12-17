import { personEnvironment } from "../../shared/src/person-environment";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, lstat } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  antigravityLoginUrl,
  type AntigravityLogin,
  type AntigravityStatus,
} from "@cadrega/contracts";
import { signalProcessTree } from "../../shared/src/process-tree";
import { person } from "../../shared/src/processes";
import { stripVTControlCharacters } from "node:util";
import { probeAntigravity } from "../../providers/src/antigravity-protocol";
import {
  antigravityTokenPath,
  resolveAntigravityRuntime,
} from "../../providers/src/antigravity-runtime";
import {
  installAntigravity,
  resolveAntigravityInstallation,
} from "../../providers/src/antigravity-installation";

const SIGN_IN_MS = 10 * 60_000;
interface LoginFlow {
  view: AntigravityLogin;
  controller: AbortController;
  work: Promise<void>;
  expiresAt: number;
  submit?: (code: string) => void;
}

/** Owns only Cadrega's ACP installation and sign-in process, never other agents. */
export class AntigravityService {
  readonly env: NodeJS.ProcessEnv;
  onChange?: () => void;
  onInstalling?: () => void;
  /** A sign-in's completion, told once per attempt when this service learns it (docs/notch.md). */
  loginEnded?: (status: AntigravityLogin["status"]) => void;
  private flow?: LoginFlow;
  private connected = false;
  /** The last confirmation's answer: the catalog takes it instead of launching the runtime again. */
  lastProbe?: { at: number; result: { models: unknown[]; permissionModes?: unknown } };
  private stopped = false;
  private installing?: Promise<AntigravityStatus>;
  private installController?: AbortController;
  private readonly root: string;
  get busy() {
    return !!this.installing || this.flow?.view.status === "pending";
  }
  constructor(
    private options: {
      root: string;
      cwd: string;
      env?: NodeJS.ProcessEnv;
      /** Native boundaries injected by protocol tests; production always uses the real runtime. */
      launch?: typeof resolveAntigravityRuntime;
      probe?: typeof probeAntigravity;
    },
  ) {
    this.root = resolve(options.root);
    this.env = {
      ...(options.env ?? personEnvironment()),
      CADREGA_ANTIGRAVITY_DIR: this.root,
    };
  }

  async status(): Promise<AntigravityStatus> {
    const runtime = await resolveAntigravityInstallation(this.root, this.env);
    return {
      installed: !!runtime,
      ...(runtime
        ? {
            binary: runtime.binary,
            ...(runtime.version ? { version: runtime.version } : {}),
          }
        : {}),
      state: !runtime
        ? "unavailable"
        : this.flow?.view.status === "pending"
          ? "connecting"
          : this.connected
            ? "connected"
            : "signedOut",
      ...(this.flow ? { login: { ...this.flow.view } } : {}),
      ...(this.flow?.view.status === "failed"
        ? { error: this.flow.view.error }
        : {}),
    };
  }

  /** A saved login is confirmed with the runtime before reporting connected. */
  async refresh(): Promise<AntigravityStatus> {
    if (this.flow?.view.status === "pending") return this.status();
    const previous = this.flow;
    const profile = resolve(
      this.env.CADREGA_ANTIGRAVITY_PROFILE_DIR || join(this.root, "profile"),
    );
    try {
      if (!(await lstat(antigravityTokenPath(profile))).isFile()) throw new Error("Missing token");
      const probe = await (this.options.probe ?? probeAntigravity)(
        this.options.cwd,
        this.env,
      );
      if (previous !== this.flow) return this.status();
      this.connected = probe.models.length > 0;
      this.lastProbe = { at: Date.now(), result: probe };
    } catch {
      if (previous !== this.flow) return this.status();
      this.connected = false;
      this.lastProbe = undefined;
    }
    return this.status();
  }
  /** A probe of this profile made elsewhere (the catalog's): it counts as a confirmation. */
  observe(result: { models: unknown[]; permissionModes?: unknown }) {
    if (this.flow?.view.status === "pending") return;
    this.connected = result.models.length > 0;
    this.lastProbe = { at: Date.now(), result };
  }

  install(): Promise<AntigravityStatus> {
    if (this.stopped)
      return Promise.reject(new Error("Antigravity setup is closed"));
    return (this.installing ??= (async () => {
      this.installController = new AbortController();
      await installAntigravity(this.root, this.installController.signal, () => this.onInstalling?.());
      this.onChange?.();
      return this.status();
    })().finally(() => {
      this.installing = undefined;
      this.installController = undefined;
    }));
  }

  async login(): Promise<AntigravityLogin> {
    if (this.stopped) throw new Error("Antigravity setup is closed");
    const pending = this.pendingLogin();
    if (pending) return { ...pending.view };
    // A failed/completed receipt may arrive before its owned process exits.
    // Drain it before starting another authentication flow on the same profile.
    await this.flow?.work;
    if (!(await resolveAntigravityInstallation(this.root, this.env)))
      throw new Error("Install Antigravity before signing in");
    if (this.stopped) throw new Error("Antigravity setup is closed");
    // Installation lookup can yield: a second click reuses the admitted flow.
    const admitted = this.pendingLogin();
    if (admitted) return { ...admitted.view };
    const flow: LoginFlow = {
      view: { id: randomUUID(), status: "pending" },
      controller: new AbortController(),
      expiresAt: Date.now() + SIGN_IN_MS,
      work: Promise.resolve(),
    };
    this.flow = flow;
    this.lastProbe = undefined;
    this.connected = false;
    flow.work = this.authorize(flow)
      .catch((error: unknown) => {
        if (flow.view.status !== "pending") return;
        flow.view = {
          id: flow.view.id,
          status: "failed",
          error: authFailure(error),
        };
      })
      .finally(() => this.onChange?.());
    return { ...flow.view };
  }

  get loginExpiresAt() {
    return this.flow?.expiresAt;
  }

  private pendingLogin() {
    return this.flow?.view.status === "pending" ? this.flow : undefined;
  }

  loginStatus(id: string): AntigravityLogin {
    if (this.flow?.view.id !== id)
      throw new Error("Antigravity sign-in is no longer current");
    return { ...this.flow.view };
  }

  async cancelLogin(id: string): Promise<AntigravityLogin> {
    if (this.flow?.view.id !== id)
      throw new Error("Antigravity sign-in is no longer current");
    const flow = this.flow;
    if (flow.view.status === "pending") {
      flow.view = { id, status: "cancelled" };
      flow.controller.abort();
      await flow.work;
    }
    return { ...flow.view };
  }

  async completeLogin(id: string, code: string): Promise<AntigravityLogin> {
    const flow = this.pendingLogin();
    if (!flow || flow.view.id !== id || !flow.view.requiresCode || !flow.submit)
      throw new Error("Antigravity sign-in is no longer waiting for a code.");
    const value = code.trim();
    if (!value || value.length > 4096 || /[\r\n\0]/.test(value))
      throw new Error("Paste one Google authorization code or callback URL.");
    flow.submit(value);
    await flow.work;
    return { ...flow.view };
  }

  private async authorize(flow: LoginFlow) {
    const loginRoot = join(this.root, "logins");
    await mkdir(loginRoot, { recursive: true, mode: 0o700 });
    const folder = await mkdtemp(join(loginRoot, "attempt-"));
    const urlFile = join(folder, "url.txt");
    const { signal } = flow.controller;
    let release: (() => Promise<void>) | undefined;
    let poll: ReturnType<typeof setInterval> | undefined;
    const pendingLines: ReturnType<typeof setTimeout>[] = [];
    let timeout = setTimeout(() => flow.controller.abort(new Error("timed out")), flow.expiresAt - Date.now());
    try {
      signal.throwIfAborted();
      const launch = await (this.options.launch ?? resolveAntigravityRuntime)({
        ...this.env,
        CADREGA_ANTIGRAVITY_AUTH_URL_FILE: urlFile,
      });
      release = launch.release;
      signal.throwIfAborted();
      // The ACP login command owns OAuth state and PKCE. The interactive ACP
      // authenticate method instead opens a local onboarding SPA on 1.5.32.
      const masked = Object.fromEntries(Object.keys(personEnvironment()).filter(key => !(key in launch.env)).map(key => [key, undefined]));
      const child = person.spawn(launch.binary, launch.args, {
        cwd: folder,
        env: { ...masked, ...launch.env, PWD: folder, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1" },
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
        windowsHide: true,
      });
      const stop = () => {
        if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
        try {
          if (!signalProcessTree(child.pid, "SIGKILL")) child.kill("SIGKILL");
        } catch { child.kill("SIGKILL"); }
      };
      signal.addEventListener("abort", stop, { once: true });
      const exited = new Promise<number | null>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", resolve);
      });
      child.stdin.on("error", () => flow.controller.abort(new Error("Code rejected")));
      const publish = (value: string) => {
        if (signal.aborted || this.flow !== flow || flow.view.status !== "pending" || flow.view.authUrl) return;
        const authUrl = antigravityLoginUrl(value);
        const callback = new URL(new URL(authUrl).searchParams.get("redirect_uri")!);
        const requiresCode = callback.origin === "https://antigravity.google";
        flow.view = { ...flow.view, authUrl, requiresCode };
        if (requiresCode) flow.submit = (code) => {
          flow.submit = undefined;
          clearTimeout(timeout);
          timeout = setTimeout(() => flow.controller.abort(new Error("timed out")), 90_000);
          child.stdin.end(code + "\n");
        };
      };
      // Keep partial lines across chunks. Never expose the process output, even on failure.
      let diagnostic = "";
      for (const [index, stream] of [child.stdout, child.stderr].entries()) {
        let partial = "";
        stream.setEncoding("utf8").on("data", (chunk: string) => {
          diagnostic = (diagnostic + chunk).slice(-4096);
          if (flow.view.authUrl) return;
          clearTimeout(pendingLines[index]);
          const text = stripVTControlCharacters(partial + chunk);
          for (const match of text.matchAll(/https:\/\/accounts\.google\.com\/\S+(?=\s)/g)) {
            try { publish(match[0]); } catch { /* unrelated output */ }
          }
          partial = text.split(/\s/).at(-1)!.slice(-16384);
          // Some CLI builds print a URL without a newline and wait on the other stream.
          if (partial.startsWith("https://accounts.google.com/"))
            pendingLines[index] = setTimeout(() => {
              try { publish(partial); } catch { /* still incomplete */ }
            }, 250);
        });
      }
      let reading = false;
      poll = setInterval(() => {
        if (reading || flow.view.authUrl || signal.aborted) return;
        reading = true;
        void readFile(urlFile, "utf8").then(raw => {
          if (raw.trim()) publish(raw.trim());
        }).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") flow.controller.abort(new Error("Invalid sign-in URL"));
        }).finally(() => { reading = false; });
      }, 120);
      const result = await exited;
      signal.removeEventListener("abort", stop);
      clearInterval(poll);
      signal.throwIfAborted();
      if (result !== 0)
        throw new Error(diagnostic + (flow.view.requiresCode ? " Code rejected" : ""));
      const token = antigravityTokenPath(launch.env.GEMINI_HOME!);
      const entry = await lstat(token);
      if (!entry.isFile() || !entry.size) throw new Error("Missing token");
      await chmod(token, 0o600);
      const probe = await (this.options.probe ?? probeAntigravity)(this.options.cwd, this.env, signal);
      signal.throwIfAborted();
      if (!probe.models.length) throw new Error("no available models");
      if (this.flow === flow && flow.view.status === "pending") {
        this.connected = true;
        this.lastProbe = { at: Date.now(), result: probe };
        flow.view = { id: flow.view.id, status: "completed" };
        try { this.loginEnded?.("completed"); } catch { /* independent listener */ }
      }
    } finally {
      clearTimeout(timeout);
      for (const timer of pendingLines) clearTimeout(timer);
      clearInterval(poll);
      flow.submit = undefined;
      try { await release?.(); } finally {
        await rm(folder, { recursive: true, force: true });
      }
    }
  }

  async close() {
    this.stopped = true;
    this.installController?.abort();
    if (this.flow?.view.status === "pending")
      await this.cancelLogin(this.flow.view.id);
    // A terminal receipt can precede process/file cleanup. Shutdown drains it too.
    await this.flow?.work;
    await this.installing?.catch(() => {});
  }
}

/** Provider messages can contain OAuth URLs or credentials; setup exposes only known reasons. */
function authFailure(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (/SUBSCRIPTION_REQUIRED|subscription|not eligible/i.test(message))
    return "Google requires an eligible Antigravity subscription for this account.";
  if (/timed out/i.test(message))
    return "Antigravity sign-in expired. Start sign-in again.";
  if (/no available models/i.test(message))
    return "Antigravity signed in, but no models are available to this account.";
  if (/access_denied|denied access/i.test(message))
    return "Google sign-in was not approved. Start sign-in again.";
  if (/invalid sign-in URL/i.test(message))
    return "Antigravity returned an invalid sign-in URL. Start sign-in again.";
  if (/code rejected/i.test(message))
    return "Google did not accept the authorization code. Start sign-in again.";
  return "Antigravity could not confirm account access. Start sign-in again.";
}

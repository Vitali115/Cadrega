import { personEnvironment } from "../../shared/src/person-environment";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  antigravityLoginUrl,
  type AntigravityLogin,
  type AntigravityStatus,
} from "@cadrega/contracts";
import { JsonRpcProcess } from "../../providers/src/json-rpc";
import {
  initializeAntigravity,
  probeAntigravity,
  antigravityModels,
  removeAntigravityProbeSession,
} from "../../providers/src/antigravity-protocol";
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
  rpc?: JsonRpcProcess;
}

/** Owns only Cadrega's ACP installation and sign-in process, never other agents. */
export class AntigravityService {
  readonly env: NodeJS.ProcessEnv;
  onChange?: () => void;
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
      initialize?: typeof initializeAntigravity;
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
    const profile = resolve(
      this.env.CADREGA_ANTIGRAVITY_PROFILE_DIR || join(this.root, "profile"),
    );
    try {
      await stat(antigravityTokenPath(profile));
      const probe = await (this.options.probe ?? probeAntigravity)(
        this.options.cwd,
        this.env,
      );
      this.connected = probe.models.length > 0;
      this.lastProbe = { at: Date.now(), result: probe };
    } catch {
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
      await installAntigravity(this.root, this.installController.signal);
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
      work: Promise.resolve(),
    };
    this.flow = flow;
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
      await flow.rpc?.dispose();
      await flow.work;
    }
    return { ...flow.view };
  }

  private async authorize(flow: LoginFlow) {
    const loginRoot = join(this.root, "logins");
    await mkdir(loginRoot, { recursive: true, mode: 0o700 });
    const folder = await mkdtemp(join(loginRoot, "attempt-"));
    // `agy acp` opens Google's page itself through `open`/`xdg-open`; the runtime's shim for this
    // launch writes the page's address here instead (antigravity-runtime.ts `browserShim`), and
    // Settings opens it once. The native process owns its OAuth state and loopback listener.
    const urlFile = join(folder, "url.txt");
    let release: (() => Promise<void>) | undefined;
    let profile: string | undefined;
    let sessionId: string | undefined;
    let poll: ReturnType<typeof setInterval> | undefined;
    let reading = false;
    try {
      flow.controller.signal.throwIfAborted();
      const launch = await (this.options.launch ?? resolveAntigravityRuntime)({
        ...this.env,
        CADREGA_ANTIGRAVITY_AUTH_URL_FILE: urlFile,
      });
      release = launch.release;
      profile = launch.env.GEMINI_HOME;
      flow.controller.signal.throwIfAborted();
      const publishUrl = (value: string) => {
        const authUrl = antigravityLoginUrl(value);
        if (flow.view.status === "pending")
          flow.view = { ...flow.view, authUrl };
      };
      const rpc = (flow.rpc = new JsonRpcProcess(
        launch.binary,
        launch.args,
        folder,
        { ...launch.env, PWD: folder },
        "acp",
        { processGroup: true },
      ));
      const abort = () => {
        void rpc.dispose();
      };
      flow.controller.signal.addEventListener("abort", abort, { once: true });
      poll = setInterval(() => {
        if (reading || flow.view.status !== "pending") return;
        reading = true;
        void readFile(urlFile, "utf8")
          .then((raw) => {
            // The shim renames a complete file into place; an empty one is not there yet.
            if (raw.trim()) publishUrl(raw.trim());
          })
          .catch((error: unknown) => {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
            flow.view = {
              id: flow.view.id,
              status: "failed",
              error:
                "Antigravity returned an invalid sign-in URL. Start sign-in again.",
            };
            flow.controller.abort();
          })
          .finally(() => {
            reading = false;
          });
      }, 150);
      try {
        const initialized = await (
          this.options.initialize ?? initializeAntigravity
        )(rpc);
        if (
          !Array.isArray(initialized.authMethods) ||
          !initialized.authMethods.some(
            (m: { id?: string }) => m.id === "oauth-personal",
          )
        )
          throw new Error(
            "This Antigravity runtime does not support Google account sign-in",
          );
        await rpc.request(
          "authenticate",
          { methodId: "oauth-personal" },
          SIGN_IN_MS,
        );
        flow.controller.signal.throwIfAborted();
        // Authentication alone does not prove access; native model discovery must succeed.
        const available = await rpc.request(
          "session/new",
          { cwd: folder, mcpServers: [] },
          30_000,
        );
        sessionId =
          typeof available.sessionId === "string"
            ? available.sessionId
            : undefined;
        if (!antigravityModels(available).length)
          throw new Error(
            "Antigravity signed in but exposed no available models",
          );
        // The sign-in must be where Cadrega reads it (file storage forced): a missing one fails here.
        await chmod(antigravityTokenPath(launch.env.GEMINI_HOME!), 0o600);
        if (this.flow === flow && flow.view.status === "pending") {
          this.connected = true;
          flow.view = { id: flow.view.id, status: "completed" };
          try {
            this.loginEnded?.("completed");
          } catch {
            // The listener's own trouble is not the sign-in's.
          }
        }
      } finally {
        flow.controller.signal.removeEventListener("abort", abort);
      }
    } finally {
      if (poll) clearInterval(poll);
      try {
        await flow.rpc?.dispose();
      } finally {
        if (profile && sessionId)
          await removeAntigravityProbeSession(profile, sessionId, folder);
        try {
          await release?.();
        } finally {
          await rm(folder, { recursive: true, force: true });
        }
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
  return "Antigravity could not confirm account access. Start sign-in again.";
}

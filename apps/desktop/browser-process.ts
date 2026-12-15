import type { CoreChannel } from "../../packages/shared/src/desktop-link";
import type { BrowserHost } from "./browser-host";
import type { RemoteBrowserHostApi } from "./browser-remote-host";
import { helperWork } from "./helper-quiescence";

/** The same route is exercised by the native provider smoke test: a forked core's IPC, or the link to the core the shell started. */
export function connectBrowserProcess(
  core: CoreChannel,
  host: () => BrowserHost | undefined,
  /** Delivery 3: this Computer's browser for windows elsewhere (browser-remote-host.ts), in its own helper only. */
  remote: () => RemoteBrowserHostApi | undefined = () => undefined,
) {
  core.on("message", (message: any) => {
    if (remote()?.heard(message)) return;
    if (message?.type === "browser.activity") {
      if (typeof message.runId === "string" && message.state === "idle")
        host()?.activity(message.runId, "idle");
      return;
    }
    if (message?.type !== "browser.request") return;
    const reply = (result?: unknown, error?: unknown) => {
      if (core.connected)
        core.send(
          {
            type: "browser.reply",
            id: message.id,
            result,
            error: error ? String(error) : undefined,
          },
          () => {},
        );
    };
    const browser = host();
    if (!browser) {
      reply(undefined, "Desktop browser is not ready");
      return;
    }
    const operation =
      message.operation === "bind"
        ? browser.bind(message.owner)
        : message.operation === "release"
          ? browser.release(message.owner.runId)
          : Promise.reject(new Error("Unknown browser request"));
    // Counted until answered: a bind makes a run the browser host then counts (`quiescence`).
    void helperWork.track<unknown>("browser request", operation).then(
      (result) => reply(result),
      (error) => reply(undefined, error),
    );
  });
  core.once("disconnect", () => {
    void host()?.close();
  });
  core.once("exit", () => {
    void host()?.close();
  });
}

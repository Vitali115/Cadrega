import { randomUUID } from "node:crypto";
import type {
  BrowserOwner,
  BrowserRunAccess,
} from "../../contracts/src/browser";
import type { DesktopLink } from "../../shared/src/desktop-link";
import { BrowserRunProxy } from "./run-proxy";

/** The trusted desktop link only: these capabilities never go through the public core API. */
export function browserCoreBridge(link: DesktopLink) {
  const pending = new Map<
    string,
    {
      resolve(value: BrowserRunAccess): void;
      reject(error: Error): void;
      timer: NodeJS.Timeout;
    }
  >();
  link.onMessage((message: any) => {
    if (message?.type !== "browser.reply") return;
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    clearTimeout(request.timer);
    if (message.error) request.reject(new Error(message.error));
    else request.resolve(message.result);
  });
  link.onDown(() => {
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error("Desktop browser disconnected"));
    }
    pending.clear();
  });
  const request = (operation: "bind" | "release", owner: BrowserOwner) =>
    new Promise<BrowserRunAccess>((resolve, reject) => {
      const id = randomUUID();
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("Browser host timed out"));
      }, 35000);
      pending.set(id, { resolve, reject, timer });
      link.send({ type: "browser.request", id, operation, owner }).catch((error) => {
        clearTimeout(timer);
        pending.delete(id);
        reject(error);
      });
    });
  // A desktop that may restart is reached through the core's own endpoint, so a turn's
  // address outlives it (run-proxy.ts).
  const proxy = link.reconnects ? new BrowserRunProxy(link, (owner) => request("bind", owner)) : undefined;
  const bind = async (owner: BrowserOwner) => {
    if (!proxy) return { access: await request("bind", owner), proxied: undefined };
    // Bound at once when the desktop is there, so the run takes its conversation's pages
    // at its start as before; when it is away, on the first call after it came back.
    const generation = link.generation;
    let upstream: BrowserRunAccess | undefined;
    if (link.up)
      upstream = await request("bind", owner).catch((error) => {
        if (link.up && link.generation === generation) throw error;
        return undefined;
      });
    const access = await proxy.open(owner, upstream);
    return { access, proxied: access.token };
  };
  return async (owner: BrowserOwner, signal: AbortSignal) => {
    signal.throwIfAborted();
    const bound = await bind(owner);
    let closing: Promise<unknown> | undefined;
    const release = () =>
      (closing ??= (async () => {
        if (bound.proxied !== undefined && !(await proxy!.close(bound.proxied))) return;
        if (link.up) return request("release", owner);
      })());
    const abort = () => { void release().catch(() => {}); };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) {
      signal.removeEventListener("abort", abort);
      await release().catch(() => {});
      signal.throwIfAborted();
    }
    return {
      access: bound.access,
      async close() {
        signal.removeEventListener("abort", abort);
        await release();
      },
      activity(state: "idle") {
        link.post({ type: "browser.activity", runId: owner.runId, state });
      },
    };
  };
}

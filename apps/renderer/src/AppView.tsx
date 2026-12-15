import { intlLocale, useT } from "./i18n";
import { createElement, useEffect, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import type { AppViewOpen, AppViewTarget } from "@cadrega/contracts";
import { useCell } from "./ui";
import { appearanceStore } from "./appearance";
import "./app-view.css";

type Rpc = { jsonrpc?: string; id?: string | number; method?: string; params?: any };
const PROTOCOL = "2026-01-26";
const MIN_HEIGHT = 96;
const MAX_HEIGHT = 1200;
const MAX_CALLS = 16;
/** A question to the person has to show whole, so a page cannot hide the end of it. */
const MAX_ASKED = 2000;
/** And a page cannot squeeze the box until the question no longer fits. */
const ASK_HEIGHT = 280;

/** What moves when the page in a chat has nothing left to scroll. */
const scrollerOf = (element: HTMLElement | null) => {
  for (let parent = element?.parentElement; parent; parent = parent.parentElement) if (parent.scrollHeight > parent.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(parent).overflowY)) return parent;
  return null;
};
const resolvedTheme = (mode: string) => (mode === "system" ? (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark") : mode);

/**
 * The words of a `ui/message`. MCP Apps sends `{ role: "user", content: ContentBlock[] }`; a page written
 * for an older draft sent one block, `{ type: "text", text }`, and is still heard. Only text blocks count.
 */
export function messageText(params: unknown): string {
  const content = (params as { content?: unknown } | null | undefined)?.content;
  const blocks = Array.isArray(content) ? content : content && typeof content === "object" ? [content] : [];
  return blocks
    .filter((block): block is { type: "text"; text?: unknown } => !!block && typeof block === "object" && (block as { type?: unknown }).type === "text")
    .map((block) => String(block.text ?? ""))
    .filter((text) => text.trim())
    .join("\n\n");
}

/** What the host offers a page: sending words as the person and adding to the model's context only where there is a chat. */
export function hostCapabilities(inChat: boolean) {
  return {
    openLinks: {},
    serverTools: {},
    serverResources: {},
    logging: {},
    ...(inChat ? { message: { text: {} }, updateModelContext: { text: {}, structuredContent: {} } } : {}),
  };
}

/** The one permission a frame can get, and only when its resource declared it (`_meta.ui.permissions`). */
export const frameAllow = (opened: Pick<AppViewOpen, "permissions"> | null | undefined) => (opened?.permissions?.clipboardWrite === true ? "clipboard-write" : "");

/**
 * An app's page (docs/apps.md): MCP Apps' host side over postMessage. The frame is sandboxed with an
 * opaque origin, so it runs in a process of its own and has no reach into this page; it talks only
 * here, and only the frame this component made is heard.
 */
export function AppView({
  client,
  target,
  mode,
  conversationId,
  onFullscreen,
}: {
  client: Client;
  target: AppViewTarget;
  /** "tab" fills its place; "inline" takes the height the page asks for. */
  mode: "tab" | "inline";
  conversationId?: string;
  /** Present where the page can have the whole window. */
  onFullscreen?: (full: boolean) => void;
}) {
  const t = useT();
  const frame = useRef<any>(null);
  const box = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState<AppViewOpen | null>(null);
  const [error, setError] = useState("");
  const [height, setHeight] = useState(mode === "inline" ? 240 : 0);
  const [asking, setAsking] = useState<{ lead: string; text: string; yes: string; no: string; answer: (ok: boolean) => void } | null>(null);
  const theme = useCell(appearanceStore(client).theme);
  const key = JSON.stringify(target);
  const live = useRef({ opened, theme, onFullscreen, conversationId });
  live.current = { opened, theme, onFullscreen, conversationId };
  /** To the page: through the contents around it where it has them, else straight into its frame. */
  const deliver = (message: object) => {
    const wire = { jsonrpc: "2.0", ...message };
    if (!live.current.opened?.partition) return frame.current?.contentWindow?.postMessage(wire, "*");
    try {
      frame.current?.send("app-page", wire);
    } catch {
      // Not attached yet, or just gone. A page that has not started asks for all it needs when it does.
    }
  };

  useEffect(() => {
    let gone = false;
    setOpened(null);
    setError("");
    client.request<AppViewOpen>({ method: "apps.view.open", target }).then(
      (answer) => {
        if (!gone) setOpened(answer);
        else void client.request({ method: "apps.view.close", viewId: answer.viewId }).catch(() => {});
      },
      (e) => {
        if (!gone) setError(String(e).replace(/^Error: /, ""));
      },
    );
    return () => {
      gone = true;
    };
  }, [client, key]);

  const viewId = opened?.viewId;
  useEffect(() => {
    if (!opened || !viewId) return;
    let ready = false;
    let calls = 0;
    let waiting = false;
    let displayMode: "inline" | "fullscreen" = "inline";
    const ask = async (question: { lead: string; text: string; yes: string; no: string }) => {
      waiting = true;
      const yes = await new Promise<boolean>((answer) => setAsking({ ...question, answer }));
      setAsking(null);
      waiting = false;
      return yes;
    };
    const send = deliver;
    const dimensions = () => {
      const rect = box.current?.getBoundingClientRect();
      return mode === "tab" ? { width: Math.round(rect?.width ?? 0), height: Math.round(rect?.height ?? 0) } : { width: Math.round(rect?.width ?? 0), maxHeight: MAX_HEIGHT };
    };
    const hostContext = () => ({
      ...(opened.toolInfo ? { toolInfo: opened.toolInfo } : {}),
      theme: resolvedTheme(live.current.theme),
      ...(opened.styles ? { styles: opened.styles } : {}),
      displayMode,
      availableDisplayModes: live.current.onFullscreen ? ["inline", "fullscreen"] : ["inline"],
      containerDimensions: dimensions(),
      locale: intlLocale(),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      platform: "desktop",
      deviceCapabilities: { touch: false, hover: true },
    });
    const respond = (id: Rpc["id"], result: unknown) => send({ id, result });
    const refuse = (id: Rpc["id"], message: string) => send({ id, error: { code: -32000, message } });

    const request = async (message: Rpc) => {
      const { id, method, params } = message;
      switch (method) {
        case "ui/initialize":
          // It may be starting over, as a page whose peer connections were taken back does: it gets its input again.
          ready = false;
          return respond(id, {
            protocolVersion: PROTOCOL,
            hostInfo: { name: "Cadrega", version: "3" },
            hostCapabilities: hostCapabilities(!!live.current.conversationId),
            hostContext: hostContext(),
          });
        case "ping":
          return respond(id, {});
        case "tools/call":
        case "resources/read": {
          if (calls >= MAX_CALLS) return refuse(id, t("chat.appView.tooManyCallsAtOnce"));
          calls++;
          try {
            return respond(id, await client.request({ method: "apps.view.call", viewId, request: method, params: params ?? {} }));
          } catch (e) {
            return refuse(id, String(e).replace(/^Error: /, ""));
          } finally {
            calls--;
          }
        }
        case "ui/open-link": {
          // An address can carry what the page read, so the person sees it first, whole.
          const url = String(params?.url ?? "");
          if (waiting) return refuse(id, t("chat.appView.thePersonHasNotAnsweredYet"));
          if (url.length > MAX_ASKED) return refuse(id, t("chat.appView.thisAddressIsTooLongToShow"));
          if (!(await ask({ lead: t("chat.appView.thisPageWantsToOpen"), text: url, yes: t("chat.shared.open"), no: t("chat.appView.dontOpen") }))) return refuse(id, t("chat.appView.thePersonDidNotOpenIt"));
          try {
            await client.request({ method: "apps.view.link", viewId, url });
            return respond(id, {});
          } catch (e) {
            return refuse(id, String(e).replace(/^Error: /, ""));
          }
        }
        case "ui/message": {
          const text = messageText(params);
          const chat = live.current.conversationId;
          if (!text.trim() || !chat) return refuse(id, t("chat.appView.thereIsNoChatToSendIt"));
          if (waiting) return refuse(id, t("chat.appView.thePersonHasNotAnsweredYet"));
          if (text.length > MAX_ASKED) return refuse(id, t("chat.appView.thisMessageIsTooLongToShow"));
          // A page never starts a turn alone: the person sees the words and sends them.
          if (!(await ask({ lead: t("chat.appView.thisPageWantsToSendAsYou"), text, yes: t("chat.shared.send"), no: t("chat.appView.dontSend") }))) return refuse(id, t("chat.appView.thePersonDidNotSendIt"));
          try {
            await client.request({ method: "run.start", conversationId: chat, text });
            return respond(id, {});
          } catch (e) {
            return refuse(id, String(e).replace(/^Error: /, ""));
          }
        }
        case "ui/update-model-context": {
          const chat = live.current.conversationId;
          if (!chat) return respond(id, {});
          try {
            await client.request({ method: "apps.view.context", viewId, conversationId: chat, content: params?.structuredContent ?? params?.content ?? "" });
            return respond(id, {});
          } catch (e) {
            return refuse(id, String(e).replace(/^Error: /, ""));
          }
        }
        case "ui/request-display-mode": {
          const full = live.current.onFullscreen;
          // The whole window only for a page the person is in, not one working in the background.
          const asked = params?.mode === "inline" || (params?.mode === "fullscreen" && document.activeElement === frame.current);
          if (full && asked) {
            displayMode = params.mode;
            full(displayMode === "fullscreen");
          }
          return respond(id, { mode: displayMode });
        }
        default:
          return send({ id, error: { code: -32601, message: t("chat.appView.isNotAvailable", { method: String(method) }) } });
      }
    };
    const heard = (message: Rpc) => {
      if (!message || typeof message !== "object" || message.jsonrpc !== "2.0") return;
      if (message.id !== undefined && message.method) {
        void request(message);
        return;
      }
      if (message.method === "ui/notifications/initialized") {
        if (ready) return;
        ready = true;
        send({ method: "ui/notifications/tool-input", params: { arguments: opened.toolInput } });
        if (opened.toolResult !== undefined) send({ method: "ui/notifications/tool-result", params: opened.toolResult });
        return;
      }
      // In its own contents nothing here can tell where the pointer is, so a page could also move the chat by itself. It reaches nothing by that.
      if (message.method === "cadrega/scroll" && mode === "inline" && (opened.partition || box.current?.matches(":hover"))) {
        const deltaY = Math.max(-2000, Math.min(2000, Number(message.params?.deltaY) || 0));
        // The chat tells its reader from a wheel: without one, scrolling up would snap back to the bottom.
        box.current?.dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true }));
        scrollerOf(box.current)?.scrollBy(0, deltaY);
        return;
      }
      if (message.method === "ui/notifications/size-changed" && mode === "inline") {
        const next = Number(message.params?.height);
        if (Number.isFinite(next)) setHeight(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.round(next))));
      }
    };
    const element = frame.current as (HTMLElement & { contentWindow?: Window }) | null;
    const onMessage = (event: MessageEvent) => {
      if (element && event.source === element.contentWindow) heard(event.data as Rpc);
    };
    const onGuest = (event: Event) => {
      const { channel, args } = event as Event & { channel: string; args: unknown[] };
      if (channel === "app-page") heard(args[0] as Rpc);
    };
    if (opened.partition) element?.addEventListener("ipc-message", onGuest);
    else window.addEventListener("message", onMessage);
    const resized = new ResizeObserver(() => {
      if (ready) send({ method: "ui/notifications/host-context-changed", params: { containerDimensions: dimensions() } });
    });
    if (box.current) resized.observe(box.current);
    return () => {
      element?.removeEventListener("ipc-message", onGuest);
      window.removeEventListener("message", onMessage);
      resized.disconnect();
      // The spec's way to say goodbye; the frame goes either way.
      send({ id: `teardown-${viewId}`, method: "ui/resource-teardown", params: { reason: "closed" } });
      void client.request({ method: "apps.view.close", viewId }).catch(() => {});
    };
  }, [client, viewId, mode]);

  useEffect(() => {
    deliver({ method: "ui/notifications/host-context-changed", params: { theme: resolvedTheme(theme) } });
  }, [theme]);

  return (
    <div ref={box} className={`app-view is-${mode}${opened?.prefersBorder ? " has-border" : ""}`} style={mode === "inline" ? { height: asking ? Math.max(height, ASK_HEIGHT) : height } : undefined}>
      {error ? (
        <div className="app-view-note" role="alert">{error}</div>
      ) : opened?.partition ? (
        // Contents of its own, whose network and peer connections are set apart from the window's. The same frame is inside.
        createElement("webview", { ref: frame, className: "app-view-frame is-guest", title: opened.title, partition: opened.partition, src: new URL(opened.hostPath!, location.origin).href })
      ) : opened ? (
        // No allow-same-origin: an opaque origin, with no cookies, no storage and no way into this page.
        <iframe ref={frame} className="app-view-frame" title={opened.title} src={opened.path} sandbox="allow-scripts allow-forms" allow={frameAllow(opened)} referrerPolicy="no-referrer" />
      ) : (
        <div className="app-view-note">{t("chat.appView.opening")}</div>
      )}
      {opened?.scratch && <div className="app-view-scratch">{t("chat.appView.aTryOutItReachesMoreThan")}</div>}
      {asking && (
        <div className="app-view-ask" role="dialog" aria-label={asking.lead}>
          <p>{asking.lead}</p>
          <blockquote>{asking.text}</blockquote>
          <div>
            <button type="button" onClick={() => asking.answer(false)}>{asking.no}</button>
            <button type="button" className="is-primary" onClick={() => asking.answer(true)}>{asking.yes}</button>
          </div>
        </div>
      )}
    </div>
  );
}

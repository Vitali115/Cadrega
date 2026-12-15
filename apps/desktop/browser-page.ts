import { pictureFrame } from "../../packages/browser/src/cursor-motion";
import type { WebContents } from "electron";
import { setTimeout as delay } from "node:timers/promises";
import type {
  BrowserAction,
  BrowserLocator,
} from "../../packages/contracts/src/browser";
import { abortable } from "../../packages/browser/src/lifetime";
import { holdDevTools, releaseDevTools } from "./devtools";
import { actor } from "./computer";
import { giveFiles, type PageFiles } from "./powers";
import {
  BrowserError,
  asBrowserError,
} from "../../packages/browser/src/errors";
import {
  DESCRIBE,
  axOf,
  describeNode as describeNodeOf,
  describeLocator,
  pick,
  placeOf,
  ready,
  resolveLocator,
  type Described,
  type FrameContext,
  type NodeRef,
  type Origin,
  type TargetPage,
} from "./browser-target";

/** What the page said or fetched, as the agent reads it in logs and results. */
export interface LogEntry {
  seq: number;
  at: number;
  kind: "console" | "network";
  level: "error" | "warning" | "info" | "debug";
  text: string;
  source?: string;
  method?: string;
  status?: number;
  type?: string;
  ms?: number;
}
/** An address without credentials, fragment or long query values (tokens). */
function clean(raw: string) {
  try {
    const url = new URL(raw);
    url.username = url.password = url.hash = "";
    for (const [key, value] of [...url.searchParams])
      if (value.length > 32) url.searchParams.set(key, `${value.slice(0, 6)}…`);
    return url.href.replaceAll("%E2%80%A6", "…").slice(0, 300);
  } catch {
    return raw.slice(0, 300);
  }
}
/** The operation's result, or an error once `ms` pass without one. */
function within<T>(operation: Promise<T>, ms: number, message: string) {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    operation,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
export type { Described };
interface AXNode {
  nodeId: string;
  ignored?: boolean;
  backendDOMNodeId?: number;
  parentId?: string;
  childIds?: string[];
  role?: { value?: string };
  name?: { value?: string };
  value?: { value?: unknown };
  properties?: { name: string; value: { value?: unknown } }[];
}
/** What an agent can act on: shown alone with `interactive`. */
const INTERACTIVE = new Set([
  "button", "link", "textbox", "searchbox", "checkbox", "radio", "combobox",
  "listbox", "option", "menuitem", "menuitemcheckbox", "menuitemradio", "tab",
  "switch", "slider", "spinbutton", "treeitem", "ListBoxOption", "MenuListOption",
]);
const VALUED = new Set(["textbox", "searchbox", "combobox", "spinbutton", "slider"]);
const FLAGS = ["checked", "pressed", "selected", "expanded", "disabled", "required", "invalid", "focused", "level"];
const ROLE_NAMES: Record<string, string> = { StaticText: "text", RootWebArea: "document", LabelText: "label", Iframe: "iframe" };
const PAGE_LINES = 1200, PAGE_CHARS = 42000, MAX_REFS = 50000;
/**
 * Electron has no prompt(): the page gets an exception instead of a dialog.
 * While an agent drives the page, prompt() answers what the agent armed with
 * the dialog action, or Cancel, and tells the agent what the page asked.
 */
const PROMPT = `(()=>{if(window.__cadregaArmPrompt)return;const state=()=>{let w=window;try{void window.top.document;w=window.top}catch{}if(!w.__cadregaPromptState)Object.defineProperty(w,'__cadregaPromptState',{value:{armed:null,asked:[]},configurable:true});return w.__cadregaPromptState};Object.defineProperty(window,'__cadregaArmPrompt',{value:a=>{state().armed=a},configurable:true});Object.defineProperty(window,'__cadregaAsked',{value:()=>state().asked.splice(0),configurable:true});Object.defineProperty(window,'prompt',{configurable:true,writable:true,value:function(message,value){const s=state();const a=s.armed;s.armed=null;const text=a?(a.accept?String(a.text??value??''):null):null;if(s.asked.length<20)s.asked.push({type:'prompt',message:String(message??'').slice(0,1000),answer:text});return text}})})()`;
/** No answer armed by a turn that has ended reaches a later prompt(). */
const DISARM = `${PROMPT};window.__cadregaArmPrompt(null)`;
/** CDP stays private to this WebContents. No discovery port, WebSocket or page preload. */
export class BrowserPage implements TargetPage {
  private observation = "";
  /** Observations are o1, o2… for the page's life: short to copy, and an old one never matches again. */
  private observations = 0;
  /** Refs of the current document: element ref to Chromium node and back. */
  private refs = new Map<string, NodeRef>();
  private refOf = new Map<string, string>();
  /** Cross-site iframes render in their own process, reached by their own CDP session. */
  private sessions = new Map<string, { target: string; parent?: string }>();
  private worlds = new Map<string, number>();
  private refCount = 0;
  /** The viewport the last observation saw: coordinates only mean something in it. */
  private observed: { width: number; height: number } | null = null;
  dialog: { type: string; message: string } | null = null;
  private attached = false;
  private dialogWaiters = new Set<() => void>();
  /** Whether the current interaction has already sent the page an input. */
  private committed = false;
  /**
   * Inputs we have sent and the page may still report as native events: the
   * page sees ours as trusted, like a person's. Each is recognised once by
   * kind and place (or key) within 1.5 s; anything else is the person's.
   */
  private expected: { kind: string; x?: number; y?: number; key?: string; also?: { x: number; y: number }[]; at: number }[] = [];
  /** Where a native event of the next pointer input may also be reported:
   * a cross-site frame's widget reports its own coordinates. */
  private alsoAt: { x: number; y: number }[] = [];
  /**
   * Delivery 3: an input a window elsewhere's holder sends through the protocol (browser-stream.ts),
   * expected as the agent's own are: this Computer's hold never takes it for the person here.
   */
  expectInput(input: { kind: string; x?: number; y?: number; key?: string }) {
    this.expected.push({ ...input, at: Date.now() });
    if (this.expected.length > 32) this.expected.splice(0, this.expected.length - 32);
  }
  /** Whether a native pointer or key event is one of the agent's own. */
  ownInput(input: { type: string; x?: number; y?: number; key?: string }) {
    const now = Date.now();
    this.expected = this.expected.filter((e) => now - e.at < 1500);
    let index = this.expected.findIndex(
      (e) =>
        e.kind === input.type &&
        (e.kind === "keyDown"
          ? !e.key || !input.key || e.key === input.key
          : [{ x: e.x ?? 0, y: e.y ?? 0 }, ...(e.also ?? [])].some(
              (p) => Math.abs(p.x - (input.x ?? 0)) <= 2 && Math.abs(p.y - (input.y ?? 0)) <= 2,
            )),
    );
    // A cross-site frame under a point the agent gave as coordinates reports
    // its own: an event of the same kind right after ours is ours. Ours
    // arrives while it is being sent, so a person's later one still counts.
    if (index < 0)
      index = this.expected.findIndex((e) => e.kind === input.type && e.kind !== "keyDown" && now - e.at < 250);
    if (index < 0) return false;
    this.expected.splice(index, 1);
    return true;
  }
  /** The page's console (always) and network (while an agent is attached). */
  private consoleLog: LogEntry[] = [];
  private networkLog: LogEntry[] = [];
  private seq = 0;
  private fetches = new Map<string, { method: string; url: string; type: string; at: number; status?: number }>();
  /** prompt() calls the page made, kept until the next result reports them. */
  private prompts: { type: "prompt"; message: string; answer: string | null }[] = [];
  /** Requests in flight, for "network idle": the page has settled when none
   * has been running for half a second. Long-lived streams do not count. */
  private requests = new Map<string, { at: number; frame?: string }>();
  private networkAt = 0;
  /**
   * How much a fixed viewport is shrunk to fit its panel. Pointer input is
   * delivered in the view's own pixels, not the page's: a point the agent read
   * from the page has to be shrunk the same way, or the click lands elsewhere.
   */
  inputScale = 1;
  /**
   * Why the page cannot draw a frame right now, or null when it can. With the
   * app hidden (Cmd+H) no capture of any page ever settles, and showing a window
   * would bring the whole app back: screenshots fail at once instead.
   */
  unrenderable: () => string | null = () => null;
  /**
   * Where the agent is about to act, in the page's CSS pixels, just before the
   * input leaves: the host flies the visible pointer there and may wait a
   * moment for it to arrive. `wantsPointer` says whether anyone would see it.
   */
  onPointer?: (point: { x: number; y: number }, wait?: boolean) => Promise<void>;
  wantsPointer: () => boolean = () => false;
  constructor(readonly contents: WebContents) {}
  /** Coordinates stop meaning anything: the view, the layout or the page moved. */
  invalidate = () => {
    this.observation = "";
    this.observed = null;
  };
  /** A new document: its elements are new, and so are their refs. */
  reset = () => {
    this.invalidate();
    this.refs.clear();
    this.refOf.clear();
    // The count goes on: a ref of the old page names nothing in the new one,
    // never one of its elements.
    this.worlds.clear();
  };
  private message = (
    _event: unknown,
    method: string,
    params: Record<string, unknown>,
    session?: string,
  ) => {
    if (method === "Target.attachedToTarget") {
      const info = params.targetInfo as { type: string; targetId: string };
      const child = params.sessionId as string;
      if (info.type === "iframe") {
        this.sessions.set(child, { target: info.targetId, parent: session || undefined });
        // Its document's request was the parent's until the frame moved to
        // its own process, where it finishes: the parent never hears of it.
        for (const [id, request] of this.requests) if (request.frame === info.targetId) this.requests.delete(id);
        // Its own cross-site iframes, its requests for network idle, prompt().
        const quiet = AbortSignal.timeout(5000);
        void this.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, quiet, child).catch(() => {});
        void this.send("Network.enable", { maxPostDataSize: 0 }, quiet, child).catch(() => {});
        void this.send("Page.addScriptToEvaluateOnNewDocument", { source: PROMPT }, quiet, child).catch(() => {});
        void this.send("Runtime.evaluate", { expression: DISARM }, quiet, child).catch(() => {});
      }
      return;
    }
    if (method === "Target.detachedFromTarget") {
      const gone = params.sessionId as string;
      this.sessions.delete(gone);
      for (const id of this.requests.keys()) if (id.startsWith(`${gone}|`)) this.requests.delete(id);
      return;
    }
    if (method === "Page.javascriptDialogOpening" && !session) {
      this.dialog = {
        type: String(params.type),
        message: String(params.message).slice(0, 1000),
      };
      for (const done of this.dialogWaiters) done();
    }
    if (method === "Page.javascriptDialogClosed" && !session) this.dialog = null;
    if (method === "Network.requestWillBeSent") {
      const type = params.type as string | undefined;
      const id = `${session ?? ""}|${params.requestId}`;
      if (type !== "WebSocket" && type !== "EventSource") {
        this.requests.set(id, { at: Date.now(), frame: params.frameId as string | undefined });
        this.networkAt = Date.now();
      }
      const request = params.request as { method: string; url: string };
      if (this.fetches.size < 2048)
        this.fetches.set(id, { method: request.method, url: request.url, type: type ?? "Other", at: Date.now() });
    }
    if (method === "Network.responseReceived") {
      const fetch = this.fetches.get(`${session ?? ""}|${params.requestId}`);
      if (fetch) fetch.status = (params.response as { status: number }).status;
    }
    if (method === "Network.loadingFinished" || method === "Network.loadingFailed") {
      const id = `${session ?? ""}|${params.requestId}`;
      if (this.requests.delete(id)) this.networkAt = Date.now();
      const fetch = this.fetches.get(id);
      this.fetches.delete(id);
      // A request cancelled before any response is not news; one whose body
      // the page never read is closed as cancelled but did answer.
      const cancelled = method === "Network.loadingFailed" && !!params.canceled;
      if (fetch && !(cancelled && fetch.status === undefined)) {
        const failed = method === "Network.loadingFailed" && !cancelled ? String(params.errorText) : undefined;
        this.push(this.networkLog, 500, {
          kind: "network",
          level: failed || (fetch.status ?? 0) >= 400 ? "error" : "info",
          text: `${fetch.method} ${clean(fetch.url)} ${failed ?? fetch.status ?? ""}`.trim(),
          method: fetch.method,
          ...(fetch.status !== undefined ? { status: fetch.status } : {}),
          type: fetch.type,
          ms: Date.now() - fetch.at,
        });
      }
    }
  };
  async connect(signal: AbortSignal) {
    signal.throwIfAborted();
    if (!this.attached) {
      holdDevTools(this.contents, this);
      this.attached = true;
      this.contents.setBackgroundThrottling(false);
      this.contents.debugger.on("message", this.message);
      await this.send("Page.enable", {}, signal);
      this.requests.clear();
      this.networkAt = Date.now();
      await this.send("Network.enable", { maxPostDataSize: 0 }, signal);
      this.sessions.clear();
      await this.send("Page.addScriptToEvaluateOnNewDocument", { source: PROMPT }, signal);
      await this.send("Runtime.evaluate", { expression: DISARM }, signal).catch(() => {});
      await this.send(
        "Target.setAutoAttach",
        { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
        signal,
      );
    }
  }
  close() {
    // The end of control disarms prompt(): the person's own next prompt, or
    // the next turn's, gets no answer this turn armed.
    if (this.attached && !this.contents.isDestroyed())
      for (const session of [undefined, ...this.sessions.keys()])
        void this.contents.debugger
          .sendCommand("Runtime.evaluate", { expression: DISARM }, session)
          .catch(() => {});
    this.sessions.clear();
    this.worlds.clear();
    if (this.dialog && this.attached && !this.contents.isDestroyed())
      void this.contents.debugger
        .sendCommand("Page.handleJavaScriptDialog", { accept: false })
        .catch(() => {});
    this.invalidate();
    this.dialog = null;
    this.contents.debugger.removeListener("message", this.message);
    // The shell may hold the protocol on too, for its focus and input methods
    // (devtools.ts): what control turned on goes off with it.
    if (
      this.attached &&
      !this.contents.isDestroyed() &&
      releaseDevTools(this.contents, this)
    )
      for (const [method, params] of [
        ["Network.disable", {}],
        ["Target.setAutoAttach", { autoAttach: false, waitForDebuggerOnStart: false }],
      ] as const)
        void this.contents.debugger.sendCommand(method, params).catch(() => {});
    this.attached = false;
    if (!this.contents.isDestroyed())
      this.contents.setBackgroundThrottling(true);
  }
  async send(
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
    session?: string,
  ): Promise<any> {
    signal.throwIfAborted();
    // On cancellation, detach the transport as well as rejecting its caller. A
    // click already delivered cannot be undone; a subsequent command cannot run.
    const cancel = () => this.close();
    signal.addEventListener("abort", cancel, { once: true });
    let dialogOpened: (() => void) | undefined;
    const dialog = new Promise((resolve) => {
      dialogOpened = () => resolve({ dialogPending: true });
    });
    if (method.startsWith("Input.") || method === "Runtime.callFunctionOn")
      this.dialogWaiters.add(dialogOpened!);
    if (method.startsWith("Input.") || params.userGesture) this.committed = true;
    if (method === "Input.dispatchMouseEvent" && (params.type === "mousePressed" || params.type === "mouseWheel"))
      this.expected.push({ kind: params.type === "mousePressed" ? "mouseDown" : "mouseWheel", x: params.x as number, y: params.y as number, also: this.alsoAt, at: Date.now() });
    if (method === "Input.dispatchKeyEvent" && (params.type === "keyDown" || params.type === "rawKeyDown"))
      this.expected.push({ kind: "keyDown", key: params.key as string, at: Date.now() });
    if (this.expected.length > 32) this.expected.splice(0, this.expected.length - 32);
    try {
      return await abortable(
        Promise.race([
          this.contents.debugger.sendCommand(method, params, session),
          dialog,
        ]),
        signal,
      );
    } finally {
      signal.removeEventListener("abort", cancel);
      this.dialogWaiters.delete(dialogOpened!);
    }
  }
  /** The ref of a node, the same one for as long as the document lasts. */
  refFor(node: NodeRef) {
    const key = `${node.session ?? ""}|${node.id}`;
    let ref = this.refOf.get(key);
    if (!ref) {
      if (this.refs.size >= MAX_REFS) this.reset();
      ref = `e${++this.refCount}`;
      this.refs.set(ref, node);
      this.refOf.set(key, ref);
    }
    return ref;
  }
  /**
   * Every document the page shows, top first: its same-site iframes (same
   * process, same session) and its cross-site ones (their own sessions), each
   * with the iframe element that shows it.
   */
  async contexts(signal: AbortSignal): Promise<FrameContext[]> {
    const out: FrameContext[] = [{}];
    const walk = async (session: string | undefined, children: { frame: { id: string }; childFrames?: unknown[] }[] | undefined) => {
      for (const child of children ?? []) {
        const owner = await this.send("DOM.getFrameOwner", { frameId: child.frame.id }, signal, session).catch(() => undefined);
        if (owner?.backendNodeId)
          out.push({ session, frame: child.frame.id, owner: { id: owner.backendNodeId, session } });
        await walk(session, child.childFrames as typeof children);
      }
    };
    const top = await this.send("Page.getFrameTree", {}, signal).catch(() => undefined);
    await walk(undefined, top?.frameTree?.childFrames);
    for (const [session, { target, parent }] of this.sessions) {
      const owner = await this.send("DOM.getFrameOwner", { frameId: target }, signal, parent).catch(() => undefined);
      if (!owner?.backendNodeId) continue;
      out.push({ session, owner: { id: owner.backendNodeId, session: parent } });
      const tree = await this.send("Page.getFrameTree", {}, signal, session).catch(() => undefined);
      await walk(session, tree?.frameTree?.childFrames);
    }
    return out;
  }
  /**
   * Where an iframe element's content starts, in its document's session
   * coordinates, and how much the document inside is scaled there: the
   * content box against the document's own width (a CSS transform on the
   * iframe shrinks one and not the other).
   */
  private async contentOrigin(owner: NodeRef, inside: { session?: string; frame?: string }, signal: AbortSignal): Promise<Origin> {
    const { quads } = await this.send("DOM.getContentQuads", { backendNodeId: owner.id }, signal, owner.session);
    const q = (quads as number[][])[0];
    if (!q) throw new BrowserError("NotVisible", "The frame is not visible.", { phase: "target", retryable: true });
    const x = Math.min(q[0]!, q[6]!), y = Math.min(q[1]!, q[3]!), width = Math.max(q[2]!, q[4]!) - x;
    let scale = 1;
    try {
      const contextId = await this.isolated(signal, inside);
      const { result } = await this.send("Runtime.evaluate", { expression: "innerWidth", contextId, returnByValue: true }, signal, inside.session);
      if (typeof result?.value === "number" && result.value > 0 && width > 0) scale = width / result.value;
    } catch {
      // Unscaled is the usual case.
    }
    return { x, y, scale: Math.abs(scale - 1) < 0.01 ? 1 : scale };
  }
  async sessionOrigin(session: string | undefined, signal: AbortSignal): Promise<Origin> {
    if (!session) return { x: 0, y: 0, scale: 1 };
    const info = this.sessions.get(session);
    if (!info) throw new BrowserError("StaleRef", "That frame is gone. Take a new snapshot.", { phase: "target", retryable: true });
    const owner = await this.send("DOM.getFrameOwner", { frameId: info.target }, signal, info.parent);
    const local = await this.contentOrigin({ id: owner.backendNodeId, session: info.parent }, { session }, signal);
    const above = await this.sessionOrigin(info.parent, signal);
    return { x: above.x + local.x * above.scale, y: above.y + local.y * above.scale, scale: above.scale * local.scale };
  }
  async frameOrigin(frame: string, session: string | undefined, signal: AbortSignal) {
    const owner = await this.send("DOM.getFrameOwner", { frameId: frame }, signal, session);
    return this.contentOrigin({ id: owner.backendNodeId, session }, { session, frame }, signal);
  }
  /** The iframe element that shows a document, with the document it lives in. */
  async ownerOf(context: { session?: string; frame?: string }, signal: AbortSignal): Promise<NodeRef | undefined> {
    type Tree = { frame: { id: string }; childFrames?: Tree[] };
    const parentIn = (tree: Tree, id: string, parent?: string): string | undefined | null => {
      if (tree.frame.id === id) return parent ?? null;
      for (const child of tree.childFrames ?? []) {
        const found = parentIn(child, id, child === undefined ? undefined : tree.frame.id);
        if (found !== undefined) return found;
      }
      return undefined;
    };
    if (context.frame) {
      const owner = await this.send("DOM.getFrameOwner", { frameId: context.frame }, signal, context.session).catch(() => undefined);
      if (!owner?.backendNodeId) return undefined;
      const { frameTree } = await this.send("Page.getFrameTree", {}, signal, context.session);
      const parent = parentIn(frameTree, context.frame);
      // The session's top frame is "no frame" in a NodeRef.
      return { id: owner.backendNodeId, session: context.session, frame: parent && parent !== frameTree.frame.id ? parent : undefined };
    }
    const info = context.session ? this.sessions.get(context.session) : undefined;
    if (!info) return undefined;
    const owner = await this.send("DOM.getFrameOwner", { frameId: info.target }, signal, info.parent).catch(() => undefined);
    if (!owner?.backendNodeId) return undefined;
    // A cross-site frame's iframe is in some document of the parent process:
    // its top one, or one of its same-site frames.
    const tree = (await this.send("Page.getFrameTree", {}, signal, info.parent).catch(() => undefined))?.frameTree as Tree | undefined;
    const frames: (string | undefined)[] = [undefined];
    const collect = (t: Tree) => t.childFrames?.forEach((c) => (frames.push(c.frame.id), collect(c)));
    if (tree) collect(tree);
    for (const frame of frames.length > 1 ? frames : []) {
      let objectId: string | undefined;
      try {
        const executionContextId = await this.isolated(signal, { session: info.parent, frame });
        ({ object: { objectId } } = await this.send("DOM.resolveNode", { backendNodeId: owner.backendNodeId, executionContextId }, signal, info.parent));
        const { result } = await this.send("Runtime.callFunctionOn", { objectId, functionDeclaration: "function(){return this.ownerDocument===document}", returnByValue: true }, signal, info.parent);
        if (result?.value === true) return { id: owner.backendNodeId, session: info.parent, frame };
      } catch {
        // Not this document.
      } finally {
        if (objectId) void this.send("Runtime.releaseObject", { objectId }, AbortSignal.timeout(1000), info.parent).catch(() => {});
      }
    }
    return { id: owner.backendNodeId, session: info.parent };
  }
  /**
   * The page as an agent reads it: one line per element with its ref, role,
   * name, value and state. Refs stay valid until the page navigates, so a
   * later page of the same snapshot, a screenshot or an action in between do
   * not change them. `interactive` keeps what can be acted on, `query` keeps
   * lines that mention a text, `scope` reads under one element.
   */
  async snapshot(
    signal: AbortSignal,
    options: { offset?: number; interactive?: boolean; query?: string; scope?: string } = {},
  ) {
    if (this.dialog)
      return {
        dialog: this.dialog,
        page: "Page dialog pending. Use the dialog action before observing the document.",
      };
    const scope = options.scope ? this.node(options.scope) : undefined;
    const contexts = await this.contexts(signal).catch(() => [{}] as FrameContext[]);
    this.invalidate();
    const observation = (this.observation = `o${++this.observations}`);
    const query = options.query?.trim().toLowerCase();
    const lines: string[] = [];
    // One document's lines, then each iframe's own document under its line.
    const emit = async (context: FrameContext, depth: number, inScope: boolean) => {
      const nodes = (await axOf(this, context, signal).catch(() => [])) as AXNode[];
      const byId = new Map(nodes.map((n) => [n.nodeId, n]));
      // The nearest shown ancestor: text repeating its button's or link's name
      // is said once, on the element.
      const shownParent = (node: AXNode) => {
        for (let p = node.parentId && byId.get(node.parentId); p; p = p.parentId ? byId.get(p.parentId) : undefined)
          if (!p.ignored && (p.name?.value ?? "").trim()) return p;
        return undefined;
      };
      let within: Set<string> | undefined;
      if (scope && !inScope && scope.session === context.session) {
        const root = nodes.find((n) => n.backendDOMNodeId === scope.id);
        if (root) {
          within = new Set();
          const stack = [root.nodeId];
          while (stack.length) {
            const id = stack.pop()!;
            within.add(id);
            stack.push(...(byId.get(id)?.childIds ?? []));
          }
        }
      }
      const indent = "  ".repeat(depth);
      for (const node of nodes) {
        if (node.ignored) continue;
        const shown = inScope || (within?.has(node.nodeId) ?? false);
        const role = node.role?.value ?? "";
        if (role === "InlineTextBox") continue;
        const name = node.name?.value?.replace(/\s+/g, " ").trim().slice(0, 300) ?? "";
        const frames =
          role === "Iframe" && node.backendDOMNodeId
            ? contexts.filter((c) => c.owner?.id === node.backendDOMNodeId && c.owner?.session === context.session)
            : [];
        const focusable = node.properties?.some((p) => p.name === "focusable" && p.value.value);
        const interactive = INTERACTIVE.has(role) || (focusable && role !== "RootWebArea");
        let keep = shown && !(options.interactive && !interactive && !frames.length);
        if (keep && !name && !frames.length && !VALUED.has(role) && !["textbox", "button", "checkbox", "combobox"].includes(role)) keep = false;
        if (keep && role === "StaticText") {
          const parent = shownParent(node);
          if (parent && parent.name?.value?.replace(/\s+/g, " ").trim().slice(0, 300) === name) keep = false;
        }
        if (keep) {
          let value = "";
          if (VALUED.has(role) && node.value?.value !== undefined && node.value.value !== "") {
            const raw = String(node.value.value).replace(/\s+/g, " ").slice(0, 200);
            // Chromium masks password fields as bullets; even their length stays out.
            value = /^[•●*]+$/.test(raw) ? "(hidden)" : raw;
          }
          const flags = (node.properties ?? [])
            .filter((p) => FLAGS.includes(p.name) && p.value.value !== undefined && p.value.value !== false && p.value.value !== "false")
            .map((p) => (p.value.value === true || p.value.value === "true" ? p.name : `${p.name}=${p.value.value}`))
            .join(" ");
          const ref = node.backendDOMNodeId
            ? `[${this.refFor({ id: node.backendDOMNodeId, session: context.session, frame: context.frame })}] `
            : "";
          const line = `${indent}${ref}${ROLE_NAMES[role] ?? role} ${JSON.stringify(name)}${value ? ` value=${JSON.stringify(value)}` : ""}${flags ? ` ${flags}` : ""}`;
          if (!query || line.toLowerCase().includes(query) || frames.length) lines.push(line);
        }
        for (const frame of frames) await emit(frame, depth + 1, shown);
      }
    };
    await emit(contexts[0] ?? {}, 0, !scope);
    const offset = Math.min(options.offset ?? 0, lines.length);
    const page: string[] = [];
    let length = 0, next = offset;
    while (next < lines.length && page.length < PAGE_LINES && length + lines[next]!.length < PAGE_CHARS) {
      length += lines[next]!.length + 1;
      page.push(lines[next++]!);
    }
    const nextOffset = next < lines.length ? next : null;
    if (nextOffset !== null)
      page.push(`[Lines ${offset + 1}-${next} of ${lines.length}. Request snapshot with offset=${nextOffset} for more, or narrow it with query, interactive or scope.]`);
    const viewport = await this.dimensions(signal);
    if (this.observation === observation) this.observed = viewport;
    return {
      observation,
      url: this.contents.getURL(),
      title: this.contents.getTitle(),
      viewport,
      dialog: this.dialog,
      page: page.join("\n"),
      nextOffset,
    };
  }
  async dimensions(signal: AbortSignal) {
    const { cssVisualViewport, cssLayoutViewport } = await this.send(
      "Page.getLayoutMetrics",
      {},
      signal,
    );
    const v = cssVisualViewport ?? cssLayoutViewport;
    return { width: v.clientWidth, height: v.clientHeight };
  }
  async screenshot(signal: AbortSignal) {
    const viewport = await this.dimensions(signal);
    if (viewport.width * viewport.height > 16_000_000)
      throw new BrowserError(
        "Unsupported",
        "The viewport is too large to capture. Resize to a smaller viewport and capture again.",
        { phase: "capture" },
      );
    // capturePage wakes hidden WebContents for this one capture. CDP's
    // captureScreenshot can wait indefinitely on an occluded display surface.
    const image = await this.frame(signal);
    const size = image.getSize();
    const scale = Math.min(
      size.width / viewport.width,
      size.height / viewport.height,
    );
    const normalized = image
      .crop({
        x: 0,
        y: 0,
        width: Math.max(1, Math.round(viewport.width * scale)),
        height: Math.max(1, Math.round(viewport.height * scale)),
      })
      .resize({
        width: Math.round(viewport.width),
        height: Math.round(viewport.height),
      })
      .toPNG({ scaleFactor: 1 });
    if (normalized.length > 9_000_000)
      throw new BrowserError(
        "ResultTooLarge",
        "The screenshot exceeds 9 MB. Resize to a smaller viewport and capture again.",
        { phase: "capture" },
      );
    this.invalidate();
    this.observation = `o${++this.observations}`;
    this.observed = viewport;
    return {
      data: normalized.toString("base64"),
      observation: this.observation,
      viewport,
      imageSize: {
        width: normalized.readUInt32BE(16),
        height: normalized.readUInt32BE(20),
      },
      coordinateSpace:
        "CSS viewport pixels, matching screenshot pixels. This captures the current viewport; scroll and take another screenshot for more of the page.",
    };
  }
  /**
   * One compositor frame of the page. A page that is not on screen has no
   * surface until a capture asks for one: the first attempt fails with
   * UnknownVizError and the next, a frame later, succeeds. A capture can also
   * never settle (no surface at all), so every attempt has its own deadline.
   */
  /**
   * A small JPEG of what the page shows, longest side at most `longest`, for
   * the person's picture-in-picture. Unlike screenshot it gives the agent no
   * observation and leaves its refs and coordinates as they were.
   */
  async thumbnail(longest: number, signal: AbortSignal) {
    const image = await this.frame(signal);
    const size = image.getSize();
    const viewport = await this.dimensions(signal).catch(() => null);
    const scale = viewport ? Math.min(size.width / viewport.width, size.height / viewport.height) : 1;
    const width = viewport ? Math.max(1, Math.min(size.width, Math.round(viewport.width * scale))) : size.width,
      height = viewport ? Math.max(1, Math.min(size.height, Math.round(viewport.height * scale))) : size.height;
    const ratio = Math.min(1, longest / Math.max(width, height));
    const shot = image
      .crop({ x: 0, y: 0, width, height })
      .resize({ width: Math.max(1, Math.round(width * ratio)), height: Math.max(1, Math.round(height * ratio)), quality: "good" });
    const out = shot.getSize();
    // The part of the view the picture holds, in its points: the agent's pointer is mapped onto
    // the card through it (cursor-motion.ts `cursorOnCard`).
    const frame = viewport ? pictureFrame(viewport, this.contents.getZoomFactor(), this.inputScale) : undefined;
    return { image: `data:image/jpeg;base64,${shot.toJPEG(80).toString("base64")}`, width: out.width, height: out.height, ...(frame ? { frame } : {}) };
  }
  async frame(signal: AbortSignal) {
    const reason = this.unrenderable();
    if (reason)
      throw new BrowserError("SurfaceUnavailable", reason, { phase: "capture" });
    const deadline = Date.now() + 3000;
    for (let attempt = 0; ; attempt++) {
      try {
        const image = await abortable(
          within(
            this.contents.capturePage(undefined, {
              stayHidden: true,
              stayAwake: true,
            }),
            1500,
            "capture did not settle",
          ),
          signal,
        );
        if (!image.isEmpty()) return image;
        throw new Error("empty capture");
      } catch (error) {
        signal.throwIfAborted();
        if (Date.now() >= deadline)
          throw new BrowserError(
            "SurfaceUnavailable",
            `The page could not draw a frame (${String(error).replace(/^Error: /, "")}). Try again; if it persists, ask the user to show the tab in Cadrega.`,
            { phase: "capture", retryable: true },
          );
        await delay(Math.min(100, 16 * 2 ** attempt), undefined, { signal });
      }
    }
  }
  node(ref: string): NodeRef {
    const id = this.refs.get(ref);
    if (!id)
      throw new BrowserError(
        "StaleRef",
        `There is no element ${ref} in the current page. Take a new snapshot and use one of its refs.`,
        { phase: "target", retryable: true },
      );
    return id;
  }
  /**
   * A JavaScript world of our own in one of the page's documents, which the
   * page's scripts can neither see nor patch. A new document gets a new one.
   */
  /** Whether the page's DevTools protocol is held (an agent's run, or a command of the person's). */
  get connected() {
    return this.attached;
  }
  /**
   * A new isolated world in a document of the page (its frame, in its session), never one an
   * earlier command made: «Video in PiP» calls the one method it needs there, with an activation
   * (packages/browser/src/video-pip.ts).
   */
  async freshWorld(signal: AbortSignal, at: { frame?: string; session?: string } = {}) {
    const { frameTree } = await this.send("Page.getFrameTree", {}, signal, at.session);
    const find = (tree: { frame: { id: string }; childFrames?: unknown[] }): { id: string } | undefined =>
      !at.frame || tree.frame.id === at.frame ? tree.frame : (tree.childFrames as (typeof tree)[] | undefined)?.map(find).find(Boolean);
    const frame = find(frameTree);
    if (!frame) throw new BrowserError("StaleRef", "That frame is gone.", { phase: "target", retryable: true });
    const { executionContextId } = await this.send("Page.createIsolatedWorld", { frameId: frame.id, worldName: "cadrega-pip" }, signal, at.session);
    return executionContextId as number;
  }
  async isolated(signal: AbortSignal, at: { frame?: string; session?: string } = {}) {
    const { frameTree } = await this.send("Page.getFrameTree", {}, signal, at.session);
    const find = (tree: { frame: { id: string; loaderId: string }; childFrames?: unknown[] }): { id: string; loaderId: string } | undefined =>
      !at.frame || tree.frame.id === at.frame
        ? tree.frame
        : (tree.childFrames as (typeof tree)[] | undefined)?.map(find).find(Boolean);
    const frame = find(frameTree);
    if (!frame) throw new BrowserError("StaleRef", "That frame is gone. Take a new snapshot.", { phase: "target", retryable: true });
    const key = `${at.session ?? ""}|${frame.id}|${frame.loaderId}`;
    const known = this.worlds.get(key);
    if (known !== undefined) return known;
    const { executionContextId } = await this.send(
      "Page.createIsolatedWorld",
      { frameId: frame.id, worldName: "cadrega" },
      signal,
      at.session,
    );
    this.worlds.set(key, executionContextId);
    return executionContextId as number;
  }
  private push(log: LogEntry[], cap: number, entry: Omit<LogEntry, "seq" | "at">) {
    log.push({ ...entry, seq: ++this.seq, at: Date.now() });
    if (log.length > cap) log.splice(0, log.length - cap);
  }
  /** A console message of the page, from Electron: kept whether or not an agent is attached. */
  console(level: LogEntry["level"], message: string, source: string, line: number) {
    // Electron's own development warnings are not the page's.
    if (source.startsWith("node:electron")) return;
    this.push(this.consoleLog, 300, {
      kind: "console",
      level,
      text: message.slice(0, 2000),
      ...(source ? { source: `${clean(source)}:${line}` } : {}),
    });
  }
  /** Where the logs stand now, to report only what a command caused. */
  mark() {
    return this.seq;
  }
  /** Console errors and failed requests since a mark, at most five. */
  errorsSince(mark: number) {
    const errors = [...this.consoleLog, ...this.networkLog]
      .filter((e) => e.seq > mark && e.level === "error")
      .sort((a, b) => a.seq - b.seq)
      .slice(-5)
      .map((e) => e.text.slice(0, 300));
    return errors.length ? { pageErrors: errors } : {};
  }
  logs(options: { level?: "all" | "warning" | "error"; network?: "failed" | "all" | "none"; limit?: number }) {
    const levels = options.level === "error" ? ["error"] : options.level === "warning" ? ["error", "warning"] : ["error", "warning", "info", "debug"];
    const network = options.network ?? "failed";
    const entries = [
      ...this.consoleLog.filter((e) => levels.includes(e.level)),
      ...(network === "none" ? [] : this.networkLog.filter((e) => network === "all" || e.level === "error")),
    ]
      .sort((a, b) => a.seq - b.seq)
      .slice(-(options.limit ?? 50))
      .map(({ seq: _seq, ...entry }) => entry);
    return {
      entries,
      note: `Console messages are kept for the tab's whole life (last 300); requests while an agent is connected (last 500).${network === "failed" ? " Only failed requests are shown: network:'all' for every one." : ""}`,
    };
  }
  /** The prompt() calls since the last result, with what to do about a cancelled one. */
  private asked() {
    const dialogs = this.prompts.splice(0);
    if (!dialogs.length) return {};
    const cancelled = dialogs.find((d) => d.answer === null);
    return {
      dialogs,
      ...(cancelled
        ? { note: `The page asked ${JSON.stringify(cancelled.message)} and got Cancel. To answer, call dialog {accept:true, text} first, then repeat the action.` }
        : {}),
    };
  }
  /** Whether nothing has loaded for half a second (streams aside). */
  private idle() {
    const now = Date.now();
    // A request Chromium never finished (a hung beacon) stops counting after 30 s.
    for (const [id, request] of this.requests) if (now - request.at > 30000) this.requests.delete(id);
    return this.requests.size === 0 && now - this.networkAt >= 500;
  }
  /** document.readyState, read in our own world. */
  private async readyState(signal: AbortSignal) {
    const contextId = await this.isolated(signal);
    const { result } = await this.send(
      "Runtime.evaluate",
      { expression: "document.readyState", contextId, returnByValue: true },
      signal,
    );
    return String(result?.value ?? "loading");
  }
  /** Until the page is at least this far: its DOM, its load event, or quiet. */
  async settle(load: "domcontentloaded" | "load" | "networkidle", signal: AbortSignal, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const state = await this.readyState(signal).catch(() => "loading");
      const reached =
        load === "domcontentloaded"
          ? state !== "loading"
          : state === "complete" && (load === "load" || this.idle());
      if (reached) return;
      if (Date.now() >= deadline)
        throw new BrowserError(
          "Timeout",
          `The page did not reach "${load}" within ${Math.round(timeoutMs / 1000)} s${load === "networkidle" ? " (requests keep running)" : ""}. Observe it as it is, or wait for a specific text or element instead.`,
          { phase: "wait", retryable: true },
        );
      await delay(100, undefined, { signal });
    }
  }
  /**
   * Until a text, an element in a state, an address or a load state is there,
   * all of the given ones at once.
   */
  async wait(
    action: {
      text?: string;
      locator?: BrowserLocator;
      state?: "visible" | "hidden" | "attached" | "detached";
      url?: string;
      load?: "domcontentloaded" | "load" | "networkidle";
      timeoutMs?: number;
    },
    signal: AbortSignal,
  ) {
    if (!action.text && !action.locator && !action.url && !action.load)
      throw new BrowserError(
        "InvalidArguments",
        "Wait for something: text, locator (with state), url or load.",
        { phase: "arguments" },
      );
    const started = Date.now(),
      timeoutMs = action.timeoutMs ?? 10000,
      deadline = started + timeoutMs;
    const state = action.state ?? "visible";
    const wanted = action.text?.replace(/\s+/g, " ").trim().toLowerCase();
    for (;;) {
      const missing: string[] = [];
      if (action.url && !this.contents.getURL().includes(action.url))
        missing.push(`the address to contain ${JSON.stringify(action.url)}`);
      if (wanted) {
        const { nodes } = await this.send("Accessibility.getFullAXTree", {}, signal);
        const shown = (nodes as { ignored?: boolean; role?: { value?: string }; name?: { value?: string } }[]).some(
          (n) => !n.ignored && n.role?.value === "StaticText" && (n.name?.value ?? "").replace(/\s+/g, " ").toLowerCase().includes(wanted),
        );
        if (!shown) missing.push(`the text ${JSON.stringify(action.text)}`);
      }
      if (action.locator) {
        const ids = await resolveLocator(this, action.locator, signal).catch(() => [] as NodeRef[]);
        let visible = 0;
        if (state === "visible" || state === "hidden")
          for (const ref of ids.slice(0, 40))
            if (await placeOf(this, ref, signal).catch(() => undefined)) visible++;
        const met =
          state === "attached" ? ids.length > 0 : state === "detached" ? ids.length === 0 : state === "visible" ? visible > 0 : visible === 0;
        if (!met) missing.push(`${describeLocator(action.locator)} to be ${state}`);
      }
      if (action.load) {
        const page = await this.readyState(signal).catch(() => "loading");
        const reached =
          action.load === "domcontentloaded" ? page !== "loading" : page === "complete" && (action.load === "load" || this.idle());
        if (!reached) missing.push(`the page to reach ${action.load}`);
      }
      if (!missing.length) {
        this.invalidate();
        return { satisfied: true, waitedMs: Date.now() - started, url: this.contents.getURL() };
      }
      if (Date.now() >= deadline)
        throw new BrowserError(
          "Timeout",
          `Waited ${Math.round(timeoutMs / 100) / 10} s for ${missing.join(" and ")}. Observe the page to see what it shows instead.`,
          { phase: "wait", retryable: true },
        );
      await delay(150, undefined, { signal });
    }
  }
  /** A script in the page's own world: what it returns, as JSON, up to 64 KB. */
  async evaluate(expression: string, awaitPromise: boolean, signal: AbortSignal) {
    this.committed = false;
    try {
      const result = await this.send(
        "Runtime.evaluate",
        { expression, returnByValue: true, awaitPromise, userGesture: true, generatePreview: false },
        signal,
      );
      if (result.exceptionDetails)
        throw new BrowserError(
          "ScriptFailed",
          String(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "The script threw").slice(0, 2000),
          { phase: "evaluate", effectMayHaveCommitted: true },
        );
      const value = result.result?.value ?? (result.result?.type === "undefined" ? null : result.result?.description ?? null);
      const json = JSON.stringify(value) ?? "null";
      if (json.length > 65536)
        throw new BrowserError(
          "ResultTooLarge",
          `The result is ${Math.round(json.length / 1024)} KB; return at most 64 KB (select fields, slice lists).`,
          { phase: "evaluate", effectMayHaveCommitted: true },
        );
      return { value, type: result.result?.type };
    } catch (error) {
      // The script started: a timeout or a dropped connection does not undo
      // what it did, so a retry could do it twice.
      const failure = asBrowserError(error, { phase: "evaluate", signal });
      if (this.committed) failure.effectMayHaveCommitted = true;
      throw failure;
    } finally {
      this.invalidate();
    }
  }
  /**
   * Gives a file input these files, as if picked in the system dialog. The
   * input may be hidden behind a styled button: only being a file input
   * matters, or a label for one. The files are ones powers.ts allowed.
   */
  async upload(
    action: { ref?: string; locator?: BrowserLocator },
    given: PageFiles,
    signal: AbortSignal,
  ) {
    const files = given.paths;
    const ref = await this.resolver(action, signal)();
    let objectId: string | undefined;
    try {
      ({ object: { objectId } } = await this.send("DOM.resolveNode", { backendNodeId: ref.id }, signal, ref.session));
      const { result } = await this.send(
        "Runtime.callFunctionOn",
        {
          objectId,
          functionDeclaration:
            "function(){const t=this.tagName==='LABEL'&&this.control?this.control:this;if(t.tagName!=='INPUT'||t.type!=='file')return null;return {self:t===this,multiple:t.multiple,disabled:t.disabled}}",
          returnByValue: true,
        },
        signal,
        ref.session,
      );
      const input = result?.value as { self: boolean; multiple: boolean; disabled: boolean } | null;
      if (!input)
        throw new BrowserError(
          "InvalidArguments",
          "That element is not a file input. Target the <input type=file> itself, for example locator {css:'input[type=file]'} (hidden inputs are not in snapshots).",
          { phase: "target" },
        );
      if (input.disabled)
        throw new BrowserError("NotEnabled", "The file input is disabled.", { phase: "target", retryable: true });
      if (files.length > 1 && !input.multiple)
        throw new BrowserError("InvalidArguments", "This file input takes one file. Upload one path.", { phase: "arguments" });
      let backendNodeId = ref.id;
      if (!input.self) {
        const control = await this.send(
          "Runtime.callFunctionOn",
          { objectId, functionDeclaration: "function(){return this.control}" },
          signal,
          ref.session,
        );
        const { node } = await this.send("DOM.describeNode", { objectId: control.result.objectId }, signal, ref.session);
        backendNodeId = node.backendNodeId;
      }
      this.committed = true;
      await giveFiles(actor(), given, (method, params) => this.send(method, params, signal, ref.session), backendNodeId);
      this.invalidate();
      return { uploaded: files.map((f) => f.split(/[\\/]/).at(-1)), target: await describeNodeOf(this, { ...ref, id: backendNodeId }, signal) };
    } catch (error) {
      const failure = asBrowserError(error, { phase: "upload", signal });
      if (this.committed) failure.effectMayHaveCommitted = true;
      throw failure;
    } finally {
      if (objectId)
        void this.send("Runtime.releaseObject", { objectId }, AbortSignal.timeout(1000), ref.session).catch(() => {});
    }
  }
  /** How an action names its element: by ref, or by a locator resolved now. */
  private resolver(
    action: { ref?: string; locator?: BrowserLocator },
    signal: AbortSignal,
  ): () => Promise<NodeRef> {
    if (action.ref) {
      const ref = action.ref;
      return async () => this.node(ref);
    }
    if (action.locator) {
      const locator = action.locator;
      return () => pick(this, locator, signal);
    }
    throw new BrowserError(
      "InvalidArguments",
      "Name the element with a ref from snapshot or a locator (or x/y with click and hover).",
      { phase: "arguments" },
    );
  }
  /** Coordinates from the latest observation, still inside the viewport it saw. */
  private async observedPoint(
    action: { x?: number; y?: number },
    signal: AbortSignal,
  ) {
    const observed = this.observed;
    const size = await this.dimensions(signal);
    if (!observed || observed.width !== size.width || observed.height !== size.height)
      throw new BrowserError(
        "StaleObservation",
        "The viewport changed since the observation, so its coordinates no longer point at the same place. Observe again.",
        { phase: "observe", retryable: true },
      );
    if (
      action.x == null ||
      action.y == null ||
      action.x < 0 ||
      action.y < 0 ||
      action.x >= size.width ||
      action.y >= size.height
    )
      throw new BrowserError(
        "OutsideViewport",
        `The point is outside the viewport (${size.width}×${size.height}). Scroll it into view, observe again, and use coordinates from that observation.`,
        { phase: "target" },
      );
    return { x: action.x, y: action.y };
  }
  /** What a click at this point would reach, described for the agent. */
  private async elementAt(point: { x: number; y: number }, signal: AbortSignal) {
    try {
      const contextId = await this.isolated(signal);
      const { result } = await this.send(
        "Runtime.evaluate",
        {
          expression: `(${DESCRIBE})(document.elementFromPoint(${point.x},${point.y}))`,
          contextId,
          returnByValue: true,
        },
        signal,
      );
      return (result?.value as Described | null) ?? null;
    } catch {
      return null;
    }
  }
  /** Points at a field before typing into it or choosing in it, when shown. */
  private async aimAt(field: { point: { x: number; y: number }; left: number }) {
    if (!this.onPointer || !this.wantsPointer()) return;
    // The pointer shows the field; typing does not wait for it to arrive.
    await this.onPointer({ x: field.left + 12, y: field.point.y }, false);
  }
  /** Runs a function in the page's main world with JSON arguments. */
  private async evaluateIn(fn: string, args: unknown[], signal: AbortSignal) {
    const result = await this.send(
      "Runtime.evaluate",
      {
        expression: `(${fn})(...${JSON.stringify(args)})`,
        returnByValue: true,
        awaitPromise: true,
        userGesture: true,
      },
      signal,
    );
    if (result.exceptionDetails)
      throw new BrowserError(
        "ScriptFailed",
        String(
          result.exceptionDetails.exception?.description ??
            result.exceptionDetails.text ??
            "Page script failed",
        ).slice(0, 2000),
        { phase: "evaluate" },
      );
    return result.result?.value;
  }
  /** The click a pointer would make, as the page events it causes. */
  private async domClick(
    point: { x: number; y: number },
    action: { button?: "left" | "right"; clicks?: number },
    signal: AbortSignal,
  ) {
    await this.evaluateIn(
      `(x,y,right,double)=>{const t=document.elementFromPoint(x,y);if(!t)throw Error('Nothing at that point');const o={bubbles:true,cancelable:true,composed:true,clientX:x,clientY:y,view:window,button:right?2:0,buttons:right?2:1};for(const n of ['pointerdown','mousedown'])t.dispatchEvent(new (n.startsWith('pointer')?PointerEvent:MouseEvent)(n,o));if(typeof t.focus==='function')t.focus({preventScroll:true});for(const n of ['pointerup','mouseup'])t.dispatchEvent(new (n.startsWith('pointer')?PointerEvent:MouseEvent)(n,{...o,buttons:0}));if(right)t.dispatchEvent(new MouseEvent('contextmenu',o));else{t.click();if(double)t.dispatchEvent(new MouseEvent('dblclick',{...o,detail:2}))}}`,
      [point.x, point.y, action.button === "right", action.clicks === 2],
      signal,
    );
  }
  async interact(action: BrowserAction, signal: AbortSignal) {
    if (action.action === "dialog") {
      if (!this.dialog) {
        // No dialog is open: the answer waits for the page's next prompt(),
        // in its own document or in any of its iframes (each cross-site one
        // is armed in its process; same-site ones share the page's).
        const expression = `${PROMPT};window.__cadregaArmPrompt(${JSON.stringify({ accept: action.accept, text: action.text })});true`;
        const { result } = await this.send("Runtime.evaluate", { expression, returnByValue: true }, signal);
        for (const session of this.sessions.keys())
          await this.send("Runtime.evaluate", { expression }, signal, session).catch(() => {});
        if (result?.value !== true)
          throw new BrowserError("NoDialog", "No dialog is open on this page. Observe the page to see its current state.", {
            phase: "input",
          });
        return {
          armed: true,
          note: `No dialog is open. The page's next prompt() will be ${action.accept ? `answered with ${JSON.stringify(action.text ?? "")}` : "cancelled"}: now do the action that asks.`,
        };
      }
      await this.send(
        "Page.handleJavaScriptDialog",
        { accept: action.accept, promptText: action.text },
        signal,
      );
      this.invalidate();
      return { delivered: true };
    }
    // Refs name elements and are checked when used. Coordinates only mean
    // something in the view the observation saw, so they need the latest one.
    const coordinates =
      ((action.action === "click" || action.action === "hover") &&
        !action.ref &&
        !action.locator) ||
      (action.action === "scroll" && (action.x != null || action.y != null));
    if (
      coordinates &&
      (!("observation" in action) ||
        action.observation !== this.observation ||
        !this.observation)
    )
      throw new BrowserError(
        "StaleObservation",
        "Coordinates need the latest observation (the page navigated, resized, received input or was observed again since). Take a new screenshot or snapshot, then use its observation ID with coordinates from it, or act by ref.",
        { phase: "observe", retryable: true },
      );
    // Any input moves the page on: later coordinates need a new observation.
    // Never retry an input implicitly.
    this.observation = "";
    this.committed = false;
    this.alsoAt = [];
    const mark = this.mark();
    let target: Described | null = null;
    try {
      if (action.action === "click") {
        let point: { x: number; y: number };
        if (action.ref || action.locator) {
          const target_ = await ready(
            this,
            this.resolver(action, signal),
            { enabled: true, receives: true },
            action.timeoutMs ?? 5000,
            signal,
            !action.ref,
          );
          point = target_.point;
          target = target_.target;
          this.alsoAt = target_.inSession
            ? [target_.inSession, { x: target_.inSession.x * this.inputScale, y: target_.inSession.y * this.inputScale }]
            : [];
        } else {
          point = await this.observedPoint(action, signal);
          target = await this.elementAt(point, signal);
        }
        const at = {
          x: point.x * this.inputScale,
          y: point.y * this.inputScale,
        };
        const params = {
          ...at,
          button: action.button ?? "left",
          clickCount: action.clicks ?? 1,
        };
        await this.onPointer?.({ x: point.x, y: point.y });
        // With the app hidden (Cmd+H) a page that navigated never draws again
        // and drops pointer input: the click goes as page events instead.
        if (this.unrenderable()) {
          await this.domClick({ x: point.x, y: point.y }, action, signal);
          return {
            delivered: true,
            ...(target ? { target } : {}),
            observeBeforeNextAction: true,
            via: "page-events",
            note: "Cadrega is hidden (Cmd+H), so the click was sent as page events rather than pointer input. Pages that require trusted input may ignore it.",
            ...(this.dialog ? { dialog: this.dialog } : {}),
          };
        }
        await this.send(
          "Input.dispatchMouseEvent",
          { type: "mouseMoved", ...at, button: "none", buttons: 0 },
          signal,
        );
        await this.send(
          "Input.dispatchMouseEvent",
          {
            type: "mousePressed",
            ...params,
            buttons: action.button === "right" ? 2 : 1,
          },
          signal,
        );
        await this.send(
          "Input.dispatchMouseEvent",
          { type: "mouseReleased", ...params, buttons: 0 },
          signal,
        );
      } else if (action.action === "hover") {
        let point: { x: number; y: number };
        if (action.ref || action.locator) {
          const target_ = await ready(
            this,
            this.resolver(action, signal),
            { receives: true },
            action.timeoutMs ?? 5000,
            signal,
            !action.ref,
          );
          point = target_.point;
          target = target_.target;
          this.alsoAt = target_.inSession
            ? [target_.inSession, { x: target_.inSession.x * this.inputScale, y: target_.inSession.y * this.inputScale }]
            : [];
        } else {
          point = await this.observedPoint(action, signal);
          target = await this.elementAt(point, signal);
        }
        await this.onPointer?.(point);
        await this.send(
          "Input.dispatchMouseEvent",
          {
            type: "mouseMoved",
            x: point.x * this.inputScale,
            y: point.y * this.inputScale,
            button: "none",
            buttons: 0,
          },
          signal,
        );
      } else if (action.action === "type") {
        const field = await ready(
          this,
          this.resolver(action, signal),
          { editable: true },
          action.timeoutMs ?? 5000,
          signal,
          !action.ref,
        );
        const { id: backendNodeId, session } = field.ref;
        target = field.target;
        await this.aimAt(field);
        // Focus goes through the field's own process (a cross-site iframe has
        // one); the text then reaches whatever has focus.
        await this.send("DOM.focus", { backendNodeId }, signal, session);
        if (action.clear !== false) {
          const { object } = await this.send(
            "DOM.resolveNode",
            { backendNodeId },
            signal,
            session,
          );
          await this.send(
            "Runtime.callFunctionOn",
            {
              objectId: object.objectId,
              functionDeclaration:
                "function(){if(typeof this.select==='function')this.select();else {const s=getSelection(),r=document.createRange();r.selectNodeContents(this);s.removeAllRanges();s.addRange(r)}}",
            },
            signal,
            session,
          );
          await this.send(
            "Runtime.releaseObject",
            { objectId: object.objectId },
            signal,
            session,
          );
        }
        await this.send("Input.insertText", { text: action.text }, signal);
      } else if (action.action === "select") {
        const field = await ready(
          this,
          this.resolver(action, signal),
          { enabled: true },
          action.timeoutMs ?? 5000,
          signal,
          !action.ref,
        );
        const { id: backendNodeId, session } = field.ref;
        target = field.target;
        await this.aimAt(field);
        const { object } = await this.send(
          "DOM.resolveNode",
          { backendNodeId },
          signal,
          session,
        );
        const result = await this.send(
          "Runtime.callFunctionOn",
          {
            objectId: object.objectId,
            functionDeclaration:
              "function(value){if(this.tagName!=='SELECT'||this.disabled)throw Error('Not an enabled select');if(!Array.from(this.options).some(o=>o.value===value))throw Error('Unknown option');this.value=value;this.dispatchEvent(new Event('input',{bubbles:true}));this.dispatchEvent(new Event('change',{bubbles:true}));}",
            arguments: [{ value: action.value }],
          },
          signal,
          session,
        );
        await this.send(
          "Runtime.releaseObject",
          { objectId: object.objectId },
          signal,
          session,
        );
        if (result.exceptionDetails)
          throw new BrowserError(
            /Unknown option/.test(JSON.stringify(result.exceptionDetails))
              ? "TargetNotFound"
              : "NotEnabled",
            /Unknown option/.test(JSON.stringify(result.exceptionDetails))
              ? "That value is not one of the select's options. Take a snapshot to read them."
              : "The element is not an enabled select.",
            { phase: "target" },
          );
      } else if (action.action === "scroll") {
        const size = await this.dimensions(signal);
        await this.onPointer?.({
          x: action.x ?? size.width / 2,
          y: action.y ?? size.height / 2,
        });
        if (this.unrenderable()) {
          await this.evaluateIn(
            `(x,y,dx,dy)=>{let e=document.elementFromPoint(x,y);while(e&&e!==document.scrollingElement&&!(e.scrollHeight>e.clientHeight||e.scrollWidth>e.clientWidth))e=e.parentElement;(e||document.scrollingElement||document.documentElement).scrollBy(dx,dy)}`,
            [action.x ?? size.width / 2, action.y ?? size.height / 2, action.deltaX, action.deltaY],
            signal,
          );
          return { delivered: true, observeBeforeNextAction: true, via: "page-events" };
        }
        await this.send(
          "Input.dispatchMouseEvent",
          {
            type: "mouseWheel",
            x: (action.x ?? size.width / 2) * this.inputScale,
            y: (action.y ?? size.height / 2) * this.inputScale,
            deltaX: action.deltaX,
            deltaY: action.deltaY,
          },
          signal,
        );
      } else if (action.action === "press") {
        const parts = action.key.split("+");
        const key = parts.pop()!;
        let modifiers = 0;
        for (const part of parts) {
          const bit = (
            { Alt: 1, Control: 2, Meta: 4, Shift: 8 } as Record<string, number>
          )[part];
          if (!bit)
            throw new BrowserError(
              "InvalidArguments",
              "Use Alt, Control, Meta or Shift as modifiers, for example Control+A.",
              { phase: "arguments" },
            );
          modifiers |= bit;
        }
        const codes: Record<string, number> = {
          Enter: 13,
          Tab: 9,
          Escape: 27,
          Backspace: 8,
          Delete: 46,
          ArrowLeft: 37,
          ArrowUp: 38,
          ArrowRight: 39,
          ArrowDown: 40,
          Home: 36,
          End: 35,
          PageUp: 33,
          PageDown: 34,
          Space: 32,
        };
        const code =
          codes[key] ??
          (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0);
        if (!code)
          throw new BrowserError(
            "InvalidArguments",
            `Unsupported key "${key}". Use a single character or Enter, Tab, Escape, Backspace, Delete, Arrow keys, Home, End, PageUp, PageDown or Space.`,
            { phase: "arguments" },
          );
        const p = {
          key: key === "Space" ? " " : key,
          windowsVirtualKeyCode: code,
          modifiers,
        };
        await this.send(
          "Input.dispatchKeyEvent",
          {
            type: "keyDown",
            ...p,
            ...(key === "Enter"
              ? { text: "\r" }
              : key.length === 1 && !modifiers
                ? { text: key }
                : {}),
          },
          signal,
        );
        await this.send(
          "Input.dispatchKeyEvent",
          { type: "keyUp", ...p },
          signal,
        );
      } else
        throw new BrowserError("Unsupported", "Unsupported interaction.", {
          phase: "arguments",
        });
      // What the page asked with prompt() during the action, read back from
      // the page (this round trip also lets its console messages land). Not
      // while a dialog blocks the page.
      if (!this.dialog)
        for (const session of [undefined, ...this.sessions.keys()]) {
          const asked = await within(
            this.send(
              "Runtime.evaluate",
              { expression: "window.__cadregaAsked?window.__cadregaAsked():[]", returnByValue: true },
              signal,
              session,
            ),
            300,
            "late",
          ).catch(() => undefined);
          if (Array.isArray(asked?.result?.value)) this.prompts.push(...asked.result.value);
        }
      return {
        delivered: true,
        ...(target ? { target } : {}),
        observeBeforeNextAction: true,
        ...(this.dialog ? { dialog: this.dialog } : {}),
        ...this.asked(),
        ...this.errorsSince(mark),
      };
    } catch (error) {
      const failure = asBrowserError(error, { phase: "input", signal });
      // Once an input left for the page it may have acted: say so, so the
      // agent observes before deciding whether to try again.
      if (this.committed) failure.effectMayHaveCommitted = true;
      throw failure;
    }
  }
}

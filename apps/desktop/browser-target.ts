import { setTimeout as delay } from "node:timers/promises";
import type { BrowserLocator } from "../../packages/contracts/src/browser";
import {
  BrowserError,
  asBrowserError,
  type BrowserErrorCode,
} from "../../packages/browser/src/errors";

/**
 * A node of the page, wherever it lives: Chromium's id for it, the CDP
 * session of the process that renders it (none for the page's own, one per
 * cross-site iframe), and the frame of that session it is in (none for the
 * session's top document).
 */
export interface NodeRef {
  id: number;
  session?: string;
  frame?: string;
}
/** A document the page shows: the top one, a same-site iframe, or a cross-site one. */
export interface FrameContext {
  session?: string;
  frame?: string;
  /** The iframe element that shows it, in its parent document. */
  owner?: NodeRef;
}
/** What resolving and checking a target needs from the page. */
export interface TargetPage {
  send(method: string, params: Record<string, unknown>, signal: AbortSignal, session?: string): Promise<any>;
  isolated(signal: AbortSignal, at?: { frame?: string; session?: string }): Promise<number>;
  refFor(node: NodeRef): string;
  node(ref: string): NodeRef;
  frame(signal: AbortSignal): Promise<unknown>;
  unrenderable(): string | null;
  contexts(signal: AbortSignal): Promise<FrameContext[]>;
  /** Where a session's top document starts in the page's own coordinates,
   * and how much it is scaled there (an iframe under a CSS transform). */
  sessionOrigin(session: string | undefined, signal: AbortSignal): Promise<Origin>;
  /** Where a frame's document starts, and its scale, in its session's coordinates. */
  frameOrigin(frame: string, session: string | undefined, signal: AbortSignal): Promise<Origin>;
  /** The iframe element that shows a document, as a node of its own document. */
  ownerOf(context: { session?: string; frame?: string }, signal: AbortSignal): Promise<NodeRef | undefined>;
}
export interface Origin {
  x: number;
  y: number;
  scale: number;
}
export interface Described {
  tag: string;
  role?: string;
  id?: string;
  name?: string;
}
interface AXNode {
  nodeId: string;
  ignored?: boolean;
  backendDOMNodeId?: number;
  role?: { value?: string };
  name?: { value?: string };
}

// Runs in our isolated world, so the page cannot patch what it reads.
export const DESCRIBE = `(e)=>{if(!e)return null;if(e.nodeType===3)e=e.parentElement;if(!e||!e.tagName)return null;const a=n=>e.getAttribute(n);const name=(a('aria-label')||a('title')||a('placeholder')||e.innerText||e.textContent||'').replace(/\\s+/g,' ').trim().slice(0,80);const role=a('role');return Object.assign({tag:e.tagName.toLowerCase()},role?{role}:{},e.id?{id:e.id}:{},name?{name}:{})}`;
/**
 * Everything an action needs to know about its element at the point it
 * would act, in the element's own document: what it is, whether it is
 * enabled and editable, and whether a pointer there reaches it.
 */
const CHECK = `function(x,y){const d=${DESCRIBE};const t=this.nodeType===3?this.parentElement:this;if(!t)return {gone:true};const doc=t.ownerDocument;
const disabled=!!(t.disabled||(t.closest&&(t.closest('[aria-disabled="true"]')||t.closest('fieldset[disabled]'))));
const editable=!!(t.isContentEditable||((t.tagName==='INPUT'||t.tagName==='TEXTAREA')&&!t.readOnly&&!t.disabled&&!/^(button|submit|reset|checkbox|radio|file|image|range|color|hidden)$/i.test(t.type||'')));
let hit=doc.elementFromPoint(x,y);while(hit&&hit.shadowRoot){const inner=hit.shadowRoot.elementFromPoint(x,y);if(!inner||inner===hit)break;hit=inner}
let ok=false;for(let n=hit;n;n=n.parentNode||n.host)if(n===t){ok=true;break}
if(!ok&&hit&&hit.closest){const label=hit.closest('label');if(label&&label.control===t)ok=true}
return {target:d(t),disabled,editable,ok,hit:ok?null:d(hit)}}`;
const DEEP_QUERY = `function(kind,value,exact){const out=[],roots=[document];const low=String(value).toLowerCase();
for(let i=0;i<roots.length&&out.length<200;i++){const root=roots[i];for(const el of root.querySelectorAll('*'))if(el.shadowRoot)roots.push(el.shadowRoot);
let list=[];if(kind==='css')list=[...root.querySelectorAll(value)];
else if(kind==='testId')list=[...root.querySelectorAll('[data-testid]')].filter(e=>e.getAttribute('data-testid')===value);
else list=[...root.querySelectorAll('[placeholder]')].filter(e=>{const p=e.getAttribute('placeholder')||'';return exact?p===value:p.toLowerCase().includes(low)});
out.push(...list)}return out.slice(0,200)}`;

const LABELLED = new Set(["textbox", "searchbox", "combobox", "checkbox", "radio", "slider", "spinbutton", "switch", "listbox"]);
const ROLE_ALIASES: Record<string, string[]> = {
  text: ["statictext"],
  img: ["image", "img"],
  image: ["image", "img"],
  option: ["option", "listboxoption", "menulistoption"],
  document: ["rootwebarea", "document"],
  iframe: ["iframe"],
};
const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
function roleMatches(actual: string | undefined, wanted: string) {
  const a = (actual ?? "").toLowerCase(),
    w = wanted.toLowerCase();
  return a === w || (ROLE_ALIASES[w]?.includes(a) ?? false);
}
export function describeLocator(l: BrowserLocator) {
  const field = l.role !== undefined
    ? `role=${l.role}${l.name !== undefined ? ` name=${JSON.stringify(l.name)}` : ""}`
    : l.text !== undefined ? `text=${JSON.stringify(l.text)}`
    : l.label !== undefined ? `label=${JSON.stringify(l.label)}`
    : l.placeholder !== undefined ? `placeholder=${JSON.stringify(l.placeholder)}`
    : l.testId !== undefined ? `testId=${JSON.stringify(l.testId)}`
    : `css=${JSON.stringify(l.css)}`;
  return `${field}${l.exact ? " exact" : ""}${l.nth !== undefined ? ` nth=${l.nth}` : ""}`;
}
const release = (page: TargetPage, objectId: string | undefined, session?: string) => {
  if (objectId)
    void page.send("Runtime.releaseObject", { objectId }, AbortSignal.timeout(1000), session).catch(() => {});
};
/** The accessibility tree of one document. */
export async function axOf(page: TargetPage, context: FrameContext, signal: AbortSignal): Promise<AXNode[]> {
  const { nodes } = await page.send(
    "Accessibility.getFullAXTree",
    context.frame ? { frameId: context.frame } : {},
    signal,
    context.session,
  );
  return nodes as AXNode[];
}

/** Every element the locator matches now, in every document of the page, in order. */
export async function resolveLocator(
  page: TargetPage,
  locator: BrowserLocator,
  signal: AbortSignal,
): Promise<NodeRef[]> {
  const contexts = await page.contexts(signal);
  const out: NodeRef[] = [];
  if (locator.role !== undefined || locator.text !== undefined || locator.label !== undefined) {
    // Names, labels and visible text as Chromium computes them for
    // accessibility: hidden content is not there, open shadow roots are.
    const want = norm(locator.name ?? locator.text ?? locator.label ?? "");
    const named = (n: AXNode) => {
      const name = norm(n.name?.value ?? "");
      return locator.exact ? name === want : name.includes(want);
    };
    const found: { ref: NodeRef; name: string }[] = [];
    for (const context of contexts) {
      const nodes = await axOf(page, context, signal).catch(() => [] as AXNode[]);
      for (const n of nodes)
        if (
          !n.ignored &&
          n.backendDOMNodeId &&
          (locator.role !== undefined
            ? roleMatches(n.role?.value, locator.role) && (locator.name === undefined || named(n))
            : locator.text !== undefined
              ? n.role?.value === "StaticText" && named(n)
              : LABELLED.has(n.role?.value ?? "") && named(n))
        )
          found.push({ ref: { id: n.backendDOMNodeId, session: context.session, frame: context.frame }, name: norm(n.name?.value ?? "") });
    }
    // "Save" finds the button named Save before the one named Save draft.
    const exact = !locator.exact && want ? found.filter((f) => f.name === want) : [];
    out.push(...(exact.length ? exact : found).map((f) => f.ref));
  } else {
    const kind = locator.css !== undefined ? "css" : locator.testId !== undefined ? "testId" : "placeholder";
    const value = locator.css ?? locator.testId ?? locator.placeholder ?? "";
    for (const context of contexts) out.push(...(await queryDom(page, context, kind, value, !!locator.exact, signal)));
  }
  const seen = new Set<string>();
  return out.filter((r) => {
    const key = `${r.session ?? ""}|${r.id}`;
    return !seen.has(key) && !!seen.add(key);
  });
}

async function queryDom(
  page: TargetPage,
  context: FrameContext,
  kind: string,
  value: string,
  exact: boolean,
  signal: AbortSignal,
): Promise<NodeRef[]> {
  const { session } = context;
  let contextId: number;
  try {
    contextId = await page.isolated(signal, context);
  } catch {
    return [];
  }
  const { result: document } = await page.send("Runtime.evaluate", { expression: "document", contextId }, signal, session);
  let list: { objectId?: string } | undefined;
  try {
    const call = await page.send(
      "Runtime.callFunctionOn",
      { objectId: document.objectId, functionDeclaration: DEEP_QUERY, arguments: [{ value: kind }, { value }, { value: exact }] },
      signal,
      session,
    );
    if (call.exceptionDetails)
      throw new BrowserError(
        "InvalidArguments",
        `The CSS selector ${JSON.stringify(value)} is not valid. Use a standard CSS selector, or another locator.`,
        { phase: "arguments" },
      );
    list = call.result;
    const { result: items } = await page.send("Runtime.getProperties", { objectId: list!.objectId, ownProperties: true }, signal, session);
    const refs: NodeRef[] = [];
    for (const item of items as { name: string; value?: { objectId?: string } }[]) {
      if (!/^\d+$/.test(item.name) || !item.value?.objectId) continue;
      const { node } = await page.send("DOM.describeNode", { objectId: item.value.objectId }, signal, session);
      refs.push({ id: node.backendNodeId, session, frame: context.frame });
    }
    return refs;
  } finally {
    release(page, document.objectId, session);
    release(page, list?.objectId, session);
  }
}

/**
 * Where a node is: its centre and left edge in the page's own coordinates
 * (where pointer input goes) and its centre in its own document (where that
 * document's hit-testing reads it).
 */
export async function placeOf(page: TargetPage, ref: NodeRef, signal: AbortSignal) {
  const { quads } = await page
    .send("DOM.getContentQuads", { backendNodeId: ref.id }, signal, ref.session)
    .catch(() => ({ quads: [] as number[][] }));
  const q = (quads as number[][] | undefined)?.find(
    (q) => q.length === 8 && Math.abs(q[2]! - q[0]!) * Math.abs(q[5]! - q[1]!) > 0,
  );
  if (!q) return undefined;
  // Quads are in the coordinates of the session's top document: a same-site
  // frame's nodes come with every frame offset and transform applied, a
  // cross-site frame's need its iframe's origin and scale.
  const centre = { x: (q[0]! + q[2]! + q[4]! + q[6]!) / 4, y: (q[1]! + q[3]! + q[5]! + q[7]!) / 4 };
  const left = Math.min(q[0]!, q[6]!);
  const origin = ref.session ? await page.sessionOrigin(ref.session, signal) : { x: 0, y: 0, scale: 1 };
  const frame = ref.frame ? await page.frameOrigin(ref.frame, ref.session, signal) : { x: 0, y: 0, scale: 1 };
  return {
    root: { x: origin.x + centre.x * origin.scale, y: origin.y + centre.y * origin.scale },
    /** In the coordinates of the session's own widget, where Electron reports
     * the native events a cross-site frame receives. */
    inSession: centre,
    left: origin.x + left * origin.scale,
    local: { x: (centre.x - frame.x) / frame.scale, y: (centre.y - frame.y) / frame.scale },
  };
}

export async function describeNode(page: TargetPage, ref: NodeRef, signal: AbortSignal) {
  let objectId: string | undefined;
  try {
    const executionContextId = await page.isolated(signal, ref);
    ({ object: { objectId } } = await page.send("DOM.resolveNode", { backendNodeId: ref.id, executionContextId }, signal, ref.session));
    const { result } = await page.send(
      "Runtime.callFunctionOn",
      { objectId, functionDeclaration: `function(){return (${DESCRIBE})(this)}`, returnByValue: true },
      signal,
      ref.session,
    );
    return (result?.value as Described | null) ?? null;
  } catch {
    return null;
  } finally {
    release(page, objectId, ref.session);
  }
}

/**
 * The one element a locator means. Several matches are an error that lists
 * them with refs, so the agent can name the right one, unless exactly one of
 * them is visible.
 */
export async function pick(page: TargetPage, locator: BrowserLocator, signal: AbortSignal): Promise<NodeRef> {
  const refs = await resolveLocator(page, locator, signal);
  const what = describeLocator(locator);
  if (!refs.length)
    throw new BrowserError("TargetNotFound", `Nothing on the page matches ${what}. Take a snapshot to see what is there.`, {
      phase: "target",
      retryable: true,
    });
  if (locator.nth !== undefined) {
    const ref = refs[locator.nth < 0 ? refs.length + locator.nth : locator.nth];
    if (!ref)
      throw new BrowserError("TargetNotFound", `${what} matches ${refs.length} elements; nth is out of range.`, { phase: "target" });
    return ref;
  }
  if (refs.length === 1) return refs[0]!;
  const visible: NodeRef[] = [];
  for (const ref of refs.slice(0, 40)) if (await placeOf(page, ref, signal)) visible.push(ref);
  if (visible.length === 1) return visible[0]!;
  const candidates = [];
  for (const ref of (visible.length ? visible : refs).slice(0, 8))
    candidates.push({ ref: page.refFor(ref), ...(await describeNode(page, ref, signal)) });
  throw new BrowserError(
    "TargetAmbiguous",
    `${what} matches ${refs.length} elements${visible.length > 1 ? ` (${visible.length} visible)` : ""}. Act on one by ref, or add nth (0 first, -1 last) or exact.`,
    { phase: "target", details: { candidates } },
  );
}

export interface Needs {
  enabled?: boolean;
  editable?: boolean;
  receives?: boolean;
}
export interface Ready {
  ref: NodeRef;
  /** Its centre in the page's coordinates, where pointer input goes. */
  point: { x: number; y: number };
  /** Its centre in its process's own coordinates, when it is in a cross-site frame. */
  inSession?: { x: number; y: number };
  left: number;
  target: Described | null;
}
/** Failures that pass with time: the element loads, shows, stops moving, gets out from under a banner. */
const WAITABLE = new Set<BrowserErrorCode>(["TargetNotFound", "NotVisible", "NotEnabled", "NotEditable", "Covered"]);

/**
 * The element ready for the action, as Playwright waits for it: attached,
 * visible, enabled (and editable to type), not moving, and the one a pointer
 * at its centre reaches. Until `timeoutMs`; then the last reason it was not.
 */
export async function ready(
  page: TargetPage,
  resolve: () => Promise<NodeRef>,
  needs: Needs,
  timeoutMs: number,
  signal: AbortSignal,
  /** A locator, resolved again on each attempt: a node the page replaced
   * meanwhile is looked up again instead of failing. */
  reresolvable = false,
): Promise<Ready> {
  const deadline = Date.now() + timeoutMs;
  for (let attempt = 0; ; attempt++) {
    try {
      const ref = await resolve();
      await page.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: ref.id }, signal, ref.session).catch((error) => {
        throw asBrowserError(error, { phase: "target" });
      });
      // Chromium's hit-test data catches up asynchronously after scrolling:
      // flush a frame first (Blink still hit-tests a page that cannot draw).
      if (!page.unrenderable()) await page.frame(signal);
      const first = await placeOf(page, ref, signal);
      if (!first)
        throw new BrowserError("NotVisible", "The element has no visible box (hidden, collapsed or off the page). Observe again.", {
          phase: "target",
          retryable: true,
        });
      // Not moving: an element still animating in would be missed.
      await delay(32, undefined, { signal });
      const place = await placeOf(page, ref, signal);
      if (!place || Math.hypot(place.root.x - first.root.x, place.root.y - first.root.y) > 1)
        throw new BrowserError("NotVisible", "The element is still moving. Observe again.", { phase: "target", retryable: true });
      const state = await check(page, ref, place.local, signal);
      const inSession = ref.session ? place.inSession : undefined;
      if (!state) return { ref, point: place.root, inSession, left: place.left, target: null };
      if (needs.enabled && state.disabled)
        throw new BrowserError("NotEnabled", `${describe(state.target)} is disabled. Wait for it to be enabled, or observe the page.`, {
          phase: "target",
          retryable: true,
        });
      if (needs.editable && !state.editable)
        throw new BrowserError("NotEditable", `${describe(state.target)} does not take text. Type into a text field.`, { phase: "target" });
      if (needs.receives && !state.ok)
        throw new BrowserError(
          "Covered",
          `Another element would receive this click: ${describe(state.hit)}. Close or scroll past it, then observe again.`,
          { phase: "target", retryable: true, details: { coveredBy: state.hit } },
        );
      // Inside an iframe the pointer must also reach the iframe itself, in
      // every document above it: a banner of the page over the frame would
      // take the click.
      if (needs.receives && (ref.session || ref.frame)) {
        const hit = await coverAbove(page, ref, place.root, signal);
        if (hit !== undefined)
          throw new BrowserError(
            "Covered",
            `Another element would receive this click: ${describe(hit)}. Close or scroll past it, then observe again.`,
            { phase: "target", retryable: true, details: { coveredBy: hit } },
          );
      }
      return { ref, point: place.root, inSession, left: place.left, target: state.target };
    } catch (error) {
      const failure = asBrowserError(error, { phase: "target", signal });
      const waitable = WAITABLE.has(failure.code) || (reresolvable && failure.code === "StaleRef");
      if (signal.aborted || !waitable || Date.now() + 100 >= deadline) throw failure;
      await delay(Math.min(250, 50 * (attempt + 1)), undefined, { signal });
    }
  }
}

/**
 * What covers the iframes holding a node, from its own document up to the
 * page's: undefined when the pointer at `root` reaches each of them.
 */
async function coverAbove(page: TargetPage, ref: NodeRef, root: { x: number; y: number }, signal: AbortSignal) {
  let context: { session?: string; frame?: string } = { session: ref.session, frame: ref.frame };
  for (let depth = 0; (context.session || context.frame) && depth < 16; depth++) {
    const owner = await page.ownerOf(context, signal);
    if (!owner) return undefined;
    const session = owner.session ? await page.sessionOrigin(owner.session, signal) : { x: 0, y: 0, scale: 1 };
    const frame = owner.frame ? await page.frameOrigin(owner.frame, owner.session, signal) : { x: 0, y: 0, scale: 1 };
    // The root point in the owner's own document: undo its session's place,
    // then its frame's.
    const inSession = { x: (root.x - session.x) / session.scale, y: (root.y - session.y) / session.scale };
    const local = { x: (inSession.x - frame.x) / frame.scale, y: (inSession.y - frame.y) / frame.scale };
    const state = await check(page, owner, local, signal);
    if (state && !state.ok) return state.hit;
    context = { session: owner.session, frame: owner.frame };
  }
  return undefined;
}

async function check(
  page: TargetPage,
  ref: NodeRef,
  point: { x: number; y: number },
  signal: AbortSignal,
): Promise<{ target: Described | null; disabled: boolean; editable: boolean; ok: boolean; hit: Described | null } | null> {
  let objectId: string | undefined;
  try {
    const executionContextId = await page.isolated(signal, ref);
    ({ object: { objectId } } = await page.send("DOM.resolveNode", { backendNodeId: ref.id, executionContextId }, signal, ref.session));
  } catch {
    return null;
  }
  try {
    const { result } = await page.send(
      "Runtime.callFunctionOn",
      { objectId, functionDeclaration: CHECK, arguments: [{ value: point.x }, { value: point.y }], returnByValue: true },
      signal,
      ref.session,
    );
    return result?.value ?? null;
  } finally {
    release(page, objectId, ref.session);
  }
}

export function describe(e: Described | null | undefined) {
  if (!e) return "nothing (the point is outside the page)";
  return `<${e.tag}${e.id ? ` id="${e.id}"` : ""}${e.role ? ` role="${e.role}"` : ""}>${e.name ? ` "${e.name}"` : ""}`;
}

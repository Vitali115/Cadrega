import { readFileSync } from "node:fs";
import ts from "typescript";
import { vi } from "vitest";
import { Cell, Client, httpTransport } from "@cadrega/client";
import { getLocale, intlLocale, t, tPlural } from "@cadrega/i18n";
import { Engine } from "../../core/src/engine";
import { Database } from "../../persistence/src/database";
import { stage } from "./rig";

/**
 * A chat of another Computer («Studio») used from this Mac's window, as the person uses it: the
 * real Engine (SQLite in memory, synthetic adapters) is Studio's core behind the real Connect
 * helper, its door and its table (helper-table.ts); the page is a composer page whose
 * `inOtherWindow()` is true and whose client is the real `httpTransport`. All on loopback, with
 * synthetic data. Made product tests from GPT-6.2 Sol's verification of the line at ba312eb0
 * (review-tests/k-actions: its bench, its fixtures, its way of running the page's own code).
 *
 * The page's controls are taken from their source and run with the state given (`between`,
 * `code`), as composerBusy.test.ts does: a test fails when the fragment it names moves.
 */

/** A promise opened by hand: a provider's turn, a core's answer held. */
export function latch() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { open, wait };
}

/** The source between two marks of a file of the renderer. */
export function between(file: string, start: string, end: string) {
  const source = readFileSync("apps/renderer/src/" + file, "utf8");
  const a = source.indexOf(start);
  const b = source.indexOf(end, a + start.length);
  if (a < 0 || b < 0) throw new Error("The source fragment moved: " + start);
  return source.slice(a, b);
}

/** Runs a fragment of the page's code with `ctx` for its names, and returns `value`. */
export function code(ctx: object, source: string, value: string) {
  const js = ts.transpileModule(source, { compilerOptions: {
    jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022,
  } }).outputText;
  return new Function("ctx", "with(ctx){" + js + ";return (" + value + ");}")({
    t,
    tPlural,
    intlLocale,
    getLocale,
    useT: () => t,
    useLocale: () => getLocale(),
    ...ctx,
  });
}

/** A fragment of Composer.tsx, run. */
export function composer(ctx: object, start: string, end: string, value: string) {
  return code(ctx, between("Composer.tsx", start, end), value);
}

const originalFetch = globalThis.fetch;

/**
 * The page: another Computer's («Studio») inside this Mac's window when `other`, else a page of
 * this Mac. Its client reaches `origin` with the helper's secret, as the page's preload gives it.
 */
export function page(origin: string, secret: string, other = true) {
  vi.stubGlobal("window", { cadregaDesktop: { inWindow: other, computer: other ? "Studio" : null } });
  vi.stubGlobal("location", new URL(origin));
  vi.stubGlobal("sessionStorage", { getItem: () => secret });
  vi.stubGlobal("fetch", (p: string, init?: RequestInit) => originalFetch(new URL(p, origin), init));
  return new Client(httpTransport());
}

/**
 * A page of this Mac: the same Engine reached directly, with no door between (what the page's
 * controls use of its client: `request` and the error line).
 */
export function localPage(engine: Engine) {
  vi.stubGlobal("window", { cadregaDesktop: {} });
  return {
    request: (command: object) => engine.request(command),
    error: new Cell<string | null>(null),
  };
}

export type Hook = (command: any, perform: () => Promise<unknown>) => Promise<unknown>;

/**
 * Studio: the real Engine behind the real helper. `commands` is every command its core received
 * through the door; `onRequest` holds or changes one (a refusal, an answer lost after the work);
 * `disconnect` cuts the link (503 before, 502 once a request is in flight).
 */
export async function studio(cleanup: Array<() => unknown>, adapters: ConstructorParameters<typeof Engine>[1] = {}) {
  const { rig } = stage(cleanup);
  const catalog = { models: [
    { provider: "codex", model: "studio-codex", label: "Studio Codex", efforts: [], effort: "", fast: false, isDefault: true },
    { provider: "claude", model: "studio-claude", label: "Studio Claude", efforts: [], effort: "", fast: false, isDefault: true },
  ], errors: {} };
  const db = new Database(":memory:");
  const storage = new Proxy({} as any, {
    get: (_target, k) => async (...args: unknown[]) => (db as any)[k](...args),
  });
  const catalogCalls: unknown[] = [];
  const engine = new Engine(storage, adapters, {
    defaultCwd: "/tmp",
    history: () => ({ instruction: "", env: {}, revoke() {} }),
    catalog: async (refresh) => {
      catalogCalls.push(refresh);
      return catalog as never;
    },
  });
  cleanup.push(async () => { await engine.close(); db.close(); });
  await engine.init();
  const commands: any[] = [];
  let hook: Hook = (_c, perform) => perform();
  const k = await rig({
    client: { helper: true, name: "Studio" },
    core: { rpc(entry, res) {
      const c = JSON.parse(entry.body);
      commands.push(c);
      void hook(c, () => engine.request(c, undefined, undefined, undefined, "user", "remote")).then(
        (result) => {
          if (res.destroyed) return;
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ result }));
        },
        (e: Error) => {
          if (res.destroyed) return;
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: e.message }));
        },
      );
    } },
  });
  let cut = false;
  const connect = k.clientOptions.carrier!;
  k.clientOptions.carrier = (signal, beforeFallback) => cut ? Promise.reject(new Error("synthetic link down")) : connect(signal, beforeFallback);
  const link = await k.start();
  const create = (provider: "codex" | "claude" = "codex") =>
    engine.request({ method: "conversation.create", cwd: "/tmp", provider }) as Promise<any>;
  return {
    engine, db, link, commands, create, catalogCalls,
    /** The page of this window: Studio's, through the helper. */
    page: (other = true) => page(link.origin, link.ready.token, other),
    onRequest(fn: Hook) { hook = fn; },
    disconnect() { cut = true; k.carriers.at(-1)!.destroy(); },
    reconnect() { cut = false; },
  };
}

export type Studio = Awaited<ReturnType<typeof studio>>;

/** The first node of a rendered tree (React elements, not mounted) that `predicate` takes. */
export function find(tree: any, predicate: (node: any) => boolean): any {
  if (!tree || typeof tree !== "object") return;
  if (Array.isArray(tree)) {
    for (const branch of tree) {
      const result = find(branch, predicate);
      if (result !== undefined) return result;
    }
    return;
  }
  if (predicate(tree)) return tree;
  return find(tree.props?.children, predicate);
}

/** The text a rendered node shows, its strings and numbers joined. */
export function text(node: any): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  return text(node.props?.children);
}

/**
 * A function component of the page, its source from `start` to `end` (the end included), run with
 * stand-in hooks that keep their state between draws: each call of the result renders it again
 * with the state its handlers set, as React would.
 */
export function component(file: string, start: string, end: string, name: string, ctx: object) {
  const state: unknown[] = [];
  let cursor = 0;
  const hooks = {
    useState(initial: unknown) {
      const slot = cursor++;
      if (!(slot in state)) state[slot] = typeof initial === "function" ? (initial as () => unknown)() : initial;
      return [state[slot], (value: unknown) => {
        state[slot] = typeof value === "function" ? (value as (now: unknown) => unknown)(state[slot]) : value;
      }];
    },
    useRef: (current: unknown) => {
      const slot = cursor++;
      if (!(slot in state)) state[slot] = { current };
      return state[slot];
    },
    useEffect() {},
    useCell: (cell: { get(): unknown }) => cell.get(),
    useCellSelector: <T, R>(cell: { get(): T }, select: (value: T) => R) => select(cell.get()),
    useConversation: (client: { conversations: { get(): Array<{ id: string }> } }, id: string | null | undefined) =>
      id ? client.conversations.get().find((c) => c.id === id) : undefined,
    useT: () => t,
    useLocale: () => getLocale(),
    t,
    tPlural,
    intlLocale,
    getLocale,
  };
  const fn = code({ ...hooks, ...ctx }, between(file, start, end) + end, name);
  return (props: object) => {
    cursor = 0;
    return fn(props);
  };
}

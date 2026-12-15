import { createWindow, requireCheckNetwork, restoreCheckNetwork } from "./check-shield";
import { BrowserWindow, session, type Session } from "electron";
import { actor } from "./computer";
import { loadPage, refusePermissions } from "./powers";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { CoreChannel } from "../../packages/shared/src/desktop-link";
import { helperWork } from "./helper-quiescence";
import type {
  CanvasMeasurement,
  CanvasRenderRequest,
  CanvasVisualResult,
} from "../../packages/contracts/src/canvas-tools";
import { abortable } from "../../packages/browser/src/lifetime";
import { VISUAL_CDN } from "../../packages/contracts/src/visual";

/** A bounded offscreen renderer. Each job has its own ephemeral browser session;
 * it never navigates, resizes or selects the user's visible canvas/browser. */
export class CanvasRenderer {
  private jobs = new Map<string, AbortController>();
  private active = 0;
  private waiting: (() => void)[] = [];
  private closed = false;
  private partitions = randomUUID();
  private slots = [0, 1];
  // Ten concurrent multi-viewport checks enqueue up to twenty jobs. Leave
  // headroom for direct renders without allocating any extra browser windows.
  private readonly capacity = 32;
  diagnostics() {
    return {
      active: this.active,
      queued: this.waiting.length,
      jobs: this.jobs.size,
      capacity: this.capacity,
    };
  }
  async render(
    id: string,
    request: CanvasRenderRequest,
  ): Promise<CanvasVisualResult> {
    if (this.closed) throw new Error("Canvas renderer closed");
    if (this.jobs.size >= this.capacity || this.jobs.has(id))
      throw new Error(
        "RENDERER_BUSY: Canvas renderer queue is full (32 jobs, 2 active); retry after current checks finish",
      );
    const controller = new AbortController();
    this.jobs.set(id, controller);
    const signal = controller.signal;
    const queuedAt = performance.now();
    let startedAt = queuedAt;
    let hasSlot = false;
    let phase = "queue";
    const trace = (value: string) => {
      phase = value;
      if (process.env.CADREGA_CANVAS_TRACE) console.error("canvas:", value);
    };
    let window: BrowserWindow | undefined;
    let partition: Session | undefined;
    let slot: number | undefined;
    let queueWake: (() => void) | undefined;
    const timeout = setTimeout(() => controller.abort(), 40000);
    try {
      if (this.active >= 2)
        await abortable(
          new Promise<void>((resolve) => {
            queueWake = () => {
              this.active++;
              hasSlot = true;
              resolve();
            };
            this.waiting.push(queueWake);
          }),
          signal,
        );
      else {
        this.active++;
        hasSlot = true;
      }
      signal.throwIfAborted();
      startedAt = performance.now();
      slot = this.slots.pop()!;
      const { artifact: a, options: o, origin, assetKey } = request;
      const page =
        o.page ??
        (o.boardId
          ? a.config.boards[o.boardId]?.page
          : (a.ui.pageId ?? a.config.launch?.page)) ??
        a.config.pages[0]!.id;
      if (!a.config.pages.some((p) => p.id === page))
        throw new Error("Unknown canvas page");
      const board = o.boardId ? a.config.boards[o.boardId] : undefined;
      if (o.boardId && (!board || !a.assets[o.boardId]))
        throw new Error("Board source not found");
      if (
        !o.boardId &&
        Object.values(a.config.boards).filter((b) => b.page === page).length >
          60
      )
        throw new Error(
          "Render at most 60 boards per page; inspect an individual board instead",
        );
      const viewport =
        o.viewport ??
        (board
          ? {
              width: Math.min(4096, Math.ceil(board.w)),
              height: Math.min(4096, Math.ceil(board.h)),
            }
          : { width: 1440, height: 1000 });
      partition = session.fromPartition(`canvas-${this.partitions}-${slot}`);
      refusePermissions(partition);
      partition.on("will-download", (event) => event.preventDefault());
      // As in the canvas and the chat: the core that serves the board, and the CDNs.
      partition.webRequest.onBeforeRequest((details, callback) => {
      requireCheckNetwork(details.url);
        const url = new URL(details.url);
        callback({
          cancel: !(
            ["data:", "blob:"].includes(url.protocol) ||
            url.origin === origin ||
            (VISUAL_CDN as readonly string[]).includes(url.origin)
          ),
        });
      });
      window = createWindow({
        show: false,
        width: viewport.width,
        height: viewport.height,
        useContentSize: true,
        webPreferences: {
          session: partition,
          offscreen: true,
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
          backgroundThrottling: false,
        },
      });
      trace("window created");
      const wc = window.webContents;
      wc.setWindowOpenHandler(() => ({ action: "deny" }));
      wc.on("will-navigate", (e) => e.preventDefault());
      wc.on("will-redirect", (e) => e.preventDefault());
      const cancel = () => {
        if (!window?.isDestroyed()) window?.destroy();
      };
      signal.addEventListener("abort", cancel, { once: true });
      // Start a renderer process before sending CDP commands. A fresh hidden
      // WebContents has no renderer until its first navigation.
      await abortable(loadPage(actor(), wc, "data:text/html,<html></html>", "own"), signal);
      const errors: string[] = [];
      wc.debugger.attach("1.3");
      wc.debugger.on("message", (_event, method, params) => {
        if (errors.length >= 100 && method !== "Page.javascriptDialogOpening")
          return;
        if (method === "Runtime.exceptionThrown")
          errors.push(
            String(
              params.exceptionDetails?.exception?.description ??
                params.exceptionDetails?.text,
            ).slice(0, 1000),
          );
        if (method === "Runtime.consoleAPICalled" && params.type === "error")
          errors.push(
            (params.args ?? [])
              .map((a: any) => a.value ?? a.description ?? a.type)
              .join(" ")
              .slice(0, 1000),
          );
        if (method === "Log.entryAdded" && params.entry?.level === "error")
          errors.push(String(params.entry.text).slice(0, 1000));
        if (method === "Page.javascriptDialogOpening") {
          errors.push("A dialog was dismissed in the verification renderer");
          void wc.debugger
            .sendCommand("Page.handleJavaScriptDialog", { accept: false })
            .catch(() => {});
        }
      });
      trace("debugger setup");
      await Promise.all([
        wc.debugger.sendCommand("Runtime.enable"),
        wc.debugger.sendCommand("Log.enable"),
        wc.debugger.sendCommand("Page.enable"),
        wc.debugger.sendCommand("Emulation.setEmulatedMedia", {
          features: [{ name: "prefers-color-scheme", value: o.theme }],
        }),
      ]);
      const target = o.boardId
        ? `${origin}/canvas/${a.id}/assets/${encodeURIComponent(o.boardId)}?key=${assetKey}${a.assets[o.boardId]?.sha256 ? "&hash=" + a.assets[o.boardId]!.sha256 : ""}`
        : `${origin}/canvas-agent.html`;
      trace("load page");
      await abortable(loadPage(actor(), wc, target, "board"), signal);
      trace("measure");
      const evaluate = (code: string) =>
        abortable(wc.executeJavaScript(code), signal);
      let elements: CanvasMeasurement[];
      if (o.boardId)
        elements = [
          {
            id: o.boardId,
            kind: "board",
            x: 0,
            y: 0,
            w: viewport.width,
            h: viewport.height,
          },
        ];
      else
        elements = await evaluate(
          `window.canvasAgent(${JSON.stringify({ artifact: a, page, theme: o.theme, origin, assetKey })})`,
        );
      trace("wait fonts and images");
      await evaluate(
        `Promise.all([document.fonts.ready, ...Array.from(document.images).map(i => i.complete ? Promise.resolve() : new Promise(r => {i.onload=r;i.onerror=r}))]) .then(() => true)`,
      );
      await delay(o.settleMs, undefined, { signal });
      trace("test steps");
      const tests: NonNullable<CanvasVisualResult["tests"]> = [];
      for (const step of o.steps ?? []) {
        signal.throwIfAborted();
        try {
          if (step.action === "wait")
            await delay(step.ms, undefined, { signal });
          else if (step.action === "scroll") {
            await evaluate(
              `(() => {const el=document.querySelector(${JSON.stringify(step.selector)});if(!el)throw Error('Scroll target not found');el.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});})()`,
            );
          } else if (step.action === "press") {
            const codes = {
              Enter: 13,
              Escape: 27,
              Tab: 9,
              ArrowLeft: 37,
              ArrowUp: 38,
              ArrowRight: 39,
              ArrowDown: 40,
              Backspace: 8,
              Space: 32,
            };
            const key = step.key === "Space" ? " " : step.key;
            await abortable(
              wc.debugger.sendCommand("Input.dispatchKeyEvent", {
                type: "keyDown",
                key,
                windowsVirtualKeyCode: codes[step.key],
                ...(step.key === "Enter"
                  ? { text: "\r" }
                  : step.key === "Space"
                    ? { text: " " }
                    : {}),
              }),
              signal,
            );
            await abortable(
              wc.debugger.sendCommand("Input.dispatchKeyEvent", {
                type: "keyUp",
                key,
                windowsVirtualKeyCode: codes[step.key],
              }),
              signal,
            );
          } else {
            const selector = JSON.stringify(step.selector);
            const element = await evaluate(
              `(() => {const el=document.querySelector(${selector});if(!el)return null;const r=el.getBoundingClientRect(),s=getComputedStyle(el);return {x:r.x,y:r.y,w:r.width,h:r.height,visible:r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none',text:el.textContent||'',value:el.value||''};})()`,
            );
            if (step.action === "assert") {
              if (!!element?.visible !== step.visible)
                throw new Error(
                  `Visibility assertion failed: ${step.selector}`,
                );
              const inViewport =
                !!element?.visible &&
                element.x < viewport.width &&
                element.y < viewport.height &&
                element.x + element.w > 0 &&
                element.y + element.h > 0;
              if (
                step.inViewport !== undefined &&
                inViewport !== step.inViewport
              )
                throw new Error(
                  `Viewport assertion failed: ${step.selector}; expected ${step.inViewport}, actual ${inViewport}`,
                );
              if (
                step.text !== undefined &&
                !(element?.text ?? "").includes(step.text) &&
                !(element?.value ?? "").includes(step.text)
              )
                throw new Error(
                  `Text assertion failed: ${step.selector}; expected ${JSON.stringify(step.text)}; actual text ${JSON.stringify((element?.text ?? "").slice(0, 1000))}; actual value ${JSON.stringify((element?.value ?? "").slice(0, 1000))}`,
                );
            } else {
              if (!element?.visible)
                throw new Error(`Element is not visible: ${step.selector}`);
              if (step.action === "click") {
                const x = Math.round(element.x + element.w / 2),
                  y = Math.round(element.y + element.h / 2);
                if (
                  x < 0 ||
                  y < 0 ||
                  x >= viewport.width ||
                  y >= viewport.height
                )
                  throw new Error("Click target is outside the viewport");
                wc.sendInputEvent({
                  type: "mouseDown",
                  x,
                  y,
                  button: "left",
                  clickCount: 1,
                });
                wc.sendInputEvent({
                  type: "mouseUp",
                  x,
                  y,
                  button: "left",
                  clickCount: 1,
                });
              } else {
                await evaluate(
                  `(() => {const el=document.querySelector(${selector});if(!el||!(el instanceof HTMLInputElement||el instanceof HTMLTextAreaElement))throw Error('Type needs an input or textarea');el.focus();el.select();})()`,
                );
                await wc.insertText(step.text);
              }
            }
          }
          await delay(25, undefined, { signal });
          tests.push({ action: step.action, passed: true });
        } catch (error) {
          tests.push({
            action: step.action,
            passed: false,
            error: String(error),
          });
          break;
        }
      }
      trace("diagnostics");
      const diagnostics = await evaluate(
        `(() => {const root=document.documentElement,scrollWidth=root.scrollWidth,scrollHeight=root.scrollHeight,overflowX=scrollWidth>innerWidth+1,overflowY=scrollHeight>innerHeight+1;return {fonts:Array.from(document.fonts).map(f=>({family:f.family,status:f.status})),scrollWidth,scrollHeight,overflowX,overflowY,overflow:overflowX||overflowY};})()`,
      );
      const overlaps: [string, string][] = [];
      for (let i = 0; i < elements.length; i++)
        for (let j = i + 1; j < elements.length; j++) {
          const x = elements[i]!,
            y = elements[j]!;
          if (x.kind === "shape" || y.kind === "shape") continue;
          if (
            x.x < y.x + y.w &&
            x.x + x.w > y.x &&
            x.y < y.y + y.h &&
            x.y + x.h > y.y &&
            overlaps.length < 100
          )
            overlaps.push([`${x.kind}:${x.id}`, `${y.kind}:${y.id}`]);
        }
      const testsPassed = tests.every((t) => t.passed);
      const layoutPassed =
        !elements.some((e) => e.clipped) &&
        !diagnostics.overflow &&
        !overlaps.length;
      const result: CanvasVisualResult = {
        revision: a.revision,
        version: `${a.revision}:${a.assetRevision}`,
        page,
        boardId: o.boardId,
        viewport,
        elements,
        overlaps,
        diagnostics: { ...diagnostics, errors },
        ...(o.steps ? { tests, testsPassed } : {}),
        layoutPassed,
        passed: !errors.length && testsPassed && layoutPassed,
        sourceHashes: Object.fromEntries(
          Object.entries(a.assets)
            .filter(([id]) =>
              o.boardId ? id === o.boardId : a.config.boards[id]?.page === page,
            )
            .map(([id, v]) => [id, v.sha256 ?? null]),
        ),
        timing: {
          queueMs: Math.round(startedAt - queuedAt),
          renderMs: Math.round(performance.now() - startedAt),
        },
      };
      trace("screenshot");
      if (o.screenshot)
        result.image = (await abortable(wc.capturePage(), signal))
          .toPNG()
          .toString("base64");
      result.timing!.renderMs = Math.round(performance.now() - startedAt);
      return result;
    } catch (error) {
      throw new Error(
        `Canvas ${phase}: ${signal.aborted ? "cancelled or timed out" : String(error)}`,
      );
    } finally {
      clearTimeout(timeout);
      if (window && !window.isDestroyed()) window.destroy();
      if (queueWake)
        this.waiting = this.waiting.filter((wake) => wake !== queueWake);
      // Electron retains Session objects for each partition. Reuse only two
      // partitions, clearing all storage and handlers before releasing a slot.
      if (partition) {
        restoreCheckNetwork(partition);
        partition.removeAllListeners("will-download");
        await Promise.allSettled([
          partition.clearStorageData(),
          partition.clearCache(),
          partition.closeAllConnections(),
        ]);
      }
      if (slot !== undefined) this.slots.push(slot);
      if (hasSlot) {
        this.active--;
        this.waiting.shift()?.();
      }
      this.jobs.delete(id);
    }
  }
  cancel(id: string) {
    this.jobs.get(id)?.abort();
  }
  close() {
    this.closed = true;
    for (const job of this.jobs.values()) job.abort();
  }
}
export function connectCanvasRenderer(
  core: CoreChannel,
  renderer: CanvasRenderer,
) {
  core.on("message", (message: any) => {
    if (message?.type === "canvas.render.cancel") renderer.cancel(message.id);
    if (message?.type !== "canvas.render.request") return;
    const reply = (result?: CanvasVisualResult, error?: unknown) => {
      if (core.connected)
        core.send(
          {
            type: "canvas.render.reply",
            id: message.id,
            result,
            error: error ? String(error) : undefined,
          },
          () => {},
        );
    };
    // Counted until answered: the helper is not retired under a check (helper-quiescence.ts).
    void helperWork.track("canvas render", renderer.render(message.id, message.request)).then(
      (r) => reply(r),
      (e) => reply(undefined, e),
    );
  });
  core.once("exit", () => renderer.close());
  core.once("disconnect", () => renderer.close());
}

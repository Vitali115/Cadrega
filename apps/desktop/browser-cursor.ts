import { createWindow } from "./check-shield";
import { BrowserWindow, type Rectangle } from "electron";
import { actor } from "./computer";
import { loadPage } from "./powers";
import { cursorMotion } from "../../packages/browser/src/cursor-motion";

/**
 * The agent's pointer over the page it drives, as Codex draws its own: a
 * black arrow with a white edge and a blue glow that flies to each target,
 * waits there while the agent thinks, and fades out when the agent stops
 * using the browser.
 *
 * It lives in a transparent child window over the page view: a page view is
 * native and paints over anything the app's page draws, and a view above it
 * would take the person's clicks. The window takes no clicks and no focus,
 * moves with the app's window, and is never part of the page, so neither the
 * site nor the agent's screenshots ever see it.
 *
 * The arrow's tip is the point: the click lands exactly under it.
 *
 * In helper mode (docs/shell.md) there is no app window to be a child of: the same page is in a
 * window nobody sees the size of the tab's own, whose layers the native shell hosts over the tab's
 * (shell-cursor.ts, `surface.overlay`). The motion is the deck's too
 * (packages/browser/src/cursor-motion.ts).
 */
export const CURSOR_PAGE = String.raw`<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent}
#layer{position:absolute;inset:0;overflow:hidden;pointer-events:none}
#cursor{position:absolute;left:0;top:0;width:28px;height:28px;transform-origin:3.7px 3.7px;will-change:transform,opacity,filter;opacity:0}
#cursor svg{display:block;overflow:visible;filter:drop-shadow(0 1px 1.5px rgba(0,0,0,.35)) drop-shadow(0 0 6px color-mix(in srgb,var(--glow) 90%,transparent)) drop-shadow(0 0 15px color-mix(in srgb,var(--glow) 48%,transparent))}
</style></head><body><div id="layer"><div id="cursor"><svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
<path d="M5.1 3.3c-1-.4-2 .6-1.6 1.6l6.2 17.5c.4 1.1 1.9 1.1 2.3 0l2.4-6.3 6.3-2.4c1.1-.4 1.1-1.9 0-2.3L5.1 3.3Z" fill="#000" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/>
</svg></div></div><script>
const el=document.getElementById('cursor');
const TIP=3.7;
// The motion is the one the deck's cards run too (packages/browser/src/cursor-motion.ts).
const motion=(${cursorMotion.toString()})({reduce:matchMedia('(prefers-reduced-motion: reduce)').matches});
let last=performance.now(),running=false,clip=[];
function fit(){motion.size(innerWidth,innerHeight)}
fit();addEventListener('resize',fit);
function render(){const p=motion.pose();
  el.style.opacity=p.opacity.toFixed(3);
  el.style.filter=p.blur>0?'blur('+p.blur.toFixed(2)+'px)':'none';
  el.style.transform='translate3d('+(p.x-TIP).toFixed(2)+'px,'+(p.y-TIP).toFixed(2)+'px,0) rotate('+p.rotate.toFixed(2)+'deg) scale('+p.scaleX.toFixed(3)+','+p.scaleY.toFixed(3)+')';
}
function frame(now){const dt=Math.min(.25,(now-last)/1000);last=now;const busy=motion.advance(dt);render();if(busy)requestAnimationFrame(frame);else running=false}
function kick(){if(!running){running=true;last=performance.now();requestAnimationFrame(frame)}}
window.cursor={
  glow(c){document.documentElement.style.setProperty('--glow',c)},
  clip(rects){clip=rects;const w=innerWidth,h=innerHeight;if(!rects.length){document.body.style.clipPath='';return}
    document.body.style.clipPath='polygon(evenodd,0 0,'+w+'px 0,'+w+'px '+h+'px,0 '+h+'px,0 0,'+rects.map(r=>r.x+'px '+r.y+'px,'+(r.x+r.width)+'px '+r.y+'px,'+(r.x+r.width)+'px '+(r.y+r.height)+'px,'+r.x+'px '+(r.y+r.height)+'px,'+r.x+'px '+r.y+'px').join(',')+')'},
  /** Moves to the point; resolves when the tip is there (false after 1.5 s). Shown at once if hidden. */
  move(px,py,animate){fit();return new Promise(done=>{let over=false;const end=ok=>{if(!over){over=true;done(ok)}};motion.move(px,py,animate,end);render();kick();setTimeout(()=>end(false),1500)})},
  hide(animate){motion.hide(animate);render();kick()},
  /** Back at a point after a pause, fading in where it was (the person held the page). */
  appear(px,py){fit();motion.appear(px,py);render();kick()},
  state(){const s=motion.state();return {x:s.x,y:s.y,visible:s.visible,moving:s.moving,width:innerWidth,height:innerHeight}},
};
window.cursor.glow('#459cff');
</script></body></html>`;

export class AgentCursor {
  /** Public for the harness, which checks where the tip is drawn. */
  window?: BrowserWindow;
  private ready?: Promise<void>;
  private shown = false;
  private bounds?: Rectangle;
  constructor(private parent: BrowserWindow) {}
  private create() {
    if (this.window && !this.window.isDestroyed()) return this.window;
    const window = createWindow({
      parent: this.parent,
      show: false,
      frame: false,
      transparent: true,
      hasShadow: false,
      focusable: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hiddenInMissionControl: true,
      backgroundColor: "#00000000",
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        javascript: true,
      },
    });
    window.setIgnoreMouseEvents(true);
    window.excludedFromShownWindowsMenu = true;
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    this.ready = loadPage(actor(), window.webContents, `data:text/html;charset=utf-8,${encodeURIComponent(CURSOR_PAGE)}`, "own").then(() => {});
    this.window = window;
    return window;
  }
  private run(script: string) {
    const window = this.window;
    if (!window || window.isDestroyed()) return Promise.resolve(undefined);
    return this.ready!.then(() =>
      window.isDestroyed()
        ? undefined
        : window.webContents.executeJavaScript(script, false),
    ).catch(() => undefined);
  }
  /** The page view's rectangle on screen, which the overlay covers exactly. */
  place(bounds: Rectangle, clip: Rectangle[] = []) {
    const window = this.create();
    if (JSON.stringify(bounds) !== JSON.stringify(this.bounds)) {
      window.setBounds(bounds);
      this.bounds = bounds;
    }
    void this.run(`cursor.clip(${JSON.stringify(clip)})`);
  }
  /**
   * Flies the tip to a point in the view's own pixels and resolves once it is
   * there, or at `wait` ms at the latest: the click waits for the pointer the
   * person is watching, never for long.
   */
  async move(point: { x: number; y: number }, animate: boolean, wait: number) {
    const window = this.create();
    if (!this.shown) {
      this.shown = true;
      if (!window.isVisible()) window.showInactive();
    }
    const arrived = this.run(
      `cursor.move(${point.x},${point.y},${animate})`,
    );
    if (wait > 0)
      await Promise.race([
        arrived,
        new Promise((resolve) => setTimeout(resolve, wait)),
      ]);
  }
  /** Shown again at a point, fading in: the agent has the page back after the person held it. */
  appear(point: { x: number; y: number }) {
    const window = this.create();
    this.shown = true;
    if (!window.isVisible()) window.showInactive();
    void this.run(`cursor.appear(${point.x},${point.y})`);
  }
  hide(animate = true) {
    if (!this.shown) return;
    this.shown = false;
    void this.run(`cursor.hide(${animate})`);
  }
  get visible() {
    return this.shown;
  }
  /** For the harness: where the tip is, in the view's pixels. */
  state(): Promise<{ x: number; y: number; visible: number } | undefined> {
    return this.run("cursor.state()");
  }
  get contents() {
    return this.window && !this.window.isDestroyed()
      ? this.window.webContents
      : undefined;
  }
  destroy() {
    if (this.window && !this.window.isDestroyed()) this.window.destroy();
    this.window = undefined;
    this.shown = false;
  }
}

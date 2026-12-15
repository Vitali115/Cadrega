import { useEffect, useRef } from "react";
import { botColor, botShape, type Conversation } from "@cadrega/contracts";
import { avatarLook, hexOf, stillSvg } from "./cubo";
import { photoURL } from "./BotMark";

/** How many px of the sidebar one pixel of the canvas holds: few, so no shape survives. */
const CELL = 18;
/** How much bigger than the Bot its light is drawn, before the blur. */
const GROW = 3;
const ABOVE = 56;
const BELOW = 70;
/** Moving, it redraws this often at most. At rest it does not draw at all. */
const FRAME_MS = 90;
const FACE_SIZE = 96;

type Face = { id: string; image: HTMLImageElement; weight: number; at: number; of: number };

/**
 * The light behind the Bots (docs/stili.md), by the method of YouTube's ambient
 * mode: the faces in a canvas of a few pixels, so only their strongest colours are
 * left, then stretched, blurred and faded into the background (styles/shapes.css).
 * Colours add up where two Bots' light meets. It does not react to the pointer, and a
 * Bot at work breathes. Live 3D avatars cannot be read back, so it draws their
 * resting pictures: the colours are the same.
 */
class Painter {
  private faces: Face[] = [];
  private working = new Set<string>();
  private frame = 0;
  private disposed = false;
  private last = 0;
  private originScroll = 0;
  private ctx: CanvasRenderingContext2D | null;
  private calm = matchMedia("(prefers-reduced-motion: reduce)");
  private cleanup: (() => void)[] = [];
  private host: HTMLElement;
  private section: HTMLElement | null;
  private scroller: HTMLElement | null;
  constructor(
    private layer: HTMLElement,
    private canvas: HTMLCanvasElement,
  ) {
    this.ctx = canvas.getContext("2d");
    this.host = layer.parentElement!;
    this.section = this.host.querySelector<HTMLElement>(".sb-bots");
    this.scroller = this.host.querySelector<HTMLElement>(".sb-scroll");
    const resize = new ResizeObserver(() => this.run());
    resize.observe(this.host);
    if (this.section) resize.observe(this.section);
    this.cleanup.push(() => resize.disconnect());
    const scroll = () => this.follow();
    this.scroller?.addEventListener("scroll", scroll, { passive: true });
    this.cleanup.push(() => this.scroller?.removeEventListener("scroll", scroll));
  }
  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    for (const fn of this.cleanup) fn();
  }
  /** The scroll moves the light with the Bots without drawing anything. */
  private follow() {
    const now = this.scroller?.scrollTop ?? 0;
    this.layer.style.transform = `translateY(${this.originScroll - now}px)`;
  }
  /** A Bot's picture, in plain colours: an image knows nothing of the page's variables. */
  private picture(c: Conversation, probe: HTMLElement) {
    const photo = c.bot!.photo && photoURL.get()?.(c.bot!.photo);
    const image = new Image();
    if (photo) image.src = photo;
    else {
      const shape = botShape(c.bot!.shape),
        look = avatarLook(shape, botColor(c.bot!.color));
      probe.style.color = look.ink;
      const ink = hexOf(getComputedStyle(probe).color),
        markup = stillSvg({ shape, size: FACE_SIZE, ink, id: "light" });
      image.src = `data:image/svg+xml,${encodeURIComponent(markup)}`;
    }
    return image;
  }
  /** Neutral faces give less light than coloured ones. */
  private weigh(image: HTMLImageElement) {
    try {
      const small = document.createElement("canvas");
      small.width = small.height = 12;
      const ctx = small.getContext("2d", { willReadFrequently: true })!;
      ctx.drawImage(image, 0, 0, 12, 12);
      const data = ctx.getImageData(0, 0, 12, 12).data;
      let chroma = 0,
        seen = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3]! < 40) continue;
        chroma += Math.max(data[i]!, data[i + 1]!, data[i + 2]!) - Math.min(data[i]!, data[i + 1]!, data[i + 2]!);
        seen++;
      }
      return 0.38 + 0.62 * Math.min(1, (seen ? chroma / seen : 0) / 120);
    } catch {
      return 1;
    }
  }
  setBots(bots: Conversation[], all: Conversation[], probe: HTMLElement) {
    const faces: Face[] = [];
    for (const c of bots) {
      // A group's light is its members', side by side in its place.
      const members = c.group
        ? c.group.members.flatMap((id) => {
            const member = all.find((x) => x.id === id);
            return member?.bot && !member.group ? [member] : [];
          })
        : [c];
      members.forEach((member, at) =>
        faces.push({ id: c.id, image: this.picture(member, probe), weight: 1, at, of: members.length }),
      );
    }
    this.faces = faces;
    this.working = new Set(bots.filter((c) => c.runId).map((c) => c.id));
    for (const face of faces) {
      void face.image
        .decode()
        .then(() => {
          face.weight = this.weigh(face.image);
          this.run();
        })
        .catch(() => {});
    }
    this.run();
  }
  private draw(now: number) {
    const ctx = this.ctx,
      section = this.section;
    if (!ctx || !section) return;
    const host = this.host.getBoundingClientRect(),
      // A preview scales the window: measures are on screen, what is set is in its own pixels.
      scale = host.width / (this.host.offsetWidth || host.width) || 1,
      box = section.getBoundingClientRect(),
      top = (box.top - host.top) / scale - ABOVE,
      height = box.height / scale + ABOVE + BELOW,
      width = host.width / scale + 48,
      columns = Math.max(4, Math.round(width / CELL)),
      rows = Math.max(4, Math.round(height / CELL));
    this.originScroll = this.scroller?.scrollTop ?? 0;
    this.layer.style.top = `${top}px`;
    this.layer.style.height = `${height}px`;
    this.layer.style.transform = "";
    if (this.canvas.width !== columns || this.canvas.height !== rows) {
      this.canvas.width = columns;
      this.canvas.height = rows;
    } else ctx.clearRect(0, 0, columns, rows);
    const left = host.left - 24 * scale,
      above = host.top + top * scale;
    ctx.globalCompositeOperation = "lighter";
    for (const face of this.faces) {
      if (!face.image.complete || !face.image.naturalWidth) continue;
      const anchor = section.querySelector<HTMLElement>(`[data-bot-avatar="${CSS.escape(face.id)}"]`);
      if (!anchor) continue;
      const r = anchor.getBoundingClientRect(),
        breath = this.working.has(face.id) && !this.calm.matches ? 0.6 + 0.5 * Math.sin(now / 570) : 0,
        size = r.width / scale,
        side = face.of > 1 ? (size * 2) / 3 : size,
        step = face.of > 1 ? (size - side) / (face.of - 1) : 0,
        w = (side * GROW) / CELL,
        h = (side * GROW) / CELL,
        x = ((r.left - left) / scale + step * face.at + side / 2) / CELL - w / 2,
        y = ((r.top - above) / scale + r.height / scale / 2) / CELL - h / 2;
      ctx.globalAlpha = Math.min(1, (1 + breath) * face.weight);
      ctx.drawImage(face.image, x, y, w, h);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  }
  /** It redraws only while a Bot at work breathes; otherwise once, for what just changed. */
  private run() {
    cancelAnimationFrame(this.frame);
    // A picture can finish decoding after the sidebar is gone.
    if (this.disposed) return;
    const step = (now: number) => {
      const moving = this.working.size > 0 && !this.calm.matches;
      if (now - this.last >= FRAME_MS || !moving) {
        this.draw(now);
        this.last = now;
      }
      if (moving && !document.hidden) this.frame = requestAnimationFrame(step);
    };
    this.frame = requestAnimationFrame(step);
  }
}

/** Mounted by whoever holds the Bots, as a child of the box with `.sb-bots` in it. */
export function BotLight({ bots, all, mode }: { bots: Conversation[]; all: Conversation[]; mode: "dark" | "light" }) {
  const layer = useRef<HTMLDivElement>(null),
    canvas = useRef<HTMLCanvasElement>(null),
    probe = useRef<HTMLSpanElement>(null),
    painter = useRef<Painter | null>(null);
  useEffect(() => {
    const made = new Painter(layer.current!, canvas.current!);
    painter.current = made;
    return () => {
      made.dispose();
      painter.current = null;
    };
  }, []);
  // What changes the picture: who they are, how they look, the theme, who is at work.
  const key = [
    mode,
    ...bots.map((c) => [c.id, c.bot?.shape, c.bot?.color, c.bot?.photo, c.group?.members.join(), c.runId ? 1 : 0].join()),
  ].join("|");
  useEffect(() => {
    painter.current?.setBots(bots, all, probe.current!);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return (
    <div ref={layer} className="sb-bot-light" aria-hidden="true">
      <canvas ref={canvas} />
      <span ref={probe} className="sb-bot-light-probe" />
    </div>
  );
}

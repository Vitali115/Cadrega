import { useEffect, useRef, useState, type ReactNode } from "react";
import fragmentSource from "../assets/providers/mondo.frag?raw";
import vertexSource from "../assets/providers/mondo.vert?raw";

/**
 * The planet of the 3.5 trailer, in the welcome's right column: one full-screen triangle and the
 * trailer's own light functions (assets/providers/mondo.frag), in WebGL 2. The lens follows the
 * column's size and the step the welcome is on; a press replays the dawn. It draws only while
 * something moves (a step, the pointer, the dawn), at thirty frames a second at most, never while
 * the page is hidden, and not at all for whoever asked for less motion: then the pose is set at once.
 *
 * Where WebGL 2 is not there (or its context is lost) the column keeps the still sky under the
 * canvas (`.wel-sky`, settings.css): `data-renderer` says which of the two is showing.
 */

interface Pose {
  time: number;
  roll: number;
  lift: number;
  x: number;
}
/** The dawn as the trailer ends on it, and how far each step turns the lens. */
const REST = 30.54,
  STEP_TIME = 0.45,
  ENTER = 29.71,
  DAWN = 28.98;
const ROLL = [0, -0.055, 0.046, 0] as const,
  LIFT = [0, -0.019, 0.02, 0.032] as const;

interface Scene {
  /** The step in front (0–3): the lens moves to its pose. */
  open(step: number): void;
  /** The trailer's dawn again, from just before the sun. */
  highlight(): void;
  dispose(): void;
}

function createScene(frame: HTMLElement, canvas: HTMLCanvasElement, report: (renderer: "webgl2" | "poster") => void): Scene {
  const media = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
  const still = () => !!media?.matches;
  let gl: WebGL2RenderingContext | null = null,
    program: WebGLProgram | null = null,
    uniforms: (WebGLUniformLocation | null)[] = [];
  let raf = 0,
    last = 0,
    active = false,
    prepared = false,
    step = 0;
  const pose: Pose = { time: REST, roll: 0, lift: 0, x: 0 };
  const target: Pose = { ...pose };

  const orient = () => {
    target.roll = ROLL[step] ?? 0;
    target.lift = LIFT[step] ?? 0;
    target.x = 0;
  };
  const compile = (context: WebGL2RenderingContext, into: WebGLProgram, kind: number, source: string) => {
    const shader = context.createShader(kind);
    if (!shader) throw Error("no shader");
    context.shaderSource(shader, source);
    context.compileShader(shader);
    if (!context.getShaderParameter(shader, context.COMPILE_STATUS)) throw Error(context.getShaderInfoLog(shader) ?? "shader");
    context.attachShader(into, shader);
    context.deleteShader(shader);
  };
  const prepare = () => {
    try {
      const context = canvas.getContext("webgl2", { alpha: false, antialias: false, preserveDrawingBuffer: true, powerPreference: "low-power" });
      if (!context) throw Error("no webgl2");
      const made = context.createProgram();
      if (!made) throw Error("no program");
      compile(context, made, context.VERTEX_SHADER, vertexSource);
      compile(context, made, context.FRAGMENT_SHADER, fragmentSource);
      context.linkProgram(made);
      if (!context.getProgramParameter(made, context.LINK_STATUS)) throw Error(context.getProgramInfoLog(made) ?? "link");
      context.useProgram(made);
      gl = context;
      program = made;
      uniforms = ["timeS", "U4", "angle", "lift", "shift"].map((name) => context.getUniformLocation(made, name));
      // A canvas made again keeps no size of the context before it: the viewport is set on the next draw.
      canvas.width = 0;
      report("webgl2");
      return true;
    } catch {
      gl = null;
      program = null;
      report("poster");
      return false;
    }
  };
  const draw = () => {
    const width = frame.clientWidth,
      height = frame.clientHeight;
    if (!width || !height || !active || !gl) return;
    const scale = Math.min(2, Math.max(1.33, window.devicePixelRatio || 1)),
      W = Math.round(width * scale),
      H = Math.round(height * scale);
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W;
      canvas.height = H;
      gl.viewport(0, 0, W, H);
      gl.uniform2f(uniforms[1]!, W, H);
    }
    gl.uniform1f(uniforms[0]!, pose.time);
    gl.uniform1f(uniforms[2]!, pose.roll);
    gl.uniform1f(uniforms[3]!, pose.lift);
    gl.uniform1f(uniforms[4]!, pose.x);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  const next = (now: number) => {
    raf = 0;
    if (!active || document.hidden) return;
    const dt = Math.max(1, now - last);
    // Thirty frames a second are enough for a slow lens.
    if (dt < 30) {
      raf = requestAnimationFrame(next);
      return;
    }
    let more = false;
    for (const key of ["time", "roll", "lift", "x"] as const) {
      const diff = target[key] - pose[key];
      if (still() || Math.abs(diff) < (key === "time" ? 0.002 : 0.00032)) {
        pose[key] = target[key];
        continue;
      }
      pose[key] += diff * (1 - Math.exp(-Math.min(dt, 56) / (key === "time" ? 435 : 168)));
      more = true;
    }
    last = now;
    draw();
    if (more) raf = requestAnimationFrame(next);
  };
  const wake = () => {
    if (!raf && active && !document.hidden) raf = requestAnimationFrame(next);
  };

  const lost = (event: Event) => {
    event.preventDefault();
    gl = null;
    program = null;
    report("poster");
  };
  const restored = () => {
    if (prepare()) draw();
  };
  const move = (event: PointerEvent) => {
    if (still() || event.pointerType === "touch" || !active) return;
    const box = frame.getBoundingClientRect();
    if (!box.width || !box.height) return;
    orient();
    target.x = ((event.clientX - box.left) / box.width - 0.5) * 0.11;
    target.roll += target.x * 0.75;
    target.lift += ((event.clientY - box.top) / box.height - 0.5) * 0.038;
    wake();
  };
  const leave = () => {
    orient();
    wake();
  };
  canvas.addEventListener("webglcontextlost", lost);
  canvas.addEventListener("webglcontextrestored", restored);
  frame.addEventListener("pointermove", move);
  frame.addEventListener("pointerleave", leave);
  document.addEventListener("visibilitychange", wake);
  const sizes = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(draw);
  sizes?.observe(frame);

  return {
    open(page) {
      const entering = !active;
      active = true;
      step = Math.max(0, Math.min(3, page));
      orient();
      target.time = REST + step * STEP_TIME;
      if (!prepared) {
        prepared = true;
        prepare();
      }
      if (entering) {
        Object.assign(pose, target);
        // The sheet opens a moment before the sun: the dawn comes with it.
        if (!still()) pose.time = ENTER;
        draw();
      }
      wake();
    },
    highlight() {
      if (still() || !active) return;
      pose.time = DAWN;
      target.time = REST + step * STEP_TIME;
      wake();
    },
    dispose() {
      active = false;
      cancelAnimationFrame(raf);
      raf = 0;
      sizes?.disconnect();
      canvas.removeEventListener("webglcontextlost", lost);
      canvas.removeEventListener("webglcontextrestored", restored);
      frame.removeEventListener("pointermove", move);
      frame.removeEventListener("pointerleave", leave);
      document.removeEventListener("visibilitychange", wake);
      if (gl && program) gl.deleteProgram(program);
      gl = null;
      program = null;
    },
  };
}

/**
 * The column itself: a button that replays the dawn, with the still sky, the canvas over it and
 * whatever is laid on the scene (the wordmark). Drawn on a page with no window (a test), it is the
 * still sky alone.
 */
export function Planet({ step, label, children }: { step: number; label: string; children?: ReactNode }) {
  const frame = useRef<HTMLButtonElement>(null),
    canvas = useRef<HTMLCanvasElement>(null),
    scene = useRef<Scene | null>(null),
    current = useRef(step);
  const [renderer, setRenderer] = useState<"webgl2" | "poster">("poster");
  current.current = step;
  useEffect(() => {
    if (!frame.current || !canvas.current) return;
    const made = createScene(frame.current, canvas.current, setRenderer);
    scene.current = made;
    made.open(current.current);
    return () => {
      scene.current = null;
      made.dispose();
    };
  }, []);
  useEffect(() => scene.current?.open(step), [step]);
  return (
    <button ref={frame} type="button" className="wel-visual" data-renderer={renderer} aria-label={label} onClick={() => scene.current?.highlight()}>
      <span className="wel-sky" aria-hidden="true" />
      <canvas ref={canvas} aria-hidden="true" />
      {children}
    </button>
  );
}

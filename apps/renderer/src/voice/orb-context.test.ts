import { beforeAll, describe, expect, it } from "vitest";
import { Orb, drawStill } from "./orb";

/**
 * A lost WebGL context, as the browser does it (a GPU reset, or past its limit of
 * about sixteen contexts), on a fake GL: what was made before the loss belongs to
 * a dead generation, and using it after the restore is INVALID_OPERATION (1282),
 * the error the review saw in Electron. The loss is announced with a cancelable
 * `webglcontextlost`; the context comes back only if it was cancelled.
 */
const INVALID_OPERATION = 0x502,
  CONTEXT_LOST_WEBGL = 0x9242;
class FakeGL {
  readonly ARRAY_BUFFER = 0x8892;
  readonly STATIC_DRAW = 0x88e4;
  readonly FLOAT = 0x1406;
  readonly VERTEX_SHADER = 0x8b31;
  readonly FRAGMENT_SHADER = 0x8b30;
  readonly COMPILE_STATUS = 0x8b81;
  readonly LINK_STATUS = 0x8b82;
  readonly COLOR_BUFFER_BIT = 0x4000;
  readonly TRIANGLES = 4;
  readonly NO_ERROR = 0;
  generation = 0;
  lost = false;
  prevented = false;
  error = 0;
  draws = 0;
  programs = 0;
  compiles = true;
  failDraw = false;
  private current: { generation: number } | null = null;
  constructor(private canvas: FakeCanvas) {}
  private made(kind: string) {
    return this.lost ? null : { kind, generation: this.generation };
  }
  isContextLost() {
    return this.lost;
  }
  getError() {
    const error = this.lost ? CONTEXT_LOST_WEBGL : this.error;
    this.error = 0;
    return error;
  }
  createBuffer() {
    return this.made("buffer");
  }
  bindBuffer() {}
  bufferData() {}
  enableVertexAttribArray() {}
  vertexAttribPointer() {}
  createProgram() {
    if (!this.lost) this.programs++;
    return this.made("program");
  }
  createShader() {
    return this.made("shader");
  }
  shaderSource() {}
  compileShader() {}
  getShaderParameter() {
    return !this.lost && this.compiles;
  }
  attachShader() {}
  bindAttribLocation() {}
  linkProgram() {}
  getProgramParameter() {
    return !this.lost;
  }
  getUniformLocation() {
    return this.lost ? null : {};
  }
  useProgram(program: { generation: number } | null) {
    if (this.lost) return;
    if (program && program.generation !== this.generation) {
      this.error = INVALID_OPERATION;
      this.current = null;
      return;
    }
    this.current = program;
  }
  viewport() {}
  clearColor() {}
  clear() {}
  uniform1f() {}
  uniform3fv() {}
  drawArrays() {
    if (this.lost) return;
    if (!this.current || this.current.generation !== this.generation || this.failDraw) {
      this.error = INVALID_OPERATION;
      return;
    }
    this.draws++;
  }
  getExtension(name: string) {
    return name === "WEBGL_lose_context" ? { loseContext: () => this.lose(), restoreContext: () => this.restore() } : null;
  }
  lose() {
    if (this.lost) return;
    this.lost = true;
    this.current = null;
    const event = new Event("webglcontextlost", { cancelable: true });
    this.canvas.dispatchEvent(event);
    this.prevented = event.defaultPrevented;
  }
  restore() {
    if (!this.lost || !this.prevented) return;
    this.lost = false;
    this.generation++;
    this.canvas.dispatchEvent(new Event("webglcontextrestored"));
  }
}
class FakeCanvas extends EventTarget {
  width = 64;
  height = 64;
  gl?: FakeGL;
  copies = 0;
  getContext(kind: string) {
    if (kind === "webgl2") return (this.gl ??= new FakeGL(this));
    if (kind === "2d") return { clearRect() {}, drawImage: () => void this.copies++ };
    return null;
  }
  getBoundingClientRect() {
    return { width: 64, height: 64 };
  }
  toDataURL() {
    return "data:image/png;base64,";
  }
}
const html = (canvas: FakeCanvas) => canvas as unknown as HTMLCanvasElement;
const quiet = { mic: 0, out: 0 };

// The shared context of the swatches is made on the first still, from this canvas.
const shared = new FakeCanvas();
beforeAll(() => {
  Object.assign(globalThis, { window: { devicePixelRatio: 1 }, document: { createElement: () => shared } });
});

describe("the swatches' shared context", () => {
  it("draws again after the context is lost and given back", () => {
    const target = new FakeCanvas();
    expect(drawStill(html(target), { type: "silk", palette: "rose" })).toBe(true);
    const gl = shared.gl!;
    expect(gl.draws).toBe(1);
    gl.lose();
    // Asked the browser for the context back.
    expect(gl.prevented).toBe(true);
    // Lost: no still, and it says so (the swatch shows its flat disc).
    expect(drawStill(html(target), { type: "silk", palette: "rose" })).toBe(false);
    gl.restore();
    const programs = gl.programs;
    expect(drawStill(html(target), { type: "silk", palette: "rose" })).toBe(true);
    expect(gl.draws).toBe(2);
    expect(gl.getError()).toBe(0);
    // Its programs were built again, not reused from before the loss.
    expect(gl.programs).toBe(programs + 1);
    expect(target.copies).toBe(2);
  });

  it("reports a draw that fails instead of copying an empty frame", () => {
    const target = new FakeCanvas(),
      gl = shared.gl!;
    gl.failDraw = true;
    expect(drawStill(html(target), { type: "mist", palette: "sky" })).toBe(false);
    expect(target.copies).toBe(0);
    gl.failDraw = false;
    expect(drawStill(html(target), { type: "mist", palette: "sky" })).toBe(true);
  });
});

describe("an orb's own context", () => {
  it("draws again after the context is lost and given back", () => {
    const canvas = new FakeCanvas(),
      orb = new Orb(html(canvas), false, { type: "halo", palette: "rose" });
    const gl = canvas.gl!;
    orb.frame(quiet, 1000);
    expect(gl.draws).toBe(1);
    gl.lose();
    expect(gl.prevented).toBe(true);
    // Lost: the frames go on, nothing is drawn, nothing throws.
    expect(() => orb.frame(quiet, 1016)).not.toThrow();
    expect(gl.draws).toBe(1);
    // A look chosen meanwhile is kept for when the context comes back.
    orb.setLook({ type: "aurora", palette: "pine" });
    gl.restore();
    orb.frame(quiet, 1032);
    expect(gl.draws).toBe(2);
    expect(gl.getError()).toBe(0);
    orb.dispose();
  });

  it("lets its context go when no kind builds, and stops listening", () => {
    const canvas = new FakeCanvas();
    canvas.getContext("webgl2")!;
    canvas.gl!.compiles = false;
    const orb = new Orb(html(canvas));
    expect(orb.ok).toBe(false);
    orb.dispose();
    // Released, and not asked back: the loss after dispose is not cancelled.
    expect(canvas.gl!.lost).toBe(true);
    expect(canvas.gl!.prevented).toBe(false);
  });
});

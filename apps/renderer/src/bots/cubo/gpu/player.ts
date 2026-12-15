/*
 * Il cubo vivo sulla GPU: il motore dei Bot per le pose, una tela
 * WebGPU per il disegno. Il dispositivo e la pipeline sono condivisi da tutte
 * le tele della pagina. Fuori vista o a scheda nascosta non gira niente; col
 * movimento ridotto resta fermo a riposo. Senza WebGPU `start()` risponde
 * false e chi lo usa ripiega sull'SVG.
 */
import { restPose } from "../motore/states";
import { MotoreBot as CubeEngine, type ConfigBot as CubeConfig, type FrameBot as CubeFrame } from "../motoreBot";
import type { StatoBot } from "../animazioni/tipi";
import { packCadrega, SLOTS, type GpuLookCadrega as GpuLook } from "./pack";
import { CADREGA_WGSL as CUBE_WGSL } from "./shader";

// Le poche forme della WebGPU che servono qui: TypeScript non le ha ancora tra i tipi del DOM.
interface GpuBuffer {
  destroy(): void;
}
interface GpuTextureView {
  readonly __view?: never;
}
interface GpuPassEncoder {
  setPipeline(pipeline: GpuPipeline): void;
  setBindGroup(index: number, group: GpuBindGroup): void;
  draw(count: number): void;
  end(): void;
}
interface GpuCommandEncoder {
  beginRenderPass(descriptor: {
    colorAttachments: { view: GpuTextureView; clearValue: { r: number; g: number; b: number; a: number }; loadOp: "clear"; storeOp: "store" }[];
  }): GpuPassEncoder;
  finish(): GpuCommandBuffer;
}
interface GpuCommandBuffer {
  readonly __commands?: never;
}
interface GpuBindGroup {
  readonly __group?: never;
}
interface GpuPipeline {
  getBindGroupLayout(index: number): unknown;
}
interface GpuShaderModule {
  getCompilationInfo(): Promise<{ messages: readonly { type: string; message: string; lineNum: number }[] }>;
}
interface GpuDevice {
  readonly queue: {
    writeBuffer(buffer: GpuBuffer, offset: number, data: Float32Array): void;
    submit(commands: GpuCommandBuffer[]): void;
  };
  createShaderModule(descriptor: { code: string }): GpuShaderModule;
  createRenderPipeline(descriptor: unknown): GpuPipeline;
  createBuffer(descriptor: { size: number; usage: number }): GpuBuffer;
  createBindGroup(descriptor: unknown): GpuBindGroup;
  createCommandEncoder(): GpuCommandEncoder;
}
interface GpuCanvasContext {
  configure(descriptor: { device: GpuDevice; format: string; alphaMode: "premultiplied" }): void;
  getCurrentTexture(): { createView(): GpuTextureView };
}
interface Gpu {
  requestAdapter(options?: { powerPreference?: "high-performance" | "low-power" }): Promise<{ requestDevice(): Promise<GpuDevice> } | null>;
  getPreferredCanvasFormat(): string;
}

/** GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST */
const UNIFORM_COPY = 0x40 | 0x08;

interface Shared {
  device: GpuDevice;
  format: string;
  pipeline: GpuPipeline;
  /** Gli errori di compilazione dello shader, se ce ne sono: la prova li mostra. */
  errors: string[];
}

let shared: Promise<Shared | null> | null = null;

/** Il dispositivo condiviso, una volta sola; null se il browser non ha la WebGPU. */
export function gpuShared(): Promise<Shared | null> {
  shared ??= (async () => {
    const gpu = (navigator as unknown as { gpu?: Gpu }).gpu;
    if (!gpu) return null;
    const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) return null;
    const device = await adapter.requestDevice();
    const format = gpu.getPreferredCanvasFormat();
    const shader = device.createShaderModule({ code: CUBE_WGSL });
    const info = await shader.getCompilationInfo();
    const errors = info.messages.filter((m) => m.type === "error").map((m) => `${m.lineNum}: ${m.message}`);
    const pipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: shader, entryPoint: "vs" },
      fragment: { module: shader, entryPoint: "fs", targets: [{ format }] },
      primitive: { topology: "triangle-list" },
    });
    return { device, format, pipeline, errors };
  })().catch(() => null);
  return shared;
}

export interface GpuPlayerOptions {
  config: CubeConfig;
  look: GpuLook;
  /** Lato in pixel CSS. */
  size: number;
  state?: StatoBot | string;
  /** Fermo a riposo, come negli elenchi: un fotogramma e basta. */
  still?: boolean;
  /** Fotogrammi al secondo al massimo: i lati piccoli non hanno bisogno di sessanta. */
  fps?: number;
  /** Chiamata a ogni fotogramma, prima del disegno, con l'orologio del motore: chi lo guida decide lì. */
  onFrame?: (now: number, frame: CubeFrame) => void;
}

/** Il disegno di una posa su una tela già configurata. */
function drawOn(gpu: Shared, context: GpuCanvasContext, buffer: GpuBuffer, group: GpuBindGroup, data: Float32Array) {
  const { device, pipeline } = gpu;
  device.queue.writeBuffer(buffer, 0, data);
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginRenderPass({
    colorAttachments: [{ view: context.getCurrentTexture().createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: "clear", storeOp: "store" }],
  });
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, group);
  pass.draw(3);
  pass.end();
  device.queue.submit([encoder.finish()]);
}

/**
 * Un agente fermo, a riposo, come PNG di `pixels` di lato: gli elenchi e le
 * tabelle mostrano questo, un'immagine, senza tenere aperta una tela per ognuno.
 * null se qui la WebGPU non c'è.
 */
export async function renderStill(config: CubeConfig, look: GpuLook, pixels: number): Promise<string | null> {
  const gpu = await gpuShared();
  if (!gpu) return null;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = pixels;
  const context = canvas.getContext("webgpu") as unknown as GpuCanvasContext | null;
  if (!context) return null;
  context.configure({ device: gpu.device, format: gpu.format, alphaMode: "premultiplied" });
  const buffer = gpu.device.createBuffer({ size: SLOTS * 16, usage: UNIFORM_COPY });
  const group = gpu.device.createBindGroup({ layout: gpu.pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer } }] });
  const frame = { body: config.body, pose: restPose(config.eyes, config.tilt ?? 0) };
  drawOn(gpu, context, buffer, group, packCadrega(frame, look, 0, "idle"));
  const url = canvas.toDataURL("image/png");
  buffer.destroy();
  return url;
}

export class GpuCubePlayer {
  private readonly engine: CubeEngine;
  private readonly t0 = performance.now();
  private readonly data = new Float32Array(SLOTS * 4);
  private gpu: Shared | null = null;
  private context: GpuCanvasContext | null = null;
  private buffer: GpuBuffer | null = null;
  private group: GpuBindGroup | null = null;
  private raf = 0;
  private last = 0;
  private visible = true;
  private observer: IntersectionObserver | null = null;
  private readonly media = window.matchMedia("(prefers-reduced-motion: reduce)");

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private options: GpuPlayerOptions,
  ) {
    this.engine = new CubeEngine(options.config, options.state ?? "idle", this.now());
    // i lati piccoli si disegnano più fitti: a 20 px il contorno resta pulito
    const density = Math.min(3, Math.max(window.devicePixelRatio || 1, options.size < 64 ? 3 : 2));
    canvas.width = canvas.height = Math.round(options.size * density);
    canvas.style.width = canvas.style.height = `${options.size}px`;
  }

  /** Prepara la tela; false se qui la WebGPU non c'è. */
  async start(): Promise<boolean> {
    this.gpu = await gpuShared();
    if (!this.gpu) return false;
    const context = this.canvas.getContext("webgpu") as unknown as GpuCanvasContext | null;
    if (!context) return false;
    context.configure({ device: this.gpu.device, format: this.gpu.format, alphaMode: "premultiplied" });
    this.context = context;
    this.buffer = this.gpu.device.createBuffer({ size: SLOTS * 16, usage: UNIFORM_COPY });
    this.group = this.gpu.device.createBindGroup({
      layout: this.gpu.pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.buffer } }],
    });
    this.observer = new IntersectionObserver(([entry]) => {
      this.visible = entry?.isIntersecting ?? true;
      this.sync();
    });
    this.observer.observe(this.canvas);
    this.media.addEventListener("change", this.sync);
    // Outside the front-only rule: the page's visibility, no key and no pointer; hidden, the
    // canvas stops drawing, shown again it goes on.
    document.addEventListener("visibilitychange", this.sync);
    this.sync();
    return true;
  }

  get errors() {
    return this.gpu?.errors ?? [];
  }

  /** Lo stato in corso del motore. */
  get state() {
    return this.engine.state;
  }

  /**
   * Disegna un fotogramma preciso, fuori dal ciclo, e lo restituisce come PNG:
   * per le esportazioni. Si legge nello stesso giro del disegno, prima che la tela lo presenti.
   */
  snapshot(frame: CubeFrame, time = 0): string {
    this.draw(frame, time);
    return this.canvas.toDataURL("image/png");
  }

  setState(state: StatoBot | string, variante?: number) {
    this.engine.setState(state, this.now(), variante);
    this.sync();
  }

  /** La variante in corso. */
  get variante() {
    return this.engine.varianteInCorso;
  }

  /** Dove sta il cursore rispetto all'agente (x a destra, y in alto, da -1 a 1), o null se non c'è. */
  setGaze(target: { x: number; y: number } | null) {
    this.engine.setGaze(target, this.now());
  }

  /** L'orologio del motore, in secondi: lo stesso che riceve `onFrame`. */
  get clock() {
    return this.now();
  }

  setLook(look: Partial<GpuLook>) {
    this.options = { ...this.options, look: { ...this.options.look, ...look } };
    if (this.media.matches || this.options.still) this.drawStill();
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.observer?.disconnect();
    this.media.removeEventListener("change", this.sync);
    document.removeEventListener("visibilitychange", this.sync);
    this.buffer?.destroy();
  }

  private now() {
    return (performance.now() - this.t0) / 1000;
  }

  private draw(frame: CubeFrame, time: number) {
    if (!this.gpu || !this.context || !this.buffer || !this.group) return;
    drawOn(this.gpu, this.context, this.buffer, this.group, packCadrega(frame, this.options.look, time, this.engine.state, this.data));
  }

  private drawStill() {
    const { body, eyes, tilt } = this.options.config;
    this.draw({ body, pose: restPose(eyes, tilt ?? 0) }, 0);
  }

  private readonly step = (at: number) => {
    this.raf = requestAnimationFrame(this.step);
    if (this.options.fps && at - this.last < 1000 / this.options.fps - 1) return;
    this.last = at;
    const now = this.now();
    const frame = this.engine.sample(now);
    this.options.onFrame?.(now, frame);
    this.draw(frame, now);
  };

  private readonly sync = () => {
    if (!this.context) return;
    if (this.media.matches || this.options.still) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      this.drawStill();
      return;
    }
    if (!this.visible || document.hidden) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    } else if (!this.raf) this.raf = requestAnimationFrame(this.step);
  };
}

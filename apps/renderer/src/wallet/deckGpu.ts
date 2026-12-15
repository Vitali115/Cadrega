import { draw, effect, frame, initFromDevice, sampler, surface, target, texture, type Draw, type Effect, type Gpu, type Surface, type Target } from "vgpu";
import cardShader from "./card.wgsl";
import glowShader from "./glow.wgsl";
import { FACE_HEIGHT, FACE_WIDTH, facesOf, rgbOf, signatureOf, type CardSpec } from "./cardFace";

/** A card where it stands this frame. World units are CSS pixels, at the depth of the deck. */
export type Placed = { spec: CardSpec; x: number; y: number; z: number; yaw: number; pitch: number; width: number; opacity: number; distance: number };
type Slot = { signature: string; textures: { front: GPUTexture; dispose(): void; loadBack(): GPUTexture }; turned: boolean; near: Draw; far: Draw; flat: Draw };

const FOV = (26 * Math.PI) / 180;
const FINISH = { solid: 0, glass: 1, metal: 2 } as const;
const MIPS = 4;

const multiply = (a: readonly number[], b: readonly number[]) => {
  const out = new Array<number>(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) out[c * 4 + r] = a[r]! * b[c * 4]! + a[r + 4]! * b[c * 4 + 1]! + a[r + 8]! * b[c * 4 + 2]! + a[r + 12]! * b[c * 4 + 3]!;
  return out;
};
const translation = (x: number, y: number, z: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
const aroundY = (a: number) => [Math.cos(a), 0, -Math.sin(a), 0, 0, 1, 0, 0, Math.sin(a), 0, Math.cos(a), 0, 0, 0, 0, 1];
const aroundX = (a: number) => [1, 0, 0, 0, 0, Math.cos(a), Math.sin(a), 0, 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1];
const perspective = (aspect: number, near: number, far: number) => {
  const f = 1 / Math.tan(FOV / 2);
  return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, far / (near - far), -1, 0, 0, (far * near) / (near - far), 0];
};
const seedOf = (key: string) => {
  let hash = 0;
  for (const char of key) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return (hash % 997) / 997;
};

/**
 * The deck on the GPU. It draws only when asked: nothing runs while the cards are still. Each card is a pair of
 * quads, the near side and the far side a few pixels behind it, so that it has an edge when it turns; a glass
 * card also needs what is behind it, drawn first at half size.
 */
export class DeckGpu {
  private slots = new Map<string, Slot>();
  private behind: Target;
  private behindSize = [0, 0];
  private glowOnCanvas: Effect;
  private glowBehind: Effect;
  private empty: GPUTexture;
  private samp: ReturnType<typeof sampler>;
  lost = false;

  private constructor(
    private gpu: Gpu,
    private device: GPUDevice,
    private surface: Surface,
    empty: { gpu: GPUTexture },
  ) {
    this.empty = empty.gpu;
    this.behind = target(gpu, { size: [4, 4] });
    this.samp = sampler(gpu, { minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge", maxAnisotropy: 8 });
    this.glowOnCanvas = effect(gpu, glowShader);
    this.glowBehind = effect(gpu, glowShader);
  }

  /** Null where this computer has no WebGPU: the deck then falls back to plain CSS. */
  static async create(canvas: HTMLCanvasElement, onLost: () => void) {
    try {
      const adapter = await navigator.gpu?.requestAdapter();
      if (!adapter) return null;
      const device = await adapter.requestDevice();
      const gpu = await initFromDevice(device);
      const canvasSurface = surface(gpu, canvas, { dpr: [1, 2], alphaMode: "premultiplied", clearColor: [0, 0, 0, 0] });
      const empty = texture(gpu, { kind: "2d", size: [1, 1], format: "rgba8unorm", usage: ["texture_binding", "copy_dst"] });
      const deck = new DeckGpu(gpu, device, canvasSurface, empty);
      void device.lost.then((info: GPUDeviceLostInfo) => {
        if (info.reason === "destroyed") return;
        deck.lost = true;
        onLost();
      });
      return deck;
    } catch {
      return null;
    }
  }

  private upload(spec: CardSpec) {
    const faces = facesOf(spec);
    const load = (from: HTMLCanvasElement) => {
      const made = texture(this.gpu, { kind: "2d", size: [FACE_WIDTH, FACE_HEIGHT], format: "rgba8unorm", mipLevelCount: MIPS, usage: ["texture_binding", "copy_dst", "render_attachment"] });
      let source = from;
      for (let level = 0; level < MIPS; level++) {
        this.device.queue.copyExternalImageToTexture({ source }, { texture: made.gpu, mipLevel: level, premultipliedAlpha: true }, [source.width, source.height]);
        if (level === MIPS - 1) break;
        const half = document.createElement("canvas");
        half.width = Math.max(1, source.width >> 1);
        half.height = Math.max(1, source.height >> 1);
        const g = half.getContext("2d")!;
        g.imageSmoothingQuality = "high";
        g.drawImage(source, 0, 0, half.width, half.height);
        source = half;
      }
      return made;
    };
    // The back is only drawn once someone turns the card: most never pay for it.
    const front = load(faces.front);
    let back: ReturnType<typeof load> | undefined;
    return {
      front: front.gpu,
      loadBack: () => (back ??= load(faces.back)).gpu,
      dispose: () => {
        front.dispose();
        back?.dispose();
      },
    };
  }

  private slotOf(spec: CardSpec) {
    const signature = signatureOf(spec);
    const kept = this.slots.get(spec.key);
    if (kept?.signature === signature) return kept;
    kept?.textures.dispose();
    const textures = this.upload(spec);
    const make = (finish: "premultiplied", behind: GPUTexture | Target) =>
      draw(this.gpu, { shader: cardShader, vertices: 6, blend: finish, depth: false, set: { face: textures.front, back: this.empty, behind, samp: this.samp, card: this.parked() } as never });
    const slot: Slot = { signature, textures, turned: false, near: make("premultiplied", this.behind), far: make("premultiplied", this.behind), flat: make("premultiplied", this.empty) };
    this.slots.set(spec.key, slot);
    return slot;
  }
  private parked() {
    return { viewProjection: translation(0, 0, 0), model: translation(0, 0, 0), eye: [0, 0, 0], time: 0, light: [0, 0, 0], opacity: 0, tint: [0, 0, 0], finish: 0, half: [1, 1], radius: 0, seed: 0, viewport: [1, 1], dim: 1, shadow: 0 };
  }

  /** Forget the cards no longer in the deck. */
  keep(keys: ReadonlySet<string>) {
    for (const [key, slot] of this.slots) {
      if (keys.has(key)) continue;
      slot.textures.dispose();
      this.slots.delete(key);
    }
  }

  render(placed: readonly Placed[], view: { width: number; height: number; pointer: readonly [number, number]; glow: readonly { x: number; y: number; radius: number; strength: number; tint: string }[] }) {
    if (this.lost || view.width < 2 || view.height < 2) return;
    const distance = view.height / 2 / Math.tan(FOV / 2);
    const projection = multiply(perspective(view.width / view.height, 10, distance * 6), translation(0, 0, -distance));
    const [canvasWidth, canvasHeight] = this.surface.size;
    const wide = Math.max(4, Math.round(canvasWidth / 2));
    const tall = Math.max(4, Math.round(canvasHeight / 2));
    const glass = placed.some((card) => card.spec.finish === "glass" && card.opacity > 0.01);
    if (glass && (this.behindSize[0] !== wide || this.behindSize[1] !== tall)) {
      this.behind.resize([wide, tall]);
      this.behindSize = [wide, tall];
      for (const slot of this.slots.values()) {
        slot.near.set({ behind: this.behind } as never);
        slot.far.set({ behind: this.behind } as never);
      }
    }
    const glow = { aspect: view.width / view.height, pad0: 0, pad1: 0, pad2: 0 } as Record<string, unknown>;
    (["a", "b", "c"] as const).forEach((name, index) => {
      const spot = view.glow[index];
      glow[name] = spot ? [spot.x, spot.y, spot.radius, spot.strength] : [0, 0, 1, 0];
      glow[`${name}Color`] = spot ? [...rgbOf(spot.tint), 1] : [0, 0, 0, 1];
    });
    this.glowOnCanvas.set({ glow } as never);
    this.glowBehind.set({ glow } as never);

    const light = [view.width * (0.12 + view.pointer[0] * 0.22), view.height * (0.75 + view.pointer[1] * 0.25), distance * 0.55];
    const eye = [0, 0, distance];
    const order = [...placed].sort((a, b) => b.distance - a.distance);
    const calls = order.map((card) => {
      const slot = this.slotOf(card.spec);
      if (!slot.turned && Math.abs(card.yaw) > Math.PI / 2 - 0.1) {
        slot.turned = true;
        slot.near.set({ back: slot.textures.loadBack() } as never);
      }
      const model = multiply(multiply(translation(card.x, card.y, card.z), aroundY(card.yaw)), aroundX(card.pitch));
      const half = [card.width / 2, card.width / 2 / (FACE_WIDTH / FACE_HEIGHT)];
      const thick = Math.max(2, card.width * 0.007);
      const shared = { viewProjection: projection, eye, time: 0, light, opacity: card.opacity, tint: rgbOf(card.spec.tint), half, radius: card.width * 0.052, seed: seedOf(card.spec.key), dim: card.spec.dim };
      const near = { ...shared, model, finish: FINISH[card.spec.finish], viewport: [canvasWidth, canvasHeight], shadow: 1 };
      slot.far.set({ card: { ...shared, model: multiply(model, translation(0, 0, -thick)), finish: 3, viewport: [canvasWidth, canvasHeight], shadow: 0 } } as never);
      slot.near.set({ card: near } as never);
      if (glass && card.spec.finish !== "glass") slot.flat.set({ card: { ...near, viewport: [wide, tall], shadow: 0 } } as never);
      return { slot, card };
    });
    frame(this.gpu, (f) => {
      if (glass) {
        f.pass({ target: this.behind, clear: [0, 0, 0, 0] }, (pass) => {
          pass.draw(this.glowBehind);
          for (const { slot, card } of calls) if (card.spec.finish !== "glass") pass.draw(slot.flat);
        });
      }
      f.pass({ target: this.surface, clear: [0, 0, 0, 0] }, (pass) => {
        pass.draw(this.glowOnCanvas);
        for (const { slot } of calls) {
          pass.draw(slot.far);
          pass.draw(slot.near);
        }
      });
    });
  }

  dispose() {
    for (const slot of this.slots.values()) slot.textures.dispose();
    this.slots.clear();
    this.surface.dispose();
    this.device.destroy();
  }
}

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The theme turned while a Bot's face is open (`body.synara-light` toggled, appearance.ts): the
 * GPU face, whose colours are baked into its uniforms, takes the new look live, without being
 * made again; the watcher stops with its face.
 */

const looks: Array<Record<string, unknown>> = [];
vi.mock("./cubo/gpu/player", () => ({
  gpuShared: async () => null,
  GpuCubePlayer: class {
    constructor(_canvas: unknown, options: { look: Record<string, unknown> }) {
      looks.push(options.look);
    }
    setLook(look: Record<string, unknown>) {
      looks.push(look);
    }
    setState() {}
    setGaze() {}
    destroy() {}
    async start() {
      return false;
    }
  },
}));

type Observer = { fn: () => void; target: unknown; options: unknown; live: boolean };
let observers: Observer[] = [];
let classes: Set<string>;

beforeEach(() => {
  observers = [];
  looks.length = 0;
  classes = new Set();
  const body = {
    classList: {
      contains: (name: string) => classes.has(name),
      toggle: (name: string, on: boolean) => {
        if (on) classes.add(name);
        else classes.delete(name);
        // As the DOM does: the observers hear the attribute change after it.
        for (const o of observers) if (o.live) o.fn();
      },
    },
  };
  vi.stubGlobal("document", {
    body,
    createElement: () => ({ style: {}, remove() {} }),
    addEventListener() {},
    removeEventListener() {},
  });
  vi.stubGlobal(
    "MutationObserver",
    class {
      private entry: Observer;
      constructor(fn: () => void) {
        this.entry = { fn, target: null, options: null, live: false };
        observers.push(this.entry);
      }
      observe(target: unknown, options: unknown) {
        Object.assign(this.entry, { target, options, live: true });
      }
      disconnect() {
        this.entry.live = false;
      }
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const turn = (light: boolean) => (document.body.classList as unknown as { toggle(n: string, on: boolean): void }).toggle("synara-light", light);

describe("watchLight", () => {
  it("tells each turn of the theme once, watching only the body's class, until stopped", async () => {
    const { watchLight } = await import("./palette");
    const heard: boolean[] = [];
    const stop = watchLight((light) => heard.push(light));
    expect(observers).toHaveLength(1);
    expect(observers[0]!.target).toBe(document.body);
    expect(observers[0]!.options).toEqual({ attributes: true, attributeFilter: ["class"] });
    turn(true);
    // Another class changing on the body is not a turn of the theme.
    turn(true);
    turn(false);
    expect(heard).toEqual([true, false]);
    stop();
    turn(true);
    expect(heard).toEqual([true, false]);
    expect(observers[0]!.live).toBe(false);
  });
});

describe("GpuAvatar.setDark", () => {
  it("gives the open face the other theme's look, once per turn, without remaking it", async () => {
    const { GpuAvatar } = await import("./cubo");
    const { watchLight } = await import("./palette");
    const face = new GpuAvatar({ shape: "squircle", color: "black", dark: true, size: 80, state: "idle" });
    expect(looks).toHaveLength(1);
    const darkLook = looks[0]!;
    // What BotAvatar3d wires: the theme watched for as long as the face lives.
    const stop = watchLight((light) => face.setDark(!light));
    turn(true);
    expect(face.isDark).toBe(false);
    expect(looks).toHaveLength(2);
    const lightLook = looks[1]!;
    expect(lightLook.ink).not.toEqual(darkLook.ink);
    // Black on a light ground has pale eyes, so that they show.
    expect(lightLook.eye).toBeDefined();
    expect(darkLook.eye).toBeUndefined();
    face.setDark(false);
    expect(looks).toHaveLength(2);
    turn(false);
    expect(face.isDark).toBe(true);
    expect(looks[2]!.ink).toEqual(darkLook.ink);
    stop();
    face.destroy();
  });
});

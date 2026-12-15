import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import type { BotShape, BotColor } from "@cadrega/contracts";
import {
  CuboPlayer,
  GpuAvatar,
  attachHoverGaze,
  avatarLook,
  liveSide,
  seedOf,
  stillSvg,
  type Gaze,
  type StatoBot,
} from "./cubo";
import { isLight, watchLight } from "./palette";

export type BotAvatarState =
  | "idle"
  | "running"
  | "reading"
  | "coding"
  | "searching"
  | "orbit"
  | "thinking"
  | "progress"
  | "working"
  | "waiting"
  | "sending"
  | "receiving"
  | "streaming"
  | "failed"
  | "done"
  | "sleeping"
  | "unread";

/** The Bot Cubo's state for an avatar state: asleep and unread are at rest (the dot says the rest). */
export const engineState = (state: BotAvatarState): StatoBot => (state === "sleeping" || state === "unread" ? "idle" : state);

export interface BotAvatar3dHandle {
  gaze(value: Gaze | null): void;
}
interface Props {
  shape: BotShape;
  color: BotColor;
  size: number;
  state: BotAvatarState;
  still: boolean;
  followPointer: boolean;
  animateIdle: boolean;
  paused: boolean;
  seed?: string;
}

/** From this size a Bot that lives on its own (live, or turning to the pointer) is drawn in 3D where the GPU allows. */
const GPU_MIN = 60;

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** The theme as the body's class says it, followed live: a face already open repaints when it turns. */
const subscribeLight = (notify: () => void) => watchLight(notify);
export const useLight = () => useSyncExternalStore(subscribeLight, isLight, () => false);

/**
 * A Bot's face: the Bot Cubo (bots/cubo). At rest it is its still; moving, its
 * engine draws on a stage half as large again around it (jumps and turns leave
 * the box), and back at rest the last frame is the still. Large faces that live
 * on their own are drawn on the GPU in 3D, the SVG holding their place until it
 * is ready or where there is no WebGPU.
 */
export const BotAvatar3d = forwardRef<BotAvatar3dHandle, Props>(function BotAvatar3d(props, ref) {
  const { shape, color, size, state, still, animateIdle, followPointer, paused, seed } = props;
  const stage = useRef<HTMLSpanElement>(null);
  const picture = useRef<HTMLSpanElement>(null);
  const live = useRef<{ update(state: StatoBot, playing: boolean): void; gaze(value: Gaze | null): void } | null>(null);
  const look = avatarLook(shape, color);
  const stato = engineState(state);
  const playing = animateIdle || stato !== "idle";
  const calm = still || paused || reducedMotion();
  const gpu = !calm && size >= GPU_MIN && (animateIdle || followPointer);
  const dark = !useLight();
  // The state as the effects last saw it, for a player made later (the GPU's, once ready); the
  // theme too, which a player takes live rather than being made again for it.
  const now = useRef({ stato, playing, dark });
  now.current = { stato, playing, dark };
  const gpuFace = useRef<GpuAvatar | null>(null);
  useImperativeHandle(ref, () => ({ gaze: (value) => live.current?.gaze(value) }), []);

  useLayoutEffect(() => {
    const host = stage.current;
    if (!host || calm) return;
    const seedN = seedOf(seed);
    const base = { shape, ink: look.ink, eyes: look.eyes, size, maxFrameRate: 30, seed: seedN };
    const svg = new CuboPlayer({ ...base, state: now.current.stato, playing: now.current.playing });
    const detach = svg.attach(host, host);
    // The live frame is drawn over the still's place: the still steps aside while it shows.
    picture.current?.style.setProperty("visibility", "hidden");
    let gaze: Gaze | null = null;
    let current: { update(state: StatoBot, playing: boolean): void; gaze(value: Gaze | null): void } = {
      update: (s, p) => svg.update({ ...base, state: s, playing: p }),
      gaze: (value) => svg.gaze(value),
    };
    live.current = {
      update: (s, p) => current.update(s, p),
      gaze: (value) => {
        gaze = value;
        current.gaze(value);
      },
    };
    let gpuAvatar: GpuAvatar | null = null;
    let gone = false;
    let svgDetached = false;
    if (gpu) {
      const made = new GpuAvatar({ shape, color, dark: now.current.dark, size, state: now.current.stato, seed: seedN });
      gpuAvatar = made;
      gpuFace.current = made;
      void made.start().then((ok) => {
        if (gone || !ok) return;
        detach();
        svgDetached = true;
        host.replaceChildren(made.canvas);
        current = { update: (s) => made.setState(s), gaze: (value) => made.gaze(value) };
        made.gaze(gaze);
      });
    }
    return () => {
      gone = true;
      if (!svgDetached) detach();
      gpuAvatar?.destroy();
      if (gpuFace.current === gpuAvatar) gpuFace.current = null;
      host.replaceChildren();
      picture.current?.style.removeProperty("visibility");
      live.current = null;
    };
    // The state, the pointer and the theme reach the player without remaking it (the effects
    // below): the SVG's colours are `light-dark()`, the GPU's are told.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shape, color, look.ink, size, calm, gpu, seed]);

  useEffect(() => {
    live.current?.update(stato, playing);
  }, [stato, playing]);

  useEffect(() => {
    gpuFace.current?.setDark(dark);
  }, [dark]);

  useEffect(() => {
    if (calm || !followPointer) return;
    return attachHoverGaze(
      window,
      () => stage.current?.parentElement ?? null,
      (gaze) => live.current?.gaze(gaze),
    );
  }, [calm, followPointer]);

  const across = liveSide(size);
  const offset = (size - across) / 2;
  return (
    <span aria-hidden="true" className="bot-cubo" data-shape={shape} data-volto={look.volto} style={{ position: "relative", display: "block", width: size, height: size }}>
      <span ref={picture} style={{ display: "block", width: size, height: size }} dangerouslySetInnerHTML={{ __html: stillSvg({ shape, size, ink: look.ink, eyes: look.eyes }) }} />
      <span ref={stage} style={{ position: "absolute", left: offset, top: offset, width: across, height: across, pointerEvents: "none" }} />
    </span>
  );
});

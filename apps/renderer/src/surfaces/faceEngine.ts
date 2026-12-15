import type { BotShape } from "@cadrega/contracts";
import { CuboPlayer, STATI_BOT, restSvg, voltoOf, type StatoBot } from "../bots/cubo";

/** A face in `state` for three seconds with the pointer over it, then at rest and the pointer
 *  gone; the player advanced, at 30 a second, until it is still. Its last frame against the rest
 *  the shell keeps (faces.mjs), on a 36 px face's canvas. */
function settlesAtRest(shape: BotShape, state: StatoBot) {
  const ink = "#397ba9";
  const options = { shape, ink, size: 36, state, playing: true, maxFrameRate: 30, id: "f" };
  const player = new CuboPlayer(options);
  player.gaze([0.8, 0.1]);
  for (let i = 0; i < 90; i++) player.advance(1 / 30);
  player.update({ ...options, state: "idle", playing: false });
  player.gaze(null);
  for (let i = 0; i < 900 && !player.isSettled; i++) player.advance(1 / 30);
  return player.isSettled && player.svg() === restSvg({ shape, size: 36, ink, live: true, id: "f" });
}

/** Whether every face, back from every state, ends on its rest: null, or what does not. */
export function engineMismatch(shapes: readonly BotShape[]) {
  const seen = new Set<string>();
  const off: string[] = [];
  for (const shape of shapes) {
    const volto = voltoOf(shape);
    if (seen.has(volto)) continue;
    seen.add(volto);
    for (const state of STATI_BOT) if (!settlesAtRest(shape, state)) off.push(`${volto}/${state}`);
  }
  return off.length ? `Bot faces failed to settle: ${off.join(", ")}` : null;
}

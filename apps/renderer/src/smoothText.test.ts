import { expect, it } from "vitest";
import { SmoothText, rollingDeps } from "./smoothTextModel";

/**
 * useSmoothText as React runs it, with the time given: on each display frame its step runs
 * if a frame was asked for; then one render, batching the step's paint with new text (both
 * are set from animation-frame callbacks and rendered together after them); then, after the
 * commit, its effect runs again if one of its dependencies changed: it stops the frames, and
 * starts them when something is pending.
 */
function mounted(text: string, active = true) {
  const smooth = new SmoothText(text, false);
  let props = { text, active },
    rolling = false,
    deps = rollingDeps(smooth, smooth.take(text, active));
  return {
    frame(now: number, next?: { text?: string; active?: boolean }) {
      const painted = rolling ? smooth.frame(now) : undefined;
      if (painted) rolling = painted.more;
      if (next) props = { ...props, ...next };
      if (next || painted?.painted) {
        const pending = smooth.take(props.text, props.active);
        const now_ = rollingDeps(smooth, pending);
        if (now_.length !== deps.length || now_.some((v, i) => !Object.is(v, deps[i]))) {
          deps = now_;
          rolling = pending;
          if (pending) smooth.start(now + 3);
        }
      }
      return smooth.shown(props.text);
    },
  };
}

it("rolls on when the frame that shows the last of the text and more text meet in one render", () => {
  const frame = 1000 / 120;
  /** Ten characters roll in; `more` comes on frame `at`; the record ends a while later. */
  const play = (at: number) => {
    const hook = mounted("");
    const shown: string[] = [hook.frame(frame, { text: "abcdefghij" })];
    for (let n = 2; n < 240; n++)
      shown.push(hook.frame(n * frame, n === at ? { text: "abcdefghijklmno" } : n === at + 60 ? { active: false } : undefined));
    return shown;
  };
  // The frame that shows the last of the ten, when nothing more comes.
  const last = play(-1).indexOf("abcdefghij") + 1;
  expect(last).toBeGreaterThan(1);
  // More comes on that very frame: it rolls in too.
  const shown = play(last);
  expect(shown[last - 1]).toBe("abcdefghij");
  expect(shown.at(-1)).toBe("abcdefghijklmno");
});

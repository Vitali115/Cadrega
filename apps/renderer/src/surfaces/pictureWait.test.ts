import { afterEach, describe, expect, it, vi } from "vitest";
import { PictureWait, WAIT_NONE_MS, WAIT_SLOW_MS, waitingWords, type Waiting } from "./pictureWait";

/**
 * Delivery 3, never an empty panel (pictureWait.ts): the road open and no frame drawn yet in this
 * visit: after 2 s the viewer waits for the picture, after 10 s none comes; the first frame drawn
 * takes the words away; nothing while the picture is not wanted (a card, the pause) or the road is
 * not open.
 */
afterEach(() => vi.useRealTimers());

function clock() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const said: Waiting[] = [];
  return { said, wait: new PictureWait((w) => said.push(w)) };
}

describe("the waiting words of a picture that has not come", () => {
  it("at 2 s waits for the picture, at 10 s says none comes; the first frame drawn takes the words away", () => {
    const { said, wait } = clock();
    wait.update(true, false);
    vi.advanceTimersByTime(WAIT_SLOW_MS - 1);
    expect(said).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(said).toEqual(["picture"]);
    vi.advanceTimersByTime(WAIT_NONE_MS - WAIT_SLOW_MS);
    expect(said).toEqual(["picture", "none"]);
    wait.update(true, true);
    expect(said.at(-1)).toBeNull();
    // Drawn: nothing more, however long.
    vi.advanceTimersByTime(60_000);
    expect(said).toEqual(["picture", "none", null]);
  });

  it("nothing when the road is not open or the picture not wanted (a card, the pause); a frame before 2 s: nothing at all", () => {
    const { said, wait } = clock();
    wait.update(false, false);
    vi.advanceTimersByTime(30_000);
    expect(said).toEqual([]);
    wait.update(true, false);
    vi.advanceTimersByTime(1500);
    wait.update(true, true);
    vi.advanceTimersByTime(30_000);
    expect(said).toEqual([]);
    // A card comes while waiting: the words go.
    wait.update(true, false);
    wait.update(true, false);
    vi.advanceTimersByTime(WAIT_SLOW_MS);
    wait.update(false, false);
    expect(said).toEqual(["picture", null]);
  });

  it("tried again, or a new visit: counted again from then", () => {
    const { said, wait } = clock();
    wait.update(true, false);
    vi.advanceTimersByTime(WAIT_NONE_MS);
    wait.restart(true, false);
    expect(said.at(-1)).toBeNull();
    vi.advanceTimersByTime(WAIT_SLOW_MS);
    expect(said.at(-1)).toBe("picture");
    wait.stop();
    vi.advanceTimersByTime(WAIT_NONE_MS);
    expect(said.at(-1)).toBe("picture");
  });

  it("says it by that Computer's name", () => {
    expect(waitingWords("picture", "Mac mini")).toBe("In attesa dell'immagine da «Mac mini»…");
    expect(waitingWords("none", "Mac mini")).toBe("Da «Mac mini» non arriva l'immagine.");
  });
});

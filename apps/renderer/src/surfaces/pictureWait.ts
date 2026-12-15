import { t } from "../i18n";
/**
 * Delivery 3, NEVER AN EMPTY PANEL (the round on the two Macs, 24 Nov): the viewer's road is open and
 * no frame has been drawn yet in this visit. After `WAIT_SLOW_MS` the viewer says it waits for the
 * picture from that Computer; after `WAIT_NONE_MS` that no picture comes from there, with a way to
 * try again. The first frame drawn takes the words away; a card, the pause or the road not open never
 * shows them. A state of the viewer like its cards: it changes nothing of the stream by itself.
 */
export type Waiting = "picture" | "none" | null;
export const WAIT_SLOW_MS = 2000;
export const WAIT_NONE_MS = 10_000;

export class PictureWait {
  private timers: Array<ReturnType<typeof setTimeout>> = [];
  private armed = false;
  private waiting: Waiting = null;

  constructor(private readonly tell: (waiting: Waiting) => void) {}

  /** The viewer's facts now: its road open for a picture it wants (no card, not paused), and whether a frame was drawn in this visit. */
  update(open: boolean, drawn: boolean) {
    const due = open && !drawn;
    if (due && !this.armed) {
      this.armed = true;
      this.timers = [setTimeout(() => this.set("picture"), WAIT_SLOW_MS), setTimeout(() => this.set("none"), WAIT_NONE_MS)];
    } else if (!due && this.armed) {
      this.stop();
      this.set(null);
    }
  }

  /** Counted again from now (a new visit, or the person tried again). */
  restart(open: boolean, drawn: boolean) {
    this.stop();
    this.set(null);
    this.update(open, drawn);
  }

  stop() {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
    this.armed = false;
  }

  private set(waiting: Waiting) {
    if (waiting === this.waiting) return;
    this.waiting = waiting;
    this.tell(waiting);
  }
}

/** The words in place while waiting, by that Computer's name. */
export function waitingWords(waiting: Exclude<Waiting, null>, name: string): string {
  return waiting === "picture" ? t("chat.pictureWait.waitingForTheStreamFrom", { name }) : t("chat.pictureWait.noStreamReceivedFrom", { name });
}

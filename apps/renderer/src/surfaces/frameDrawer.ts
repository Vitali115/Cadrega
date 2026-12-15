/**
 * Delivery 3, the order in which the viewer page draws the frames of another Computer's tab
 * (BrowserViewer.tsx). That Computer may keep a few frames in flight on a road with a round trip
 * (packages/browser/src/frame-pacer.ts), so several can arrive before the first is drawn:
 * - ONE frame is decoded at a time; a frame that arrives meanwhile waits, and a newer arrival replaces
 *   the one waiting, which is acknowledged at once as SKIPPED (never drawn, never counted presented);
 * - NEVER an older frame drawn over a newer one of the same stream: one that comes late is skipped;
 * - a frame that does not decode, or with nothing to draw on, is acknowledged as skipped too, so the
 *   road never waits for it;
 * - a frame drawn is said once drawn (`drawn`: the page acknowledges it after its rendering step).
 */
export interface DrawnHeader {
  stream: string;
  frameId: number;
}

export interface FrameDrawerOptions<H extends DrawnHeader, B> {
  /** Decodes a picture (off the main thread). */
  decode(jpeg: Uint8Array): Promise<B>;
  /** Shows a decoded picture; false when there is nothing to draw on (the picture then goes). */
  show(header: H, picture: B): boolean;
  /** Lets a decoded picture go that is not shown. */
  discard?(picture: B): void;
  /** A frame drawn: acknowledged after the rendering step that shows it. */
  drawn(header: H): void;
  /** A frame not drawn (replaced while waiting, older than one drawn, undecodable): acknowledged at once. */
  skipped(header: H): void;
}

export class FrameDrawer<H extends DrawnHeader, B> {
  private drawing = false;
  private next: { header: H; jpeg: Uint8Array } | null = null;
  /** The newest frame drawn, by stream. */
  private last: DrawnHeader | null = null;
  constructor(private options: FrameDrawerOptions<H, B>) {}

  /** A frame from the road. */
  offer(header: H, jpeg: Uint8Array) {
    if (this.older(header)) return this.options.skipped(header);
    if (this.drawing) {
      if (this.next) this.options.skipped(this.next.header);
      this.next = { header, jpeg };
      return;
    }
    void this.draw(header, jpeg);
  }

  /** Nothing waits any more (the road closed, a card): what waited is let go, said skipped. */
  clear() {
    if (this.next) this.options.skipped(this.next.header);
    this.next = null;
    this.last = null;
  }

  private older(header: DrawnHeader) {
    return !!this.last && this.last.stream === header.stream && header.frameId <= this.last.frameId;
  }

  private async draw(header: H, jpeg: Uint8Array) {
    this.drawing = true;
    try {
      const picture = await this.options.decode(jpeg);
      // A newer frame drawn meanwhile (one at a time it cannot be; the rule holds all the same).
      if (this.older(header)) {
        this.options.discard?.(picture);
        this.options.skipped(header);
      } else if (this.options.show(header, picture)) {
        this.last = { stream: header.stream, frameId: header.frameId };
        this.options.drawn(header);
      } else {
        this.options.discard?.(picture);
        this.options.skipped(header);
      }
    } catch {
      // A picture that does not decode: the road goes on all the same.
      this.options.skipped(header);
    } finally {
      this.drawing = false;
      const next = this.next;
      this.next = null;
      if (next) this.offer(next.header, next.jpeg);
    }
  }
}

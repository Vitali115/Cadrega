import { Cell } from "@cadrega/client";
import { VOICE_FRAME_MAX_BYTES } from "@cadrega/contracts";
import { t } from "../i18n";
import { cameraError } from "./callFormat";

/**
 * The person's picture in a video call with a Bot (Voce & Chiamate 3.5): the camera or a
 * shared screen, shown to them as a small picture, and given to the agent as still frames
 * (`voice.call.frame`) while they speak, so that what the voice hands to the chat's agent
 * comes with what the person was showing. No video leaves this Mac as a stream: only the
 * frames, each a compressed JPEG no wider than 640 px, each replacing the one before.
 */
export type VideoSource = "camera" | "screen";
export const FRAME_MAX_EDGE = 640;
export const FRAME_QUALITY = 0.72;
/** While the person speaks, a new frame this often. */
export const FRAME_EVERY_MS = 4_000;
/** Two frames are never closer than this, whatever asks for them. */
export const FRAME_MIN_GAP_MS = 1_200;
/** The small picture other pages of the window draw (the panel's stage), and how often. */
export const PREVIEW_EDGE = 320;
export const PREVIEW_EVERY_MS = 700;

export interface VideoFrame {
  mime: "image/jpeg";
  dataBase64: string;
  width: number;
  height: number;
  bytes: number;
}

/** The frame's size: the picture's own, scaled down so its longer side is at most `max`; never scaled up. */
export function frameSize(width: number, height: number, max = FRAME_MAX_EDGE): { width: number; height: number } | null {
  if (!(width > 0) || !(height > 0)) return null;
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}
/** The bytes a base64 text decodes to. */
export function base64Bytes(data: string) {
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return Math.floor((data.length * 3) / 4) - padding;
}

/** What a frame is drawn from and on: a video element and a canvas, or their stand-ins in a test. */
export interface FrameSource {
  videoWidth: number;
  videoHeight: number;
}
export interface FrameCanvas {
  width: number;
  height: number;
  getContext(kind: "2d"): { drawImage(source: unknown, x: number, y: number, width: number, height: number): void } | null;
  toDataURL(type: string, quality?: number): string;
}

/**
 * One frame of the picture as a JPEG within the core's limit (512 KiB): at 640 px and
 * quality 0.72 first; a picture that still weighs too much is tried lighter, then smaller.
 * Null when the picture has no size yet or nothing fits.
 */
export function captureFrame(source: FrameSource, canvas: FrameCanvas, max = FRAME_MAX_EDGE, quality = FRAME_QUALITY): VideoFrame | null {
  for (const [edge, q] of [
    [max, quality],
    [max, 0.5],
    [Math.round(max * 0.75), 0.5],
    [Math.round(max * 0.5), 0.45],
  ] as const) {
    const size = frameSize(source.videoWidth, source.videoHeight, edge);
    if (!size) return null;
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(source, 0, 0, size.width, size.height);
    const url = canvas.toDataURL("image/jpeg", q),
      comma = url.indexOf(",");
    if (!url.startsWith("data:image/jpeg") || comma < 0) return null;
    const dataBase64 = url.slice(comma + 1),
      bytes = base64Bytes(dataBase64);
    if (bytes > 0 && bytes <= VOICE_FRAME_MAX_BYTES) return { mime: "image/jpeg", dataBase64, ...size, bytes };
  }
  return null;
}

export interface VideoState {
  source: VideoSource | null;
  starting: boolean;
  error: string | null;
  /** Frames given to the core since the picture began. */
  sent: number;
}
const OFF: VideoState = { source: null, starting: false, error: null, sent: 0 };

type Track = { stop(): void; onended: (() => void) | null };
export interface VideoDeps {
  /** Gives one frame to the core (`voice.call.frame`). */
  send(frame: VideoFrame, source: VideoSource, note?: string): Promise<unknown>;
  media?: {
    getUserMedia?(constraints: MediaStreamConstraints): Promise<MediaStream>;
    getDisplayMedia?(constraints: DisplayMediaStreamOptions): Promise<MediaStream>;
  };
  /** The element the stream plays in, off screen, for the frames. */
  element?(stream: MediaStream): FrameSource & { remove?(): void };
  canvas?(): FrameCanvas;
  now?(): number;
}

export class VideoCapture {
  readonly state = new Cell<VideoState>(OFF);
  stream: MediaStream | null = null;
  private element?: FrameSource & { remove?(): void };
  private surface?: FrameCanvas;
  private timer?: ReturnType<typeof setInterval>;
  private sending = false;
  private lastAt = 0;
  private starts = 0;
  constructor(private deps: VideoDeps) {}

  private now() {
    return this.deps.now?.() ?? Date.now();
  }
  private media() {
    return this.deps.media ?? (typeof navigator !== "undefined" ? navigator.mediaDevices : undefined);
  }

  /** Opens the camera or a shared screen; the one open before is closed. Throws what went wrong, said plainly. */
  async start(source: VideoSource) {
    const start = ++this.starts;
    this.release();
    this.state.set({ ...OFF, starting: true });
    try {
      const media = this.media();
      const open = source === "camera" ? media?.getUserMedia?.bind(media) : media?.getDisplayMedia?.bind(media);
      if (!open) throw new Error(source === "camera" ? t("voice.error.noCameraEnv") : t("voice.error.noScreenEnv"));
      const stream =
        source === "camera"
          ? await open({ video: { width: { ideal: 640 }, height: { ideal: 360 } }, audio: false })
          : await open({ video: true, audio: false });
      if (start !== this.starts) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      this.stream = stream;
      // The system's own «Stop sharing», or the camera unplugged: the picture is over.
      for (const track of stream.getVideoTracks() as unknown as Track[]) track.onended = () => this.stream === stream && this.stop();
      this.element = (this.deps.element ?? playing)(stream);
      this.state.set({ source, starting: false, error: null, sent: 0 });
    } catch (error) {
      if (start !== this.starts) return;
      const failed = cameraError(error, source);
      this.release();
      this.state.set({ ...OFF, error: failed.message });
      throw failed;
    }
  }

  stop() {
    this.starts++;
    this.release();
    this.state.set(OFF);
  }
  private release() {
    clearInterval(this.timer);
    this.timer = undefined;
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = null;
    this.element?.remove?.();
    this.element = undefined;
  }

  /** One frame now, as the picture is. Null when there is no picture, or it has no size yet. */
  grab(max = FRAME_MAX_EDGE, quality = FRAME_QUALITY): VideoFrame | null {
    if (!this.element) return null;
    this.surface ??= (this.deps.canvas ?? (() => document.createElement("canvas") as unknown as FrameCanvas))();
    return captureFrame(this.element, this.surface, max, quality);
  }
  /** A light picture for the other pages of the window (the panel's stage), as a data URL. */
  preview(): string | null {
    const frame = this.grab(PREVIEW_EDGE, 0.5);
    return frame ? `data:image/jpeg;base64,${frame.dataBase64}` : null;
  }

  /**
   * Gives the agent one frame («Invia fotogramma», or the clock while the person speaks).
   * One at a time, and never two within a second: a frame only ever replaces the last.
   * Resolves whether one went.
   */
  async frame(note?: string, force = false): Promise<boolean> {
    const { source } = this.state.get();
    if (!source || this.sending) return false;
    if (!force && this.now() - this.lastAt < FRAME_MIN_GAP_MS) return false;
    const frame = this.grab();
    if (!frame) return false;
    this.sending = true;
    this.lastAt = this.now();
    try {
      await this.deps.send(frame, source, note);
      if (this.state.get().source === source) this.state.set({ ...this.state.get(), sent: this.state.get().sent + 1, error: null });
      return true;
    } catch (error) {
      if (this.state.get().source === source) this.state.set({ ...this.state.get(), error: String(error instanceof Error ? error.message : error) });
      return false;
    } finally {
      this.sending = false;
    }
  }

  /**
   * The person began speaking, or finished: a frame at once, one every four seconds while
   * they speak, and one more as they finish, so what the voice hands on is what they showed.
   */
  speaking(active: boolean) {
    clearInterval(this.timer);
    this.timer = undefined;
    if (!this.state.get().source) return;
    void this.frame();
    if (active) this.timer = setInterval(() => void this.frame(), FRAME_EVERY_MS);
  }
}

/** The stream in a muted video element off screen: what the frames are drawn from. */
function playing(stream: MediaStream) {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.autoplay = true;
  video.srcObject = stream;
  video.style.cssText = "position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0;pointer-events:none";
  document.body.append(video);
  void video.play().catch(() => {});
  return video;
}

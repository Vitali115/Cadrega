import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { DeviceStreamInfo, DeviceTicketResult } from "@cadrega/contracts";
import { useT } from "../i18n";
import { Icon, useCell } from "../ui";
import { Device3DView } from "./Device3DView";
import { displayRotation, fitContain, isLandscape, pointOnPicture, type ScreenConfig } from "./deviceInputProtocol";
import { DeviceStreamSession, type DeviceStreamEnvironment } from "./deviceStreamSession";

/** An iPhone's screen before anything says its size: 9 by 19.5. */
const DEFAULT_SIZE = { width: 1179, height: 2556 };

/**
 * What the person sees: the frames as they come, turned when serve-sim sends the portrait
 * framebuffer of a landscape iOS (the session turns the touches back).
 */
export function shownSize(screen: ScreenConfig | null, frame: { width: number; height: number } | null) {
  const rotation = displayRotation(screen, frame);
  const source = frame ?? (screen ? { width: screen.width, height: screen.height } : DEFAULT_SIZE);
  const sideways = rotation === 90 || rotation === -90;
  // No frame yet, a landscape config whose numbers are portrait's: shown as landscape.
  const turned = !frame && screen && isLandscape(screen.orientation) && source.height > source.width;
  return {
    rotation,
    width: sideways || turned ? source.height : source.width,
    height: sideways || turned ? source.width : source.height,
  };
}

/** The bezel round a screen of this size, fitted in a stage: rounder on a phone, thin on its sides. */
export function bezelLayout(stage: { width: number; height: number }, shown: { width: number; height: number }) {
  const portrait = shown.height >= shown.width;
  const short = Math.min(shown.width, shown.height);
  // The bezel and the corners as fractions of the screen's short side, as an iPhone's.
  const rim = 0.035,
    corner = 0.12;
  const outer = { width: shown.width + 2 * rim * short, height: shown.height + 2 * rim * short };
  const fit = fitContain({ width: Math.max(0, stage.width - 24), height: Math.max(0, stage.height - 24) }, outer);
  const scale = outer.width > 0 ? fit.width / outer.width : 0;
  const rimPx = rim * short * scale;
  return {
    portrait,
    left: fit.left + 12,
    top: fit.top + 12,
    width: fit.width,
    height: fit.height,
    rim: rimPx,
    outerRadius: corner * short * scale + rimPx,
    innerRadius: corner * short * scale,
  };
}

/**
 * One simulator's live screen in its bezel: the canvas of the H.264 stream or the `<img>` of the
 * MJPEG one, touches, scrolls and keys sent to it, a veil while it connects and the error with
 * «Riconnetti». `active` false (the tab parked, out of sight) stops everything.
 *
 * `view` "3d" shows the same stream on a body in 3D (Device3DView): the session, its decoder and
 * the canvas its frames are drawn on stay exactly as they are, so going from one view to the other
 * interrupts nothing. MJPEG frames have no canvas: they are shown in 2D, and `on3dState` says so.
 */
export function DeviceStreamView({
  deviceId,
  deviceName,
  stream,
  renewTicket,
  active,
  env,
  view = "2d",
  model,
  on3dState,
}: {
  deviceId: string;
  deviceName: string;
  stream: DeviceStreamInfo | null;
  renewTicket: (deviceId: string) => Promise<DeviceTicketResult>;
  active: boolean;
  /** Tests and the code harness give their own fetch, sockets and timers. */
  env?: Partial<DeviceStreamEnvironment>;
  view?: "2d" | "3d";
  /** The simulator's model as the list names it: which body it gets in 3D. */
  model?: string;
  /** Why the 3D view is not shown though asked for, or null when it is (or is not asked for). */
  on3dState?: (why: string | null) => void;
}) {
  const t = useT();
  // One session per simulator: another one is another view (the panel keys it by device).
  const session = useMemo(
    () => new DeviceStreamSession({ deviceId, stream, renewTicket, ...(env ? { env } : {}) }),
    // The stream given later is the session's own business (it renews it).
    [deviceId],
  );
  const state = useCell(session.state);
  // Stable: a new callback each render would detach the image (its MJPEG request) and attach it again.
  const [frames, setFrames] = useState<HTMLCanvasElement | null>(null);
  const canvasRef = useCallback(
    (canvas: HTMLCanvasElement | null) => {
      session.setCanvas(canvas);
      setFrames(canvas);
    },
    [session],
  );
  // The stage could not be made on this Mac: 2D from then on, for this view's life.
  const [failed, setFailed] = useState<string | null>(null);
  const imageRef = useCallback((image: HTMLImageElement | null) => session.setMjpegImage(image), [session]);
  // Synchronizes with the session's sockets and decoder: on while shown, off parked or unmounted.
  useEffect(() => {
    if (!active) {
      session.stop();
      return;
    }
    session.start();
    return () => session.stop();
  }, [session, active]);

  const stage = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setBox((b) => (b.width === r.width && b.height === r.height ? b : { width: r.width, height: r.height }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const shown = shownSize(state.screen, state.frame);
  const bezel = bezelLayout(box, shown);
  const screenWidth = bezel.width - 2 * bezel.rim,
    screenHeight = bezel.height - 2 * bezel.rim;
  const sideways = shown.rotation === 90 || shown.rotation === -90;
  const media: CSSProperties = sideways
    ? {
        width: screenHeight,
        height: screenWidth,
        left: (screenWidth - screenHeight) / 2,
        top: (screenHeight - screenWidth) / 2,
        transform: `rotate(${shown.rotation}deg)`,
      }
    : { width: screenWidth, height: screenHeight, left: 0, top: 0, ...(shown.rotation ? { transform: `rotate(${shown.rotation}deg)` } : {}) };

  const pointer = useRef<{ id: number; x: number; y: number } | null>(null);
  const screenRef = useRef<HTMLDivElement>(null);
  const at = (clientX: number, clientY: number, clamp: boolean) => {
    const el = screenRef.current;
    if (!el) return null;
    return pointOnPicture(clientX, clientY, el.getBoundingClientRect(), shown, clamp);
  };
  const live = state.input === "ready";
  const veil = state.status === "connecting" || state.status === "reconnecting" || state.status === "idle";
  const statusWord = state.status === "connecting" ? t("device.stream.connecting") : state.status === "reconnecting" ? t("device.stream.reconnecting") : undefined;
  const why3d = view !== "3d" ? null : failed ? t("device.stream.no3dGpu", { reason: failed }) : state.mode === "mjpeg" ? t("device.stream.no3dMjpeg") : null;
  const in3d = view === "3d" && !why3d;
  // Tells the panel (its switch says why), after the render that decided it.
  useEffect(() => on3dState?.(why3d), [on3dState, why3d]);
  const overlays = (
    <>
      {veil && state.status !== "idle" && (
        <div className={`dv-veil${state.hasFrame ? " is-over-frame" : ""}`} role="status" aria-live="polite">
          <span className="dv-spinner" aria-hidden="true" />
          <span>{state.detail ?? statusWord}</span>
        </div>
      )}
      {state.status === "error" && (
        <div className="dv-veil is-error" role="alert">
          <Icon name="alert" />
          <span>{state.detail ?? t("device.stream.interrupted")}</span>
          <button type="button" className="dv-button is-primary" onClick={() => session.reconnect()}>
            <Icon name="refresh" />
            {t("device.stream.reconnect")}
          </button>
        </div>
      )}
    </>
  );

  return (
    <div ref={stage} className={`dv-stage${in3d ? " is-3d" : ""}`} data-not-empty>
      <div
        className={`dv-bezel${bezel.portrait ? "" : " is-landscape"}${in3d ? " is-kept" : ""}`}
        // In 3D the bezel stays where it is, unseen: its canvas goes on taking the frames.
        aria-hidden={in3d || undefined}
        style={{
          left: bezel.left,
          top: bezel.top,
          width: bezel.width,
          height: bezel.height,
          padding: bezel.rim,
          borderRadius: bezel.outerRadius,
        }}
      >
        <div
          ref={screenRef}
          className={`dv-screen${live ? " is-live" : ""}`}
          style={{ width: screenWidth, height: screenHeight, borderRadius: bezel.innerRadius }}
          role="application"
          aria-label={t("device.stream.screenAria", { device: deviceName })}
          aria-roledescription={t("device.stream.roleDescription")}
          tabIndex={in3d ? -1 : 0}
          data-device-screen={in3d ? undefined : deviceId}
          onPointerDown={(event) => {
            if (event.button !== 0 || !live) return;
            const point = at(event.clientX, event.clientY, false);
            if (!point) return;
            event.currentTarget.focus({ preventScroll: true });
            event.currentTarget.setPointerCapture(event.pointerId);
            pointer.current = { id: event.pointerId, ...point };
            session.touch("begin", point.x, point.y);
            event.preventDefault();
          }}
          onPointerMove={(event) => {
            if (pointer.current?.id !== event.pointerId) return;
            const point = at(event.clientX, event.clientY, true);
            if (!point) return;
            pointer.current = { id: event.pointerId, ...point };
            session.touch("move", point.x, point.y);
          }}
          onPointerUp={(event) => {
            const held = pointer.current;
            if (held?.id !== event.pointerId) return;
            pointer.current = null;
            const point = at(event.clientX, event.clientY, true) ?? held;
            session.touch("end", point.x, point.y);
          }}
          onPointerCancel={(event) => {
            const held = pointer.current;
            if (held?.id !== event.pointerId) return;
            pointer.current = null;
            session.touch("end", held.x, held.y);
          }}
          onLostPointerCapture={(event) => {
            const held = pointer.current;
            if (held?.id !== event.pointerId) return;
            pointer.current = null;
            session.touch("end", held.x, held.y);
          }}
          onWheel={(event) => {
            if (!live || pointer.current) return;
            const point = at(event.clientX, event.clientY, false);
            const rect = event.currentTarget.getBoundingClientRect();
            if (!point || !rect.width || !rect.height) return;
            // Lines and pages as pixels, as a trackpad's would be.
            const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
            session.wheel(point, (event.deltaX * unit) / rect.width, (event.deltaY * unit) / rect.height);
          }}
          onKeyDown={(event) => {
            // ⌘ belongs to Cadrega (its shortcuts), the rest to the simulator.
            if (event.metaKey || !live) return;
            // A key the simulator takes is its own: Cadrega's shortcuts do not see it too.
            if (session.key(event.code, "down")) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
          onKeyUp={(event) => {
            if (event.metaKey || !live) return;
            if (session.key(event.code, "up")) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
        >
          {state.mode === "mjpeg" ? (
            <img
              ref={imageRef}
              className="dv-media"
              style={media}
              alt=""
              draggable={false}
            />
          ) : (
            <canvas ref={canvasRef} className="dv-media" style={media} />
          )}
          {!in3d && overlays}
        </div>
      </div>
      {in3d && (
        <>
          <Device3DView session={session} state={state} source={frames} deviceId={deviceId} device={{ name: deviceName, ...(model ? { model } : {}) }} active={active} onUnavailable={setFailed} />
          {overlays}
        </>
      )}
      {state.status === "streaming" && state.input !== "ready" && (
        <div className="dv-chip" role="status">
          {state.input === "unavailable" ? t("device.stream.inputUnavailable") : state.input === "off" ? t("device.stream.inputOff") : t("device.stream.inputConnecting")}
        </div>
      )}
      {state.status === "streaming" && state.mode === "mjpeg" && <div className="dv-mode" data-tip={t("device.stream.mjpegTip")}>MJPEG</div>}
    </div>
  );
}

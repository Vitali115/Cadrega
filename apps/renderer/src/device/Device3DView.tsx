import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { Icon } from "../ui";
import type { DeviceStreamSession, DeviceStreamState } from "./deviceStreamSession";
import { DEVICE_FINISHES, DEVICE_FINISH_DOTS, DEVICE_FINISH_NAMES, readDeviceFinish, writeDeviceFinish, type DeviceFinish } from "./deviceView";
import { BODY_NAMES, bodyIdFor, type BodyId } from "./scene3d/bodies";
import { createInteraction, type Interaction } from "./scene3d/interaction";
import { HINGE_STOPS, hingeStopFor, type HingeStop } from "./scene3d/motion";
import type { DeviceStage, StagePose } from "./scene3d/stage";
import { readStageTheme } from "./scene3d/theme";

/** three.js and the scene are their own chunk: the 2D tab and the rest of the app never load them. */
const loadStage = () => import("./scene3d/stage");

/** The trackpad has gone quiet this long after its last event: a pinch or a scroll has ended. */
const WHEEL_QUIET_MS = 160;

/** Where the person left a simulator's body, kept while the tab is parked or the view is 2D (the stage itself is not). */
const poses = new Map<string, StagePose>();

/**
 * The simulator's body in 3D with its live screen: the frames the session draws on `source` are its
 * screen's texture (no second decoder), a press on the screen is a finger on the simulator, a press
 * beside it turns the body, a pinch comes closer (or folds the Duo), «Raddrizza» puts it upright.
 *
 * `active` false (the tab parked) ends the stage and everything it holds on the GPU; shown again,
 * a new one takes the body's pose where it was left.
 */
export function Device3DView({
  session,
  state,
  source,
  deviceId,
  device,
  active,
  onUnavailable,
}: {
  session: DeviceStreamSession;
  state: DeviceStreamState;
  /** The canvas the session draws the frames on. */
  source: HTMLCanvasElement | null;
  deviceId: string;
  device: { name: string; model?: string };
  active: boolean;
  /** The stage could not be made here (no WebGPU and no WebGL 2, the GPU lost): the 2D view takes over. */
  onUnavailable: (why: string) => void;
}) {
  const t = useT();
  const host = useRef<HTMLDivElement>(null);
  const stageRef = useRef<DeviceStage | null>(null);
  const interaction = useRef<Interaction | null>(null);
  const latest = useRef({ state, session, onUnavailable });
  latest.current = { state, session, onUnavailable };
  const bodyId: BodyId = bodyIdFor(device);
  const [turning, setTurning] = useState(false);
  const [fold, setFold] = useState<HingeStop>(() => hingeStopFor(poses.get(deviceId)?.hinge ?? 180));
  const [ready, setReady] = useState(false);
  const [finish, setFinish] = useState<DeviceFinish>(readDeviceFinish);
  const finishNow = useRef(finish);
  finishNow.current = finish;

  // Synchronizes with the GPU: a stage while the view is shown, none while it is parked or gone.
  useEffect(() => {
    const element = host.current;
    if (!active || !source || !element) return;
    let gone = false;
    let stage: DeviceStage | null = null;
    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    element.prepend(canvas);
    const measure = () => {
      const rect = element.getBoundingClientRect();
      stage?.resize(rect.width, rect.height, window.devicePixelRatio || 1);
    };
    const resize = new ResizeObserver(measure);
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const retheme = () => stage?.setTheme(readStageTheme(element));
    // The active style is a sheet replaced in the head; light and dark are a class of the body.
    const styles = new MutationObserver(retheme);
    const visibility = () => stage?.loop.setActive(document.visibilityState !== "hidden");
    const blur = () => interaction.current?.cancel();
    const offFrame = latest.current.session.onFrame(() => stage?.frameArrived());
    void loadStage()
      .then(({ createDeviceStage }) =>
        createDeviceStage({ canvas, source, body: bodyId, theme: readStageTheme(element), pose: poses.get(deviceId) ?? null, finish: finishNow.current, reducedMotion: () => reduced?.matches ?? false }),
      )
      .then((made) => {
        if (gone) {
          made.dispose();
          return;
        }
        stage = made;
        stageRef.current = made;
        // Chosen while the stage was being made.
        made.setFinish(finishNow.current);
        measure();
        const now = latest.current.state;
        made.setPicture(now.screen, now.frame);
        if (now.hasFrame) made.frameArrived();
        visibility();
        resize.observe(element);
        styles.observe(document.head, { childList: true });
        styles.observe(document.body, { attributes: true, attributeFilter: ["class", "style"] });
        styles.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
        document.addEventListener("visibilitychange", visibility);
        window.addEventListener("blur", blur);
        setReady(true);
      })
      .catch((error: unknown) => {
        if (!gone) latest.current.onUnavailable(error instanceof Error ? error.message : String(error));
      });
    return () => {
      gone = true;
      offFrame();
      interaction.current?.cancel();
      resize.disconnect();
      styles.disconnect();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("blur", blur);
      if (stage) poses.set(deviceId, stage.pose());
      stage?.dispose();
      stageRef.current = null;
      canvas.remove();
      setReady(false);
    };
  }, [active, source, bodyId, deviceId]);

  // The screen's config and the frames' size reach the stage as the session learns them.
  useEffect(() => {
    stageRef.current?.setPicture(state.screen, state.frame);
    if (state.screen?.hingeAngle !== undefined) setFold(hingeStopFor(state.screen.hingeAngle));
  }, [state.screen, state.frame, ready]);

  // The hand: one interaction for the life of the view, reading the stage and the session of the moment.
  useEffect(() => {
    const made = createInteraction(() => stageRef.current, {
      ready: () => latest.current.session.acceptsInput,
      touch: (phase, x, y) => latest.current.session.touch(phase, x, y),
      wheel: (at, dx, dy) => latest.current.session.wheel(at, dx, dy),
      folded: (stop) => {
        setFold(stop);
        latest.current.session.hinge(stop);
      },
    });
    interaction.current = made;
    const element = host.current;
    if (!element) return;
    let quiet: ReturnType<typeof setTimeout> | null = null;
    // Not passive: a wheel taken by the body must not also scroll the page.
    const wheel = (event: WheelEvent) => {
      const rect = element.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const taken = made.wheel({
        x: (event.clientX - rect.left) / rect.width,
        y: (event.clientY - rect.top) / rect.height,
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        deltaMode: event.deltaMode,
        ctrlKey: event.ctrlKey,
        width: rect.width,
        height: rect.height,
      });
      if (!taken) return;
      event.preventDefault();
      event.stopPropagation();
      if (quiet !== null) clearTimeout(quiet);
      quiet = setTimeout(() => {
        quiet = null;
        made.wheelEnd();
      }, WHEEL_QUIET_MS);
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => {
      element.removeEventListener("wheel", wheel);
      if (quiet !== null) clearTimeout(quiet);
      made.cancel();
      interaction.current = null;
    };
  }, []);

  const point = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height };
  };
  const lift = (event: React.PointerEvent<HTMLDivElement>) => {
    interaction.current?.up(event.pointerId);
    setTurning(false);
  };
  const live = state.input === "ready";
  const name = BODY_NAMES[bodyId];
  const hingeLabel = (stop: HingeStop) => (stop === 0 ? t("device.3d.hinge.closed") : stop === 90 ? t("device.3d.hinge.half") : t("device.3d.hinge.open"));

  return (
    <div className="dv-stage3d-wrap">
      <div
        ref={host}
        className={`dv-stage3d${turning ? " is-turning" : ""}`}
        role="application"
        aria-label={bodyId === "duo" ? t("device.3d.stageAriaDuo", { device: device.name, body: name }) : t("device.3d.stageAria", { device: device.name, body: name })}
        aria-roledescription={t("device.3d.roleDescription")}
        tabIndex={0}
        data-device-screen={deviceId}
        data-device-body={bodyId}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          const at = point(event);
          const kind = interaction.current?.down(event.pointerId, at.x, at.y, event.clientX, event.clientY, { alt: event.altKey });
          if (!kind) return;
          event.currentTarget.focus({ preventScroll: true });
          event.currentTarget.setPointerCapture(event.pointerId);
          setTurning(kind === "orbit");
          event.preventDefault();
        }}
        onPointerMove={(event) => {
          const at = point(event);
          interaction.current?.move(event.pointerId, at.x, at.y, event.clientX, event.clientY);
        }}
        onPointerUp={(event) => {
          const at = point(event);
          interaction.current?.move(event.pointerId, at.x, at.y, event.clientX, event.clientY);
          lift(event);
        }}
        onPointerCancel={lift}
        onLostPointerCapture={lift}
        onKeyDown={(event) => {
          // ⌘ belongs to Cadrega (its shortcuts), the rest to the simulator.
          if (event.metaKey || !live) return;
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
      />
      <div className="dv-dock" role="toolbar" aria-label={t("device.3d.toolbarAria")}>
        <div className="dv-swatches" role="radiogroup" aria-label={t("device.3d.finishAria")}>
          {DEVICE_FINISHES.map((id) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={finish === id}
              aria-label={DEVICE_FINISH_NAMES[id]}
              data-tip={DEVICE_FINISH_NAMES[id]}
              className={`dv-swatch${finish === id ? " is-on" : ""}`}
              style={{ "--dv-swatch": DEVICE_FINISH_DOTS[id] } as React.CSSProperties}
              onClick={() => {
                setFinish(id);
                writeDeviceFinish(id);
                stageRef.current?.setFinish(id);
              }}
            />
          ))}
        </div>
        {bodyId === "duo" && (
          <div className="dv-seg" role="radiogroup" aria-label={t("device.3d.foldAria")}>
            {HINGE_STOPS.map((stop) => (
              <button
                key={stop}
                type="button"
                role="radio"
                aria-checked={fold === stop}
                className={`dv-seg-button${fold === stop ? " is-on" : ""}`}
                onClick={() => {
                  setFold(stop);
                  stageRef.current?.setHinge(stop);
                  session.hinge(stop);
                }}
              >
                {hingeLabel(stop)}
              </button>
            ))}
          </div>
        )}
        <button
          type="button"
          className="dv-dock-button"
          aria-label={t("device.3d.straighten")}
          data-tip={t("device.3d.straighten")}
          onClick={() => {
            const stage = stageRef.current;
            if (!stage) return;
            stage.orbit.reset();
            stage.touch();
          }}
        >
          <Icon name="refresh" />
          <span>{t("device.3d.straighten")}</span>
        </button>
      </div>
    </div>
  );
}

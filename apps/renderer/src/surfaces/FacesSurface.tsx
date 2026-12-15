/**
 * The Bots' faces the shell draws natively, while they move (`/?surface=faces`): one page for
 * the window, never shown. For each face the shell says is on screen (`faces` in the context)
 * it runs the Bot Cubo's player as the app's BotLive does (the state from the Bot's turn and
 * pulses, its clips, a moment of settling back at rest, the gaze toward the pointer over its
 * row), drawing into an element of its own, and sends each frame as it changes (`face.frame`).
 * A face at rest sends nothing, and once it is still again it says so (null): the shell draws
 * its rest then, which is the player's last frame (scripts/shell/faces.mjs). The player's own
 * frame rate holds (30), and a page the helper freezes, as the window goes out of sight, draws
 * and sends nothing.
 */
import { useEffect, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import { botColor, botShape, type Conversation, type FacesContext } from "@cadrega/contracts";
import { useConversationsIn } from "../ui";
import { useBotAvatarState } from "../bots/botState";
import { engineState } from "../bots/BotAvatar3d";
import { CuboPlayer, avatarLook, gazeFromPointer, seedOf } from "../bots/cubo";
import { shell } from "./bridge";
import { faceCanvas } from "./faceCanvas";
import { useSurfaceClient, useSurfaceContext } from "./hooks";
import "./surfaces.css";

/** A return to rest, or a new face, keeps the face moving this long before it settles. */
const SETTLE_MS = 1400;
/** Still this long after it last moved, with nothing to move it, a face is at rest again. */
const QUIET_MS = 500;

export function FacesSurface() {
  const client = useSurfaceClient(),
    context = useSurfaceContext();
  const faces: FacesContext["faces"] = context.faces?.faces ?? [];
  // The Bots with a face on screen, alone: another chat's change draws nothing here.
  const conversations = useConversationsIn(client, faces.map((face) => face.conversation));
  const pointer = context.faces?.pointer ?? null;
  const dark = context.theme !== "light";
  return (
    <div id="shell" className="surface surface-faces">
      {faces.map((face) => {
        const c = conversations.find((x) => x.id === face.conversation);
        return c?.bot ? (
          <LiveFace
            key={face.key}
            client={client}
            conversation={c}
            face={face}
            dark={dark}
            pointer={pointer?.key === face.key ? pointer : null}
          />
        ) : null;
      })}
    </div>
  );
}

/** `light-dark(a, b)` as the theme reads it; a plain colour is both. */
const themed = (ink: string, dark: boolean) => {
  const m = /^light-dark\(\s*([^,]+?)\s*,\s*([^)]+?)\s*\)$/.exec(ink);
  return m ? (dark ? m[2]! : m[1]!) : ink;
};

function LiveFace({
  client,
  conversation: c,
  face,
  dark,
  pointer,
}: {
  client: Client;
  conversation: Conversation;
  face: FacesContext["faces"][number];
  dark: boolean;
  pointer: { x: number; y: number } | null;
}) {
  const state = engineState(useBotAvatarState(client, c));
  const shape = botShape(c.bot!.shape),
    look = avatarLook(shape, botColor(c.bot!.color));
  const ink = themed(look.ink, dark),
    eyes = { cut: themed(look.eyes.cut, dark), paint: themed(look.eyes.paint, dark) };
  // LiveAvatar's settling: back at rest, or in a new body, it keeps moving for a moment.
  const settle = useRef({ state, shape, until: 0 });
  if (settle.current.state !== state || settle.current.shape !== shape) {
    const until = (settle.current.state !== state && state === "idle") || settle.current.shape !== shape ? Date.now() + SETTLE_MS : 0;
    settle.current = { state, shape, until };
  }
  const [, rerender] = useState(0);
  useEffect(() => {
    const left = settle.current.until - Date.now();
    if (left <= 0) return;
    const t = setTimeout(() => rerender((n) => n + 1), left + 16);
    return () => clearTimeout(t);
  }, [settle.current.until]);
  const playing = state !== "idle" || settle.current.until > Date.now();
  const options = {
    shape,
    ink,
    eyes,
    size: face.size,
    state,
    playing,
    maxFrameRate: 30,
    seed: seedOf(c.id),
    // The same ids as the rest the shell keeps (faces.mjs): the last frame and the rest are one drawing.
    id: "f",
  };
  const [player] = useState(() => new CuboPlayer(options));
  const host = useRef<HTMLSpanElement>(null),
    canvas = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (host.current == null || canvas.current == null) return;
    return player.attach(host.current, canvas.current);
  }, [player]);
  useEffect(() => {
    player.update(options);
  });
  // The pointer over its row or tile: the face looks toward it (BotMark's hover gaze).
  const gazing = !!pointer && face.follows;
  useEffect(() => {
    player.gaze(gazing && pointer ? gazeFromPointer({ left: 0, top: 0, width: face.size, height: face.size }, pointer, 0.5) : null);
  }, [player, gazing, pointer?.x, pointer?.y, face.size]);
  // Each frame as it changes, while the face moves. A face at rest is not watched: reading its
  // drawing back every frame, for every face on screen, kept the page working for nothing.
  const moving = useRef({ playing, gazing });
  moving.current = { playing, gazing };
  const wake = useRef(() => {});
  useEffect(() => {
    const across = faceCanvas(face.size);
    let frame = 0,
      last = "",
      live = false,
      changed = 0;
    const send = (svg: string | null) => void shell.request({ action: "face.frame", key: face.key, svg, canvas: across }).catch(() => {});
    const look = () => {
      frame = 0;
      const svg = canvas.current?.innerHTML ?? "";
      const now = performance.now();
      const asked = moving.current.playing || moving.current.gazing;
      if (svg !== last) {
        last = svg;
        changed = now;
        if (asked || live) {
          live = true;
          send(svg);
        }
      } else if (live && !asked && now - changed > QUIET_MS) {
        live = false;
        send(null);
      }
      // Still, and said so: nothing to look at until it is asked to move again (`wake`).
      if (asked || live) frame = requestAnimationFrame(look);
    };
    wake.current = () => {
      if (frame === 0) frame = requestAnimationFrame(look);
    };
    wake.current();
    return () => {
      wake.current = () => {};
      cancelAnimationFrame(frame);
      if (live) send(null);
    };
  }, [face.key, face.size]);
  useEffect(() => {
    if (playing || gazing) wake.current();
  }, [playing, gazing]);
  return (
    <span ref={host} className="face-host" style={{ width: face.size, height: face.size }}>
      <span ref={canvas} style={{ display: "block", width: faceCanvas(face.size), height: faceCanvas(face.size) }} />
    </span>
  );
}

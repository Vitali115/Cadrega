import { memo, useEffect, useRef, useState, type RefObject } from "react";
import { Cell, type Client } from "@cadrega/client";
import { botColor, botShape, type BotColor, type BotProfile, type BotShape, type Conversation } from "@cadrega/contracts";
import { useCell } from "../ui";
import { BotAvatar3d, type BotAvatar3dHandle, type BotAvatarState } from "./BotAvatar3d";
import { attachHoverGaze } from "./cubo";
import { useBotAvatarState } from "./botState";

/** Where a Bot's photo is read from: the client's attachments, set once by the app. */
export const photoURL = new Cell<((id: string) => string | undefined) | null>(null);

export type MarkLook = { shape: BotShape | string; color: BotColor | string; photo?: string };

export const lookOf = (bot: Pick<BotProfile, "shape" | "color"> & { photo?: string }): MarkLook => ({
  shape: bot.shape,
  color: bot.color,
  photo: bot.photo,
});

/** Keep the inset used by existing sidebar and picker layouts. */
export const boxFor = (body: number) => Math.round(body / 0.92);

/** A photo or the Bot Cubo. Live faces respond to activity and pointer movement. */
export const BotMark = memo(function BotMark({
  look,
  size,
  state = "idle",
  live = false,
  follow = false,
  hover,
  paused = false,
  seed,
  photoSrc,
}: {
  look: MarkLook;
  size: number;
  state?: BotAvatarState;
  live?: boolean;
  follow?: boolean;
  hover?: RefObject<HTMLElement | null>;
  paused?: boolean;
  seed?: string;
  /** Optional explicit photo URL (e.g. resolved from another Computer's attachmentURL); falls back to shape & colour on error. */
  photoSrc?: string | null;
}) {
  const url = useCell(photoURL);
  const resolved = photoSrc !== undefined ? (photoSrc || undefined) : (look.photo ? url?.(look.photo) : undefined);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const src = resolved && failedSrc !== resolved ? resolved : undefined;
  const avatar = useRef<BotAvatar3dHandle>(null);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const container = hover?.current;
    if (!container || src) return;
    return attachHoverGaze(container, () => box.current, (gaze) => avatar.current?.gaze(gaze));
  }, [hover, src]);
  if (src)
    return (
      <img
        className="bot-mark-photo"
        src={src}
        alt=""
        width={size}
        height={size}
        draggable={false}
        style={{ width: size, height: size }}
        onError={() => setFailedSrc(src)}
      />
    );
  const still = !live && !follow && !hover && state === "idle";
  const shape = botShape(look.shape);
  return (
    <span ref={box} className="bot-mark" style={{ width: size, height: size }}>
      <BotAvatar3d
        ref={avatar}
        shape={shape}
        color={botColor(look.color)}
        size={size}
        state={state}
        still={still}
        followPointer={follow}
        animateIdle={live}
        paused={paused}
        seed={seed}
      />
    </span>
  );
});

/** A Bot's face that shows what it is doing (its turn, its tools, its messages). */
export function BotLive({
  client,
  conversation: c,
  size,
  paused,
  hover,
}: {
  client: Client;
  conversation: Conversation;
  size: number;
  paused?: boolean;
  hover?: RefObject<HTMLElement | null>;
}) {
  const state = useBotAvatarState(client, c);
  return <BotMark look={lookOf(c.bot!)} size={size} state={state} paused={paused} hover={hover} seed={c.id} />;
}

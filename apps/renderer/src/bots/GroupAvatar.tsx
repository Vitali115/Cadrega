import { useId } from "react";
import { botColor, botShape, type Conversation } from "@cadrega/contracts";
import { ProviderMark } from "../ModelPicker";
import { avatarLook, stillSvg } from "./cubo";

/** The person, wherever the Bots show who is in a chat. */
export const PERSON = { initials: "EV" } as const;

/** The person's face: a dark disc with their initials, as in the reference. */
export function PersonAvatar({ size }: { size: number }) {
  return (
    <span
      className="bot-person"
      style={{ width: size, height: size, fontSize: Math.max(5, Math.round(size * 0.36 * 10) / 10) }}
      aria-hidden="true"
    >
      {PERSON.initials}
    </span>
  );
}

/** A chat that is not a Bot: its provider's mark on a disc the size of a Bot's body. */
export function ChatFace({ provider, size }: { provider: string; size: number }) {
  return (
    <span className={`bot-chat-face provider-${provider}`} style={{ width: size, height: size }} aria-hidden="true">
      <ProviderMark provider={provider} />
    </span>
  );
}

type Disc = { x: number; y: number; d: number };

/** Grok Bot's cluster (`vFe`): one, two, three or four discs in a square frame. */
function layout(count: number, f: number): Disc[] {
  if (count <= 1) return [{ x: 0, y: 0, d: f }];
  if (count === 2) {
    const d = (2 * f) / 3;
    return [
      { x: 0, y: 0, d },
      { x: f / 3, y: f / 3, d },
    ];
  }
  const d = (5 * f) / 9,
    r = f - d;
  return count === 3
    ? [
        { x: r / 2, y: 0, d },
        { x: 0, y: r, d },
        { x: r, y: r, d },
      ]
    : [
        { x: 0, y: 0, d },
        { x: r, y: 0, d },
        { x: 0, y: r, d },
        { x: r, y: r, d },
      ];
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/**
 * A group's face (Grok Bot's group mark): you first, then its Bots, four at
 * most. Later discs sit on top, and each earlier disc is cut where a later one
 * overlaps it, along the later one's outline grown by a gap of 2/36 of the
 * frame, so the faces read apart on any background.
 */
export function GroupAvatar({
  conversations,
  members,
  size,
}: {
  conversations: Conversation[];
  members: string[];
  /** The frame's side. */
  size: number;
}) {
  const uid = `ga${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const bots = members.flatMap((id) => {
    const c = conversations.find((x) => x.id === id);
    return c?.bot && !c.group ? [c] : [];
  });
  type Face = { kind: "person" } | { kind: "bot"; c: Conversation };
  const faces: Face[] = [{ kind: "person" } as Face, ...bots.map((c): Face => ({ kind: "bot", c }))].slice(0, 4);
  const discs = layout(faces.length, size);
  const gap = (2 * size) / 36;
  const draw = (i: number, cut = false) => {
    const face = faces[i]!,
      at = discs[i]!;
    if (face.kind === "person") {
      const r = at.d / 2;
      return cut ? (
        <circle cx={r2(at.x + r)} cy={r2(at.y + r)} r={r2(r)} />
      ) : (
        <g className="bot-group-person">
          <circle cx={r2(at.x + r)} cy={r2(at.y + r)} r={r2(r - 0.25)} />
          <text
            x={r2(at.x + r)}
            y={r2(at.y + r)}
            dominantBaseline="central"
            textAnchor="middle"
            fontSize={r2((at.d * 14) / 36)}
          >
            {at.d >= 28 ? PERSON.initials : PERSON.initials[0]}
          </text>
        </g>
      );
    }
    const shape = botShape(face.c.bot!.shape);
    const look = avatarLook(shape, botColor(face.c.bot!.color));
    // Each disc its own ids: the same face twice in a group is drawn twice.
    const markup = stillSvg({ shape, size: r2(at.d), ink: look.ink, eyes: look.eyes, id: `${uid}-${cut ? "c" : "f"}${i}` }).replace(
      "<svg ",
      `<svg x="${r2(at.x)}" y="${r2(at.y)}" `,
    );
    return <g dangerouslySetInnerHTML={{ __html: markup }} />;
  };
  return (
    <svg
      className="bot-group-mark"
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      overflow="visible"
      aria-hidden="true"
    >
      <defs>
        <filter id={`${uid}-cut`} x="-20%" y="-20%" width="140%" height="140%">
          <feMorphology in="SourceAlpha" operator="dilate" radius={r2(gap)} result="grown" />
          <feFlood floodColor="#000" />
          <feComposite in2="grown" operator="in" />
        </filter>
        {faces.map((_, i) =>
          i < faces.length - 1 ? (
            <mask key={i} id={`${uid}-m${i}`} maskUnits="userSpaceOnUse" x={-gap} y={-gap} width={size + 2 * gap} height={size + 2 * gap}>
              <rect x={-gap} y={-gap} width={size + 2 * gap} height={size + 2 * gap} fill="#fff" />
              {faces.slice(i + 1).map((__, k) => (
                <g key={k} filter={`url(#${uid}-cut)`}>
                  {draw(i + 1 + k, true)}
                </g>
              ))}
            </mask>
          ) : null,
        )}
      </defs>
      {faces.map((_, i) => (
        <g key={i} mask={i < faces.length - 1 ? `url(#${uid}-m${i})` : undefined}>
          {draw(i)}
        </g>
      ))}
    </svg>
  );
}

import { useRef, type CSSProperties, type ReactNode } from "react";
import type { SegnoLife, SegnoSender, SegnoSeverity } from "./types";
import { badgeOf, ringOffset } from "./words";

/**
 * The mark of «Segno»: who speaks, alone in its 28 px circle. A provider's logo, Orchestra's
 * circle or one of Cadrega's own marks, all in the text's colour; in its corner a badge only for
 * what failed (×) and for what waits for an answer (?); round it a thin ring that empties with the
 * time left.
 *
 * The paths are copied here, as the island copies Orchestra's (parts.tsx `BEAT_PATHS`): the
 * capsule's page loads neither the model picker nor its styles. marks.test.tsx holds them equal
 * to their sources (ModelPicker.tsx `ProviderMark`, OrchestraMark.tsx `ORCHESTRA_PATHS.circle`).
 */

/** Provider logos on a 24 grid, filled with the current colour. */
export const PROVIDER_LOGOS: Record<string, string> = {
  claude:
    "M20.998 10.949H24v3.102h-3v3.028h-1.487V20H18v-2.921h-1.487V20H15v-2.921H9V20H7.488v-2.921H6V20H4.487v-2.921H3V14.05H0V10.95h3V5h17.998v5.949zM6 10.949h1.488V8.102H6v2.847zm10.51 0H18V8.102h-1.49v2.847z",
  codex:
    "M9.064 3.344a4.578 4.578 0 012.285-.312c1 .115 1.891.54 2.673 1.275.01.01.024.017.037.021a.09.09 0 00.043 0 4.55 4.55 0 013.046.275l.047.022.116.057a4.581 4.581 0 012.188 2.399c.209.51.313 1.041.315 1.595a4.24 4.24 0 01-.134 1.223.123.123 0 00.03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 01-2.201 1.388.123.123 0 00-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.107.107 0 00-.105-.024c-.388.125-.78.143-1.204.138a4.441 4.441 0 01-1.945-.466 4.544 4.544 0 01-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.81 5.81 0 01-.37-.961 4.582 4.582 0 01-.014-2.298.124.124 0 00.006-.056.085.085 0 00-.027-.048 4.467 4.467 0 01-1.034-1.651 3.896 3.896 0 01-.251-1.192 5.189 5.189 0 01.141-1.6c.337-1.112.982-1.985 1.933-2.618.212-.141.413-.251.601-.33.215-.089.43-.164.646-.227a.098.098 0 00.065-.066 4.51 4.51 0 01.829-1.615 4.535 4.535 0 011.837-1.388zm3.482 10.565a.637.637 0 000 1.272h3.636a.637.637 0 100-1.272h-3.636zM8.462 9.23a.637.637 0 00-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 101.095.649l1.454-2.455a.636.636 0 00.005-.64L8.462 9.23z",
  grok: "M9.26905 15.284L17.2479 9.36086C17.6391 9.07047 18.1981 9.18374 18.3845 9.63478C19.3655 12.0135 18.9272 14.8721 16.9755 16.8349C15.0238 18.7976 12.3082 19.228 9.8261 18.2477L7.1146 19.5102C11.0037 22.1834 15.7263 21.5223 18.6774 18.5525C21.0182 16.1985 21.7432 12.9897 21.0653 10.0961L21.0714 10.1023C20.0884 5.85143 21.3131 4.15233 23.8218 0.677913C23.8812 0.595532 23.9406 0.513151 24 0.428711L20.6987 3.74866V3.73836L9.267 15.2861M7.62249 16.7237C4.83113 14.0422 5.3124 9.89222 7.69417 7.49905C9.45541 5.72786 12.341 5.00497 14.86 6.06768L17.5653 4.81138C17.0779 4.45714 16.4533 4.07613 15.7365 3.80839C12.4966 2.46764 8.6178 3.13492 5.98413 5.78141C3.45081 8.32904 2.65415 12.2463 4.02219 15.5889C5.04412 18.0871 3.36889 19.8541 1.68137 21.6377C1.08337 22.2699 0.483318 22.9022 0 23.5716L7.62045 16.7257",
  antigravity: "M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z",
  // Muse's handwritten «m» (Meta's Muse mark on the 24 grid): one filled path, as the picker draws it.
  meta: "M5.910168 3.869136C6.77676 3.869136 7.396488 4.545792 7.396488 5.607432C7.39644 6.668832 7.22532 7.62636 6.9414 9.659184C6.737832 11.083512 6.3888 13.258032 6.243168 14.162112C6.522768 13.62756 7.177776 12.378168 7.293936 12.143568C8.665944 9.37464 10.095768 6.901056 10.507824 6.246096C11.054256 5.37168 11.53488 5.021496 12.278328 5.021496C12.66444 5.02152 13.123824 5.216568 13.35156 5.47656C13.660272 5.82948 13.724616 6.398448 13.713864 7.01856C13.697712 7.969752 13.574376 9.486336 13.405272 11.176752C13.329984 11.929368 13.18476 13.465584 13.086912 14.496096C13.965192 12.924768 15.590616 10.034616 16.246104 9.025392C16.817448 8.145648 17.39184 7.579128 18.164064 7.579104C18.83028 7.579104 19.651416 8.049984 19.602528 9.301752C19.530576 11.149344 19.264152 15.173568 19.142568 16.979496C19.959888 15.789912 21.033048 14.029032 21.435552 13.367184C21.842496 12.69792 22.26 12.157008 22.893552 12.138672C23.543688 12.11988 23.97912 12.56184 23.999016 13.244136C24.01872 13.926648 23.61204 14.694144 23.072256 15.56544C22.486488 16.510968 21.830904 17.522952 21.033192 18.467784C20.235552 19.412544 19.502496 20.130768 18.383784 20.130864C17.381832 20.130864 16.676856 19.465032 16.62792 18.246096C16.602432 17.60736 16.723296 16.23372 16.814448 15.160152C16.92 13.917 17.04756 12.716664 17.13672 11.922864C16.256088 13.535496 14.402424 16.912224 13.568352 18.230472C12.752232 19.520136 12.354576 19.974456 11.493168 19.9746C10.631448 19.9746 10.253424 19.353984 10.241208 18.419928C10.227408 17.40684 10.988448 11.323704 11.246088 9.29688C10.828392 10.190784 9.80136 12.385344 9.157224 13.69044C8.534088 14.95332 7.48896 17.135472 6.730464 18.392568C6.184032 19.298256 5.570208 19.974552 4.660152 19.9746C3.750048 19.9746 3.236328 19.362816 3.236328 18.378912C3.236328 17.395056 3.521184 15.755808 3.82716 13.722648C3.980136 12.738744 4.154592 11.667192 4.35156 10.530264C4.495776 9.70752 4.746336 8.260056 4.900392 7.371096C4.20048 8.460936 2.940864 10.422672 2.557608 11.013672C2.1314712 11.670984 1.7489928 12.15024 1.1152344 12.150384C0.415896 12.150384 0.00012789624 11.604528 0 10.970712C0 10.336872 0.3223752 9.848256 0.8457024 8.988288C1.5177672 7.88316 2.725872 6.3768 3.387696 5.585928C4.167744 4.653888 4.947336 3.869256 5.910168 3.869136Z",
  cursor: "m12 2 10 5v10l-10 5-10-5V7Z",
  // Mistral's pixel «M»: its logo's seven columns and five rows on a 3-unit lattice, a rectangle a
  // run. Its two windows and the gap between its feet are left out, so no even-odd rule is needed.
  mistral: "M4.5 4.5h3v3h-3Zm12 0h3v3h-3ZM4.5 7.5h6v3h-6Zm9 0h6v3h-6ZM4.5 10.5h15v3h-15ZM4.5 13.5h3v3h-3Zm6 0h3v3h-3Zm6 0h3v3h-3ZM1.5 16.5h9v3h-9Zm12 0h9v3h-9Z",
};
/** Claude's and Codex's logos have holes: their paths fill by the even-odd rule. */
const EVEN_ODD = new Set(["claude"]);
/**
 * OpenCode's monolith as the picker draws it, in two paths of the current colour: the recessed
 * block at OPENCODE_BLOCK, then the frame whose window is a hole by the even-odd rule. One path
 * of both would fill the window by that rule and lose the frame.
 */
export const OPENCODE_LOGO = { block: "M8 10h8v8H8Z", frame: "M20 22H4V2h16v20ZM16 6H8v12h8V6Z" } as const;
export const OPENCODE_BLOCK = 0.38;
/** Orchestra is always its circle here: no variants drawn inside it, the words say its state. */
export const ORCHESTRA_CIRCLE = "M12 3c4.97 0 9 4.03 9 9s-4.03 9-9 9-9-4.03-9-9 4.03-9 9-9";

const line = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" } as const;

/** Names a provider goes by elsewhere, to the logo it draws. */
const ALIASES: Record<string, string> = { gemini: "antigravity", google: "antigravity", openai: "codex", chatgpt: "codex", anthropic: "claude", xai: "grok", muse: "meta", vibe: "mistral", mistralai: "mistral" };

function glyph(sender: SegnoSender): ReactNode {
  if (sender.kind === "provider") {
    const id = ALIASES[sender.provider] ?? sender.provider;
    if (id === "opencode")
      return (
        <>
          <path d={OPENCODE_LOGO.block} fill="currentColor" fillOpacity={OPENCODE_BLOCK} />
          <path d={OPENCODE_LOGO.frame} fill="currentColor" fillRule="evenodd" clipRule="evenodd" />
        </>
      );
    const d = PROVIDER_LOGOS[id];
    if (d) return <path d={d} fill="currentColor" {...(EVEN_ODD.has(id) ? { fillRule: "evenodd" as const, clipRule: "evenodd" as const } : {})} />;
    // A provider with no logo here speaks as Cadrega.
    return glyph({ kind: "cadrega" });
  }
  if (sender.kind === "orchestra") return <path d={ORCHESTRA_CIRCLE} {...line} />;
  if (sender.kind === "usage")
    return (
      <>
        <path d="M6.2 17.8a8.2 8.2 0 1 1 11.6 0" {...line} opacity={0.3} />
        <path d="M6.2 17.8a8.2 8.2 0 1 1 11.6 0" {...line} pathLength={100} strokeDasharray="78 100" />
        <circle cx={12} cy={12} r={1.5} fill="currentColor" />
      </>
    );
  if (sender.kind === "connect")
    return (
      <>
        <rect x={3} y={5} width={11} height={8} rx={2} {...line} />
        <rect x={10} y={11} width={11} height={8} rx={2} {...line} />
      </>
    );
  if (sender.kind === "reminder") return <path d="M7 4h10v16l-5-3.6L7 20Z" {...line} />;
  return (
    <>
      <rect x={4} y={4} width={16} height={16} rx={5} {...line} />
      <path d="M8.6 12.3l2.4 2.4 4.6-5" {...line} />
    </>
  );
}

/** Who speaks, as a glyph in the current colour. */
export function SenderGlyph({ sender, size = 15 }: { sender: SegnoSender; size?: number }) {
  return (
    <svg className="sg-glyph" data-sender={sender.kind === "provider" ? sender.provider : sender.kind} viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      {glyph(sender)}
    </svg>
  );
}

/** The badge's own drawing, on a 12 grid: a cross, a question mark. */
const BADGES = {
  error: <path d="M3.9 3.9l4.2 4.2M8.1 3.9 3.9 8.1" />,
  ask: (
    <>
      <path d="M4.4 4.6a1.7 1.7 0 0 1 3.3.5c0 1.1-1.6 1.2-1.6 2.2" />
      <circle cx={6.1} cy={9} r={0.5} fill="currentColor" />
    </>
  ),
} as const;

/**
 * The ring that empties with the time left. It is one CSS animation, set where the time stands
 * (a negative delay) and paused while time stands still: nothing is computed frame by frame. A
 * change of the time left (renewed, held, resumed) starts it again from there.
 */
export function SegnoRing({ life }: { life: SegnoLife }) {
  const total = Math.max(1, life.totalMs),
    left = Math.max(0, Math.min(total, life.leftMs));
  const style = {
    animationDuration: `${total}ms`,
    // Ten steps a second: a ring this thin needs no more, and nothing is painted in between.
    animationTimingFunction: `steps(${Math.max(1, Math.round(total / 100))}, end)`,
    animationDelay: `${left - total}ms`,
    animationPlayState: life.running ? "running" : "paused",
    // Where it stands, for a page that draws no animation (reduced motion, a still picture).
    strokeDashoffset: ringOffset(left, total),
  } as CSSProperties;
  return (
    <svg className="sg-ring" viewBox="0 0 28 28" aria-hidden="true">
      <circle key={`${total}:${Math.round(left)}:${life.running}`} cx={14} cy={14} r={12.75} pathLength={100} style={style} />
    </svg>
  );
}

/**
 * The mark: the sender's glyph, the badge its severity asks for, and the ring when it has a time
 * to leave by. `bump` restarts a short pulse when it changes (a count updated in place).
 */
export function SegnoMark({ sender, severity = "info", life, bump }: { sender: SegnoSender; severity?: SegnoSeverity; life?: SegnoLife | null; bump?: string | number }) {
  const badge = badgeOf(severity);
  // As it arrives it does not pulse: only a change after that does.
  const first = useRef(bump);
  return (
    <span className="sg-mark" key={bump} data-bump={bump !== first.current ? "" : undefined}>
      {life && <SegnoRing life={life} />}
      <SenderGlyph sender={sender} />
      {badge && (
        <span className="sg-badge" data-badge={badge}>
          <svg viewBox="0 0 12 12" width={11} height={11} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {BADGES[badge]}
          </svg>
        </span>
      )}
    </span>
  );
}

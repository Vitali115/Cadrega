import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Conversation } from "@cadrega/contracts";
import { Icon } from "../ui";
import { BotMark, lookOf } from "./BotMark";
import { GroupAvatar } from "./GroupAvatar";
import { useT } from "../i18n";

/** After the panel closes, the chevron waits this long, as Grok Bot's does. */
const SETTLE = 300;
/** The pill follows the chat's centre when the panel resizes it. */
const FLIP = { duration: 400, easing: "cubic-bezier(0.2, 0, 0, 1)" };

/**
 * The Bot's name at the top centre of its chat (Grok Bot's chat header
 * "island"): its face and name in a round pill; hovering it tints it and
 * slides a chevron in, unless the panel is open; a click opens the panel.
 */
export function BotPill({
  conversation: c,
  conversations,
  open,
  onToggle,
}: {
  conversation: Conversation;
  conversations: Conversation[];
  open: boolean;
  onToggle(): void;
}) {
  const t = useT();
  const [settling, setSettling] = useState(false);
  const was = useRef(open);
  useEffect(() => {
    if (was.current && !open) {
      setSettling(true);
      const t = setTimeout(() => setSettling(false), SETTLE);
      was.current = open;
      return () => clearTimeout(t);
    }
    was.current = open;
  }, [open]);
  const ref = useRef<HTMLButtonElement>(null);
  const left = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const parent = el.parentElement!;
    const observer = new ResizeObserver(() => {
      const now = el.getBoundingClientRect().left;
      const before = left.current;
      left.current = now;
      if (before === null || Math.abs(before - now) < 1 || window.matchMedia("(prefers-reduced-motion: reduce)").matches)
        return;
      el.animate([{ transform: `translateX(${before - now}px)` }, { transform: "none" }], FLIP);
    });
    observer.observe(parent);
    return () => observer.disconnect();
  }, []);
  const name = c.bot!.name || c.title;
  return (
    <button
      ref={ref}
      type="button"
      className={`bp-pill ${c.group ? "is-group" : ""} ${open || settling ? "no-reveal" : ""}`}
      aria-label={t("bots.pill.viewDetails")}
      aria-expanded={open}
      aria-controls="bot-panel"
      title={name}
      onClick={onToggle}
    >
      <span className="bp-pill-face" aria-hidden="true">
        {c.group ? (
          <GroupAvatar conversations={conversations} members={c.group.members} size={24} />
        ) : (
          <BotMark look={lookOf(c.bot!)} size={24} />
        )}
      </span>
      <span className="bp-pill-name">{name}</span>
      <span className="bp-pill-chevron" aria-hidden="true">
        <Icon name="chevronRight" />
      </span>
    </button>
  );
}

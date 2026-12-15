import type { Client } from "@cadrega/client";
import { useConversation } from "../ui";
import { BotMark, boxFor, lookOf } from "./BotMark";
import { ChatFace } from "./GroupAvatar";
import { botColor, botShape } from "@cadrega/contracts";
import { BOT_TEXT, isLight, paletteHue } from "./palette";
import { useT } from "../i18n";

/**
 * In a group, who speaks (reference photo of 2026-09-26): the name in the
 * Bot's colour above the first bubble of a run, its face beside the last one.
 */
export function Post({
  author,
  first,
  last,
  client,
  children,
}: {
  author: string;
  first: boolean;
  last: boolean;
  client: Client;
  children: React.ReactNode;
}) {
  const t = useT();
  const c = useConversation(client, author);
  return (
    <div className={`bot-post ${last ? "is-last" : ""}`}>
      {first && (
        <div className="bot-post-name" style={{ color: c?.bot ? nameColor(c.bot.color, c.bot.shape) : undefined }}>
          {c?.bot?.name || c?.title || t("bots.fallbackBot")}
        </div>
      )}
      <div className="bot-post-row">
        <span className="bot-post-face">
          {last &&
            (c?.bot ? (
              <BotMark look={lookOf(c.bot)} size={boxFor(23)} />
            ) : c ? (
              <ChatFace provider={c.provider} size={21} />
            ) : null)}
        </span>
        {children}
      </div>
    </div>
  );
}
/** A Bot's colour as text (Grok Bot's text tones); black reads as text, gray as muted text. */
const nameColor = (color: string, shape: string) => {
  const c = paletteHue(botShape(shape), botColor(color));
  return c === "black" ? "var(--text)" : c === "gray" ? "var(--muted)" : BOT_TEXT[isLight() ? "light" : "dark"][c];
};

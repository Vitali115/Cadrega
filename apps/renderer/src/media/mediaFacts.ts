import type { ChatMedia } from "@cadrega/contracts";
import type { GalleryInfo } from "../gallery/types";
import { intlLocale, t, tPlural } from "../i18n";
import { mine } from "./chatMedia";

/** What an image of the chat is, in the info panel's card: who brought it and what the agent did. */
export const kindLabel = (m: ChatMedia) =>
  m.origin === "user"
    ? t("media.facts.kind.user")
    : m.action === "read"
      ? t("media.facts.kind.read")
      : m.action === "created"
        ? t("media.facts.kind.screenshot")
        : t("media.facts.kind.generated");

const decimal = (n: number) => n.toLocaleString(intlLocale(), { maximumFractionDigits: 1 });

/** «5 MP», with one decimal under 1 MP («0,3 MP»); nothing without a size. */
export function megapixels(width?: number, height?: number) {
  if (!width || !height) return undefined;
  const mp = (width * height) / 1_000_000;
  return mp >= 1 ? `${Math.round(mp)} MP` : `${decimal(Math.max(0.1, Math.round(mp * 10) / 10))} MP`;
}

/** «330 KB», «1,2 MB», as the Finder counts (1000 bytes to a KB); nothing for an empty size. */
export function fileSize(bytes: number) {
  if (!(bytes > 0)) return undefined;
  if (bytes < 1000) return tPlural("media.facts.bytes", bytes);
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  if (bytes < 1_000_000_000) return `${decimal(Math.round(bytes / 100_000) / 10)} MB`;
  return `${decimal(Math.round(bytes / 100_000_000) / 10)} GB`;
}

/** «PNG», «JPEG», «GIF», «WEBP»: the format from its type. */
export const formatBadge = (type: string) => /^image\/([\w.+-]+)$/.exec(type)?.[1]?.toUpperCase();

/**
 * What the info panel says of an image of the chat: only what `ChatMedia` knows (no prompt, no
 * model: the list does not carry them).
 */
export function mediaInfo(m: ChatMedia): GalleryInfo {
  return {
    name: m.name,
    kind: kindLabel(m),
    detail: mine(m) && m.seen ? t("media.facts.alsoReadByAgent") : undefined,
    when: m.createdAt,
    facts: [
      megapixels(m.width, m.height),
      m.width && m.height ? `${m.width} × ${m.height}` : undefined,
      fileSize(m.size),
    ].filter((f): f is string => !!f),
    badge: formatBadge(m.type),
    rows: [{ label: t("media.facts.origin"), value: mine(m) ? t("media.facts.originYou") : t("media.facts.originAgent") }],
  };
}

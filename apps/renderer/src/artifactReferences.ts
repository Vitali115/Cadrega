import {
  artifactReferenceKey,
  dedupeArtifactReferences,
  MAX_ARTIFACT_ATTACHMENTS,
  sameArtifactReference,
  WIDGET_STILL_MAX_WIDTH,
  type ArtifactReference,
} from "@cadrega/contracts";
import type { ChatReference } from "@cadrega/contracts";
import { REMOTE_DROP_REFUSED, sameChatReference } from "./chatReferences";
import { subscribeLocale, t, tPlural } from "./i18n";

export { artifactReferenceKey, dedupeArtifactReferences, MAX_ARTIFACT_ATTACHMENTS, sameArtifactReference };

/**
 * Artefatti v3, the renderer's side of an artifact attached to a message (artifact-references.ts):
 * a draft's chips, a drop's verdict, and how a chip names what it points to. The same pointer goes
 * from the chip to the sent message, through the queue, an edit, the stash and a restore.
 */

/** Shown when a message already carries MAX_ARTIFACT_ATTACHMENTS artifacts. */
export let MAX_ARTIFACTS_REACHED = t("artifacts.ref.maxReached", { count: MAX_ARTIFACT_ATTACHMENTS });
/** What the composer says while an artifact is over it. */
export let ARTIFACT_DROP_HINT = t("artifacts.ref.dropHint");

subscribeLocale(() => {
  MAX_ARTIFACTS_REACHED = t("artifacts.ref.maxReached", { count: MAX_ARTIFACT_ATTACHMENTS });
  ARTIFACT_DROP_HINT = t("artifacts.ref.dropHint");
});

/** What kind of thing a chip points to, in the person's words. */
export function artifactKindLabel(ref: ArtifactReference): string {
  switch (ref.kind) {
    case "page":
      return t("artifacts.kind.page");
    case "canvas":
      return ref.boardId ? t("artifacts.kind.board") : t("artifacts.kind.canvas");
    case "widget":
      return ref.visualKind === "board" ? t("artifacts.kind.board") : t("artifacts.kind.widget");
    case "media":
      return t("artifacts.kind.media");
  }
}

/** The chip's glyph (an `Icon` name, ui.tsx). */
export function artifactGlyph(ref: ArtifactReference): string {
  switch (ref.kind) {
    case "page":
      return "codexPage";
    case "canvas":
      return ref.boardId ? "cxArtboard" : "codexCanvas";
    case "widget":
      return "codexWidget";
    case "media":
      return "image";
  }
}

/** The chip's words: the title, a board's own after its canvas's. */
export function artifactTitle(ref: ArtifactReference): string {
  switch (ref.kind) {
    case "media":
      return ref.name || t("artifacts.kind.media");
    case "canvas": {
      const canvas = ref.title || t("artifacts.kind.canvas");
      return ref.boardId ? `${ref.boardTitle || t("artifacts.kind.board")} · ${canvas}` : canvas;
    }
    case "page":
      return ref.title || t("artifacts.untitled.page");
    case "widget":
      return ref.title || t("artifacts.kind.widget");
  }
}

/** The longest title, name or board title a reference carries, in UTF-16 units (artifact-references.ts `TITLE`). */
export const REFERENCE_WORDS_MAX = 500;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * Text every reader takes: a lone surrogate (half an emoji) becomes U+FFFD. The page's JSON parser
 * and zod accept one, the native shell's serde_json refuses it, and with it a whole drop or a whole
 * queued row.
 */
export const wellFormed = (text: string) => text.replace(LONE_SURROGATE, "\uFFFD");

/** Well formed and at most `max` UTF-16 units, cut between two characters, never inside one. */
export function clipWords(text: string, max = REFERENCE_WORDS_MAX) {
  const whole = wellFormed(text);
  if (whole.length <= max) return whole;
  const last = whole.charCodeAt(max - 1);
  return whole.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/**
 * A reference whose every string is well formed, its title, name and board title cut to size on a
 * character's boundary: what is attached, dragged, sent, queued or stashed.
 */
export function wellFormedReference<T extends ArtifactReference>(ref: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(ref)) out[key] = typeof value !== "string" ? value : key === "title" || key === "name" || key === "boardTitle" ? clipWords(value) : wellFormed(value);
  if (ref.kind === "widget") {
    // The width a widget was shown at, as the core takes it: wider than a still is made at is refused.
    const width = widgetWidth(ref.width);
    if (width === undefined) delete out.width;
    else out.width = width;
  }
  return out as T;
}

/**
 * The width a widget reference carries: a positive whole number at most WIDGET_STILL_MAX_WIDTH (the
 * core refuses a reference wider than a still is made at), nothing when it is not a width at all.
 */
export function widgetWidth(width: unknown): number | undefined {
  if (typeof width !== "number" || !Number.isFinite(width) || width <= 0) return undefined;
  return Math.min(width, WIDGET_STILL_MAX_WIDTH);
}

/** Each artifact once by its key, in order, at most MAX_ARTIFACT_ATTACHMENTS, every string well formed. */
export function mergeDraftArtifacts(current: readonly ArtifactReference[] | undefined, more: readonly ArtifactReference[] | undefined): ArtifactReference[] {
  return dedupeArtifactReferences([...(current ?? []), ...(more ?? [])].map(wellFormedReference));
}

/** Removes ONLY the artifact with the target's key. */
export function removeDraftArtifact(current: readonly ArtifactReference[] | undefined, target: ArtifactReference): ArtifactReference[] {
  return (current ?? []).filter((ref) => !sameArtifactReference(ref, target));
}

export type ArtifactDropVerdict = { kind: "ignore" } | { kind: "duplicate" } | { kind: "refuse"; words: string } | { kind: "attach"; artifacts: ArtifactReference[] };

/**
 * A dropped artifact on a composer: attached on a composer of this Mac; refused in the chat drag's
 * words on another Computer's page (the core and the Connect door refuse it there too); nothing
 * on Immagini's composer, which drafts pictures, not messages.
 */
export function judgeArtifactDrop(input: { ref: ArtifactReference | null; current?: readonly ArtifactReference[]; imagine?: boolean; remote: boolean }): ArtifactDropVerdict {
  const { ref, current, imagine, remote } = input;
  if (!ref || imagine) return { kind: "ignore" };
  if (remote) return { kind: "refuse", words: REMOTE_DROP_REFUSED };
  if ((current ?? []).some((c) => sameArtifactReference(c, ref))) return { kind: "duplicate" };
  if ((current?.length ?? 0) >= MAX_ARTIFACT_ATTACHMENTS) return { kind: "refuse", words: t("artifacts.ref.maxReached", { count: MAX_ARTIFACT_ATTACHMENTS }) };
  return { kind: "attach", artifacts: mergeDraftArtifacts(current, [ref]) };
}

/** The same lists, by key: whether a draft still shows what a send took. */
export const artifactKeys = (list: readonly ArtifactReference[] | undefined) => (list ?? []).map(artifactReferenceKey).join("\0");

/** How many of these would not fit in one message: each artifact once by its key, beyond the cap. */
export function artifactsOver(current: readonly ArtifactReference[] | undefined, more: readonly ArtifactReference[] | undefined) {
  const keys = new Set([...(current ?? []), ...(more ?? [])].map(artifactReferenceKey));
  return Math.max(0, keys.size - MAX_ARTIFACT_ATTACHMENTS);
}
/** Said when a message put back (a steer taken back, a fork) brings more artifacts than fit. */
export const artifactsLeftOut = (n: number) =>
  tPlural("artifacts.ref.leftOut", n, { max: MAX_ARTIFACT_ATTACHMENTS });

/**
 * What a draft keeps once a message went: the chats and artifacts attached after the send took its
 * snapshot (a drop while `conversation.create` and `run.start` ran), never the ones it sent.
 */
export function leftAfterSend(
  now: { chats?: readonly ChatReference[]; artifacts?: readonly ArtifactReference[] },
  sent: { chats?: readonly ChatReference[]; artifacts?: readonly ArtifactReference[] },
): { chats: ChatReference[]; artifacts: ArtifactReference[] } {
  return {
    chats: (now.chats ?? []).filter((chat) => !(sent.chats ?? []).some((s) => sameChatReference(s, chat))),
    artifacts: (now.artifacts ?? []).filter((ref) => !(sent.artifacts ?? []).some((s) => sameArtifactReference(s, ref))),
  };
}

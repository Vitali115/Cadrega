import type { Approval } from "@cadrega/contracts";
import { t } from "../../i18n";
import { consentShown, consentShownNow, fullRequest } from "../../pill/consent";
import { useIslandSlots } from "../parts";
import { segnoRender } from "../segno/layer";
import { PRIORITY, type ActivityAction, type ActivityContext, type ActivityInput } from "../types";

/**
 * The agent needs the person: a permission or a question waiting in a chat that
 * is not in front (the chat in front shows its own card). The rule for an
 * inline «Consenti» is the pill's, reused as it is (pill/consent.ts
 * `fullRequest`): only when the WHOLE request is plainly visible (240
 * characters and three lines at most, no invisible or bidirectional character,
 * the raw text). «Rifiuta» and «Consenti» are actions keyed by the approval's
 * id and text, pressed under the island's one rule (armed 500 ms after they are
 * drawn as they are, the pill's `useArming`; acting only while the same
 * occurrence shows the same). Otherwise only «Apri».
 *
 * Drawn as «Segno» (segno/layer.tsx). On the capsule «Consenti» is offered only beside the
 * request drawn whole in that same line: one line of `PILL_REQUEST_CHARS` at most; any longer and
 * the capsule offers «Apri», the card the request and its buttons.
 */
export interface AskData {
  ask: "permission" | "question";
  /** The approval's id: the key of the consent. */
  approvalId: string;
  conversationId: string;
  /** The chat's title. */
  chat: string;
  provider?: string;
  /** A started chat (Orchestra): its tree's mark. */
  orchestra?: boolean;
  /** What it wants, in a few words (the approval's title, or «Ti fa una domanda»). */
  title: string;
  /** The request exactly as the pill reads it. */
  request: { parts: { text: string; code: boolean }[]; whole: boolean; fits: boolean };
  /** A question's own words. */
  question?: string;
  /** The label of the allow option that would be used («Consenti»). */
  allowLabel?: string;
}

export interface AskHandlers {
  /** Allow once (only offered when the request fits). */
  onAllow?: () => void;
  onDeny?: () => void;
  /** Brings the chat to the front. */
  onOpen: () => void;
}

/** The text a consent stands for: what the person sees, joined as the pill joins it. */
export const askText = (d: Pick<AskData, "request">) => d.request.parts.map((p) => p.text).join("\n");

/** Where a consent is drawn, for `consentShown`: the island's row for that chat. */
const place = (d: AskData) => `notch:${d.conversationId}`;

/** An approval as the island's data, read by the pill's own rule. */
export function askFromApproval(
  approval: Pick<Approval, "id" | "title" | "detail" | "resource" | "questions" | "options">,
  chat: { id: string; title: string; provider?: string; orchestra?: boolean },
): AskData {
  const question = !!approval.questions?.length;
  const request = fullRequest(approval);
  const allow = approval.options?.find((o) => o.allow && o.scope === "once") ?? approval.options?.find((o) => o.allow);
  return {
    ask: question ? "question" : "permission",
    approvalId: approval.id,
    conversationId: chat.id,
    chat: chat.title,
    provider: chat.provider,
    orchestra: chat.orchestra,
    title: question ? t("island.ask.questionTitle") : approval.title,
    request,
    question: question ? approval.detail : undefined,
    allowLabel: allow?.label,
  };
}

/** Why only «Apri»: what the pill says in its tooltip, shorter. */
function why(d: AskData) {
  if (d.ask === "question") return null;
  if (!d.request.whole) return t("island.ask.whyLong");
  if (!d.request.fits) return t("island.ask.whyHiddenChars");
  return null;
}

/** Whether a permission may be allowed or refused right here: the pill's rule, whole and plain. */
const inline = (d: AskData, handlers: AskHandlers) => d.ask === "permission" && d.request.fits && !!handlers.onAllow;

/** The most a request may be to be drawn whole on the capsule's one line, beside its «Consenti». */
export const PILL_REQUEST_CHARS = 64;
/**
 * What the line needs beside the request itself, in px: the mark, a few letters of the chat's
 * name, the gaps, «Consenti», a «+N»; and a monospace letter's width at the line's 12 px. A
 * request that would not fit the column whole is not drawn on the line: the capsule offers «Apri».
 */
const LINE_REST_PX = 250;
const LETTER_PX = 7.3;
export const fitsLine = (text: string, room: number | undefined) => room === undefined || LINE_REST_PX + text.length * LETTER_PX <= room;

/**
 * The request on the capsule and the «Consenti» that answers it: only a permission that may be
 * answered here (`fits`, the pill's rule), in one line short enough to be read whole there.
 */
function onCapsule(ctx: ActivityContext<AskData>, room?: number) {
  const d = ctx.data;
  const allow = ctx.activity.actions?.find((a) => a.id === "allow" && !a.disabled);
  const text = askText(d);
  if (!allow || d.ask !== "permission" || !d.request.fits || !text || text.includes("\n") || text.length > PILL_REQUEST_CHARS || !fitsLine(text, room)) return null;
  // What the button may answer: this permission, as drawn (consent.ts `consentShown`).
  return { text, action: allow, shown: () => void consentShown(place(d), d.approvalId, text) };
}

/** The request in the card, exactly as the pill reads it: whole in its parts, or cut and only opened. */
function AskRequest({ ctx }: { ctx: ActivityContext<AskData> }) {
  const d = ctx.data;
  const text = askText(d);
  const { inSight = true } = useIslandSlots();
  // What «Rifiuta» and «Consenti» may answer: this permission, as drawn here.
  if (inSight && ctx.activity.actions?.some((a) => a.id === "allow")) consentShown(place(d), d.approvalId, text);
  if (d.ask === "question" || !text) return null;
  return d.request.whole ? (
    <div className="sg-request">
      {d.request.parts.map((part, i) => (part.code ? <code key={i} className="sg-code">{part.text}</code> : <p key={i} className="sg-detail">{part.text}</p>))}
    </div>
  ) : (
    <div className="sg-request is-cut">
      <code className="sg-code">{text}</code>
    </div>
  );
}

/**
 * A permission or a question as an activity: one per approval (pushing the same
 * approval again keeps it); the app removes it once answered anywhere.
 */
export function askActivity(d: AskData, handlers: AskHandlers): ActivityInput<AskData> {
  const here = inline(d, handlers);
  const text = askText(d);
  // What «Rifiuta» and «Consenti» stand for: this approval, with exactly this text.
  const key = `${d.approvalId}\u0000${text}`;
  const actions: ActivityAction[] = [
    { id: "open", label: t("common.open"), icon: "open", tone: here ? "default" : "primary", compact: true, key: d.approvalId, run: () => handlers.onOpen() },
    ...(d.ask === "question"
      ? [{ id: "answer", label: t("island.ask.openAndAnswer"), icon: "open", tone: "primary", key: d.approvalId, run: () => handlers.onOpen() } satisfies ActivityAction]
      : []),
    ...(here
      ? ([
          {
            id: "deny",
            label: t("island.ask.deny"),
            key,
            // Only the permission this button was drawn for, while it is still the one drawn there.
            run: () => {
              if (consentShownNow(place(d), d.approvalId, text)) handlers.onDeny?.();
            },
          },
          {
            id: "allow",
            label: d.allowLabel ?? t("island.ask.allow"),
            tone: "primary",
            key,
            run: () => {
              if (consentShownNow(place(d), d.approvalId, text)) handlers.onAllow?.();
            },
          },
        ] satisfies ActivityAction[])
      : []),
  ];
  return {
    id: `ask:${d.approvalId}`,
    kind: "ask",
    notificationTopic: "ask",
    priority: PRIORITY.blocking,
    label:
      d.ask === "question"
        ? t("island.ask.questionLabel", { chat: d.chat, title: d.title })
        : t("island.ask.permissionLabel", { chat: d.chat, title: d.title }),
    tone: "accent",
    data: d,
    actions,
    persistent: true,
    dismissible: false,
    rest: "minimal",
    alert: { ms: 6000, mode: "peek" },
    shape: "card",
    render: segnoRender<AskData>({
      inline: onCapsule,
      request: (ctx) => <AskRequest ctx={ctx} />,
      note: (ctx) => why(ctx.data),
      // «Apri e rispondi» opens the chat as «Apri» does: one of the two.
      cardActions: (_ctx, ordered) => (ordered.some((a) => a.id === "answer") ? ordered.filter((a) => a.id !== "open") : ordered),
    }),
  };
}

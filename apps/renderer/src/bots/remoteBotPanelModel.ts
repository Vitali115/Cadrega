import {
  BOT_HOME_ONLY,
  BOT_PHOTO_WORDS,
  BOT_READS_CHATS_SCOPES,
  BOT_REFUSALS,
  COMPUTER_ID,
  botColor,
  botHomeOnlyLine,
  botShape,
  type BotColor,
  type BotHomeOnly,
  type BotReadsChatsConsent,
  type BotRefusalCode,
  type BotSelection,
  type BotShape,
  type Conversation,
  type ModelSelection,
} from "@cadrega/contracts";
import { toBotSelection } from "./botCreateAttempt";
import { t } from "../i18n";

export type RemoteBotDisplay = "messages" | "final" | "full";

export const BOT_DISPLAY_OPTIONS: ReadonlyArray<{ value: RemoteBotDisplay; label: string }> = [
  { value: "messages", get label() { return t("bots.details.display.messages"); } },
  { value: "final", get label() { return t("bots.details.display.final"); } },
  { value: "full", get label() { return t("bots.details.display.full"); } },
];

export function normalizeBotDisplay(value: unknown): RemoteBotDisplay {
  return value === "final" || value === "full" || value === "messages" ? value : "messages";
}

export interface RemoteBotSnapshot {
  revision: number;
  name: string;
  label: string;
  description: string;
  shape: BotShape;
  color: BotColor;
  display: RemoteBotDisplay;
  photo: string;
  readsChats: boolean | undefined;
  selection: BotSelection;
}

export interface RemoteBotConflictCurrent {
  botRevision: number;
  profile: {
    name: string;
    shape: BotShape;
    color: BotColor;
    description: string;
    label?: string;
    display?: RemoteBotDisplay;
    photo?: string;
    readsChats?: boolean;
  };
  selection: BotSelection;
}

export type RemoteBotSaveState = "idle" | "saving" | "saved" | "conflict" | "refused" | "unknown";

export interface RemoteBotSaveOutcome {
  state: RemoteBotSaveState;
  code: BotRefusalCode | "older" | "unreachable" | "error" | null;
  message: string;
  current: RemoteBotConflictCurrent | null;
  offeredModels?: unknown;
}

export interface RemoteBotUpdatePayload {
  method: "bot.update";
  conversationId: string;
  expectedRevision: number;
  patch: {
    name?: string;
    label?: string;
    shape?: BotShape;
    color?: BotColor;
    description?: string;
    display?: RemoteBotDisplay;
    photo?: string;
    readsChats?: boolean;
  };
  selection?: BotSelection;
  consent?: BotReadsChatsConsent;
}

export const IDLE_OUTCOME: RemoteBotSaveOutcome = {
  state: "idle",
  code: null,
  message: "",
  current: null,
};

/**
 * The canonical order for the «Resta su <Computer>» read-only section, drawn verbatim from
 * `BOT_HOME_ONLY` in `@cadrega/contracts`. Every single key in `BOT_HOME_ONLY` is accounted for.
 */
export const REMOTE_BOT_HOME_ONLY_ORDER: readonly BotHomeOnly[] = [
  "folder",
  "permissions",
  "delete",
  "restore",
];

export const REMOTE_BOT_HOME_ONLY_LINES = REMOTE_BOT_HOME_ONLY_ORDER.map((key) => ({
  key,
  text: BOT_HOME_ONLY[key],
}));

/** Extracts the editable baseline snapshot + revision (`botRevision`, absent = 0) from a `Conversation`. */
export function snapshotFromConversation(c: Conversation): RemoteBotSnapshot {
  const profile = c.bot;
  return {
    revision: c.botRevision ?? 0,
    name: (profile?.name ?? c.title ?? "").trim(),
    label: (profile?.label ?? "").trim(),
    description: (profile?.description ?? "").trim(),
    shape: botShape(profile?.shape),
    color: botColor(profile?.color),
    display: normalizeBotDisplay(profile?.display),
    photo: (profile?.photo ?? "").trim(),
    readsChats: typeof profile?.readsChats === "boolean" ? profile.readsChats : undefined,
    selection: toBotSelection({
      provider: c.provider,
      ...(c.providerInstanceId ? { providerInstanceId: c.providerInstanceId } : {}),
      model: c.model,
      effort: c.effort ?? "",
      fast: c.fast ?? false,
    }),
  };
}

export function sameBotSelection(a: BotSelection, b: BotSelection): boolean {
  return (
    a.provider === b.provider &&
    (a.providerInstanceId ?? undefined) === (b.providerInstanceId ?? undefined) &&
    a.model === b.model &&
    a.effort === b.effort &&
    (a.fast ?? false) === (b.fast ?? false)
  );
}

/**
 * Builds the exact `bot.update` request containing ONLY the fields that changed relative to
 * `baseline`, or `null` when nothing changed. Never includes `readsChats` (which has its own
 * explicit armed gesture and consent) or home-only fields.
 */
export function buildRemoteBotUpdate(
  conversationId: string,
  baseline: RemoteBotSnapshot,
  draft: {
    name: string;
    label?: string;
    description: string;
    shape: BotShape;
    color: BotColor;
    display?: RemoteBotDisplay;
    photo?: string;
    selection: ModelSelection | BotSelection;
  },
): RemoteBotUpdatePayload | null {
  const patch: RemoteBotUpdatePayload["patch"] = {};
  const nextName = draft.name.trim();
  const nextLabel = (draft.label ?? baseline.label).trim();
  const nextDescription = draft.description.trim();
  const nextDisplay = draft.display ?? baseline.display;
  const nextPhoto = (draft.photo ?? baseline.photo).trim();

  if (nextName !== baseline.name) patch.name = nextName;
  if (nextLabel !== baseline.label) patch.label = nextLabel;
  if (draft.shape !== baseline.shape) patch.shape = draft.shape;
  if (draft.color !== baseline.color) patch.color = draft.color;
  if (nextDescription !== baseline.description) patch.description = nextDescription;
  if (nextDisplay !== baseline.display) patch.display = nextDisplay;
  if (nextPhoto !== baseline.photo) patch.photo = nextPhoto;

  const nextSelection = toBotSelection({ ...draft.selection, fast: draft.selection.fast ?? false }, baseline.selection.provider);
  const selectionChanged = !sameBotSelection(baseline.selection, nextSelection);

  if (Object.keys(patch).length === 0 && !selectionChanged) return null;
  return {
    method: "bot.update",
    conversationId,
    expectedRevision: baseline.revision,
    patch,
    ...(selectionChanged ? { selection: nextSelection } : {}),
  };
}

/**
 * D3: builds the explicit `bot.update` command for «Legge le chat» from a page of another Computer.
 * Turning it ON requires a valid owning-Computer pin (`COMPUTER_ID`) and carries `consent` with
 * `scope: "all-chats"`; turning it OFF needs no consent. Returns `null` when turning ON without a
 * valid pin so the page refuses locally with `BOT_READS_CHATS_REFUSED` instead of sending an
 * invalid request.
 */
export function buildReadsChatsUpdate(
  conversationId: string,
  expectedRevision: number,
  enable: boolean,
  computerPin: string | null | undefined,
): RemoteBotUpdatePayload | null {
  if (!enable) {
    return {
      method: "bot.update",
      conversationId,
      expectedRevision,
      patch: { readsChats: false },
    };
  }
  if (!computerPin || !COMPUTER_ID.test(computerPin)) return null;
  return {
    method: "bot.update",
    conversationId,
    expectedRevision,
    patch: { readsChats: true },
    consent: { computerPin, scope: BOT_READS_CHATS_SCOPES[0] },
  };
}

/** Parses `conflict.current` returned by a `stale` refusal (`{ botRevision, profile, selection }`). */
export function parseStaleCurrent(current: unknown): RemoteBotConflictCurrent | null {
  if (!current || typeof current !== "object") return null;
  const raw = current as {
    botRevision?: unknown;
    profile?: {
      name?: unknown;
      label?: unknown;
      shape?: unknown;
      color?: unknown;
      description?: unknown;
      display?: unknown;
      photo?: unknown;
      readsChats?: unknown;
    };
    selection?: ModelSelection;
  };
  if (typeof raw.botRevision !== "number" || !Number.isInteger(raw.botRevision) || raw.botRevision < 0) return null;
  if (!raw.profile || typeof raw.profile !== "object" || !raw.selection || typeof raw.selection !== "object") return null;
  return {
    botRevision: raw.botRevision,
    profile: {
      name: typeof raw.profile.name === "string" ? raw.profile.name.trim() : "",
      shape: botShape(typeof raw.profile.shape === "string" ? raw.profile.shape : undefined),
      color: botColor(typeof raw.profile.color === "string" ? raw.profile.color : undefined),
      description: typeof raw.profile.description === "string" ? raw.profile.description.trim() : "",
      ...(typeof raw.profile.label === "string" ? { label: raw.profile.label.trim() } : {}),
      ...(raw.profile.display === "final" || raw.profile.display === "full" || raw.profile.display === "messages"
        ? { display: raw.profile.display }
        : {}),
      ...(typeof raw.profile.photo === "string" ? { photo: raw.profile.photo.trim() } : {}),
      ...(typeof raw.profile.readsChats === "boolean" ? { readsChats: raw.profile.readsChats } : {}),
    },
    selection: toBotSelection(raw.selection),
  };
}

const REFUSAL_SET = new Set<string>(BOT_REFUSALS);

export const remoteBotOlderWords = (computerName: string) =>
  t("bots.remote.older", { computer: computerName });

/** Classifies a failed `bot.update` RPC into a user-facing panel outcome without ever overwriting silently. */
export function classifyRemoteBotUpdateError(error: unknown, computerName: string): RemoteBotSaveOutcome {
  const err = error as { status?: number; code?: unknown; current?: unknown; message?: unknown } | undefined;
  const status = err?.status;
  const code = typeof err?.code === "string" && REFUSAL_SET.has(err.code) ? (err.code as BotRefusalCode) : null;
  const rawMessage = error instanceof Error ? error.message : String(error ?? t("bots.error.unknown"));

  if (code === "stale") {
    return {
      state: "conflict",
      code: "stale",
      message: t("bots.remote.errorStale", { computer: computerName }),
      current: parseStaleCurrent(err?.current),
    };
  }
  if (code === "model") {
    return {
      state: "refused",
      code: "model",
      message: t("bots.remote.errorModel", { computer: computerName }),
      current: null,
      offeredModels: err?.current,
    };
  }
  if (code === "photo") {
    return {
      state: "refused",
      code: "photo",
      message: BOT_PHOTO_WORDS,
      current: null,
    };
  }
  if (code === "home-only") {
    return {
      state: "refused",
      code: "home-only",
      message: botHomeOnlyLine(err?.current, computerName, rawMessage),
      current: null,
    };
  }
  if (code === "not-bot") {
    return {
      state: "refused",
      code: "not-bot",
      message: t("bots.remote.errorNotBot", { computer: computerName }),
      current: null,
    };
  }
  if (code === "unavailable") {
    return {
      state: "refused",
      code: "unavailable",
      message: rawMessage || t("bots.remote.errorUnavailable", { computer: computerName }),
      current: null,
    };
  }
  if (status === 503) {
    return {
      state: "refused",
      code: "unreachable",
      message: t("bots.remote.errorUnreachable", { computer: computerName }),
      current: null,
    };
  }
  if (
    status === 502 ||
    status === 504 ||
    error instanceof TypeError ||
    error instanceof SyntaxError ||
    (error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError" || error.name === "SyntaxError"))
  ) {
    return {
      state: "unknown",
      code: null,
      message: t("bots.remote.errorUnknown", { computer: computerName }),
      current: null,
    };
  }
  if (status === 403 || status === 404 || /unknown method|not allowed|refused/i.test(rawMessage)) {
    return {
      state: "refused",
      code: "older",
      message: remoteBotOlderWords(computerName),
      current: null,
    };
  }
  return {
    state: "refused",
    code: "error",
    message: rawMessage,
    current: null,
  };
}

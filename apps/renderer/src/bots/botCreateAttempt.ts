import {
  BOT_PROVIDERS,
  BOT_REFUSALS,
  type BotColor,
  type BotCreateDraft,
  type BotRefusalCode,
  type BotSelection,
  type BotShape,
  type ModelCatalog,
  type ModelSelection,
  type RealtimeEngine,
} from "@cadrega/contracts";
import { t } from "../i18n";

/**
 * Delivery 4 («Nuovo Bot», «Vive su»): pure state machine, payload builders, refusal
 * classification and reload recovery for one creation attempt on this Mac or a paired Computer.
 *
 * Lifecycle (t4-incarico-pagine-bot.md §2):
 *   editing → submitting → created | refused | unknown
 *
 * An attempt that lost its answer after sending (`unknown`) keeps its `createId` and frozen
 * request payload (also across a document reload of the same `visit` via sessionStorage), NEVER
 * resends automatically when the link comes back, and offers an explicit retry with the exact
 * same `createId`.
 */
export type BotCreateState = "editing" | "submitting" | "created" | "refused" | "unknown";

export type BotCreateRefusalKind = BotRefusalCode | "older" | "unreachable" | "error";

/** The voice a Bot of this Mac is made with (`botVoiceSchema`): never sent to another Computer (`BOT_HOME_ONLY.voice`). */
export interface BotCreateVoice {
  engine: RealtimeEngine;
  voice: string;
}

export interface BotCreatePayload {
  method: "bot.create";
  createId: string;
  profile: {
    name: string;
    shape: BotShape;
    color: BotColor;
    description?: string;
    voice?: BotCreateVoice;
  };
  selection: BotSelection;
}

export interface BotCreateAttempt {
  state: BotCreateState;
  createId: string | null;
  chatId: string | null;
  refusalCode: BotCreateRefusalKind | null;
  message: string;
  /** Frozen request payload while submitting or in `unknown` so an explicit retry reuses the exact createId and body. */
  pending: BotCreatePayload | null;
  /** Optional model catalog hint returned by a `model` refusal (`conflict.current`). */
  offeredModels: unknown;
}

export const INITIAL_BOT_CREATE_ATTEMPT: BotCreateAttempt = {
  state: "editing",
  createId: null,
  chatId: null,
  refusalCode: null,
  message: "",
  pending: null,
  offeredModels: undefined,
};

const BOT_PROVIDER_SET = new Set<string>(BOT_PROVIDERS);

/** Normalises a renderer `ModelSelection` into the strict `BotSelection` accepted by `bot.create` / `bot.update`. */
export function toBotSelection(selection: ModelSelection, fallbackProvider: BotSelection["provider"] = "codex"): BotSelection {
  const provider = BOT_PROVIDER_SET.has(selection.provider) ? (selection.provider as BotSelection["provider"]) : fallbackProvider;
  return {
    provider,
    ...(selection.providerInstanceId ? { providerInstanceId: selection.providerInstanceId } : {}),
    model: selection.model ?? "",
    effort: selection.effort ?? "",
    ...(selection.fast !== undefined ? { fast: selection.fast } : {}),
  };
}

/** Builds a strict `bot.create` command payload matching `botCreateRequestSchema`. */
export function buildBotCreatePayload(input: {
  createId: string;
  name: string;
  description?: string;
  shape: BotShape;
  color: BotColor;
  selection: ModelSelection;
  /** This Mac only: the door of another Computer refuses a voice (`BOT_HOME_ONLY.voice`). */
  voice?: BotCreateVoice | null;
}): BotCreatePayload {
  const trimmedName = input.name.trim();
  const trimmedDescription = (input.description ?? "").trim();
  return {
    method: "bot.create",
    createId: input.createId,
    profile: {
      name: trimmedName,
      shape: input.shape,
      color: input.color,
      ...(trimmedDescription ? { description: trimmedDescription } : {}),
      ...(input.voice?.voice ? { voice: { engine: input.voice.engine, voice: input.voice.voice } } : {}),
    },
    selection: toBotSelection(input.selection),
  };
}

/** Extracts ONLY the four Bot-owned fields carried across an explicit switch of «Vive su» (never provider/model/effort). */
export function carryOverDraft(input: { name: string; description: string; shape: BotShape; color: BotColor }): BotCreateDraft {
  return {
    name: input.name.slice(0, 160),
    ...(input.description ? { description: input.description.slice(0, 12_000) } : {}),
    shape: input.shape,
    color: input.color,
  };
}

/** Picks an initial `ModelSelection` from THAT Computer's own catalog (never carried from another Computer). */
export function defaultRemoteBotSelection(catalog: ModelCatalog, fallback?: ModelSelection): ModelSelection {
  const eligible = catalog.models.filter((m) => BOT_PROVIDER_SET.has(m.provider));
  if (fallback && fallback.model && BOT_PROVIDER_SET.has(fallback.provider)) {
    const matching = eligible.find(
      (m) =>
        m.provider === fallback.provider &&
        (m.providerInstanceId ?? undefined) === (fallback.providerInstanceId ?? undefined) &&
        m.model === fallback.model,
    );
    if (matching) {
      return {
        provider: matching.provider,
        ...(matching.providerInstanceId ? { providerInstanceId: matching.providerInstanceId } : {}),
        model: matching.model,
        effort: fallback.effort && matching.efforts.includes(fallback.effort) ? fallback.effort : matching.effort,
        fast: !!fallback.fast && !!matching.fastTier,
      };
    }
  }
  const chosen = eligible.find((m) => m.isDefault && m.provider !== "demo") ?? eligible.find((m) => m.provider !== "demo") ?? eligible[0];
  if (chosen) {
    return {
      provider: chosen.provider,
      ...(chosen.providerInstanceId ? { providerInstanceId: chosen.providerInstanceId } : {}),
      model: chosen.model,
      effort: chosen.effort,
      fast: false,
    };
  }
  return fallback && BOT_PROVIDER_SET.has(fallback.provider)
    ? { ...fallback }
    : { provider: "codex", model: "", effort: "", fast: false };
}

export const botCreateNotReachableWords = (computerName: string) =>
  t("bots.create.notReachable", { computer: computerName });

export const botCreateUnknownWords = (computerName: string) =>
  t("bots.create.unknown", { computer: computerName });

export const botCreateUnknownRetryWords = (computerName: string) =>
  t("bots.create.unknownRetry", { computer: computerName });

export const botCreateUnknownRetryOfflineWords = (computerName: string) =>
  t("bots.create.unknownRetryOffline", { computer: computerName });

export const botCreateUnknownRetryUntrustedWords = (computerName: string) =>
  t("bots.create.unknownRetryUntrusted", { computer: computerName });

export const botCreateOlderWords = (computerName: string) =>
  t("bots.create.older", { computer: computerName });

const REFUSAL_SET = new Set<string>(BOT_REFUSALS);

function statusOf(error: unknown): number | undefined {
  return (error as { status?: number } | undefined)?.status;
}

function isLostInFlight(error: unknown): boolean {
  const status = statusOf(error);
  return (
    status === 502 ||
    status === 504 ||
    error instanceof TypeError ||
    error instanceof SyntaxError ||
    (error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError" || error.name === "SyntaxError"))
  );
}

/** Classifies a failed `bot.create` RPC into the exact attempt outcome (`unknown` vs `refused`). */
export function classifyBotCreateError(
  error: unknown,
  computerName: string,
  pending: BotCreatePayload,
  remote: boolean,
  wasUnknown = false,
): BotCreateAttempt {
  const err = error as
    | { status?: number; code?: unknown; current?: unknown; message?: unknown; connectRefusal?: unknown }
    | undefined;
  const status = statusOf(error);
  const code = typeof err?.code === "string" && REFUSAL_SET.has(err.code) ? (err.code as BotRefusalCode) : null;
  const rawMessage = error instanceof Error ? error.message : String(error ?? t("bots.error.unknown"));

  // Structured Bot door refusal codes are positively the owning core's answer about this request.
  if (code) {
    const message =
      code === "model"
        ? t("bots.create.refusalModel", { computer: computerName })
        : code === "create-conflict"
          ? t("bots.create.refusalConflict")
          : code === "unavailable"
            ? rawMessage || t("bots.create.refusalUnavailable", { computer: computerName })
            : rawMessage;
    return {
      state: "refused",
      createId: pending.createId,
      chatId: null,
      refusalCode: code,
      message,
      pending: null,
      offeredModels: code === "model" ? err?.current : undefined,
    };
  }

  // Once an attempt is `unknown`, it ends ONLY on the owning core's own word about that `createId`
  // (created, or a structured Bot door refusal above) or explicit user abandon. Anything else
  // (any HTTP 403/404/5xx, host trust-list refusal, network failure, undecodable body, or error
  // prose) keeps `unknown` with the exact same `createId` and payload.
  if (remote && wasUnknown) {
    const message =
      err?.connectRefusal === "untrusted"
        ? botCreateUnknownRetryUntrustedWords(computerName)
        : status === 503
          ? botCreateUnknownRetryOfflineWords(computerName)
          : botCreateUnknownRetryWords(computerName);
    return {
      state: "unknown",
      createId: pending.createId,
      chatId: null,
      refusalCode: null,
      message,
      pending,
      offeredModels: undefined,
    };
  }

  if (remote && (status === 403 || status === 404 || /unknown method|not allowed|refused/i.test(rawMessage))) {
    return {
      state: "refused",
      createId: pending.createId,
      chatId: null,
      refusalCode: "older",
      message: botCreateOlderWords(computerName),
      pending: null,
      offeredModels: undefined,
    };
  }

  if (remote && status === 503) {
    return {
      state: "refused",
      createId: pending.createId,
      chatId: null,
      refusalCode: "unreachable",
      message: t("bots.create.refusalUnreachable", { computer: computerName }),
      pending: null,
      offeredModels: undefined,
    };
  }

  if (remote && isLostInFlight(error)) {
    return {
      state: "unknown",
      createId: pending.createId,
      chatId: null,
      refusalCode: null,
      message: botCreateUnknownWords(computerName),
      pending,
      offeredModels: undefined,
    };
  }

  return {
    state: "refused",
    createId: pending.createId,
    chatId: null,
    refusalCode: "error",
    message: rawMessage,
    pending: null,
    offeredModels: undefined,
  };
}

/**
 * In-visit sessionStorage recovery (keyed by shell `visit` number): if the form's document reloads
 * while an attempt is in `unknown` (or in-flight when the reload hit), the reloaded document keeps
 * the exact same `createId` and frozen payload in `unknown`, never auto-resending.
 */
const ATTEMPT_STORAGE_PREFIX = "cadrega.botCreate.visit.";

interface StoredVisitAttempt {
  visit: number;
  computer: string | null;
  computerName: string;
  pending: BotCreatePayload;
  state: "unknown";
}

function storageKey(visit: number) {
  return `${ATTEMPT_STORAGE_PREFIX}${visit}`;
}

export function saveVisitAttempt(
  visit: number | null | undefined,
  computer: string | null,
  computerName: string,
  pending: BotCreatePayload,
  storage: Pick<Storage, "setItem"> | null = defaultSessionStorage(),
) {
  if (!visit || !storage) return;
  try {
    const entry: StoredVisitAttempt = { visit, computer, computerName, pending, state: "unknown" };
    storage.setItem(storageKey(visit), JSON.stringify(entry));
  } catch {
    // Storage unavailable: keep in-memory state only.
  }
}

export function clearVisitAttempt(
  visit: number | null | undefined,
  storage: Pick<Storage, "removeItem"> | null = defaultSessionStorage(),
) {
  if (!visit || !storage) return;
  try {
    storage.removeItem(storageKey(visit));
  } catch {}
}

export function loadVisitAttempt(
  visit: number | null | undefined,
  computer: string | null,
  computerName: string,
  storage: Pick<Storage, "getItem"> | null = defaultSessionStorage(),
): BotCreateAttempt | null {
  if (!visit || !storage) return null;
  try {
    const raw = storage.getItem(storageKey(visit));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredVisitAttempt> | null;
    if (!parsed || parsed.visit !== visit || parsed.computer !== computer || !parsed.pending?.createId) return null;
    return {
      state: "unknown",
      createId: parsed.pending.createId,
      chatId: null,
      refusalCode: null,
      message: botCreateUnknownWords(parsed.computerName || computerName),
      pending: parsed.pending,
      offeredModels: undefined,
    };
  } catch {
    return null;
  }
}

function defaultSessionStorage(): Storage | null {
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage : null;
  } catch {
    return null;
  }
}

/**
 * Executes one `bot.create` submission (fresh or explicit retry of an `unknown` attempt) against
 * any door-like `request` function, persisting the pending payload across document reloads until
 * an authoritative answer arrives.
 */
export async function runBotCreateAttempt(options: {
  request: (command: BotCreatePayload) => Promise<{ id: string }>;
  payload: BotCreatePayload;
  computer: string | null;
  computerName: string;
  remote: boolean;
  visit?: number | null;
  storage?: (Pick<Storage, "setItem" | "removeItem"> & Partial<Pick<Storage, "getItem">>) | null;
  retryingUnknown?: boolean;
}): Promise<BotCreateAttempt> {
  const { request, payload, computer, computerName, remote, visit, storage, retryingUnknown } = options;
  const storedBefore =
    remote && (storage === undefined || typeof storage?.getItem === "function")
      ? loadVisitAttempt(visit, computer, computerName, storage as Pick<Storage, "getItem"> | null | undefined)
      : null;
  const wasUnknown = Boolean(
    retryingUnknown || (storedBefore && storedBefore.pending?.createId === payload.createId),
  );
  if (remote) saveVisitAttempt(visit, computer, computerName, payload, storage);
  try {
    const created = await request(payload);
    clearVisitAttempt(visit, storage);
    return {
      state: "created",
      createId: payload.createId,
      chatId: created.id,
      refusalCode: null,
      message: "",
      pending: null,
      offeredModels: undefined,
    };
  } catch (error) {
    const outcome = classifyBotCreateError(error, computerName, payload, remote, wasUnknown);
    if (outcome.state !== "unknown") clearVisitAttempt(visit, storage);
    return outcome;
  }
}

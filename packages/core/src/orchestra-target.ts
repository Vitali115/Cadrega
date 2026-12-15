import { instanceId, modelMatches, type ModelDescriptor, type Provider } from "@cadrega/contracts";
import type { OrchestraTarget } from "./orchestra-mcp";

/** A single, unpaginated inventory snapshot. No refresh, quota calculation or account claim here. */
export interface TargetInventory {
  models?: readonly ModelDescriptor[];
  available: (provider: Provider) => boolean;
  allowed: (provider: Provider) => boolean;
  unavailable?: Readonly<Partial<Record<Provider, string>>>;
  /** True when accounts aren't managed for this provider, otherwise only for allowed connected instances. */
  usable: (provider: Provider, id: string) => boolean;
}

export interface ResolvedTarget {
  target: OrchestraTarget;
  inferred?: string;
  inferred_provider?: string;
  default_provider?: string;
}

export class AmbiguousModelError extends Error {
  readonly code = "ambiguous_model";
  constructor(readonly candidates: string[]) {
    super("ambiguous_model: specify one provider from " + candidates.join(", "));
  }
}

/**
 * Resolve before filling the target. Pass defaults.account only for a pinned account
 * (e.g. send). The source account of a fork remains a preference in select().
 * A missing or unrecognised model always goes through legacy validation on the reference provider.
 */
export function resolveTarget(
  input: OrchestraTarget,
  defaults: OrchestraTarget & { provider: string },
  inventory: TargetInventory | undefined,
): ResolvedTarget {
  const { model } = input;
  let provider = input.provider ?? defaults.provider;
  const receipt: Omit<ResolvedTarget, "target"> = {};
  if (input.provider === undefined && model && model !== "default" && inventory?.models) {
    const candidates = new Set<string>();
    let defaultFits = false;
    for (const descriptor of inventory.models) {
      const { provider: p, providerInstanceId } = descriptor;
      const id = instanceId(descriptor);
      if (!modelMatches(descriptor, { provider: p, providerInstanceId, model }) ||
          !inventory.available(p) || !inventory.allowed(p) || inventory.unavailable?.[p] ||
          (input.account !== undefined && input.account !== id) || !inventory.usable(p, id)) continue;
      candidates.add(p);
      if (p === defaults.provider && (input.account !== undefined || !defaults.account || defaults.account === id))
        defaultFits = true;
    }
    if (candidates.size === 1) {
      provider = [...candidates][0]!;
      receipt.inferred = receipt.inferred_provider = provider;
    } else if (candidates.size > 1) {
      if (!defaultFits) throw new AmbiguousModelError([...candidates].sort());
      receipt.default_provider = defaults.provider;
    }
  }

  const same = provider === defaults.provider;
  const target: OrchestraTarget = { provider };
  // Naming a provider alone at start requests its default model. With an explicit
  // model, never reapply a previous model's effort unless the caller asked for it.
  const selectedModel = model ?? (same && input.provider === undefined ? defaults.model : undefined);
  const effort = input.effort ?? (same && !model && input.provider === undefined ? defaults.effort : undefined);
  const account = input.account ?? (same ? defaults.account : undefined);
  if (selectedModel !== undefined) target.model = selectedModel;
  if (effort !== undefined) target.effort = effort;
  if (account !== undefined) target.account = account;
  return { target, ...receipt };
}

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });
const words = new Intl.Segmenter("en", { granularity: "word" });

export interface NormalizedRole {
  role?: string;
  trimmed: boolean;
  warning?: { code: "role_trimmed"; task?: string; role: string };
}

export function normalizeRole(raw?: string, task?: string): NormalizedRole {
  const value = raw?.replace(/[\s\p{Cc}\p{Bidi_Control}]+/gu, " ").replace(/\p{Cs}/gu, "�").trim();
  if (!value) return { trimmed: false };
  if (value.length <= 40) return { role: value, trimmed: false };

  const clusters = graphemes.segment(value);
  const end = clusters.containing(39)!.index;
  let boundary = 0;
  // One extra unit distinguishes a complete word at 39 from a word that continues.
  for (const { index, segment, isWordLike } of words.segment(value.slice(0, 40))) {
    const after = index + segment.length;
    if (after > end) break;
    if (after >= 28 && isWordLike && clusters.containing(after)?.index === after) boundary = after;
  }
  const role = value.slice(0, boundary || end).trimEnd() + "…";
  return { role, trimmed: true, warning: { code: "role_trimmed", ...(task ? { task } : {}), role } };
}

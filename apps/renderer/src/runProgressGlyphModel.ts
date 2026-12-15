export const RUN_PROGRESS_GLYPHS = [
  "❘",
  "❙",
  "❚",
  "▖",
  "▗",
  "▘",
  "▙",
  "▚",
  "▛",
  "▜",
  "▝",
  "▞",
  "▟",
] as const;

export const RUN_PROGRESS_CLASSIC_CHANCE = 0.05;
export const RUN_PROGRESS_CLASSIC_FRAME_MS = 120;
export const RUN_PROGRESS_MIN_SEGMENT_MS = 2 * 60 * 1_000;
export const RUN_PROGRESS_MAX_SEGMENT_MS = 4 * 60 * 1_000;

const RUN_PROGRESS_GLYPH_WEIGHTS = [
  0.55, 0.62, 0.72, 0.6, 0.63, 0.63, 0.88, 0.8, 0.92, 0.9, 0.62, 0.84, 1,
] as const;

type RunProgressEase = "linear" | "sine" | "cubic";

export type RunProgressMixedVariantId =
  | "progressive"
  | "optical-weight"
  | "inverted"
  | "progressive-yoyo"
  | "optical-weight-yoyo"
  | "cubic";

export type RunProgressVariantId = "classic" | RunProgressMixedVariantId;
export type RunProgressMode = "classic" | "mixed";

type RunProgressScale =
  | {
      readonly mode: "progressive";
      readonly from: number;
      readonly to: number;
      readonly ease?: RunProgressEase;
    }
  | {
      readonly mode: "optical-weight";
    };

export interface RunProgressVariantDefinition {
  readonly id: RunProgressMixedVariantId;
  readonly cycleMs: number;
  readonly ease: RunProgressEase;
  readonly yoyo?: boolean;
  readonly scale: RunProgressScale;
}

export const RUN_PROGRESS_MIXED_VARIANTS = [
  {
    id: "progressive",
    cycleMs: 2_600,
    ease: "linear",
    scale: { mode: "progressive", from: 0.62, to: 1.3 },
  },
  {
    id: "optical-weight",
    cycleMs: 2_600,
    ease: "sine",
    scale: { mode: "optical-weight" },
  },
  {
    id: "inverted",
    cycleMs: 2_600,
    ease: "linear",
    scale: { mode: "progressive", from: 1.3, to: 0.62 },
  },
  {
    id: "progressive-yoyo",
    cycleMs: 4_200,
    ease: "sine",
    yoyo: true,
    scale: { mode: "progressive", from: 0.75, to: 1.25 },
  },
  {
    id: "optical-weight-yoyo",
    cycleMs: 4_200,
    ease: "cubic",
    yoyo: true,
    scale: { mode: "optical-weight" },
  },
  {
    id: "cubic",
    cycleMs: 2_600,
    ease: "linear",
    scale: { mode: "progressive", from: 0.62, to: 1.3, ease: "cubic" },
  },
] as const satisfies readonly RunProgressVariantDefinition[];

export interface RunProgressMixedSegment {
  readonly index: number;
  readonly variantId: RunProgressMixedVariantId;
  readonly cycleMs: number;
  readonly cycleCount: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
}

export interface RunProgressFrame {
  readonly glyph: (typeof RUN_PROGRESS_GLYPHS)[number];
  readonly glyphIndex: number;
  readonly scale: number;
  readonly opacity: 1;
}

const UINT32_RANGE = 0x1_0000_0000;

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

function lerp(from: number, to: number, progress: number): number {
  return from + (to - from) * progress;
}

function positiveModulo(value: number, modulus: number): number {
  return ((value % modulus) + modulus) % modulus;
}

function easing(ease: RunProgressEase, progress: number): number {
  if (ease === "sine") return -(Math.cos(Math.PI * progress) - 1) / 2;
  if (ease === "cubic") {
    return progress < 0.5
      ? 4 * progress * progress * progress
      : 1 - Math.pow(-2 * progress + 2, 3) / 2;
  }
  return progress;
}

function hashRunProgressKey(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function seededRunProgressRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / UINT32_RANGE;
  };
}

function normalizedElapsedMs(elapsedMs: number): number {
  if (!Number.isFinite(elapsedMs)) return 0;
  return Math.max(0, elapsedMs);
}

function mixedVariantDefinition(
  variantId: RunProgressMixedVariantId,
): RunProgressVariantDefinition {
  return (
    RUN_PROGRESS_MIXED_VARIANTS.find((variant) => variant.id === variantId) ??
    RUN_PROGRESS_MIXED_VARIANTS[0]
  );
}

export function runProgressMode(runKey: string): RunProgressMode {
  const sample = hashRunProgressKey(`mode:${runKey}`) / UINT32_RANGE;
  return sample < RUN_PROGRESS_CLASSIC_CHANCE ? "classic" : "mixed";
}

export function runProgressMixedSegmentAt(
  runKey: string,
  elapsedMs: number,
): RunProgressMixedSegment {
  const targetElapsedMs = normalizedElapsedMs(elapsedMs);
  const random = seededRunProgressRandom(
    hashRunProgressKey(`schedule:${runKey}`),
  );
  let segmentStartMs = 0;
  let previousVariantIndex = -1;
  let segmentIndex = 0;

  while (true) {
    const availableVariantCount =
      RUN_PROGRESS_MIXED_VARIANTS.length - (previousVariantIndex >= 0 ? 1 : 0);
    const availableVariantIndex = Math.min(
      availableVariantCount - 1,
      Math.floor(random() * availableVariantCount),
    );
    const variantIndex =
      previousVariantIndex >= 0 && availableVariantIndex >= previousVariantIndex
        ? availableVariantIndex + 1
        : availableVariantIndex;
    const variant =
      RUN_PROGRESS_MIXED_VARIANTS[variantIndex] ??
      RUN_PROGRESS_MIXED_VARIANTS[0];
    const minimumCycleCount = Math.ceil(
      RUN_PROGRESS_MIN_SEGMENT_MS / variant.cycleMs,
    );
    const maximumCycleCount = Math.floor(
      RUN_PROGRESS_MAX_SEGMENT_MS / variant.cycleMs,
    );
    const cycleCount =
      minimumCycleCount +
      Math.min(
        maximumCycleCount - minimumCycleCount,
        Math.floor(random() * (maximumCycleCount - minimumCycleCount + 1)),
      );
    const durationMs = cycleCount * variant.cycleMs;
    const segmentEndMs = segmentStartMs + durationMs;
    const segment: RunProgressMixedSegment = {
      index: segmentIndex,
      variantId: variant.id,
      cycleMs: variant.cycleMs,
      cycleCount,
      startMs: segmentStartMs,
      endMs: segmentEndMs,
      durationMs,
    };

    if (targetElapsedMs < segmentEndMs) return segment;

    segmentStartMs = segmentEndMs;
    previousVariantIndex = variantIndex;
    segmentIndex += 1;
  }
}

export function runProgressFrame(
  variantId: RunProgressVariantId,
  elapsedMs: number,
): RunProgressFrame {
  const normalizedElapsed = normalizedElapsedMs(elapsedMs);
  if (variantId === "classic") {
    const glyphIndex =
      Math.floor(normalizedElapsed / RUN_PROGRESS_CLASSIC_FRAME_MS) %
      RUN_PROGRESS_GLYPHS.length;
    return {
      glyph: RUN_PROGRESS_GLYPHS[glyphIndex] ?? RUN_PROGRESS_GLYPHS[0],
      glyphIndex,
      scale: 1,
      opacity: 1,
    };
  }

  const variant = mixedVariantDefinition(variantId);
  const rawProgress =
    positiveModulo(normalizedElapsed, variant.cycleMs) / variant.cycleMs;
  const directionalProgress = variant.yoyo
    ? rawProgress < 0.5
      ? rawProgress * 2
      : 2 - rawProgress * 2
    : rawProgress;
  const easedPosition = easing(variant.ease, directionalProgress);
  const glyphPosition = clamp(
    easedPosition * (RUN_PROGRESS_GLYPHS.length - 1),
    0,
    RUN_PROGRESS_GLYPHS.length - 1,
  );
  const glyphIndex = Math.round(glyphPosition);
  const scaleProgress = glyphPosition / (RUN_PROGRESS_GLYPHS.length - 1);
  const scale =
    variant.scale.mode === "optical-weight"
      ? 0.55 + 0.75 * (RUN_PROGRESS_GLYPH_WEIGHTS[glyphIndex] ?? 1)
      : lerp(
          variant.scale.from,
          variant.scale.to,
          variant.scale.ease
            ? easing(variant.scale.ease, scaleProgress)
            : scaleProgress,
        );

  return {
    glyph: RUN_PROGRESS_GLYPHS[glyphIndex] ?? RUN_PROGRESS_GLYPHS[0],
    glyphIndex,
    scale,
    opacity: 1,
  };
}

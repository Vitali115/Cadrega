import {
  canvasCheckSchema,
  type CanvasCheckResult,
  type CanvasVisualService,
} from "../../contracts/src/canvas-tools";
import { CanvasStore } from "./canvas";
import { staleCanvasBoards } from "./canvas-evidence";
/** All cases use one immutable snapshot; at most two jobs are submitted at a time. */
export async function canvasCheck(
  store: CanvasStore,
  input: unknown,
  visual: CanvasVisualService | undefined,
  signal: AbortSignal,
): Promise<CanvasCheckResult> {
  const args = canvasCheckSchema.parse(input);
  if (!visual)
    throw Error("RENDERER_UNAVAILABLE: open Cadrega desktop to check canvases");
  const a = await store.get(args.artifactId);
  if (!a) throw Error("Canvas not found");
  for (const id of args.boardIds)
    if (!a.config.boards[id]) throw Error(`Board not found: ${id}`);
  const jobs = args.boardIds.flatMap((boardId) =>
    args.viewports.map((viewport) => ({ boardId, viewport })),
  );
  const cases: CanvasCheckResult["cases"] = [];
  let index = 0;
  const worker = async () => {
    while (index < jobs.length) {
      signal.throwIfAborted();
      const i = index++,
        job = jobs[i]!;
      try {
        const {
          image: _image,
          passed: _passed,
          layoutPassed,
          ...result
        } = await visual(
          a,
          {
            artifactId: a.id,
            ...job,
            theme: args.theme,
            settleMs: args.settleMs,
            steps: args.steps,
            screenshot: false,
          },
          signal,
        );
        const d = result.diagnostics;
        // A renderer without axis diagnostics cannot safely relax strict overflow.
        const overflowOK =
          !d.overflow ||
          (args.allowVerticalScroll &&
            d.overflowY === true &&
            d.overflowX === false);
        cases[i] = {
          ...job,
          result: {
            ...result,
            strictLayoutPassed:
              layoutPassed ??
              (!d.overflow &&
                !result.elements.some((e) => e.clipped) &&
                !result.overlaps.length),
          },
          passed:
            !d.errors.length &&
            (result.tests ?? []).every((t) => t.passed) &&
            !result.elements.some((e) => e.clipped) &&
            !result.overlaps.length &&
            overflowOK,
          warnings: d.overflowY
            ? [
                "Document scrolls vertically; check reachability with scroll and assert steps",
              ]
            : [],
        };
      } catch (error) {
        signal.throwIfAborted();
        cases[i] = {
          ...job,
          passed: false,
          warnings: [],
          error: String(error),
        };
      }
    }
  };
  await Promise.all([worker(), worker()]);
  const current = await store.get(a.id),
    version = store.version(a);
  const staleBoardIds = staleCanvasBoards(a, current, args.boardIds);
  const stale = staleBoardIds.length > 0;
  return {
    version,
    currentVersion: current ? store.version(current) : null,
    staleBoardIds,
    stale,
    passed: !stale && cases.every((c) => c.passed),
    allowVerticalScroll: args.allowVerticalScroll,
    cases,
  };
}

/** Successful iterations keep counts, evidence identity and timing; detail:true retains geometry. */
export function compactCanvasCheck(report: CanvasCheckResult) {
  const { cases, ...summary } = report;
  return {
    ...summary,
    sourceHashes: Object.assign(
      {},
      ...cases.map((c) => c.result?.sourceHashes ?? {}),
    ),
    cases: cases.map(({ result, ...c }) => ({
      ...c,
      ...(result
        ? {
            tests: {
              total: result.tests?.length ?? 0,
              passed: result.tests?.filter((t) => t.passed).length ?? 0,
              failures: (result.tests ?? []).flatMap((t, index) =>
                t.passed ? [] : [{ step: index + 1, ...t }],
              ),
            },
            diagnostics: {
              runtimeErrors: result.diagnostics.errors.length,
              overflowX: result.diagnostics.overflowX ?? null,
              overflowY: result.diagnostics.overflowY ?? null,
            },
            ...(result.diagnostics.errors.length
              ? { errors: result.diagnostics.errors }
              : {}),
            ...(result.diagnostics.overflowX ? { overflowX: true } : {}),
            ...(result.elements.some((e) => e.clipped)
              ? {
                  clipped: result.elements
                    .filter((e) => e.clipped)
                    .map((e) => e.id),
                }
              : {}),
            ...(result.overlaps.length ? { overlaps: result.overlaps } : {}),
            timing: result.timing,
          }
        : {}),
    })),
  };
}

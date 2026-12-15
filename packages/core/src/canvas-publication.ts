import { createHash } from "node:crypto";
import { z } from "zod";
import { canvasIdSchema, canvasAssetType } from "../../contracts/src/canvas";
import { CanvasStore } from "./canvas";
import { packCanvas } from "./canvas-pack";

const board = z
  .object({
    id: canvasIdSchema,
    sourcePath: z.string().max(4096).optional(),
    rootDirectory: z.string().max(4096).optional(),
    html: z.string().max(4_000_000).optional(),
    title: z.string().max(200).optional(),
    page: canvasIdSchema.optional(),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    w: z.number().positive().max(50000).optional(),
    h: z.number().positive().max(50000).optional(),
    variantOf: canvasIdSchema.optional(),
    owner: z.string().min(1).max(120).optional(),
    brief: z.string().max(4000).optional(),
  })
  .refine(
    (b) => (b.html !== undefined) !== (b.sourcePath !== undefined),
    "Provide exactly one of html or sourcePath",
  );
export const canvasPublishSchema = z
  .object({
    artifactId: z.string().uuid(),
    baseVersion: z.string().regex(/^\d+:\d+$/),
    requestId: canvasIdSchema.optional(),
    dryRun: z.boolean().default(false),
    boards: z.array(board).min(1).max(12),
  })
  .refine(
    (a) => new Set(a.boards.map((b) => b.id)).size === a.boards.length,
    "Board ids must be unique",
  );

/** Preparation is bounded and read-only. The entire publication is one store transaction. */
export async function canvasPublish(
  store: CanvasStore,
  input: unknown,
  signal: AbortSignal,
) {
  const args = canvasPublishSchema.parse(input);
  if (!(await store.get(args.artifactId))) throw Error("Canvas not found");
  type Packed = Awaited<ReturnType<typeof packCanvas>>;
  const prepared: {
    board: z.infer<typeof board>;
    packed: Omit<Packed, "entry" | "root"> &
      Partial<Pick<Packed, "entry" | "root">>;
  }[] = [];
  let bytes = 0;
  for (const b of args.boards) {
    signal.throwIfAborted();
    if (canvasAssetType(b.id)?.kind !== "html")
      throw Error(`Board ${b.id}: publish needs an HTML id`);
    let packed;
    try {
      packed =
        b.sourcePath !== undefined
          ? await packCanvas(b.sourcePath, b.rootDirectory, signal)
          : {
              ok: true,
              html: b.html!,
              bytes: Buffer.byteLength(b.html!),
              sha256: createHash("sha256").update(b.html!).digest("hex"),
              manifest: [],
              diagnostics: [],
            };
    } catch (error) {
      signal.throwIfAborted();
      throw Error(
        `Board ${b.id}: could not prepare source ${b.sourcePath}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    bytes += packed.bytes;
    if (bytes > 40 * 1024 * 1024)
      throw Error(
        "Publication is limited to 40 MB; split into smaller batches",
      );
    prepared.push({ board: b, packed });
  }
  const reports = prepared.map(
    ({ board: b, packed: { html: _html, ...report } }) => ({
      id: b.id,
      ...report,
    }),
  );
  const ok = prepared.every((p) => p.packed.ok);
  if (!ok || args.dryRun) {
    const current = await store.get(args.artifactId);
    return {
      ok,
      published: false,
      written: false,
      version: current ? store.version(current) : null,
      boards: reports,
    };
  }
  const hash = createHash("sha256")
    .update(JSON.stringify(args.boards))
    .update(JSON.stringify(reports))
    .digest("hex");
  const committed = await store.transaction(
    args.artifactId,
    { baseVersion: args.baseVersion, requestId: args.requestId, hash },
    async (a, sources) => {
      signal.throwIfAborted();
      // Resolve parents inside this same atomic publication, regardless of
      // input order. Cycles fail before anything reaches the artifact store.
      const byId = new Map(prepared.map((p) => [p.board.id, p]));
      const ordered: typeof prepared = [],
        visiting = new Set<string>(),
        visited = new Set<string>();
      const visit = (p: (typeof prepared)[number]) => {
        if (visiting.has(p.board.id))
          throw Error(`Board ${p.board.id}: variant cycle`);
        if (visited.has(p.board.id)) return;
        visiting.add(p.board.id);
        const parent = p.board.variantOf && byId.get(p.board.variantOf);
        if (parent) visit(parent);
        visiting.delete(p.board.id);
        visited.add(p.board.id);
        ordered.push(p);
      };
      prepared.forEach(visit);
      for (const { board: b, packed } of ordered) {
        const previous = a.config.boards[b.id];
        // A variant always has a new ID, so it cannot overwrite another design.
        const parent = b.variantOf ? a.config.boards[b.variantOf] : undefined;
        if (b.variantOf && (!parent || b.variantOf === b.id || previous))
          throw Error(
            `Board ${b.id}: variant needs a saved parent or one in this batch, and a new id`,
          );
        const page =
          b.page ?? previous?.page ?? parent?.page ?? a.config.pages[0]!.id;
        const onPage = Object.values(a.config.boards).filter(
          (v) => v.page === page,
        );
        const next = {
          ...(previous ?? parent),
          title: b.title ?? previous?.title ?? b.id,
          page,
          x:
            b.x ??
            previous?.x ??
            (onPage.length
              ? Math.max(...onPage.map((v) => v.x + v.w)) + 80
              : 0),
          y: b.y ?? previous?.y ?? parent?.y ?? 0,
          w: b.w ?? previous?.w ?? parent?.w ?? 1200,
          h: b.h ?? previous?.h ?? parent?.h ?? 900,
          blank: false,
        };
        delete next.sourceInfo;
        if (packed.entry && packed.root)
          next.sourceInfo = {
            entry: packed.entry,
            root: packed.root,
            sha256: packed.sha256,
            manifest: packed.manifest,
          };
        a.config.boards[b.id] = next;
        if (!previous) a.config.order.push(b.id);
        sources.set(b.id, Buffer.from(packed.html));
        if (b.variantOf || b.owner !== undefined || b.brief !== undefined) {
          const c = (a.config.coordination ??= {
            assignments: {},
            tokenSets: {},
            feedback: {},
          });
          const inherited =
            c.assignments[`board:${b.variantOf ?? b.id}`] ??
            c.assignments[`page:${page}`];
          c.assignments[`board:${b.id}`] = {
            ...(previous ? c.assignments[`board:${b.id}`] : undefined),
            ...(inherited?.tokenSet
              ? { tokenSet: inherited.tokenSet, tokenHash: inherited.tokenHash }
              : {}),
            target: { kind: "board", id: b.id },
            ...(b.owner !== undefined ? { owner: b.owner } : {}),
            ...(b.brief !== undefined ? { brief: b.brief } : {}),
            ...(b.variantOf
              ? {
                  variantOf: { kind: "board" as const, id: b.variantOf },
                  basedOnVersion: byId.has(b.variantOf)
                    ? `${a.revision + 1}:${a.assetRevision + 1}`
                    : args.baseVersion,
                }
              : {}),
          };
        }
      }
      return reports.map((b) => {
        const { page, x, y, w, h } = a.config.boards[b.id]!;
        return {
          boardId: b.id,
          sourceHash: b.sha256,
          geometry: { page, x, y, w, h },
        };
      });
    },
  );
  return {
    ...committed,
    ok: true,
    published: true,
    written: !committed.replayed,
    boards: reports,
  };
}

/** Preserve diagnostics on failed preparation; a successful handoff needs the
 * source identity and final placement, not every input file's manifest twice. */
export function compactCanvasPublication(
  result: Awaited<ReturnType<typeof canvasPublish>>,
) {
  if (!result.published || !("results" in result)) return result;
  return {
    ok: result.ok,
    published: result.published,
    written: result.written,
    version: result.version,
    ...(result.replayed ? { replayed: true } : {}),
    boards: result.boards.map((b) => ({
      id: b.id,
      sha256: b.sha256,
      bytes: b.bytes,
      geometry: result.results.find((r) => r.boardId === b.id)?.geometry,
      ...(b.diagnostics.length ? { diagnostics: b.diagnostics } : {}),
    })),
  };
}

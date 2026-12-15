import { canvasContextSchema } from "../../contracts/src/canvas-coordination";
export { canvasContextSchema } from "../../contracts/src/canvas-coordination";
import { z } from "zod";
import { createHash } from "node:crypto";
import {
  canvasIdSchema,
  canvasTargetSchema,
  canvasAssetType,
  type CanvasArtifactDetail,
} from "../../contracts/src/canvas";
import { CanvasStore } from "./canvas";
const version = z.string().regex(/^\d+:\d+$/);
export const canvasVariantSchema = z.object({
  artifactId: z.string().uuid(),
  boardId: canvasIdSchema,
  id: canvasIdSchema,
  title: z.string().max(200).optional(),
  page: canvasIdSchema.optional(),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  owner: z.string().min(1).max(120).optional(),
  baseVersion: version,
  requestId: canvasIdSchema.optional(),
});
type Target = z.infer<typeof canvasTargetSchema>;
const key = (t: Target) => `${t.kind}:${t.id}`;
function entity(a: CanvasArtifactDetail, t: Target) {
  if (t.kind === "page") return a.config.pages.find((p) => p.id === t.id);
  return a.config[
    t.kind === "board" ? "boards" : t.kind === "note" ? "notes" : "shapes"
  ][t.id];
}
function check(a: CanvasArtifactDetail, t: Target) {
  if (!entity(a, t)) throw Error(`TARGET_NOT_FOUND: ${key(t)}`);
}
const hash = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");
function fingerprint(a: CanvasArtifactDetail, t: Target): string {
  const source = (id: string) =>
    a.assets[id]?.sha256 ?? a.assets[id]?.updatedAt ?? null;
  if (t.kind !== "page")
    return hash({
      entity: entity(a, t),
      source: t.kind === "board" ? source(t.id) : undefined,
    });
  return hash({
    page: entity(a, t),
    boards: Object.entries(a.config.boards)
      .filter(([, b]) => b.page === t.id)
      .map(([id, b]) => ({ id, ...b, source: source(id) })),
    notes: Object.entries(a.config.notes).filter(([, n]) => n.page === t.id),
    shapes: Object.entries(a.config.shapes).filter(([, n]) => n.page === t.id),
  });
}
export async function canvasContext(store: CanvasStore, input: unknown) {
  const args = canvasContextSchema.parse(input);
  if (args.patch) {
    if (!args.baseVersion)
      throw Error("baseVersion is required to update canvas context");
    return store.transaction(
      args.artifactId,
      {
        baseVersion: args.baseVersion,
        requestId: args.requestId,
        hash: hash(args.patch),
      },
      async (a) => {
        const c = (a.config.coordination ??= {
          assignments: {},
          tokenSets: {},
          feedback: {},
        });
        for (const token of args.patch!.tokenSets ?? []) {
          if (token.values === null) delete c.tokenSets[token.id];
          else {
            const values = Object.fromEntries(
              Object.entries(token.values).sort(([a], [b]) =>
                a.localeCompare(b),
              ),
            );
            c.tokenSets[token.id] = { values, hash: hash(values) };
          }
        }
        for (const assignment of args.patch!.assignments ?? []) {
          const name = key(assignment.target);
          if (assignment.value === null) {
            delete c.assignments[name];
            continue;
          }
          check(a, assignment.target);
          const previous = c.assignments[name];
          const value = assignment.merge
            ? { ...previous, ...assignment.value }
            : { ...assignment.value };
          for (const field of assignment.clearFields ?? []) delete value[field];
          // A merged token removal must not leave its old pinned hash behind.
          if (!value.tokenSet && "tokenHash" in value) delete value.tokenHash;
          if (value.variantOf) {
            check(a, value.variantOf);
            if (key(value.variantOf) === name)
              throw Error("A target cannot be its own variant");
          }
          const token = value.tokenSet && c.tokenSets[value.tokenSet];
          if (value.tokenSet && !token) throw Error("TOKEN_SET_NOT_FOUND");
          c.assignments[name] = {
            ...value,
            target: assignment.target,
            ...(token
              ? {
                  tokenHash:
                    assignment.merge &&
                    !assignment.rebaseToken &&
                    previous?.tokenSet === value.tokenSet
                      ? previous.tokenHash
                      : token.hash,
                }
              : {}),
          };
        }
        for (const feedback of args.patch!.feedback ?? []) {
          if (feedback.value === null) delete c.feedback[feedback.id];
          else {
            check(a, feedback.value.target);
            const previous = c.feedback[feedback.id];
            c.feedback[feedback.id] = {
              ...feedback.value,
              targetHash:
                feedback.value.observedVersion === store.version(a)
                  ? fingerprint(a, feedback.value.target)
                  : previous?.observedVersion ===
                        feedback.value.observedVersion &&
                      key(previous.target) === key(feedback.value.target)
                    ? previous.targetHash
                    : undefined,
            };
          }
        }
        for (const feedback of args.patch!.feedbackStatuses ?? []) {
          const existing = c.feedback[feedback.id];
          if (!existing) throw Error(`FEEDBACK_NOT_FOUND: ${feedback.id}`);
          existing.status = feedback.status;
        }
        return {
          assignments: Object.keys(c.assignments).length,
          tokenSets: Object.keys(c.tokenSets).length,
          feedback: Object.keys(c.feedback).length,
        };
      },
    );
  }
  const a = await store.get(args.artifactId);
  if (!a) throw Error("Canvas not found");
  if (args.target) check(a, args.target);
  const c = a.config.coordination ?? {
    assignments: {},
    tokenSets: {},
    feedback: {},
  };
  const assignments = Object.fromEntries(
    Object.entries(c.assignments)
      .filter(([, v]) => !args.target || key(v.target) === key(args.target))
      .map(([k, v]) => [
        k,
        {
          ...v,
          missing: !entity(a, v.target),
          tokenStale:
            !!v.tokenSet &&
            (!c.tokenSets[v.tokenSet] ||
              v.tokenHash !== c.tokenSets[v.tokenSet]?.hash),
        },
      ]),
  );
  const feedback = Object.fromEntries(
    Object.entries(c.feedback)
      .filter(([, v]) => !args.target || key(v.target) === key(args.target))
      .map(([k, v]) => [
        k,
        {
          ...v,
          missing: !entity(a, v.target),
          stale: v.targetHash
            ? v.targetHash !== fingerprint(a, v.target)
            : v.observedVersion !== store.version(a),
        },
      ]),
  );
  return {
    artifactId: a.id,
    version: store.version(a),
    currentPage: a.ui.pageId ?? a.config.launch?.page ?? a.config.pages[0]!.id,
    target: args.target
      ? {
          ref: args.target,
          value: entity(a, args.target),
          source:
            args.target.kind === "board"
              ? (a.assets[args.target.id] ?? null)
              : undefined,
        }
      : undefined,
    assignments,
    tokenSets: c.tokenSets,
    feedback,
  };
}
export async function canvasVariant(store: CanvasStore, input: unknown) {
  const args = canvasVariantSchema.parse(input);
  // Read inside the transaction: source and metadata come from the same version.
  return store.transaction(
    args.artifactId,
    {
      baseVersion: args.baseVersion,
      requestId: args.requestId,
      hash: hash(args),
    },
    async (a, sources) => {
      const board = a.config.boards[args.boardId];
      if (!board) throw Error("Board not found");
      if (a.config.boards[args.id]) throw Error("Variant id already exists");
      if (
        !canvasAssetType(args.id) ||
        canvasAssetType(args.id)?.kind !== canvasAssetType(args.boardId)?.kind
      )
        throw Error("Variant extension must match the original source kind");
      const source = a.assets[args.boardId];
      if (source) sources.set(args.id, await store.readSource(source.path));
      a.config.boards[args.id] = {
        ...structuredClone(board),
        title:
          args.title ??
          `${board.title ?? args.boardId} — variant`.slice(0, 200),
        page: args.page ?? board.page,
        x: args.x ?? board.x + board.w + 80,
        y: args.y ?? board.y,
      };
      a.config.order.push(args.id);
      const c = (a.config.coordination ??= {
        assignments: {},
        tokenSets: {},
        feedback: {},
      });
      const original = c.assignments[`board:${args.boardId}`];
      c.assignments[`board:${args.id}`] = {
        ...(original?.tokenSet
          ? { tokenSet: original.tokenSet, tokenHash: original.tokenHash }
          : {}),
        target: { kind: "board", id: args.id },
        owner: args.owner,
        variantOf: { kind: "board", id: args.boardId },
        basedOnVersion: args.baseVersion,
      };
      return {
        boardId: args.id,
        variantOf: args.boardId,
        sourceHash: source?.sha256 ?? null,
      };
    },
  );
}

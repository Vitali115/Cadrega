import { expect, it } from "vitest";
import {
  ARTIFACT_DRAG_MIME,
  MAX_ARTIFACT_ATTACHMENTS,
  artifactReferenceKey,
  artifactReferenceSchema,
  attachedArtifactsSchema,
  dedupeArtifactReferences,
  sameArtifactReference,
  type ArtifactReference,
} from "./artifact-references";
import { commandSchema } from "./index";

const CANVAS = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const SHA = "a".repeat(64);
const page: ArtifactReference = { kind: "page", id: "pg_1", title: "Brief", project: "/progetti/demo", color: "blue" };
const canvas: ArtifactReference = { kind: "canvas", id: CANVAS, title: "Home", pages: 2, boards: 5 };
const board: ArtifactReference = { kind: "canvas", id: CANVAS, title: "Home", pageId: "page-1", boardId: "Hero.dc.html", boardTitle: "Hero" };
const widget: ArtifactReference = { kind: "widget", conversationId: "chat-1", itemId: "item-1", title: "Grafico", sha256: SHA, visualKind: "widget", width: 640 };
const media: ArtifactReference = { kind: "media", id: "0b7c2f3e-1d4a-4c5b-8e6f-7a8b9c0d1e2f", name: "foto.png", mimeType: "image/png" };

it("names its drag type and its limit", () => {
  expect(ARTIFACT_DRAG_MIME).toBe("application/x-cadrega-artifact");
  expect(MAX_ARTIFACT_ATTACHMENTS).toBe(12);
});

it("parses each kind, and refuses what is out of bounds", () => {
  for (const ref of [page, canvas, board, widget, media]) expect(artifactReferenceSchema.parse(ref)).toEqual(ref);
  const bad = [
    { ...page, id: "../etc" },
    { ...page, id: "x".repeat(65) },
    { ...page, title: "t".repeat(501) },
    { ...canvas, id: "not-a-uuid" },
    { ...canvas, pages: -1 },
    { ...canvas, boards: 1.5 },
    { ...board, boardId: "b".repeat(121) },
    { ...widget, sha256: "A".repeat(64) },
    { ...widget, width: 0 },
    { ...widget, width: Infinity },
    { ...widget, visualKind: "page" },
    { ...widget, artifactId: "nope" },
    { ...media, id: "" },
    { ...media, id: "m".repeat(129) },
    { kind: "chat", id: "x", title: "y" },
  ];
  for (const ref of bad) expect(artifactReferenceSchema.safeParse(ref).success, JSON.stringify(ref)).toBe(false);
  // A field a newer window adds is dropped, not a reason to refuse the message.
  expect(artifactReferenceSchema.parse({ ...page, later: true })).toEqual(page);
  expect(attachedArtifactsSchema.safeParse(Array.from({ length: 13 }, (_, i) => ({ ...page, id: `p${i}` }))).success).toBe(false);
});

it("keys each artifact by what names it, never by its title", () => {
  expect(artifactReferenceKey(page)).toBe("page:pg_1");
  expect(artifactReferenceKey(canvas)).toBe(`canvas:${CANVAS}`);
  expect(artifactReferenceKey(board)).toBe(`canvas:${CANVAS}:page-1:Hero.dc.html`);
  expect(artifactReferenceKey({ ...board, pageId: undefined })).toBe(`canvas:${CANVAS}::Hero.dc.html`);
  expect(artifactReferenceKey(widget)).toBe("widget:chat-1:item-1");
  expect(artifactReferenceKey(media)).toBe(`media:${media.id}`);
  expect(sameArtifactReference(page, { ...page, title: "Rinominata" })).toBe(true);
  // A whole canvas and one of its boards are two references.
  expect(sameArtifactReference(canvas, board)).toBe(false);
});

it("dedupes in order and stops at the limit", () => {
  expect(dedupeArtifactReferences([page, canvas, { ...page, title: "di nuovo" }, board, widget, canvas, media])).toEqual([page, canvas, board, widget, media]);
  const many = Array.from({ length: 20 }, (_, i): ArtifactReference => ({ kind: "page", id: `p${i % 15}`, title: `${i}` }));
  const kept = dedupeArtifactReferences(many);
  expect(kept).toHaveLength(MAX_ARTIFACT_ATTACHMENTS);
  expect(kept.map((r) => artifactReferenceKey(r))).toEqual(Array.from({ length: 12 }, (_, i) => `page:p${i}`));
});

it("rides on run.start, queue.add and queue.edit, optional", () => {
  const selection = { provider: "codex" as const };
  const id = "4f9c1a52-0c1e-4d6b-9b9a-5e8b9c1d2e3f";
  const run = commandSchema.parse({ method: "run.start", conversationId: "c", text: "guarda", artifacts: [page, media] });
  expect(run).toMatchObject({ artifacts: [page, media] });
  expect(commandSchema.parse({ method: "run.start", conversationId: "c", text: "guarda" })).not.toHaveProperty("artifacts");
  expect(commandSchema.parse({ method: "queue.add", id, conversationId: "c", text: "", artifacts: [canvas], selection })).toMatchObject({ artifacts: [canvas] });
  expect(commandSchema.parse({ method: "queue.edit", id, conversationId: "c", revision: 1, text: "", artifacts: [board], selection })).toMatchObject({ artifacts: [board] });
  expect(commandSchema.safeParse({ method: "run.start", conversationId: "c", text: "x", artifacts: [{ ...widget, sha256: "zz" }] }).success).toBe(false);
  // canvas.create takes its project and chat, both optional.
  expect(commandSchema.parse({ method: "canvas.create", title: "T", project: "/p", conversationId: "c" })).toMatchObject({ project: "/p", conversationId: "c" });
  expect(commandSchema.parse({ method: "canvas.create" })).toEqual({ method: "canvas.create" });
});

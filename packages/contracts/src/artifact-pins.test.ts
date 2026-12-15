import { expect, it } from "vitest";
import { MAX_ARTIFACT_PINS, STORED_PIN_KINDS, artifactPinSchema } from "./artifact-pins";
import { ARTIFACT_THUMB_STACK, PAGE_THUMB_SIZE, type ArtifactReference } from "./artifact-references";
import { commandSchema } from "./index";

const widget: ArtifactReference = { kind: "widget", conversationId: "chat-1", itemId: "item-1", title: "Grafico", sha256: "a".repeat(64) };

it("a pin is a reference as pinned and its moment", () => {
  expect(artifactPinSchema.parse({ ref: widget, pinnedAt: 5 })).toEqual({ ref: widget, pinnedAt: 5 });
  expect(artifactPinSchema.safeParse({ ref: widget, pinnedAt: -1 }).success).toBe(false);
  expect(artifactPinSchema.safeParse({ ref: { kind: "hologram" }, pinnedAt: 1 }).success).toBe(false);
  expect(STORED_PIN_KINDS).toEqual(["widget", "media"]);
  expect(MAX_ARTIFACT_PINS).toBe(500);
  expect(PAGE_THUMB_SIZE).toEqual({ w: 760, h: 1013 });
  expect(ARTIFACT_THUMB_STACK).toBe(3);
});

it("names the pin, the pins and the thumb commands with a validated reference", () => {
  expect(commandSchema.parse({ method: "artifacts.pins" })).toEqual({ method: "artifacts.pins" });
  expect(commandSchema.parse({ method: "artifacts.pin", ref: widget, pinned: true })).toEqual({ method: "artifacts.pin", ref: widget, pinned: true });
  expect(commandSchema.parse({ method: "artifacts.thumb", ref: { kind: "page", id: "pg_1", title: "Brief" } })).toMatchObject({ method: "artifacts.thumb" });
  expect(commandSchema.safeParse({ method: "artifacts.pin", ref: widget }).success).toBe(false);
  expect(commandSchema.safeParse({ method: "artifacts.thumb", ref: { ...widget, sha256: "../x" } }).success).toBe(false);
  expect(commandSchema.safeParse({ method: "artifacts.thumb", ref: { kind: "canvas", id: "nope", title: "x" } }).success).toBe(false);
});

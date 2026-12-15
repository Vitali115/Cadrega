import { describe, expect, it } from "vitest";
import fixture from "./fixtures/shell-work-and-refs.json";
import delegationFixture from "./fixtures/delegation.json";
import windowFixture from "./fixtures/computer-jobs/window.json";
import { chatReferenceSchema } from "./chat-references";
import { delegationRowSchema } from "./delegation";
import {
  composerContextSchema,
  helperToShellSchema,
  shellRequestSchema,
  shellToHelperSchema,
  surfaceContextSchema,
} from "./shell";

describe("Delivery 4 (pagine-lavoro): shell contract for delegations, job panels and chat references", () => {
  it("validates delegation.observe (shell -> helper)", () => {
    for (const ok of fixture.shellToHelper.valid) {
      expect(shellToHelperSchema.safeParse(ok).success, JSON.stringify(ok)).toBe(true);
    }
    for (const bad of fixture.shellToHelper.invalid) {
      expect(shellToHelperSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("validates delegation.rows using DelegationRow directly (helper -> shell)", () => {
    for (const ok of fixture.helperToShell.valid) {
      expect(helperToShellSchema.safeParse(ok).success, JSON.stringify(ok)).toBe(true);
    }
    for (const bad of fixture.helperToShell.invalid) {
      expect(helperToShellSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("accepts every row from delegation.json in delegation.rows", () => {
    for (const row of delegationFixture.rows) {
      expect(delegationRowSchema.safeParse(row).success, JSON.stringify(row)).toBe(true);
      const wrapped = { type: "delegation.rows", owner: "conv-parent", watch: 1, revision: 1, rows: [row] };
      expect(helperToShellSchema.safeParse(wrapped).success, JSON.stringify(row)).toBe(true);
    }
  });

  it("validates remote.panel op:job (remote & local, never names a chat) and OpenChatReference with source/exposure/requestId", () => {
    for (const ok of fixture.shellRequest.valid) {
      expect(shellRequestSchema.safeParse(ok).success, JSON.stringify(ok)).toBe(true);
    }
    for (const bad of fixture.shellRequest.invalid) {
      expect(shellRequestSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    const stripped = shellRequestSchema.parse({
      action: "remote.panel",
      owner: "conv-parent-1",
      exposure: 4,
      op: "job",
      delegationId: "del-0001",
      jobChatId: "spoofed-chat",
      targetPin: "K".repeat(43),
    });
    expect(stripped).toEqual({
      action: "remote.panel",
      owner: "conv-parent-1",
      exposure: 4,
      op: "job",
      delegationId: "del-0001",
    });
  });

  it("validates surface.context.remotePanel, chatReferences and chatReferenceResult (all 6 statuses + null)", () => {
    for (const ok of fixture.surfaceContext.valid) {
      expect(surfaceContextSchema.safeParse(ok).success, JSON.stringify(ok)).toBe(true);
    }
    for (const bad of fixture.surfaceContext.invalid) {
      expect(surfaceContextSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("validates ChatReference drag payloads (one shape per thing from chat-references.ts)", () => {
    for (const ok of fixture.chatDrag.valid) {
      expect(chatReferenceSchema.safeParse(ok).success, JSON.stringify(ok)).toBe(true);
    }
    for (const bad of fixture.chatDrag.invalid) {
      expect(chatReferenceSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("validates cross-Computer composer bands (same chat id on both Computers, keyboard: null) and window.json directions", () => {
    const { localMotherWithRemoteJob, remoteMotherWithLocalJob } = fixture.composerBands;
    for (const ctx of [
      localMotherWithRemoteJob.local,
      localMotherWithRemoteJob.remoteRightOnly,
      remoteMotherWithLocalJob.remoteLeft,
      remoteMotherWithLocalJob.localSide,
    ]) {
      expect(composerContextSchema.parse(ctx)).toEqual(ctx);
      expect(surfaceContextSchema.parse({ composer: ctx }).composer).toEqual(ctx);
    }
    for (const dir of windowFixture.directions) {
      expect(
        shellRequestSchema.safeParse({
          action: "remote.panel",
          owner: dir.asker.chatId,
          source: dir.asker.chatId,
          exposure: 1,
          op: "job",
          delegationId: dir.delegationId,
        }).success,
      ).toBe(true);
    }
  });
});

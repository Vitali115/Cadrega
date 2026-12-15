import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import {
  applyWorkspaceOp,
  commandSchema,
  emptyWorkspace,
  workspaceFromSaved,
  workspaceOpSchema,
  workspaceStateSchema,
  workspaceToSaved,
  VOICE_FRAME_MAX_BYTES,
  voiceCallRecordSchema,
  voiceCallCardSchema,
} from "./index";

it("keeps titles optional on wire 4 and bounds both records and cards", () => {
  for (const { title } of [voiceCallCardSchema.shape, voiceCallRecordSchema.shape]) {
    expect(title.safeParse(undefined).success).toBe(true);
    expect(title.safeParse("a".repeat(120)).success).toBe(true);
    expect(title.safeParse("a".repeat(121)).success).toBe(false);
  }
});

it("opens and restores one voice tab, with a launcher for older readers", () => {
  const voice = { mode: "live", callId: randomUUID(), linkedChatId: randomUUID() };
  const op = workspaceOpSchema.parse({ type: "voice.open", owner: "chat-a", voice, id: randomUUID() });
  const doc = applyWorkspaceOp(emptyWorkspace(), op);
  expect(doc.tabs[0]).toMatchObject({ type: "voice", voice });
  const saved = workspaceToSaved(doc);
  expect(saved.tabs[0]).toMatchObject({ type: "launcher", tool: "voice" });
  const restored = workspaceFromSaved(workspaceStateSchema.parse(saved));
  expect(restored.tabs[0]).toMatchObject({ type: "voice", voice });
  const next = applyWorkspaceOp(
    restored,
    workspaceOpSchema.parse({ ...op, id: randomUUID(), voice: { ...voice, mode: "transcript" } }),
  );
  expect(next.tabs).toHaveLength(1);
  expect(next.tabs[0]?.voice?.mode).toBe("transcript");
});
it("bounds decoded frames and rejects unknown fields including nested ones", () => {
  const frame = { method: "voice.call.frame", callId: "a", source: "screen", mime: "image/jpeg" };
  for (const extra of [0, 1])
    expect(
      commandSchema.safeParse({ ...frame, dataBase64: Buffer.alloc(VOICE_FRAME_MAX_BYTES + extra).toString("base64") }).success,
    ).toBe(extra === 0);
  expect(commandSchema.safeParse({ method: "voice.call.start", speed: 2.1 }).success).toBe(false);
  expect(commandSchema.safeParse({ method: "voice.call.end", callId: "a", unknown: 1 }).success).toBe(false);
  expect(
    commandSchema.safeParse({
      method: "voice.call.transcript",
      callId: "a",
      entry: { id: "b", role: "user", text: "ciao", at: 0, run: true },
    }).success,
  ).toBe(false);
});

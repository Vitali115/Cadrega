import { expect, it } from "vitest";
import { commandSchema, conversationGoalSchema, conversationGoalStatusSchema } from "./index";
import { WIRE_VERSION } from "./wire";

it("keeps all native goal states readable and only user actions writable on Wire 4", () => {
  expect(WIRE_VERSION).toBe(4);
  const base = { method: "goal.set", conversationId: "chat" };
  for (const status of conversationGoalStatusSchema.options) {
    expect(conversationGoalSchema.parse({
      objective: "Check", status, createdAt: 1000, updatedAt: 2000, timeUsedSeconds: 1, tokenBudget: null,
    }).status).toBe(status);
    expect(commandSchema.safeParse({ ...base, status }).success).toBe(["active", "paused", "complete"].includes(status));
  }
  expect(commandSchema.parse({ ...base, objective: " edit " })).toEqual({ ...base, objective: "edit" });
  expect(commandSchema.safeParse({ ...base, objective: " " }).success).toBe(false);
  expect(commandSchema.parse({ ...base, method: "goal.clear" }).method).toBe("goal.clear");
});

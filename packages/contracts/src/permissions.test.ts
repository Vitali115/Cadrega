import { expect, it } from "vitest";
import { commandSchema, permissionPreferencesSchema } from "./index";
import {
  permissionModeFor,
  permissionModes,
  resolvePermissionOption,
} from "./permissions";
it("offers exactly three Codex and four Claude modes, never Plan", () => {
  expect(permissionModes("codex").map((o) => o.id)).toEqual([
    "ask",
    "auto",
    "fullAccess",
  ]);
  expect(permissionModes("claude").map((o) => o.id)).toEqual([
    "auto",
    "ask",
    "acceptEdits",
    "fullAccess",
  ]);
  expect(permissionModeFor(undefined, "codex")).toBe("ask");
  expect(permissionModeFor({ codex: "fullAccess" }, "claude")).toBe("ask");
});
it("validates provider-specific persisted preferences and preserves legacy requests", () => {
  expect(
    permissionPreferencesSchema.safeParse({ codex: "acceptEdits" }).success,
  ).toBe(false);
  expect(
    commandSchema.parse({
      method: "conversation.create",
      cwd: "/tmp",
      provider: "codex",
      permissions: { claude: "auto" },
    }),
  ).toMatchObject({ permissions: { claude: "auto" } });
  expect(
    commandSchema.safeParse({
      method: "permissions.configure",
      conversationId: "c",
      provider: "claude",
      mode: "plan",
    }).success,
  ).toBe(false);
  expect(resolvePermissionOption({}, true).scope).toBe("once");
  expect(resolvePermissionOption({}, false).id).toBe("deny");
});
it("rejects forged grants, inconsistent booleans and questionnaire mode changes", () => {
  const options = [
    {
      id: "remember",
      allow: true,
      label: "Always",
      scope: "persistent" as const,
    },
  ];
  expect(() => resolvePermissionOption({}, true, "remember")).toThrow();
  expect(() =>
    resolvePermissionOption({ options }, false, "remember"),
  ).toThrow();
  expect(() =>
    resolvePermissionOption({ questions: [{}], options }, true, "remember"),
  ).toThrow();
  expect(resolvePermissionOption({ options }, true, "remember")).toEqual(
    options[0],
  );
});
it("requires an explicit turn choice instead of upgrading a legacy boolean approval", () => {
  const turn = {
    id: "turn",
    label: "Consenti per questo turno",
    allow: true,
    scope: "turn" as const,
  };
  const request = {
    options: [
      { id: "deny", label: "Nega", allow: false, scope: "once" as const },
      turn,
    ],
  };
  expect(resolvePermissionOption(request, true, "turn")).toEqual(turn);
  expect(() => resolvePermissionOption(request, true)).toThrow("not offered");
  expect(() => resolvePermissionOption(request, true, "once")).toThrow(
    "not offered",
  );
  expect(resolvePermissionOption(request, false).id).toBe("deny");
});

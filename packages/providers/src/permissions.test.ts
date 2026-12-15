import { describe, expect, it } from "vitest";
import {
  codexPermissionConfig,
  codexTurnPermissions,
  claudePermissionConfig,
  codexPermissionOptions,
  codexPermissionResult,
  claudePermissionOptions,
  claudePermissionPresentation,
} from "./permissions";
const command = "item/commandExecution/requestApproval";

describe("native permission modes", () => {
  it("maps all seven modes, keeping Auto distinct from bypass", () => {
    expect(codexPermissionConfig("ask")).toEqual({
      approvalPolicy: "on-request",
      sandbox: "workspace-write",
      approvalsReviewer: "user",
    });
    expect(codexPermissionConfig("auto")).toEqual({
      approvalPolicy: "on-request",
      sandbox: "workspace-write",
      approvalsReviewer: "auto_review",
    });
    expect(codexPermissionConfig("fullAccess")).toEqual({
      approvalPolicy: "never",
      sandbox: "danger-full-access",
      approvalsReviewer: "user",
    });
    expect(claudePermissionConfig("ask")).toEqual({
      permissionMode: "default",
    });
    expect(claudePermissionConfig("auto")).toEqual({ permissionMode: "auto" });
    expect(claudePermissionConfig("acceptEdits")).toEqual({
      permissionMode: "acceptEdits",
    });
    expect(claudePermissionConfig("fullAccess")).toEqual({
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
    });
    expect(() => codexPermissionConfig("acceptEdits")).toThrow();
  });
  it("resets sticky review and sandbox on every native turn", () => {
    expect(codexTurnPermissions("fullAccess").sandboxPolicy.type).toBe(
      "dangerFullAccess",
    );
    expect(codexTurnPermissions("auto").approvalsReviewer).toBe("auto_review");
    expect(codexTurnPermissions("ask")).toMatchObject({
      approvalsReviewer: "user",
      approvalPolicy: "on-request",
      sandboxPolicy: { type: "workspaceWrite", networkAccess: false },
    });
  });
});
describe("request-scoped choices", () => {
  it("does not invent a remembered Codex permission", () => {
    expect(codexPermissionOptions(command, {}).map((o) => o.id)).toEqual([
      "deny",
      "once",
    ]);
    expect(() =>
      codexPermissionResult(command, {}, { allow: true, optionId: "remember" }),
    ).toThrow();
    expect(codexPermissionResult(command, {}, { allow: false })).toEqual({
      decision: "decline",
    });
  });
  it("distinguishes persistent prefix amendments, session grants and once", () => {
    const p = {
      proposedExecpolicyAmendment: ["git", "fetch"],
      availableDecisions: [
        "accept",
        "decline",
        {
          acceptWithExecpolicyAmendment: {
            execpolicy_amendment: ["git", "fetch"],
          },
        },
      ],
    };
    expect(
      codexPermissionResult(command, p, { allow: true, optionId: "once" }),
    ).toEqual({ decision: "accept" });
    expect(
      codexPermissionResult(command, p, { allow: true, optionId: "remember" }),
    ).toEqual({
      decision: {
        acceptWithExecpolicyAmendment: {
          execpolicy_amendment: ["git", "fetch"],
        },
      },
    });
    expect(
      codexPermissionOptions(command, p).find((o) => o.id === "remember")
        ?.scope,
    ).toBe("persistent");
    expect(
      codexPermissionResult(
        command,
        { availableDecisions: ["accept", "acceptForSession", "decline"] },
        { allow: true, optionId: "session" },
      ),
    ).toEqual({ decision: "acceptForSession" });
  });
  it("grants only the permissions requested, with an explicit native lifetime", () => {
    const method = "item/permissions/requestApproval",
      p = { permissions: { network: { enabled: true } } };
    expect(codexPermissionResult(method, p, { allow: false })).toEqual({
      permissions: {},
      scope: "turn",
    });
    expect(
      codexPermissionResult(method, p, { allow: true, optionId: "session" }),
    ).toEqual({ permissions: p.permissions, scope: "session" });
  });
  it("never presents a turn-wide profile grant as an approval for one operation", () => {
    const method = "item/permissions/requestApproval";
    const p = { permissions: { network: { enabled: true }, fileSystem: null } };
    const options = codexPermissionOptions(method, p);
    expect(options.filter((o) => o.allow).map((o) => o.scope)).toEqual([
      "session",
      "turn",
    ]);
    expect(options.find((o) => o.id === "turn")).toMatchObject({
      label: "Consenti per questo turno",
      scope: "turn",
    });
    expect(
      codexPermissionResult(method, p, { allow: true, optionId: "turn" }),
    ).toEqual({
      permissions: p.permissions,
      scope: "turn",
    });
    for (const optionId of [undefined, "once", "remember"])
      expect(() =>
        codexPermissionResult(method, p, { allow: true, optionId }),
      ).toThrow("Unsupported");
  });
  it("does not offer once when the provider withholds that decision", () => {
    const p = { availableDecisions: ["decline", "cancel"] };
    expect(
      codexPermissionOptions(command, p).some((o) => o.id === "once"),
    ).toBe(false);
    expect(() => codexPermissionResult(command, p, { allow: true })).toThrow();
  });
  it("preserves the exact Claude suggestion, prioritizing project-local persistence", () => {
    const session = {
      type: "addRules",
      destination: "session",
      behavior: "allow",
      rules: [{ toolName: "Read", ruleContent: "//etc/hosts" }],
    };
    const local = { ...session, destination: "localSettings" };
    const described = claudePermissionOptions("Read", [session, local]);
    expect(described.remembered).toBe(local);
    expect(described.options.find((o) => o.id === "remember")?.scope).toBe(
      "persistent",
    );
    expect(claudePermissionOptions("Read", [session]).options[1]?.scope).toBe(
      "session",
    );
    expect(session.destination).toBe("session");
  });
  it("never turns a remembered request into bypass or an unrestricted shell rule", () => {
    const unsafe = [
      { type: "setMode", mode: "bypassPermissions", destination: "session" },
      {
        type: "addRules",
        destination: "localSettings",
        behavior: "allow",
        rules: [{ toolName: "Bash", ruleContent: "*" }],
      },
      {
        type: "addRules",
        destination: "localSettings",
        behavior: "allow",
        rules: [{ toolName: "Bash" }],
      },
      {
        type: "addRules",
        destination: "localSettings",
        behavior: "deny",
        rules: [{ toolName: "Bash", ruleContent: "git fetch" }],
      },
    ];
    expect(claudePermissionOptions("Bash", unsafe).remembered).toBeUndefined();
    expect(claudePermissionOptions("Bash", unsafe).options).toHaveLength(2);
  });
  it("separates the resource, reason and code for the supplied hosts example", () => {
    expect(
      claudePermissionPresentation(
        "Read",
        { file_path: "/etc/hosts" },
        "Path is outside allowed working directories",
      ),
    ).toEqual({
      title: "Consentire a Claude di leggere hosts?",
      resource: "/etc/hosts",
      detail: "/etc/hosts",
      reason: "Path is outside allowed working directories",
    });
  });
  it("says a message to a Bot in words, with the message as the detail", () => {
    expect(
      claudePermissionPresentation("mcp__cadrega_bots__bots_send", {
        to: ["Codi"],
        text: "Quanto fa 12 per 12?",
      }),
    ).toMatchObject({
      title: "Consentire a Claude di scrivere a Codi?",
      detail: "Quanto fa 12 per 12?",
    });
    expect(
      claudePermissionPresentation("mcp__cadrega_bots__bots_send", {
        to: ["cae7d65c-7658-432c-9434-68e1e79211aa"],
        text: "Ciao",
      }).title,
    ).toBe("Consentire a Claude di scrivere a un Bot?");
    expect(
      claudePermissionPresentation("mcp__cadrega_bots__bots_list", {}).title,
    ).toBe("Consentire a Claude di vedere i tuoi Bot?");
  });
});

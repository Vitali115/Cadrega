import { t } from "@cadrega/i18n";
import type { PermissionMode, PermissionOption } from "@cadrega/contracts";
import { ONCE_OPTIONS } from "../../contracts/src/permissions";

export function codexPermissionConfig(mode: PermissionMode = "ask") {
  if (mode === "acceptEdits")
    throw new Error("Codex has no acceptEdits permission mode");
  return {
    approvalPolicy:
      mode === "fullAccess" ? ("never" as const) : ("on-request" as const),
    sandbox:
      mode === "fullAccess"
        ? ("danger-full-access" as const)
        : ("workspace-write" as const),
    // Explicit on every start/resume/continuation: never inherit sticky auto review.
    approvalsReviewer:
      mode === "auto" ? ("auto_review" as const) : ("user" as const),
  };
}
export function codexTurnPermissions(mode: PermissionMode = "ask") {
  const { sandbox, ...review } = codexPermissionConfig(mode);
  return {
    ...review,
    sandboxPolicy:
      sandbox === "danger-full-access"
        ? { type: "dangerFullAccess" as const }
        : {
            type: "workspaceWrite" as const,
            writableRoots: [],
            networkAccess: false,
            excludeTmpdirEnvVar: false,
            excludeSlashTmp: false,
          },
  };
}
export function claudePermissionConfig(mode: PermissionMode = "ask", plan = false) {
  if (plan) return { permissionMode: "plan" as const };
  return {
    permissionMode:
      mode === "ask"
        ? ("default" as const)
        : mode === "fullAccess"
          ? ("bypassPermissions" as const)
          : mode,
    ...(mode === "fullAccess" ? { allowDangerouslySkipPermissions: true } : {}),
  };
}
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function text(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}
function sessionDescription() {
  return t("core.provider.permission.session");
}

/** Keep the original provider-owned proposal; never construct a broader rule. */
export function claudePermissionOptions<T>(
  tool: string,
  suggestions?: readonly T[],
) {
  const candidates = (suggestions ?? []).filter((suggestion) => {
    const s = record(suggestion);
    if (
      !["localSettings", "projectSettings", "userSettings", "session"].includes(
        String(s.destination),
      )
    )
      return false;
    if (s.type === "addDirectories")
      return (
        Array.isArray(s.directories) &&
        s.directories.length > 0 &&
        s.directories.every((d) => typeof d === "string" && !!d)
      );
    if (
      s.type !== "addRules" ||
      s.behavior !== "allow" ||
      !Array.isArray(s.rules) ||
      !s.rules.length
    )
      return false;
    return s.rules.every((rule) => {
      const r = record(rule);
      // An unrestricted Bash/Read rule is not equivalent to allowing this request.
      return (
        r.toolName === tool &&
        (tool.startsWith("mcp__") ||
          (typeof r.ruleContent === "string" &&
            !!r.ruleContent.trim() &&
            r.ruleContent.trim() !== "*"))
      );
    });
  });
  const remembered =
    candidates.find((s) => record(s).destination === "localSettings") ??
    candidates[0];
  const options: PermissionOption[] = ONCE_OPTIONS.map((o) => ({ ...o }));
  if (remembered !== undefined) {
    const s = record(remembered),
      persistent = s.destination !== "session";
    const rule =
      s.type === "addDirectories"
        ? `Directory: ${(s.directories as string[]).join(", ")}`
        : (s.rules as unknown[])
            .map((r) => {
              const value = record(r);
              return `${value.toolName}(${value.ruleContent ?? ""})`;
            })
            .join(", ");
    options.splice(1, 0, {
      id: "remember",
      label: persistent ? "Consenti sempre" : "Consenti per la sessione",
      allow: true,
      scope: persistent ? "persistent" : "session",
      description: `${rule}. ${persistent ? t("core.provider.permission.saved", { destination: String(s.destination) }) : sessionDescription()}`,
    });
  }
  return { options, remembered };
}
/** Cadrega's own tools for Bots, said the way the person thinks of them. */
function botsAction(tool: string, input: Record<string, unknown>) {
  const prefix = "mcp__cadrega_bots__";
  if (!tool.startsWith(prefix)) return undefined;
  const to = Array.isArray(input.to)
    ? input.to.filter((v): v is string => typeof v === "string" && !!v)
    : [];
  // An id says nothing to the person: name the recipients only when the model used names.
  const named =
    to.length && to.every((v) => !/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(v))
      ? to.join(", ")
      : undefined;
  switch (tool.slice(prefix.length)) {
    case "bots_list":
      return "vedere i tuoi Bot";
    case "bots_send":
      return `scrivere a ${named ?? (to.length > 1 ? "alcuni Bot" : "un Bot")}`;
    case "bots_group_create":
      return `aprire il gruppo «${text(input.title) ?? "nuovo"}»`;
    case "bots_group_send":
      return "scrivere in un gruppo di Bot";
    default:
      return undefined;
  }
}
export function claudePermissionPresentation(
  tool: string,
  input: Record<string, unknown>,
  reason?: string,
) {
  const resource =
    text(input.file_path) ??
    text(input.path) ??
    text(input.command) ??
    text(input.url);
  const name = resource?.split(/[\\/]/).filter(Boolean).at(-1);
  const bots = botsAction(tool, input);
  const action =
    tool === "Read"
      ? `leggere ${name ?? "il file"}`
      : ["Edit", "Write", "MultiEdit"].includes(tool)
        ? `modificare ${name ?? "il file"}`
        : tool === "Bash"
          ? "eseguire questo comando"
          : (bots ?? `usare ${tool}`);
  return {
    title: `Consentire a Claude di ${action}?`,
    resource,
    reason,
    detail:
      tool === "Read" && resource
        ? resource
        : ((bots ? text(input.text) : undefined) ??
          text(input.command) ??
          JSON.stringify(input, null, 2).slice(0, 24000)),
  };
}
export interface CodexPermissionRequest {
  [key: string]: unknown;
  availableDecisions?: unknown;
  proposedExecpolicyAmendment?: unknown;
  permissions?: unknown;
}
export function codexPermissionOptions(
  method: string,
  p: CodexPermissionRequest,
): PermissionOption[] {
  // A permission profile cannot be granted for a single operation. Do not offer
  // a legacy `once` choice that would silently authorize the rest of the turn.
  if (method === "item/permissions/requestApproval")
    return [
      { ...ONCE_OPTIONS[0]! },
      {
        id: "session",
        label: "Consenti per la sessione",
        allow: true,
        scope: "session",
        description: sessionDescription(),
      },
      {
        id: "turn",
        label: "Consenti per questo turno",
        allow: true,
        scope: "turn",
        description:
          "I permessi richiesti valgono fino alla fine del turno Codex, anche per le operazioni successive.",
      },
    ];
  const options = ONCE_OPTIONS.map((o) => ({ ...o }));
  const choices = Array.isArray(p.availableDecisions)
    ? p.availableDecisions
    : undefined;
  // Some network requests explicitly withhold plain accept. Never invent it.
  if (choices && !choices.includes("accept")) options.splice(1, 1);
  const amendment = p.proposedExecpolicyAmendment;
  const persistent =
    method === "item/commandExecution/requestApproval" &&
    Array.isArray(amendment) &&
    amendment.length > 0 &&
    amendment.every((a) => typeof a === "string" && !!a) &&
    (!choices ||
      choices.some((choice) => !!record(choice).acceptWithExecpolicyAmendment));
  if (persistent)
    options.splice(1, 0, {
      id: "remember",
      label: "Consenti sempre",
      allow: true,
      scope: "persistent",
      description: `Regola nativa Codex per il prefisso: ${JSON.stringify(amendment)}. Vale anche per futuri comandi corrispondenti, non solo per questa conversazione.`,
    });
  else if (
    choices?.includes("acceptForSession") ||
    (method === "item/fileChange/requestApproval" && !choices)
  )
    options.splice(1, 0, {
      id: "session",
      label: "Consenti per la sessione",
      allow: true,
      scope: "session",
      description: sessionDescription(),
    });
  return options;
}
export function codexPermissionResult(
  method: string,
  p: CodexPermissionRequest,
  answer: { allow: boolean; optionId?: string },
) {
  const optionId = answer.optionId ?? (answer.allow ? "once" : "deny");
  const option = codexPermissionOptions(method, p).find(
    (o) => o.id === optionId && o.allow === answer.allow,
  );
  if (!option) throw new Error("Unsupported native approval decision");
  if (method === "item/permissions/requestApproval")
    return {
      permissions: answer.allow ? (p.permissions ?? {}) : {},
      scope: optionId === "session" ? "session" : "turn",
    };
  if (optionId === "remember")
    return {
      decision: {
        acceptWithExecpolicyAmendment: {
          execpolicy_amendment: p.proposedExecpolicyAmendment,
        },
      },
    };
  return {
    decision:
      optionId === "session"
        ? "acceptForSession"
        : answer.allow
          ? "accept"
          : "decline",
  };
}
export function codexPermissionPresentation(
  method: string,
  p: CodexPermissionRequest,
) {
  const command =
    typeof p.command === "string"
      ? p.command
      : Array.isArray(p.command)
        ? p.command.join(" ")
        : undefined;
  return {
    title:
      method === "item/commandExecution/requestApproval"
        ? "Consentire a Codex di eseguire questo comando?"
        : method === "item/fileChange/requestApproval"
          ? "Consentire a Codex di modificare questi file?"
          : "Concedere a Codex questi permessi?",
    resource: command ?? text(p.grantRoot) ?? text(p.cwd),
    reason: text(p.reason),
    detail:
      command ??
      JSON.stringify(p.changes ?? p.permissions ?? p, null, 2).slice(0, 24000),
  };
}

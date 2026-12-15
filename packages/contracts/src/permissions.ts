/** Permissions are conversation/provider preferences, not model loadout settings. */
export type PermissionMode = "ask" | "auto" | "acceptEdits" | "fullAccess";
export interface PermissionPreferences {
  codex?: Exclude<PermissionMode, "acceptEdits">;
  claude?: PermissionMode;
  grok?: PermissionMode;
  meta?: "ask" | "fullAccess";
  antigravity?: Exclude<PermissionMode, "auto">;
  opencode?: Exclude<PermissionMode, "auto">;
  demo?: "ask";
}
export interface PermissionOption {
  id: string;
  label: string;
  allow: boolean;
  scope: "once" | "turn" | "session" | "persistent";
  /** The actual rule and its lifetime, displayed before granting it. */
  description?: string;
}
export const ONCE_OPTIONS: readonly PermissionOption[] = [
  { id: "deny", label: "Nega", allow: false, scope: "once" },
  { id: "once", label: "Consenti una volta", allow: true, scope: "once" },
];
export interface PermissionModeOption {
  id: PermissionMode;
  label: string;
  description: string;
}
const ASK_CODEX: PermissionModeOption = {
  id: "ask",
  label: "Richiedi approvazione",
  description: "Chiedi prima di operare fuori dal workspace o usare Internet",
};
export function permissionModes(
  provider: string,
): readonly PermissionModeOption[] {
  if (provider === "antigravity")
    return [
      { id: "ask", label: "Manuale", description: "Le richieste native di Antigravity arrivano in questa chat" },
      { id: "acceptEdits", label: "Accetta modifiche", description: "Accetta le modifiche ai file; chiedi per gli altri strumenti" },
      { id: "fullAccess", label: "Accesso completo", description: "Accetta gli strumenti senza richieste di approvazione; le domande richiedono sempre una risposta" },
    ];
  // OpenCode's own permission rules (ask/allow per tool), set by the session's ruleset.
  if (provider === "opencode")
    return [
      { id: "ask", label: "Manuale", description: "Le richieste di permesso di OpenCode arrivano in questa chat" },
      { id: "acceptEdits", label: "Accetta modifiche", description: "Accetta le modifiche ai file; chiedi per comandi e altri strumenti" },
      { id: "fullAccess", label: "Accesso completo", description: "Accetta gli strumenti senza richieste di approvazione; le domande richiedono sempre una risposta" },
    ];
  if (provider === "meta")
    return [
      { id: "ask", label: "Permessi nativi", description: "Sandbox e approvazioni gestiti da Meta Code; le richieste arrivano in questa chat" },
      { id: "fullAccess", label: "Accesso completo", description: "Accesso senza sandbox e senza richieste di approvazione" },
    ];
  if (provider === "codex")
    return [
      ASK_CODEX,
      {
        id: "auto",
        label: "Approva per me",
        description:
          "Affida le richieste al revisore nativo; le azioni rischiose possono essere bloccate",
      },
      {
        id: "fullAccess",
        label: "Accesso completo",
        description:
          "Accesso senza restrizioni a Internet e ai file del computer",
      },
    ];
  if (provider === "claude" || provider === "grok")
    return [
      {
        id: "auto",
        label: "Auto",
        description: `${provider === "grok" ? "Grok" : "Claude"} gestisce le decisioni sui permessi`,
      },
      {
        id: "ask",
        label: "Manuale",
        description: "Chiedi prima delle operazioni che richiedono un permesso",
      },
      {
        id: "acceptEdits",
        label: "Accetta modifiche",
        description:
          "Accetta le modifiche ai file; gli altri permessi restano controllati",
      },
      {
        id: "fullAccess",
        label: "Ignora autorizzazioni",
        description:
          "Accetta tutti i permessi, senza i controlli di approvazione",
      },
    ];
  return [ASK_CODEX];
}
export function assertPermissionMode(
  provider: string,
  mode: string,
): asserts mode is PermissionMode {
  if (!permissionModes(provider).some((option) => option.id === mode))
    throw new Error(`Unsupported permission mode for ${provider}: ${mode}`);
}
export function permissionModeFor(
  preferences: PermissionPreferences | undefined,
  provider: "codex" | "claude" | "grok" | "meta" | "antigravity" | "opencode" | "demo",
): PermissionMode {
  const mode = preferences?.[provider] ?? "ask";
  assertPermissionMode(provider, mode);
  return mode;
}
/** Legacy boolean clients may only deny or allow once, never remember a grant. */
export function resolvePermissionOption(
  request: {
    options?: readonly PermissionOption[];
    questions?: readonly unknown[];
  },
  allow: boolean,
  optionId?: string,
): PermissionOption {
  if (request.questions?.length && optionId !== undefined)
    throw new Error("Permission options cannot answer a questionnaire");
  const id = optionId ?? (allow ? "once" : "deny");
  const option = (request.options ?? ONCE_OPTIONS).find(
    (candidate) => candidate.id === id,
  );
  if (!option || option.allow !== allow)
    throw new Error("Approval option was not offered by this request");
  return option;
}

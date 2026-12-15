/** Called only within the focused permission card, never from a global hotkey. */
export function permissionShortcut(
  event: Pick<
    KeyboardEvent,
    | "key"
    | "repeat"
    | "isComposing"
    | "altKey"
    | "metaKey"
    | "ctrlKey"
    | "shiftKey"
  >,
): "deny" | "remember" | "allow" | undefined {
  if (event.repeat || event.isComposing || event.altKey) return;
  const modified = event.metaKey || event.ctrlKey;
  if (modified)
    return event.key === "Enter"
      ? event.shiftKey
        ? "remember"
        : "allow"
      : undefined;
  if (event.shiftKey) return;
  if (event.key === "Escape" || event.key === "1") return "deny";
  if (event.key === "2") return "remember";
  if (event.key === "3") return "allow";
}

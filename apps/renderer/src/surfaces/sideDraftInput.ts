export interface DraftMark { start: number; end: number; before: string; text: string }
export function committedRange(value: string, mark: DraftMark | undefined, start: number, end: number) {
  if (mark) {
    if (value === mark.before) return [mark.start, mark.end] as const;
    if (value === mark.before.slice(0, mark.start) + mark.text + mark.before.slice(mark.end)) {
      return [mark.start, mark.start + mark.text.length] as const;
    }
  }
  return [start, end] as const;
}

/** A synchronous reply means the named draft has taken the edit. A mounting document
 * announces its listener so the isolated world can deliver its pending commits in order. */
export function listenForDraftCommits(commit: (chat: string, text: string, mark?: DraftMark) => unknown) {
  const take = (event: Event) => {
    const { chat, text, mark } = JSON.parse((event as CustomEvent<string>).detail);
    if (typeof chat !== "string" || typeof text !== "string") return;
    if (commit(chat, text, mark) === "read-only") document.dispatchEvent(new Event("cadrega-draft-readonly"));
    else event.preventDefault();
  };
  document.addEventListener("cadrega-draft-commit", take);
  // Run pending insertions after React's layout effects, so each controlled textarea
  // and its caret have committed before the next insertion reads them.
  let mounted = true;
  queueMicrotask(() => { if (mounted) document.dispatchEvent(new Event("cadrega-draft-ready")); });
  return () => {
    mounted = false;
    document.removeEventListener("cadrega-draft-commit", take);
  };
}

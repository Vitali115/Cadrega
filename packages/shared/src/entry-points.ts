/**
 * This Mac's own pages that a window may load as its main document (the renderer's entry points,
 * scripts/build.mjs): nothing else, whatever origin it shares (docs/connect.md, «Cosa passa e dove
 * si controlla»). The Connect client serves only these as documents, and the helper's navigation
 * guards let a window go only to these: a path that reaches a Computer is data, never a page.
 */
export const ENTRY_POINTS: readonly string[] = ["/", "/index.html", "/canvas-agent.html"];

/** Whether `url` is one of this Mac's entry points at `origin` (query and fragment free). */
export function isEntryPoint(url: string, origin: string) {
  try {
    const next = new URL(url);
    return next.origin === new URL(origin).origin && ENTRY_POINTS.includes(next.pathname);
  } catch {
    return false;
  }
}

/**
 * The overlay page's word on the Widget panel viewer's places (Astra's fifth and sixth
 * reviews). The helper keeps, in this page's context, the place in force (`viewer`: the
 * viewer's page id with the wire's generation, and the layer it is for) and the places taken
 * back whose frames this page has not said removed yet (`revoked`, shell-host.ts `tellViewer`).
 * After each commit, drawn with a context, the page says each id on that list it draws no frame
 * for (`surface.closed`): the commit that removed any frame of it is done. A page that starts
 * reads the list with the rest of its context, so a grant and its revocation that went by before
 * it listened are said too. Each id is said once; the helper drops it from the list then.
 */
export function viewerGrants(say: (id: string) => void) {
  /** Said already, of the list as it was last drawn (an id said leaves the list for good). */
  let said = new Set<string>();
  return {
    /** A commit is done, drawn with this context. */
    drawn(context: { viewer?: { id: string } | null; revoked?: readonly string[] }) {
      const drawing = context.viewer?.id ?? null,
        revoked = context.revoked ?? [];
      said = new Set([...said].filter((id) => revoked.includes(id)));
      for (const id of revoked)
        if (id !== drawing && !said.has(id)) {
          said.add(id);
          say(id);
        }
    },
  };
}

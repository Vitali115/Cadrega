/**
 * The tags of the Returns the helper sends to the composer's page (return-guard.ts): their whole
 * life, here and nowhere else (docs/shell.md, "The keyboard").
 *
 * - A tag (0, 1 or 2: the key's `location`) is reserved for a Return BEFORE its expectation is
 *   sent to the page (`reserve`).
 * - It is free again only when the page's guard says that Return has ENDED: its release seen, let
 *   through or stopped, or its expectation let go of a Return the helper never sent (`ended`),
 *   naming the ticket that reserved it: a word for another ticket (an old one said again) frees
 *   nothing. Or at a real new document (`newDocument`).
 * - Nothing else frees a tag: not a blur, not the composer mounting again, not a time running
 *   out, not the report of the press alone. A tag whose Return timed out stays reserved until its
 *   end is said or the document changes.
 * - With all three reserved, a Return is not sent (`reserve` gives none): the person is told, and
 *   the traces are written to the log, as that state should never last.
 *
 * So a key still on its way always carries a tag that no other armed expectation has.
 */
export const RETURN_TAGS = [0, 1, 2] as const;

export class ReturnTags {
  private reserved = new Map<number, { chat: string; ticket: number; since: number }>();

  constructor(private now: () => number = Date.now) {}

  /** A free tag reserved for a Return about to be expected, or none with all three reserved. */
  reserve(chat: string, ticket: number): number | null {
    const tag = RETURN_TAGS.find((t) => !this.reserved.has(t));
    if (tag === undefined) return null;
    this.reserved.set(tag, { chat, ticket, since: this.now() });
    return tag;
  }

  /** The page said the Return with this tag and this ticket ended: the tag is free, if that ticket is the one that reserved it. */
  ended(tag: number, ticket: number | null) {
    if (ticket !== null && this.reserved.get(tag)?.ticket === ticket) this.reserved.delete(tag);
  }

  /** A real new document: nothing of the one before is on its way to it. */
  newDocument() {
    this.reserved.clear();
  }

  has(tag: number) {
    return this.reserved.has(tag);
  }

  /** The reserved tags, for the log when none is free. */
  describe() {
    return [...this.reserved].map(([tag, r]) => `tag ${tag}: chat ${r.chat}, ticket ${r.ticket}, ${this.now() - r.since} ms`).join("; ");
  }
}

/**
 * Where a deck brought back from the pill goes (docs/browser.md, «Pill»). Over the chat, which
 * the person must see: the app comes in front. Over the chat in front when some of the deck's
 * pages are that chat's or a chat's started under it, so nothing moves under the person;
 * otherwise over the chat whose page leads the pill's deck (`first`), which comes in front with
 * it. The pill shows the pages of every chat at work, the deck over the app only the front's tree.
 */
export function pipHome(front: string, tree: ReadonlySet<string>, cards: readonly { conversationId: string }[], first?: string) {
  if (front && cards.some((c) => tree.has(c.conversationId))) return front;
  return first || cards[0]?.conversationId || front;
}

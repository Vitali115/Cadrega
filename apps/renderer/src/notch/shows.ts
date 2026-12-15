/**
 * What the island may say (Voce & Chiamate 3.5 v2): everything but a call. A call that is on,
 * one that rings and one that just ended are the floating pill's alone (voice/FloatingCallPill.tsx):
 * the island never draws a card, a banner or a ring for them, whichever page holds the call.
 */
export const showsOnIsland = (kind: string) => kind !== "call";

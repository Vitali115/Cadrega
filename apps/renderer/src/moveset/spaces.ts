import { Cell } from "@cadrega/client";

/**
 * The Panoramica's spaces beyond the chats themselves (moveset/Moveset.tsx).
 *
 * A new chat opened with the Panoramica's "+" is a space of its own, at the end
 * of the row, until a conversation starts in it: going to another chat leaves
 * it there, as a desktop stays in Spaces. Kept across launches.
 */
const KEY = "cadrega.moveset.draftSpace";
const stored = () => {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
};
export const draftSpace = new Cell<boolean>(stored());
export function setDraftSpace(on: boolean) {
  draftSpace.set(on);
  try {
    if (on) localStorage.setItem(KEY, "1");
    else localStorage.removeItem(KEY);
  } catch {
    /* private storage: the space lasts this launch */
  }
}
/** The key of a chat's still (tabStills.ts): how its space looks at full size. */
export const chatStill = (id: string) => `chat:${id || "new"}`;

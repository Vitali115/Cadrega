import type { Attachment } from "@cadrega/contracts";

/**
 * A request written in a chat's composer from elsewhere in the same page (the Bot panel's
 * «Modifica», «Crea una routine»), without importing the composer: the panel stays light and the
 * composer, which listens here, puts it in its field (Composer.tsx `fillComposer`).
 */
type Fill = { text: string; files: Attachment[] };
const listeners = new Set<(key: string, message: Fill) => void>();
export function askFill(key: string, message: Fill) {
  for (const listener of listeners) listener(key, message);
}
export function onAskFill(listener: (key: string, message: Fill) => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

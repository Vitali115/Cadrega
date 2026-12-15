/**
 * The room a menu, a popover or a card may take: the window, or in a page that shows only part
 * of itself, that part. The composer's page (surfaces/ComposerSurface.tsx) is laid out two chat
 * columns tall and the shell shows one chat's box of it (`data-menu-bounds`): measured against
 * the page's window, a menu found room below or above where nothing shows, opened there and
 * was cut. A menu portalled out of the box (to the body) takes the box of the chat in front,
 * the one that has the keyboard.
 */
export type Bounds = { left: number; top: number; right: number; bottom: number; width: number; height: number };

export function menuBounds(from?: Element | null): Bounds {
  const box = (from?.closest?.("[data-menu-bounds]") ?? document.querySelector("[data-menu-bounds='front']"))?.getBoundingClientRect();
  const left = Math.max(0, box && box.width > 0 ? box.left : 0),
    top = Math.max(0, box && box.height > 0 ? box.top : 0),
    right = Math.min(innerWidth, box && box.width > 0 ? box.right : innerWidth),
    bottom = Math.min(innerHeight, box && box.height > 0 ? box.bottom : innerHeight);
  return { left, top, right, bottom, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

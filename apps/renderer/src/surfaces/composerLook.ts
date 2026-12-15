import { useEffect } from "react";
import type { Client } from "@cadrega/client";
import type { StyleDoc, WindowAppearance } from "@cadrega/contracts";
import { inOtherWindow } from "../inWindow";
import { useSurfaceLook } from "./hooks";
import { thisWindowLook } from "./windowLook";

export { thisWindowLook };

/**
 * The look of the composer's page. This Mac's: as every surface of this Mac, its appearance and its
 * style read from this Mac's core (hooks.ts `useSurfaceLook`), exactly as before; the style in the
 * context is not read there.
 *
 * Another Computer's page inside this Mac's window (delivery 1, «tema, stile e zoom restano quelli di
 * questo Mac anche sulle chat dell'altro Computer»): THIS window's theme, style, palette, font and
 * glass, as the shell says them in the page's context (`theme`, `style`, `appearance`), as every page
 * of another Computer has them (windowLook.ts `thisWindowLook`); nothing of that Computer's
 * appearance or style is read (its core is the page's client, and this look takes no client).
 */
function useThisWindowLook(_client: Client, _visible: boolean, theme: string | undefined, style?: StyleDoc | null, appearance?: WindowAppearance | null) {
  useEffect(() => thisWindowLook(theme, style, appearance), [theme, style, appearance]);
}

/** Chosen once for the page (another Computer's or this Mac's): a page never changes which it is. */
export const useComposerLook: (client: Client, visible: boolean, theme: string | undefined, style?: StyleDoc | null, appearance?: WindowAppearance | null) => void = inOtherWindow()
  ? useThisWindowLook
  : useSurfaceLook;

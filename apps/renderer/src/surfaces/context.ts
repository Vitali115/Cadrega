import { Cell } from "@cadrega/client";
import type { SurfaceContext } from "@cadrega/contracts";

/**
 * What the shell last said this surface is for: on screen or parked, the theme, a layer…
 * Apart from bridge.ts, which reads the page's address as it loads, so what only needs to
 * know whether it is seen (Orchestra's mark) can read it anywhere, tests included.
 */
export const surfaceContext = new Cell<SurfaceContext>({});

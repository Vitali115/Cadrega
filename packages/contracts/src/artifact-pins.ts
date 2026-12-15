import { z } from "zod";
import { artifactReferenceSchema, type ArtifactReference } from "./artifact-references";

/**
 * Artefatti v3, second round: PINS FOR EVERY KIND. A canvas and a page keep their own `pinned`
 * (canvas.json, the page's file); a widget and a media have no document of their own, so the core
 * keeps their pins in a file of its own (`artifact-pins.json` in the data folder), each by
 * `artifactReferenceKey(ref)` with the reference as pinned: it carries what draws the card without
 * the chat that showed it being read.
 *
 * `artifacts.pin` is one command for every kind; `artifacts.pins` lists the widgets' and the
 * media's (newest pin first), and an `artifacts` push carries the same list after each change of
 * theirs (a canvas's or a page's pin is announced by its own push). A pinned widget whose page is
 * gone, or a media whose attachment is gone, stays listed: the card says it is unavailable, and
 * unpinning always works. This Mac's own: refused to a window of another Computer.
 */

/** The most widgets and media pinned at once. */
export const MAX_ARTIFACT_PINS = 500;

export const artifactPinSchema = z.object({
  ref: artifactReferenceSchema,
  pinnedAt: z.number().int().nonnegative(),
});
export type ArtifactPin = z.infer<typeof artifactPinSchema>;

/** The kinds whose pins the core's own store keeps. */
export const STORED_PIN_KINDS = ["widget", "media"] as const satisfies readonly ArtifactReference["kind"][];

/** The widgets' and media's pins changed: the whole list, newest pin first. */
export interface ArtifactsPush {
  type: "artifacts";
  kind: "pins";
  pins: ArtifactPin[];
}

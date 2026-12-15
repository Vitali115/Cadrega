import { useEffect, useMemo } from "react";
import { Cell, type Client } from "@cadrega/client";
import { artifactPinSchema, artifactReferenceKey, MAX_ARTIFACT_PINS, STORED_PIN_KINDS, type ArtifactPin, type ArtifactReference } from "@cadrega/contracts";
import { useCell } from "../ui";
import { wellFormedReference } from "../artifactReferences";
import { artifactsHere } from "../artifactDrag";

/**
 * Pinned artifacts (Artefatti v3, second round): «fissare» any tile, from the Artefatti view, the
 * Media tab and the Widget tab. ONE command for every kind (`artifacts.pin`): a whole canvas and a
 * Spazio page set their own `pinned` in the core (their lists carry it); widgets and media are kept
 * by the core as references (`artifacts.pins`, a push `{ type: "artifacts", kind: "pins" }` on every
 * change), which draw them even when their chat's pages are not read. A board alone is not pinned.
 */
export type { ArtifactPin };

/** Whether a reference can be pinned: a whole canvas, a page, a widget, a media; not one board (the core refuses it). */
export const pinnable = (ref: ArtifactReference) => !(ref.kind === "canvas" && ref.boardId);
/** Which pins the core keeps in its own store (contracts' `STORED_PIN_KINDS`); a canvas's or a page's is its own `pinned`. */
const keptAsReference = (ref: ArtifactReference) => (STORED_PIN_KINDS as readonly string[]).includes(ref.kind);

/** The core's list as the schema reads it: what does not parse is left out, each once, its words well formed. */
function validPins(raw: unknown): ArtifactPin[] {
  if (!Array.isArray(raw)) return [];
  const out: ArtifactPin[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const pin = artifactPinSchema.safeParse(item);
    if (!pin.success || !keptAsReference(pin.data.ref)) continue;
    const key = artifactReferenceKey(pin.data.ref);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ref: wellFormedReference(pin.data.ref), pinnedAt: pin.data.pinnedAt });
  }
  return out;
}

export class ArtifactPins {
  /** The pinned widgets and media; null until the first read. */
  readonly pins = new Cell<readonly ArtifactPin[] | null>(null);
  private reading = false;
  /** A read asked while one was under way (a reset): done again once it ends. */
  private again = false;
  /** Bumped by every push: a read's answer older than a push says less than the push did. */
  private pushed = 0;
  constructor(private client: Client) {
    client.pushes.add((push) => {
      if (push.type === "reset") return void this.load();
      if (push.type === "artifacts" && push.kind === "pins") {
        this.pushed++;
        this.pins.set(validPins(push.pins));
      }
    });
  }
  async load() {
    if (this.reading) {
      this.again = true;
      return;
    }
    this.reading = true;
    const at = this.pushed;
    try {
      const answer = await this.client.request<{ pins?: unknown }>({ method: "artifacts.pins" });
      // A push came while this was read: it is newer than this answer.
      if (this.pushed === at) this.pins.set(validPins(answer?.pins));
    } catch {
      // A core without pins yet: nothing pinned, never an error on screen.
      if (this.pins.get() === null) this.pins.set([]);
    } finally {
      this.reading = false;
      if (this.again) {
        this.again = false;
        void this.load();
      }
    }
  }
  /** The keys of the pinned widgets and media. */
  keys(): ReadonlySet<string> {
    return new Set((this.pins.get() ?? []).map((p) => artifactReferenceKey(p.ref)));
  }
  /**
   * Pins or unpins. A widget or a media shows it at once (taken back if the core refuses), never past
   * the core's MAX_ARTIFACT_PINS; a canvas or a page when its list is read again on its own push (the
   * canvas's, Spazio's). Refused, the core's words are said as they are («… non esiste più»).
   */
  async pin(ref: ArtifactReference, pinned: boolean) {
    if (!pinnable(ref) || !artifactsHere()) return false;
    const clean = wellFormedReference(ref);
    const key = artifactReferenceKey(clean);
    const had = (this.pins.get() ?? []).find((p) => artifactReferenceKey(p.ref) === key);
    if (keptAsReference(clean)) {
      const rest = (this.pins.get() ?? []).filter((p) => artifactReferenceKey(p.ref) !== key);
      if (!pinned || rest.length < MAX_ARTIFACT_PINS) this.pins.set(pinned ? [{ ref: clean, pinnedAt: Date.now() }, ...rest] : rest);
    }
    try {
      const answer = await this.client.request<{ pinned?: boolean }>({ method: "artifacts.pin", ref: clean, pinned });
      return answer?.pinned ?? pinned;
    } catch (error) {
      // Taken back for this one artifact only, on what the list is NOW (a push or another pin may have come meanwhile).
      if (keptAsReference(clean)) {
        const now = this.pins.get() ?? [];
        const without = now.filter((p) => artifactReferenceKey(p.ref) !== key);
        this.pins.set(had ? [...without, had].sort((a, b) => b.pinnedAt - a.pinnedAt) : without);
      }
      this.client.error.set(String(error).replace(/^Error: /, ""));
      return !pinned;
    }
  }
}

const stores = new WeakMap<Client, ArtifactPins>();
export function artifactPins(client: Client) {
  let store = stores.get(client);
  if (!store) stores.set(client, (store = new ArtifactPins(client)));
  return store;
}
/** The pinned widgets and media, read once asked, kept by the push. */
export function usePins(client: Client) {
  const store = artifactPins(client);
  useEffect(() => {
    if (store.pins.get() === null) void store.load();
  }, [store]);
  return useCell(store.pins);
}
/** The keys of what is pinned among widgets and media, for a tile's mark. */
export function usePinKeys(client: Client): ReadonlySet<string> {
  const pins = usePins(client);
  return useMemo(() => new Set((pins ?? []).map((p) => artifactReferenceKey(p.ref))), [pins]);
}

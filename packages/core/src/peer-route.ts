import { offerForJobs } from "./jobs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename } from "node:path";
import {
  COMPUTER_ID,
  PEER_CALL_MAX_BYTES,
  PEER_CATALOG,
  PEER_CATALOG_CHANGED_TOPIC,
  PEER_HEARTBEAT_MS,
  PEER_HEARTBEAT_TOPIC,
  PEER_HEADER,
  PEER_NAME_HEADER,
  peerCatalogRequestSchema,
  peerCatalogSchema,
  type CatalogProjects,
  type PeerFolders,
  type Loadout,
  type ModelCatalog,
  type PeerAnswer,
  type PeerCatalog,
  type PeerCatalogChanged,
} from "@cadrega/contracts";
import { t } from "@cadrega/i18n";
import type { PeerAsker, PeerTable, PeerVerb } from "./peer-road";
import type { RequestActor } from "./folder-rule";

/**
 * Delivery 4, THE FENCED ROUTE at the owning core (contracts/src/peer.ts): `/peer` (one call) and
 * `/peer/pushes` (that peer's stream). The server admits them only for the remote credential (the
 * route registry's `remote` and request-actor.ts), and here only with this Computer's host's
 * `x-cadrega-peer` naming a Computer still in THIS Computer's trust list: who asks is `{pin, name}`
 * from the trust list, never from the body. The table (peer-road.ts) is the only thing it does.
 */

/**
 * Who asks, as this Computer's HOST stamped it from the trust record of that very stream (its pin and
 * the name this Computer gave it, host.ts `toCore`; whatever came in under those names was removed
 * there): the core reads no trust list, no key. Null when the stamp is missing or not well formed.
 */
export function peerAskerOf(headers: IncomingMessage["headers"]): PeerAsker | null {
  const pin = headers[PEER_HEADER];
  const encoded = headers[PEER_NAME_HEADER];
  if (typeof pin !== "string" || !COMPUTER_ID.test(pin) || typeof encoded !== "string" || encoded.length > 600) return null;
  try {
    return { pin, name: decodeURIComponent(encoded).slice(0, 64) };
  } catch {
    return null;
  }
}

const json = (res: ServerResponse, status: number, value: unknown) => {
  const body = JSON.stringify(value);
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "content-length": Buffer.byteLength(body) });
  res.end(body);
};

/** One call: its body read whole within the bound, then the table; always 200 with the answer (a refusal is data). */
export async function servePeerCall(req: IncomingMessage, res: ServerResponse, table: PeerTable, asker: PeerAsker) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > PEER_CALL_MAX_BYTES) {
      req.destroy();
      return json(res, 200, { ok: false, refusal: { code: "too-large", words: t("core.peer.requestTooLarge") } } satisfies PeerAnswer);
    }
    chunks.push(chunk as Buffer);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return json(res, 200, { ok: false, refusal: { code: "fields", words: t("core.peer.fields") } } satisfies PeerAnswer);
  }
  json(res, 200, await table.call(raw, asker, size));
}

/**
 * That peer's stream of pushes (newline-delimited JSON), what waited first, then each as it comes,
 * and a heartbeat every `PEER_HEARTBEAT_MS`; everything it holds ends with the request.
 */
export function servePeerPushes(req: IncomingMessage, res: ServerResponse, table: PeerTable, asker: PeerAsker, heartbeatMs = PEER_HEARTBEAT_MS) {
  res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" });
  const write = (line: unknown) => {
    if (!res.writableEnded && !res.destroyed) res.write(`${JSON.stringify(line)}\n`);
  };
  const stop = table.subscribe(asker.pin, write);
  const beat = setInterval(() => write({ topic: PEER_HEARTBEAT_TOPIC, seq: 0, body: null }), heartbeatMs);
  beat.unref?.();
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    stop();
    clearInterval(beat);
  };
  req.once("close", end);
  res.once("close", end);
  return end;
}

/**
 * `peer.catalog`, the road's own verb: what THIS Computer shows a peer of itself, each part its own
 * decision: the name it gave the asker, its name and version, the verbs it serves, whether it accepts
 * jobs and where that is turned on, the providers, models and efforts it offers and its saved
 * default (the loadout's default slot), its default folder for work from afar (only where the folder
 * rule admits it from afar) and its projects a job may name (its sidebar's, the hidden ones apart).
 */
const refusalsSaid = new Map<string, number>();
/**
 * The core's gate of the road's two routes, as server.ts runs it (and the test of the whole chain):
 * the remote credential only (`actor`, request-actor.ts), then who asks from the host's two stamps;
 * else 403, before the table.
 */
export async function servePeerRoute(id: "peer.call" | "peer.pushes", actor: RequestActor, req: IncomingMessage, res: ServerResponse, table: PeerTable, log: (line: string) => void = (line) => console.error(line)) {
  const refuse = (why: string, error: string) => {
    // Said, without secrets and at most once a minute for each reason: why this core answered 403.
    const now = Date.now();
    if ((refusalsSaid.get(why) ?? 0) + 60_000 <= now) {
      refusalsSaid.set(why, now);
      log(`peer route: ${id} refused with 403 (${why})`);
    }
    res.writeHead(403, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ error }));
  };
  if (actor !== "remote") return refuse("not the remote credential: not through a Computer's host", "Solo per un altro Computer abbinato.");
  const asker = peerAskerOf(req.headers);
  if (!asker) return refuse("no stamp of who asks from the host", t("core.peer.notPairedStamp"));
  if (id === "peer.call") await servePeerCall(req, res, table, asker);
  else servePeerPushes(req, res, table, asker);
}

/** The catalog's `jobs` piece: whether this Computer accepts jobs, and where that is set, in its own name. */
export const jobsOffer = (name: string, accepted: boolean): PeerCatalog["jobs"] => ({ accepted, setOn: `Su ${name}: Impostazioni › Computer › Lavori da altri Computer` });

/**
 * The switch's notice (`PEER_JOBS_SWITCHED` on the desktop link): read again, and said to every peer
 * streaming now. The gate reads it at each call anyway: the notice is for the peers' lists.
 */
export async function jobsSwitched(table: PeerTable, name: () => Promise<string>, accepted: () => Promise<boolean>) {
  const [mine, now] = await Promise.all([name().catch(() => "quel Computer"), accepted().catch(() => false)]);
  const body: PeerCatalogChanged = { jobs: jobsOffer(mine, now) };
  table.pushStreaming(PEER_CATALOG_CHANGED_TOPIC, body);
}

/** What this Computer offers for a job: the catalog's providers and saved default (the jobs' `JobOffered` is this shape). */
export type PeerOffer = Pick<PeerCatalog, "providers" | "defaultSelection">;

/**
 * THE ROAD'S OWN offer function, the one source of «what this Computer offers»: `peer.catalog`
 * answers with it and the engine holds it (`EnginePeer.offered`) for the jobs. Its models as the
 * catalog lists them (unverified ones left out, each model once, 16 providers, 200 models, 16
 * efforts), and its saved default from the loadout's default slot.
 */
export function peerOffer(deps: { models(): Promise<ModelCatalog | undefined>; loadout(): Promise<Loadout | null> }): () => Promise<PeerOffer> {
  return async () => {
    const [models, loadout] = await Promise.all([deps.models().catch(() => undefined), deps.loadout().catch(() => null)]);
    const providers = new Map<string, Map<string, { model: string; label?: string; efforts: string[] }>>();
    for (const m of models?.models ?? []) {
      // Only what the contract reads (peer.ts peerModelOfferSchema): a model named, efforts named, bounded.
      if (m.unverified || !m.provider || m.provider.length > 40 || !m.model || m.model.length > 200) continue;
      const list = providers.get(m.provider) ?? new Map();
      providers.set(m.provider, list);
      const efforts = m.efforts.filter((effort) => effort.length >= 1 && effort.length <= 40).slice(0, 16);
      if (!list.has(m.model) && list.size < 200) list.set(m.model, { model: m.model, ...(m.label ? { label: m.label.slice(0, 200) } : {}), efforts });
    }
    const slot = loadout?.slots[loadout.defaultSlot] ?? null;
    return {
      // Only providers that run a job here (jobs.ts `jobRunner`, point 1 of 29 Nov): a provider whose
      // session would inherit the owner's settings is not offered. The saved default stays as saved:
      // a default on such a provider is refused by name at a start, never switched silently.
      providers: offerForJobs({ providers: [...providers].map(([provider, list]) => ({ provider, models: [...list.values()] })) }).providers.slice(0, 16),
      // ONE representation (peer.ts peerDefaultSelectionSchema): no model named, the key absent; no effort named, null.
      defaultSelection: slot
        ? { provider: slot.provider, ...(slot.model && slot.model.length <= 200 ? { model: slot.model } : {}), effort: slot.effort && slot.effort.length <= 40 ? slot.effort : null }
        : null,
    };
  };
}

export function catalogVerb(deps: {
  table: PeerTable;
  name(): Promise<string>;
  release?: string;
  wire: number;
  jobsAccepted(): Promise<boolean>;
  /** The road's own offer function (`peerOffer`), the same the engine holds. */
  offered(): Promise<PeerOffer>;
  projects(): CatalogProjects;
  /**
   * Delivery 4, where a job may work (the security reading of 29 Nov): the engine's ONE function
   * (`Engine.jobFolders`) that the job's gate reads too, so the catalogue and the gate never drift.
   * Given, it is what `folders` says; without it (a test of the road alone), the projects as before.
   */
  folders?(): Promise<PeerFolders>;
}): PeerVerb<Record<string, never>> {
  const folder = (cwd: string | null | undefined) => (cwd && cwd.length <= 4096 ? cwd : null);
  return {
    schema: peerCatalogRequestSchema as never,
    // Checked before it leaves (peer-road.ts): a catalogue that would not read is said and refused, never sent.
    answer: peerCatalogSchema,
    async handle(_body, asker): Promise<PeerCatalog> {
      const [given, accepted, offer] = await Promise.all([deps.name(), deps.jobsAccepted(), deps.offered()]);
      const name = given.slice(0, 200);
      const projects = deps.projects();
      return {
        you: { name: asker.name.slice(0, 200) },
        me: { name, ...(deps.release ? { release: deps.release.slice(0, 200) } : {}), wire: deps.wire },
        verbs: deps.table.served().slice(0, 64),
        jobs: jobsOffer(name, accepted),
        providers: offer.providers,
        defaultSelection: offer.defaultSelection,
        folders: deps.folders
          ? await deps.folders()
          : {
              defaultCwd: folder(projects.defaultCwd),
              projects: projects.items
                .filter((p) => !p.hidden && folder(p.cwd))
                .slice(0, 500)
                .map((p) => ({ cwd: p.cwd, name: (basename(p.cwd) || p.cwd).slice(0, 200) })),
            },
      };
    },
  };
}
export { PEER_CATALOG };

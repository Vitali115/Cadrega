import { PEER_CATALOG, type Loadout, type ModelCatalog } from "@cadrega/contracts";
import { pairedComputers, readConnectSettings, thisMacName } from "../../connect/src/app-files";
import type { Engine } from "./engine";
import { PeerLink, type PeerLinkOptions } from "./peer-link";
import { PeerTable } from "./peer-road";
import { catalogVerb, peerOffer } from "./peer-route";

/**
 * Delivery 4, THE ROAD WIRED AS THE SERVER WIRES IT (server.ts calls this, and the test of the real
 * wiring does too): the engine exists first; then the owning table with `peer.catalog`, the link (the
 * asking side), the paired Computers and the road's own offer function; then ONE `engine.attachPeer`
 * with all four, through which the road's users (the jobs, the Bots) get the table and the link.
 */
export function wireRoad(
  engine: Engine,
  deps: {
    dataDir: string;
    wire: number;
    release?: string;
    /** dist/connect/connect.mjs and this core's own run folder (the link's socket goes there). */
    connectBundle: string;
    runDir: string;
    log?(line: string): void;
    /** Tests: the link started in-process (peer-link.ts `start`). */
    startLink?: PeerLinkOptions["start"];
  },
) {
  const name = () => thisMacName(deps.dataDir);
  const jobsAccepted = async () => (await readConnectSettings(deps.dataDir)).jobsFromOthers === true;
  const table = new PeerTable({ jobsAccepted, name, ...(deps.log ? { log: deps.log } : {}) });
  const offered = peerOffer({
    models: async () => (await engine.request({ method: "models.list" })) as ModelCatalog,
    loadout: async () => (await engine.request({ method: "loadout.get" })) as Loadout | null,
  });
  table.register(PEER_CATALOG, catalogVerb({ table, name, ...(deps.release ? { release: deps.release } : {}), wire: deps.wire, jobsAccepted, offered, projects: () => engine.projectsNow().projects, folders: () => engine.jobFolders() }));
  // The paired Computers as this Computer's own pairing names them (connect/computers), read at each use.
  const computers = async () => (await pairedComputers(deps.dataDir)).flatMap((c) => (c.computer ? [{ pin: c.pin, name: c.computer.name }] : []));
  // The asking side: a child of this core started when first needed and only while this Mac has a pairing.
  const link = new PeerLink({
    dataDir: deps.dataDir,
    connectBundle: deps.connectBundle,
    runDir: deps.runDir,
    paired: async () => (await pairedComputers(deps.dataDir)).length > 0,
    ...(deps.log ? { log: deps.log } : {}),
    ...(deps.startLink ? { start: deps.startLink } : {}),
  });
  engine.attachPeer({ table, asking: link, computers, offered, ...(deps.log ? { log: deps.log } : {}) });
  return { table, link, computers, offered, jobsAccepted, name };
}

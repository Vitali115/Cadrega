import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { connectDir, identityDir } from "../../connect/src/app-files";
import { assertPrivate } from "../../connect/src/identity";
import { findTrusted } from "../../connect/src/trust";
import { mobilePinSchema, type MobileCommand } from "../../contracts/src/mobile";
import type { ProviderVersions } from "@cadrega/contracts";
import type { RequestActor } from "./folder-rule";

/** No default actor. Adding an RPC requires an explicit decision here. */
export const MOBILE_ACTORS = {
  "mobile.capabilities": "remote",
  "mobile.invite.current": "remote",
  "mobile.botVoice.update": "remote",
  "mobile.push.register": "remote",
  "mobile.push.confirm": "remote",
  "mobile.push.status": "remote",
  "mobile.push.unregister": "remote",
  "mobile.notice.seen": "remote",
  "mobile.push.devices": "local",
  "mobile.push.configure": "local",
  "mobile.push.remove": "local",
} as const satisfies Record<MobileCommand["method"], RequestActor>;

export interface MobileVisitor {
  actor: "remote";
  peerPin: string;
  selfPin: string;
  /** Stamped by the bridge on HTTP and the events stream. */
  window?: string;
}
export type MobileSource = MobileVisitor | { actor: "local" };

export function mobileSource(
  method: MobileCommand["method"], actor: RequestActor, source: "user" | "agent",
  peerPin?: string, selfPin?: string, window?: string,
): MobileSource {
  const refused = "Richiesta mobile non autorizzata.";
  if (source !== "user" || MOBILE_ACTORS[method] !== actor) throw new Error(refused);
  if (actor === "local") return { actor };
  if (!peerPin || !selfPin || peerPin === selfPin || !mobilePinSchema.safeParse(peerPin).success || !mobilePinSchema.safeParse(selfPin).success)
    throw new Error(refused);
  return { actor, peerPin, selfPin, window };
}

/** Mac-only delegation for this pairing generation. A fresh pairing gets no
 * grant even if both devices keep their keys. Unrelated to push settings. */
export const mobileBotVoiceGrantsSchema = z.strictObject({
  v: z.literal(1),
  grants: z.array(z.strictObject({
    selfPin: mobilePinSchema, peerPin: mobilePinSchema, addedAt: z.number().int().nonnegative(),
  })).max(256),
});

export async function mobileBotVoiceAllowed(dataDir: string, visitor: MobileVisitor): Promise<boolean> {
  const dir = connectDir(dataDir);
  const path = join(dir, "mobile-bot-voice.json");
  try {
    const file = await lstat(path);
    if (!file.isFile() || file.size > 64 * 1024) return false;
    await assertPrivate(dir, 0o022, "mobile grants folder");
    await assertPrivate(path, 0o022, "mobile Bot voice grants");
    const { grants } = mobileBotVoiceGrantsSchema.parse(JSON.parse(await readFile(path, "utf8")));
    const device = await findTrusted(identityDir(dataDir), visitor.peerPin);
    return !!device && grants.some(g => g.selfPin === visitor.selfPin && g.peerPin === visitor.peerPin && g.addedAt === device.addedAt);
  } catch {
    return false;
  }
}

/**
 * Commands of the core not yet offered to a window on another Mac (the remote actor): refused to it
 * here, in one place, before anything runs; this Mac's own windows are served as before.
 *
 * - `project.id`: asked from afar it would write the Computer's `<data>/project-ids.json`;
 * - `projects.candidates`: the lookup of checkouts by repository;
 * - `github.status`: whether gh is there and logged in.
 *
 * Nothing calls them from afar yet: they are for working on a project of another Computer, whose
 * picker and clone come with steps (3)–(4) (docs/connect.md, «Lavorare su un progetto di un altro
 * Computer»). This check covers the core's command requests. Terminals and agents run with the
 * host user's OS rights. Step (4) opens these commands under its own rules.
 */
export const NOT_YET_FROM_AFAR: ReadonlySet<string> = new Set([
  ...Object.entries(MOBILE_ACTORS).filter(([, actor]) => actor === "local").map(([method]) => method),
  "project.id",
  "projects.candidates",
  "github.status",
  "antigravity.completeLogin",
  "provider.cli.update",
  "provider.cli.binary.set",
  "onboarding.status",
  "onboarding.complete",
  "app.update.status",
  "app.update.dismiss",
  "app.update.download",
  "app.update.cancel",
  "device.status",
  "device.settings.get",
  "device.settings.set",
  "device.setup",
  "device.list",
  "device.open",
  "device.close",
  "device.action",
  "device.deployUsb",
  "device.ticket",
  // A chat's title written by a model on this Computer's accounts, and the list of them: never
  // spent or read from another Mac (the helper's table refuses both).
  "conversation.retitle",
  "titles.engines",
  // «Inizializza Git» writes a repository into a folder of this Computer: this Mac's own windows only
  // (the helper's table refuses it too, as it does git.checkout).
  "git.init",
  // Artefatti v3: this Mac's pins (a widget's, a media's, a canvas's, a page's) and the pictures of
  // its artifacts with their local files: this Mac's own windows only (the helper's table refuses them too).
  "artifacts.pins",
  "artifacts.pin",
  "artifacts.thumb",
]);

/** Keep the original wire-4 read and push, without this machine's private paths or actions. */
export function remoteVersions(state: ProviderVersions): ProviderVersions {
  return {
    ...state,
    versions: state.versions.map(({ provider, label, installed, latest, newer, via, error }) =>
      ({ provider, label, installed, latest, newer, via, ...(error ? { error } : {}) })),
  };
}

const REFUSED = "Da un altro Mac questo non si può ancora chiedere.";

/** Throws for a command a window on another Mac may not ask yet; nothing for this Mac's own. */
export function refuseFromAfar(method: string, actor: RequestActor): void {
  if (actor === "remote" && NOT_YET_FROM_AFAR.has(method)) throw new Error(REFUSED);
}

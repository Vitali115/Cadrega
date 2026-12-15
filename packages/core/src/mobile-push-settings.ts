import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  applyMobilePushPatch, mobileOpaqueIdSchema, mobilePinSchema, mobilePushDeviceSchema, mobilePushSettingsSchema,
  type MobilePushDevice, type MobilePushErrorCode, type MobilePushSettingsPatch,
} from "@cadrega/contracts";
import { identityDir } from "../../connect/src/app-files";
import { writeAtomic } from "../../connect/src/identity";
import { readTrust } from "../../connect/src/trust";
import { privateFileStats } from "../../shared/src/platform-fs";

const integer = z.number().int().nonnegative();
export const outcomeCode = z.enum([
  "accepted", "duplicate", "unavailable", "disabled", "throttled", "invalid-registration", "temporary", "configuration",
]);
const outcome = z.strictObject({ code: outcomeCode, at: integer });
export type MobileOutcome = z.infer<typeof outcome>;

// link is a public generation identifier required by pushSend/drop after restart.
// Session identifiers, provider credentials and message bodies never enter this document.
const registration = mobilePushDeviceSchema.extend({
  selfPin: mobilePinSchema, trustAddedAt: integer, link: mobileOpaqueIdSchema,
  hostRevision: integer, lastOutcome: outcome.optional(),
}).refine(row => row.peerPin !== row.selfPin && row.revision > 0);
export type MobileRegistration = z.infer<typeof registration>;
const document = z.strictObject({
  v: z.literal(1), revision: integer, devices: z.array(registration).max(256),
}).refine(({ devices, revision }) =>
  devices.every(d => d.revision <= revision) &&
  new Set(devices.map(d => d.installationId)).size === devices.length &&
  new Set(devices.map(d => d.peerPin)).size === devices.length &&
  new Set(devices.map(d => d.revision)).size === devices.length);
type Policy = z.infer<typeof document>;
type Trust = ReadonlyMap<string, number>;
type RegistrationInput = Omit<MobileRegistration, "settings" | "revision" | "lastOutcome">;

export class PolicyRefusal extends Error {
  constructor(readonly code: MobilePushErrorCode) { super(code); }
}

export function sameRegistration(a: MobileRegistration, b: RegistrationInput) {
  return a.installationId === b.installationId && a.selfPin === b.selfPin && a.peerPin === b.peerPin &&
    a.trustAddedAt === b.trustAddedAt && a.link === b.link && a.hostRevision === b.hostRevision && a.env === b.env;
}

export function publicDevice(row: MobileRegistration): MobilePushDevice {
  const { installationId, peerPin, env, state, revision, validUntilMs, settings } = row;
  return { installationId, peerPin, env, state, revision, settings, ...(validUntilMs != null ? { validUntilMs } : {}) };
}

/** A single Core owns the data folder. Serialize its reads, CAS and atomic
 * replacements. Re-read both files even on delivery, never fall back to a
 * cached consent or overwrite a damaged document with defaults. The desktop
 * revision survives removal. The iPhone's separate revision belongs to Connect. */
export class MobilePushSettingsStore {
  private queue: Promise<void> = Promise.resolve();
  private readonly path: string;
  private highWater = 0;

  constructor(dataDir: string, private readonly trusted = () => readTrust(identityDir(dataDir))) {
    this.path = join(dataDir, "mobile-push-settings.json");
  }

  private async read(): Promise<Policy> {
    let file;
    try {
      file = await open(this.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" && !this.highWater) return { v: 1, revision: 0, devices: [] };
      throw new PolicyRefusal("unavailable");
    }
    try {
      const stats = await file.stat();
      if (!privateFileStats(stats) || stats.size > 512 * 1024) throw new PolicyRefusal("unavailable");
      const data = document.parse(JSON.parse(await file.readFile("utf8")));
      if (data.revision < this.highWater) throw new PolicyRefusal("unavailable");
      this.highWater = data.revision;
      return data;
    } catch {
      throw new PolicyRefusal("unavailable");
    } finally { await file.close(); }
  }

  private transact<T>(change: (data: Policy, trust: Trust) => T): Promise<T> {
    const task = this.queue.then(async () => {
      const data = await this.read();
      const trust = new Map<string, number>();
      for (const { fingerprint, addedAt } of await this.trusted()) {
        if (!mobilePinSchema.safeParse(fingerprint).success || !integer.safeParse(addedAt).success || trust.has(fingerprint))
          throw new PolicyRefusal("unavailable");
        trust.set(fingerprint, addedAt);
      }
      const before = JSON.stringify(data);
      data.devices = data.devices.filter(d => trust.get(d.peerPin) === d.trustAddedAt);
      const result = change(data, trust);
      const next = JSON.stringify(data);
      if (before !== next) {
        await writeAtomic(this.path, JSON.stringify(document.parse(data)));
        this.highWater = data.revision;
      }
      return result;
    });
    this.queue = task.then(() => {}, () => {});
    return task.catch(error => {
      throw error instanceof PolicyRefusal ? error : new PolicyRefusal("unavailable");
    });
  }

  snapshot() {
    return this.transact(({ devices }, trust) => ({ devices, trust }));
  }

  /** At most one registration per paired visitor. Only an unchanged, verified
   * no-op may retain choices. A confirmation of a new link always starts off. */
  register(input: RegistrationInput, previousRevision: number, unchanged = false) {
    return this.transact((data, trust) => {
      if (trust.get(input.peerPin) !== input.trustAddedAt) throw new PolicyRefusal("forbidden");
      if (data.devices.some(d => d.installationId === input.installationId && d.peerPin !== input.peerPin))
        throw new PolicyRefusal("forbidden");
      const prior = data.devices.find(d => d.peerPin === input.peerPin);
      if ((prior?.revision ?? 0) !== previousRevision) throw new PolicyRefusal("stale");
      if (unchanged && prior?.state === "verified" && input.state === "verified" && sameRegistration(prior, input)) {
        if (input.validUntilMs != null) prior.validUntilMs = input.validUntilMs;
        return prior;
      }
      data.devices = data.devices.filter(d => d !== prior);
      if (data.devices.length >= 256) throw new PolicyRefusal("throttled");
      const row = registration.parse({ ...input, settings: mobilePushSettingsSchema.parse({}), revision: ++data.revision });
      data.devices.push(row);
      return row;
    });
  }

  configure(installationId: string, expectedRevision: number, patch: MobilePushSettingsPatch, now: number) {
    return this.transact(data => {
      const row = data.devices.find(d => d.installationId === installationId);
      if (row?.revision !== expectedRevision) throw new PolicyRefusal("stale");
      const settings = applyMobilePushPatch(row.settings, patch);
      if ((row.state !== "verified" || (row.validUntilMs != null && row.validUntilMs <= now)) &&
          (patch.enabled === true || Object.values(patch.categories ?? {}).includes(true)))
        throw new PolicyRefusal("disabled");
      row.settings = settings;
      row.revision = ++data.revision;
      return row;
    });
  }

  remove(installationId: string, expectedRevision: number) {
    return this.transact(data => {
      const row = data.devices.find(d => d.installationId === installationId);
      if (row?.revision !== expectedRevision) throw new PolicyRefusal("stale");
      data.devices = data.devices.filter(d => d !== row);
      ++data.revision;
    });
  }

  /** A delayed delivery result can never update a replacement registration.
   * Outcome changes alone don't invalidate the settings form's CAS. */
  record(row: MobileRegistration, lastOutcome: MobileOutcome) {
    return this.transact(data => {
      const current = data.devices.find(d => d.installationId === row.installationId);
      if (!current || current.state !== row.state || !sameRegistration(current, row)) return;
      current.lastOutcome = outcome.parse(lastOutcome);
      if (lastOutcome.code === "invalid-registration") {
        current.state = "disabled";
        current.settings = mobilePushSettingsSchema.parse({});
        current.revision = ++data.revision;
      }
    });
  }
}

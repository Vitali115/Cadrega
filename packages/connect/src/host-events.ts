import { z } from "zod";
import {
  MOBILE_PUSH_ENVIRONMENTS, mobileInstallationIdSchema, mobileOpaqueIdSchema, mobilePinSchema,
  mobilePushConfirmSchema, mobilePushRegisterSchema, mobilePushRouteSchema, mobilePushStatusSchema, mobilePushUnregisterSchema,
} from "../../contracts/src/mobile";
import type { ScreenWatchState } from "../../contracts/src/computers";
import { MACHINE_KINDS, type MachineKind } from "../../contracts/src/index";

/**
 * What the Connect host tells its core about its room at the relay (GPT-6.2 Astra's sixth reading,
 * S3): one line per event on the host's STDOUT, which carries nothing else, as a fixed prefix and
 * one JSON object, `connect-event {"kind":"registered"}`. The core (packages/core/src/connect-host.ts)
 * reads its host's state from these lines alone: never from words in free text, which a name (this
 * Mac's, a window's) can carry. The host's free text, its diagnostics, goes to stderr, kept in
 * `connect/host.log` and read by nobody for a state.
 *
 * - `registered`: the relay knows this Computer's room (it answered the room's proof);
 * - `lost`: the connection to the relay was lost, dialled again;
 * - `unreadable`: the room file could not be read, read again;
 * - `closed`: the relay closed the room (`code` 4001: another connection of this Computer took it;
 *   4003: it refused the room's key, or the room was forgotten);
 * - `screen`: who is looking at this Computer's screen (screen-door.ts): `peer`, the fingerprint of a
 *   computer of the trust list, and `state` («opening», «open», «waiting»); `state` «none» when nobody is;
 * - `screen-stopped`: the stop the core asked for with `id` is done: every socket of that viewing
 *   has closed (the command `screen.stop` on the host's stdin, `readHostCommand`);
 * - `machine-wanted`: a paired computer's authenticated hello says this Mac's kind, which the core
 *   has not told yet: asked once, answered with the command `machine` (never asked at the start,
 *   Astra's fourth reading: a core with nobody to tell runs no program for it).
 */
export const HOST_EVENT_PREFIX = "connect-event ";

export type HostEvent =
  | { kind: "identity"; key: string }
  | { kind: "registered" }
  | { kind: "lost" }
  | { kind: "unreadable" }
  | { kind: "closed"; code: number }
  | { kind: "screen"; state: "none" }
  | { kind: "screen"; state: ScreenWatchState; peer: string }
  | { kind: "screen-stopped"; id: string }
  | { kind: "machine-wanted" };

/** A fingerprint as the host writes it (identity.ts: 43 base64url characters). */
const PEER = /^[A-Za-z0-9_-]{43}$/;
/** A command's id: short, plain. */
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The one line of an event, newline included. */
export const hostEventLine = (event: HostEvent) => HOST_EVENT_PREFIX + JSON.stringify(event) + "\n";

/**
 * An event read from a line of the host's stdout, or nothing: the prefix, then ONE JSON object in
 * exactly a form the host writes (`hostEventLine`): its keys and none other, `closed` only with
 * the relay's 4001 or 4003 (GPT-6.2 Astra's seventh reading).
 */
export function readHostEvent(line: string): HostEvent | undefined {
  if (!line.startsWith(HOST_EVENT_PREFIX)) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(line.slice(HOST_EVENT_PREFIX.length));
  } catch {
    return undefined;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const event = value as { kind?: unknown; code?: unknown };
  const keys = Object.keys(event).sort().join(",");
  if ((event.kind === "registered" || event.kind === "lost" || event.kind === "unreadable" || event.kind === "machine-wanted") && keys === "kind") return { kind: event.kind };
  if (event.kind === "closed" && (event.code === 4001 || event.code === 4003) && keys === "code,kind") return { kind: "closed", code: event.code };
  if (event.kind === "identity" && keys === "key,kind" && "key" in event && typeof event.key === "string" && PEER.test(event.key)) return { kind: "identity", key: event.key };
  const more = value as { state?: unknown; peer?: unknown; id?: unknown };
  if (event.kind === "screen" && more.state === "none" && keys === "kind,state") return { kind: "screen", state: "none" };
  if (event.kind === "screen" && (more.state === "opening" || more.state === "open" || more.state === "waiting") && typeof more.peer === "string" && PEER.test(more.peer) && keys === "kind,peer,state")
    return { kind: "screen", state: more.state, peer: more.peer };
  if (event.kind === "screen-stopped" && typeof more.id === "string" && ID.test(more.id) && keys === "id,kind") return { kind: "screen-stopped", id: more.id };
  return undefined;
}

/**
 * What the core may tell its host on stdin after the record that names the core (main.ts `host
 * --core-from-stdin`): one line each, ONE JSON object in exactly this form, nothing else read.
 * `screen.stop`: end the viewing of `peer` (Settings › Computer's «Interrompi», or its switch turned
 * off), answered with `screen-stopped` and the same `id` once every socket of it has closed.
 * `machine`: this Mac's kind, the answer to `machine-wanted` (`null`: not known).
 */
export type HostCommand = { t: "screen.stop"; id: string; peer: string } | { t: "machine"; kind: MachineKind | null };
export const hostCommandLine = (command: HostCommand) => JSON.stringify(command) + "\n";
export function readHostCommand(line: string): HostCommand | undefined {
  if (line.length > 512) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const command = value as { t?: unknown; id?: unknown; peer?: unknown; kind?: unknown };
  if (command.t === "machine" && (command.kind === null || (MACHINE_KINDS as readonly unknown[]).includes(command.kind)) && Object.keys(command).sort().join(",") === "kind,t") return { t: "machine", kind: command.kind as MachineKind | null };
  if (command.t === "screen.stop" && typeof command.id === "string" && ID.test(command.id) && typeof command.peer === "string" && PEER.test(command.peer) && Object.keys(command).sort().join(",") === "id,peer,t")
    return { t: "screen.stop", id: command.id, peer: command.peer };
  return undefined;
}

/** Private, one line per message. Only the core and its own host may read these.
 * Even malformed messages with this prefix stay out of diagnostics on both pipes. */
export const PUSH_PREFIX = "connect-push";
export const PUSH_LINE_BYTES = 12 * 1024;
export const PUSH_IN_FLIGHT = 32;
const COMMAND = PUSH_PREFIX + "-cmd ";
const RESPONSE = PUSH_PREFIX + "-res ";
const CAPABILITIES = PUSH_PREFIX + "-cap ";
const id = mobileOpaqueIdSchema;
const pins = { peerPin: mobilePinSchema, selfPin: mobilePinSchema };
const pushCommand = z.discriminatedUnion("t", [
  z.strictObject({ id, t: z.literal("register"), input: mobilePushRegisterSchema.omit({ method: true, v: true, clientId: true }).extend(pins) }),
  z.strictObject({ id, t: z.literal("confirm"), input: mobilePushConfirmSchema.omit({ method: true }).extend(pins) }),
  z.strictObject({ id, t: z.literal("send"), input: z.strictObject({
    ...pins, installationId: mobileInstallationIdSchema, link: id, eid: id, route: mobilePushRouteSchema, ttlSec: z.int().min(0).max(600),
  }) }),
  z.strictObject({ id, t: z.literal("drop"), input: mobilePushUnregisterSchema.omit({ method: true }).extend(pins) }),
  z.strictObject({ id, t: z.literal("status"), input: mobilePushStatusSchema.omit({ method: true }).extend(pins) }),
]).refine(({ input }) => input.peerPin !== input.selfPin);

const integer = z.int().nonnegative();
export const pushResponseSchema = z.strictObject({
  id, code: z.enum(["pending", "verified", "accepted", "duplicate", "unavailable", "disabled",
    "throttled", "invalid-registration", "temporary", "configuration"]),
  revision: integer, retryAfterMs: integer.optional(), validUntilMs: integer.optional(),
});
export const pushCapabilitiesSchema = z.strictObject({
  envs: z.array(z.enum(MOBILE_PUSH_ENVIRONMENTS)).max(2).refine(envs => new Set(envs).size === envs.length),
});
export type HostPushCommand = z.infer<typeof pushCommand>;
export type HostPushResponse = z.infer<typeof pushResponseSchema>;
export type HostPushOutcome = Omit<HostPushResponse, "id">;
export type HostPushCapabilities = z.infer<typeof pushCapabilitiesSchema>;

function readPrivateLine<T>(line: string, prefix: string, schema: z.ZodType<T>): T | undefined {
  if (!line.startsWith(prefix) || Buffer.byteLength(line) > PUSH_LINE_BYTES) return;
  try {
    const body = line.slice(prefix.length);
    const value: unknown = JSON.parse(body);
    // Both ends use JSON.stringify. Reject duplicate keys and embedded line breaks.
    if (JSON.stringify(value) !== body) return;
    return schema.safeParse(value).data;
  } catch {
    return;
  }
}

function privateLine<T>(value: T, prefix: string, schema: z.ZodType<T>) {
  try {
    const parsed = schema.safeParse(value);
    if (!parsed.success) return;
    const line = prefix + JSON.stringify(parsed.data);
    if (Buffer.byteLength(line) <= PUSH_LINE_BYTES) return line + "\n";
  } catch {
    // No original input, Zod issue or parser error ever crosses the pipe.
  }
}

export const readPushCommand = (line: string) => readPrivateLine(line, COMMAND, pushCommand);
export const readPushResponse = (line: string) => readPrivateLine(line, RESPONSE, pushResponseSchema);
export const readPushCapabilities = (line: string) => readPrivateLine(line, CAPABILITIES, pushCapabilitiesSchema);
export const pushCommandLine = (command: HostPushCommand) => privateLine(command, COMMAND, pushCommand);
export const pushResponseLine = (response: HostPushResponse) => privateLine(response, RESPONSE, pushResponseSchema);
export const pushCapabilitiesLine = (capabilities: HostPushCapabilities) => privateLine(capabilities, CAPABILITIES, pushCapabilitiesSchema);

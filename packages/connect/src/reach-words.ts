import { t } from "@cadrega/i18n";
import type { ComputerStatus } from "../../contracts/src/computers";
import { RelayRefused } from "./relay-socket";

/**
 * Why a paired Computer was not reached, in the words the person reads (Settings › Computer, the
 * sidebar's indicator; docs/connect.md, «Lo stato di un Computer»). ONE function, for the look the
 * app's page asks for (probe.ts) and for the broker's session with every paired Computer
 * (broker.ts), so the two never say it differently.
 *
 * The failure is named by how far the attempt came. Access is said only where the failure proves
 * something of it, and then only «not confirmed»: a bridge that turned the ticket away (removed, a
 * room rotated, or a bridge that lies) and another key that answered prove nothing of this Mac's
 * place in the Computer's trust list, so never «removed».
 */
export type Unreached =
  /** No carrier: the direct road, or the bridge (`bridge`, the pairing has one), whose refusal `error` may carry. */
  | { at: "carrier"; error: unknown; bridge: boolean }
  /** This Mac's own key for that Computer does not read. */
  | { at: "identity" }
  /** Another key answered the channel. */
  | { at: "pin" }
  /** The channel did not open, or a session that was up was lost. */
  | { at: "channel" };

export function unreached(failure: Unreached): { why: string; access?: ComputerStatus["access"] } {
  switch (failure.at) {
    case "carrier": {
      const code = failure.error instanceof RelayRefused ? failure.error.code : undefined;
      if (code === 4003) return { why: t("core.connect.bridgeDenied"), access: { state: "unconfirmed" } };
      if (code === 4004) return { why: t("core.connect.notOnBridge") };
      return { why: failure.bridge ? t("core.connect.bridgeSilent") : t("core.connect.noAnswer") };
    }
    case "identity":
      return { why: t("core.connect.keyUnreadable") };
    case "pin":
      return { why: t("core.connect.otherComputerAnswered"), access: { state: "unconfirmed" } };
    case "channel":
      return { why: t("core.connect.connectionDropped") };
  }
}

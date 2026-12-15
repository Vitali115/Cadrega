import type { Conversation, Item } from "@cadrega/contracts";
import { Icon } from "../../ui";
import { useT } from "../../i18n";

/** The turns of this chat's routine runs that ended with nothing to say («silent»). */
export function silentRoutineTurns(c: Pick<Conversation, "routines">): Set<string> {
  const out = new Set<string>();
  for (const r of c.routines ?? []) for (const run of r.runs ?? []) if (run.state === "silent" && run.turnId) out.add(run.turnId);
  return out;
}

const EVENT_KEYS = {
  created: "bots.routines.event.created",
  updated: "bots.routines.event.updated",
  enabled: "bots.routines.event.enabled",
  disabled: "bots.routines.event.disabled",
  deleted: "bots.routines.event.deleted",
  restored: "bots.routines.event.restored",
} as const;

/**
 * A routine's line in a chat, centred and quiet, as Grok Bot draws «Creazione della routine ⏱ Nome»:
 * its creation and changes (with what changed), and a run's opening («⏱ Nome · giro delle 9:04 · …»).
 */
export function RoutineLine({ item }: { item: Item }) {
  const t = useT();
  const r = item.routine!;
  if (r.event === "run")
    return (
      <div className="routine-line" data-routine-line="run">
        <Icon name="clock" />
        <b>{r.name}</b>
        <span>· {item.text}</span>
      </div>
    );
  const eventKey = EVENT_KEYS[r.event as keyof typeof EVENT_KEYS];
  return (
    <div className="routine-line" data-routine-line={r.event}>
      <span>{eventKey ? t(eventKey) : t("bots.routines.singular")}</span>
      <Icon name="clock" />
      <b>{r.name}</b>
      {r.changes?.length ? <span>· {r.changes.join(" · ")}</span> : null}
    </div>
  );
}

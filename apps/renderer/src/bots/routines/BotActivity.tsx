import { useState, type CSSProperties } from "react";
import type { Client } from "@cadrega/client";
import { routineSummary, type Conversation, type Routine, type RoutineRun } from "@cadrega/contracts";
import { Icon } from "../../ui";
import { otherComputer, servesOtherComputer } from "../../inWindow";
import { BotVoiceSection } from "../../voice/BotVoiceSection";
import { askInComposer } from "./askAgent";
import { armAnchor, armControl } from "../../surfaces/arming";
import { ActivityDelegations } from "../../ActivityDelegations";
import { useDelegations } from "../../delegations";
import { RUN_TONE, nextWords, routineAction } from "./words";
import { botInk, paletteHue } from "../palette";
import { botShape, botColor } from "@cadrega/contracts";
import { useT } from "../../i18n";

const HIDE_KEY = "cadrega.bot.suggestions.hidden";
const ownZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * «Attività», Grok Bot 1.3's first tab: the routines, the suggestions, the work entrusted elsewhere,
 * the Computer the Bot lives on, the voice. Every section is a card of rows; what a row asks for
 * that is not a switch goes to the agent, written in the composer.
 *
 * bot-remoto (REVISION 2): «Lavori affidati» shows the jobs this Bot entrusted to other Computers
 * with the Riepilogo's OWN rows (ActivityDelegations: the same rows the Riepilogo shows for this
 * chat, open ones and the ended ones its core keeps, «Fermato» among them; phase, reachability,
 * «Ferma» armed as `delegation.stop`, «Apri» as `remote.panel {op: "job"}`), for a Bot of this Mac
 * and one of a paired Computer alike: a Bot's header has no Riepilogo. Parked, it reads nothing.
 */
export function BotActivity({
  client,
  conversation: c,
  group,
  onRoutine,
  parked = false,
}: {
  client: Client;
  conversation: Conversation;
  group: boolean;
  onRoutine(id: string): void;
  onSettings(section?: string): void;
  /** The panel out of sight: its jobs are not read meanwhile. */
  parked?: boolean;
}) {
  const t = useT();
  const routines = (c.routines ?? []).filter((r) => !r.deletedAt);
  const [hidden, setHidden] = useState(() => localStorage.getItem(HIDE_KEY) === "1");
  const hide = (value: boolean) => {
    setHidden(value);
    localStorage.setItem(HIDE_KEY, value ? "1" : "0");
  };
  const { rows: delegations, refresh: refreshDelegations } = useDelegations(client, c.id, parked);
  const suggestRoutine = !group && !routines.length;
  // The switch takes the Bot's own colour, as in Grok Bot (black and grey Bots keep the default).
  const hue = c.bot ? paletteHue(botShape(c.bot.shape), botColor(c.bot.color)) : undefined;
  const accent = hue && hue !== "black" && hue !== "gray" ? botInk(hue) : undefined;
  return (
    <div className="ba" style={accent ? ({ "--bot-accent": accent } as CSSProperties) : undefined}>
      {routines.length > 0 && (
        <section className="ba-sec" data-bot-routines="">
          <div className="ba-head">
            <span>{t("bots.routines.title")}</span>
            <button type="button" className="ba-head-link" onClick={() => askInComposer(c.id, t("bots.routines.composerNew"))}>
              {t("bots.routines.newButton")}
            </button>
          </div>
          <div className="ba-card">
            {routines.map((r) => (
              <RoutineRow key={r.id} client={client} conversationId={c.id} routine={r} onOpen={() => onRoutine(r.id)} />
            ))}
          </div>
        </section>
      )}
      {suggestRoutine && !hidden && (
        <section className="ba-sec" data-bot-suggestions="">
          <div className="ba-head">
            <span>{t("bots.routines.suggestions")}</span>
            <button type="button" className="ba-head-link" onClick={() => hide(true)}>
              {t("bots.routines.hide")}
            </button>
          </div>
          <div className="ba-card">
            <button type="button" className="ba-row is-button" onClick={() => askInComposer(c.id, t("bots.routines.composerNew"))}>
              <Icon name="clock" />
              <span className="ba-x">{t("bots.routines.createRoutine")}</span>
              <Icon name="chevronRight" className="ba-chev" />
            </button>
          </div>
        </section>
      )}
      {delegations.length > 0 && (
        <section className="ba-sec" data-bot-delegations="">
          <div className="ba-head">
            <span>{t("bots.routines.delegations")}</span>
          </div>
          <div className="ba-card ba-delegations">
            <ActivityDelegations client={client} owner={c.id} rows={delegations} onChanged={refreshDelegations} />
          </div>
        </section>
      )}
      {!group && (
        <section className="ba-sec" data-bot-computer="">
          <div className="ba-head">
            <span>{t("bots.routines.computer")}</span>
          </div>
          <div className="ba-card">
            <div className="ba-row is-two">
              <span className="ba-x">
                {servesOtherComputer() ? otherComputer() : t("bots.thisMac")}
                <span className="ba-sub">
                  <span className={`ba-dot ${c.runId ? "is-ok" : "is-idle"}`} /> {c.runId ? t("bots.routines.botWorkingHere") : t("bots.routines.botWorksHere")}
                </span>
              </span>
              <span className="ba-thumb" aria-hidden="true">
                <Icon name="laptop" />
              </span>
            </div>
          </div>
        </section>
      )}
      {/* The Bot's own voice and its calls (voice/BotVoiceSection.tsx); a paired Computer's Bot has them in its settings page. */}
      {!group && !servesOtherComputer() && <BotVoiceSection client={client} conversation={c} accent={accent} />}
      {suggestRoutine && hidden && (
        <button type="button" className="ba-show" onClick={() => hide(false)}>
          {t("bots.routines.showSuggestions")}
        </button>
      )}
    </div>
  );
}

function RoutineRow({ client, conversationId, routine: r, onOpen }: { client: Client; conversationId: string; routine: Routine; onOpen(): void }) {
  const t = useT();
  const last: RoutineRun | undefined = r.runs?.at(-1);
  const tone = !r.enabled ? "is-idle" : last ? RUN_TONE[last.state] : "is-idle";
  const [busy, setBusy] = useState(false);
  return (
    // Its switch acts on the routine there: on another Computer's page, only on a row still for a moment (arming.ts).
    <div className="ba-row is-two is-routine" data-routine={r.id} {...armAnchor(`routine:${r.id}:${r.enabled}`)}>
      <button type="button" className="ba-open" onClick={onOpen} aria-label={t("bots.routines.openAria", { name: r.name })}>
        <Icon name={r.triggers.some((tr) => tr.kind === "chat-turn") && !r.triggers.some((tr) => tr.kind !== "chat-turn") ? "automation" : "clock"} />
        <span className="ba-x">
          {r.name}
          <span className="ba-sub">
            <span className={`ba-dot ${tone}`} /> {r.enabled ? `${routineSummary(r, ownZone())}${r.nextAt ? ` · ${nextWords(r.nextAt)}` : ""}` : t("bots.routines.paused")}
          </span>
        </span>
      </button>
      <button
        type="button"
        role="switch"
        aria-checked={r.enabled}
        aria-label={r.enabled ? t("bots.routines.pauseAria") : t("bots.routines.resumeAria")}
        className="ba-toggle"
        disabled={busy}
        {...armControl}
        onClick={async () => {
          setBusy(true);
          await routineAction(client, conversationId, r.id, r.enabled ? "disable" : "enable");
          setBusy(false);
        }}
      />
    </div>
  );
}

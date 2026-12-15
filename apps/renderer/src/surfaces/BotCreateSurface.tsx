import { useEffect } from "react";
import type { BotCreateDraft } from "@cadrega/contracts";
import { CreateBotDialog } from "../bots/CreateBotDialog";
import { RingFilters } from "../bots/CharacterPicker";
import { TooltipLayer } from "../Tooltip";
import { otherComputer } from "../inWindow";
import { useArming } from "./arming";
import { shell } from "./bridge";
import { useOccludedReport, useScrollerReport, useShellShortcuts, useSurfaceClient, useSurfaceContext } from "./hooks";
import { useWindowLook } from "./windowLook";
import "../bots/panel.css";
import "./surfaces.css";

/**
 * Delivery 4 («Nuovo Bot» on a paired Computer, `bot-create@<pin>/<visit>`, query
 * `{ surface: "bot-create", visit }`): served by this Mac's helper for that paired Computer.
 *
 * - Theme and style come exclusively from THIS window's shell (`useWindowLook`).
 * - «Vive su» choices and optional carry-over draft come from `context.botHomes`.
 * - Providers, models, efforts and defaults are read from THAT Computer's own core (`useSurfaceClient`).
 * - Consequential «Crea» / «Riprova» obey delivery 1's arming rule (`useArming`).
 * - On creation, sends `bot.created { visit, createId, chatId }` to the shell, which alone decides
 *   whether to bring the Bot to the front (never calls `conversation.select` directly).
 * - On dismiss (Annulla / × / Escape / backdrop), sends `bot.home.close { visit }`.
 */
export function BotCreateSurface({ visit }: { visit: number }) {
  const client = useSurfaceClient(),
    context = useSurfaceContext(),
    visible = context.visible ?? true;
  useWindowLook(context.theme, context.style, context.appearance);
  useArming(visible);
  useShellShortcuts();
  useOccludedReport();
  useScrollerReport();

  useEffect(() => {
    document.body.classList.add("surface-overlay");
  }, []);

  const botHomes = context.botHomes && context.botHomes.visit === visit ? context.botHomes : null;
  const computerName = otherComputer();
  const currentHome =
    botHomes?.on ??
    botHomes?.choices.find((c) => c.computer !== null && c.name === computerName)?.computer ??
    botHomes?.choices.find((c) => c.computer !== null)?.computer ??
    null;

  const handleClose = () => {
    void shell.request({ action: "bot.home.close", visit }).catch(() => {});
  };
  const handleSelectHome = (computer: string | null, draft: BotCreateDraft) => {
    void shell.request({ action: "bot.home.select", visit, computer, draft }).catch(() => {});
  };
  const handleCreatedVisit = ({ visit: v, createId, chatId }: { visit: number; createId: string; chatId: string }) => {
    void shell.request({ action: "bot.created", visit: v, createId, chatId }).catch(() => {});
  };

  return (
    <div id="shell" className="surface surface-bot-create">
      {visible && (
        <CreateBotDialog
          key={`${visit}:${currentHome ?? "remote"}`}
          client={client}
          botHomes={botHomes ?? { visit, choices: [{ computer: currentHome, name: computerName, available: true }] }}
          currentHome={currentHome}
          computerName={computerName}
          remote
          shown={visible}
          onClose={handleClose}
          onCreated={() => {}}
          onSelectHome={handleSelectHome}
          onCreatedVisit={handleCreatedVisit}
        />
      )}
      <RingFilters />
      <TooltipLayer />
    </div>
  );
}

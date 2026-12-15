import { useT } from "../i18n";
import { useEffect, useRef } from "react";
import { useConversation } from "../ui";
import { BotPanelBody, OPEN_KEY, WIDTH_KEY, closesOnEscape, savedWidth } from "../bots/BotPanel";
import { RingFilters } from "../bots/CharacterPicker";
import { TooltipLayer } from "../Tooltip";
import { shell, surfaceContext } from "./bridge";
import { selectChat, useOccludedReport, useScrollerReport, useShellShortcuts, useSurfaceClient, useSurfaceContext, useSurfaceLook } from "./hooks";
import "../bots/panel.css";
import "./surfaces.css";

/**
 * A Bot's panel, alone in its page (`/?surface=bot&conversation=<id>`): what BotPanel shows
 * beside a Bot's chat, at the size the shell gives it. The shell places the panel, slides it
 * in and out and drags its edge. The page keeps whether it is open and how wide where the
 * web build keeps them, says what it found there when it opens (the shell takes it while it
 * knows no better), writes what the shell says, and asks to close (Chiudi, Escape).
 */
export function BotSurface({ conversationId }: { conversationId: string }) {
  const t = useT();
  const client = useSurfaceClient(),
    context = useSurfaceContext(),
    visible = context.visible ?? true,
    conversation = useConversation(client, conversationId);
  useSurfaceLook(client, visible, context.theme);
  useShellShortcuts();
  useOccludedReport();
  useScrollerReport();
  const close = useBotPanelState(context.botPanel, visible);
  return (
    <div id="shell" className="surface surface-bot" data-content-ready={conversation?.bot ? "" : undefined}>
      <aside id="bot-panel" className="bp" data-phase="open" aria-label={t("chat.shared.details")}>
        <div className="bp-inner">
          {conversation?.bot && <BotPanelBody key={conversation.id} client={client} conversation={conversation} onClose={close} onSelect={selectChat} shown={visible} />}
        </div>
      </aside>
      <RingFilters />
      <TooltipLayer />
    </div>
  );
}

/**
 * The panel's open state and width as the window keeps them, for a Bot's panel page: this Mac's
 * (`bot:<id>`) and, the same way, a paired Computer's (`tab@<pin>/<chat>/bot`, bot-remoto rule 2:
 * ONE state for every Bot panel of the window, the shell's). The page says what it found where the
 * web build keeps them when it opens (the shell takes it while it knows no better), writes what the
 * shell says (`botPanel`), and asks to close (Chiudi, Escape: `bot.panel` with `open: false`).
 */
export function useBotPanelState(panel: { open: boolean; width: number } | undefined, visible: boolean) {
  useEffect(() => {
    if (surfaceContext.get().botPanel) return;
    const open = localStorage.getItem(OPEN_KEY) === "1";
    void shell.request({ action: "bot.panel", open, width: savedWidth(), saved: true }).catch(() => {});
  }, []);
  useEffect(() => {
    if (!panel) return;
    localStorage.setItem(OPEN_KEY, panel.open ? "1" : "0");
    localStorage.setItem(WIDTH_KEY, String(Math.round(panel.width)));
  }, [panel?.open, panel?.width]);
  const width = useRef(savedWidth());
  width.current = panel?.width ?? width.current;
  const close = () => {
    localStorage.setItem(OPEN_KEY, "0");
    void shell.request({ action: "bot.panel", open: false, width: width.current, saved: false }).catch(() => {});
  };
  const open = (panel?.open ?? true) && visible;
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (closesOnEscape(e)) close();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [open]);
  return close;
}

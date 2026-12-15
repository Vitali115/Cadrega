import type { Attachment } from "@cadrega/contracts";
import { Settings } from "../CatalogSurface";
import { keepSection, keptSection, openingSection, settingsTarget } from "../settings/sections";
import { sayHoldingsTo } from "../settings/holding";
import { useEffect } from "react";
import { CodePoolProvider } from "../code/CodePoolProvider";
import { TooltipLayer } from "../Tooltip";
import { NEW_CHAT } from "../workspaceState";
import { FILL_CHANNEL, SURFACE, shell } from "./bridge";
import { useOccludedReport, useScrollerReport, useShellShortcuts, useSurfaceClient, useSurfaceContext, useSurfaceLook } from "./hooks";
import { notchYields } from "../notch/quiet";
import "./surfaces.css";

// Settings' page is clear from before React draws, as the pages of guard.tsx `clearClasses` are
// (design.css `html.clear-window`): the helper reads the page's ground once it has drawn
// (shell-host.ts `probe`), and an opaque one would be laid under the sheet's veil, over the app.
if (SURFACE?.surface === "settings") document.documentElement.classList.add("clear-window");

/**
 * Settings in a page of its own, at the window's size (`/?surface=settings[&section=…]`): a sheet
 * over the window, clear round it, the shell drawing the app under it, on every address («connect»
 * too: the Wallet is a view inside the sheet). The shell may send another section while it is open;
 * ×, a press on the veil, Escape and ⌘, ask it to close.
 */
export function SettingsSurface({ initialSection }: { initialSection?: string }) {
  // What its sections hold (a sign-in under way, a field half written) said to the helper as it
  // changes: a close asked while it holds anything is answered kept (settings/holding.ts).
  useEffect(() => {
    sayHoldingsTo((reasons) => shell.holds(reasons));
    return () => sayHoldingsTo(undefined);
  }, []);
  return (
    <CodePoolProvider>
      <SettingsSurfaceView initialSection={initialSection} />
    </CodePoolProvider>
  );
}
function SettingsSurfaceView({ initialSection }: { initialSection?: string }) {
  const client = useSurfaceClient(),
    context = useSurfaceContext(),
    // The section an opening names (its address, or the shell's context while it is open): the only
    // thing that makes Settings start again (`key`). Anything else that comes in its context (the
    // theme, its sight) leaves it mounted: a login code, an account's draft stay as typed.
    named = context.section ?? initialSection,
    // An opening that names no section shows the one Settings was left on (its page may have been
    // ended since: the section is kept by the page itself, sections.ts `keptSection`). Read here at
    // every render, it counts only when Settings starts (its initial section): never a new key.
    raw = openingSection(named, keptSection()),
    // «providers/claude:work»: Providers at that account (the island's «Apri»).
    target = settingsTarget(raw),
    shown = target.section ?? "appearance";
  useSurfaceLook(client, context.visible ?? true, context.theme);
  // A confirmation or a menu of Settings open: the notch makes way (Settings itself is a dialog,
  // so the island's own narrower question).
  useOccludedReport(notchYields);
  useShellShortcuts();
  useScrollerReport();
  const close = () => void shell.request({ action: "settings.close" }).catch(() => {});
  return (
    <div className="surface surface-settings">
      <Settings
        key={named ?? "kept"}
        client={client}
        initialSection={shown}
        initialAccount={target.account}
        initialAppPath={target.appPath}
        // The whole address, as it was said: what follows a section's name is the modal's to read
        // (a tab, an inner view, the Wallet's card: sections.ts `settingsRoute`).
        initialAddress={raw}
        // The same page shown again on an opening that names a place: Settings goes there again
        // without starting again (the sidebar's Connect twice, the Wallet left in between).
        visible={context.visible ?? true}
        named={!!named}
        onClose={close}
        onSection={keepSection}
        onAskAgent={(request) => {
          // A new chat with the request written, in the new chat's own page: the person finishes the sentence.
          const channel = new BroadcastChannel(FILL_CHANNEL);
          channel.postMessage({ key: "new", message: { text: request, files: [] as Attachment[] } });
          channel.close();
          close();
          void shell.request({ action: "conversation.select", conversationId: NEW_CHAT }).catch(() => {});
        }}
      />
      <TooltipLayer />
    </div>
  );
}

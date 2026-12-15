/**
 * The card under a hovered tab, alone in its page (`/?surface=preview`): one page for the
 * window, drawing the card the shell says (`preview` in the context), with the renderer's own
 * content for each kind of tab (tabPreviews.tsx) on the card's own ground, ring and shadow
 * (workspace-panel.css `.tab-preview`). The shell decides the rest as TabPreview.tsx does:
 * when it comes (300 ms), where (under the tab), how it slides to the next tab and fades, and
 * the glass under it, which a page cannot draw over another page. The page takes neither the
 * pointer nor the keyboard: the shell never gives it either.
 *
 * Sliding to another tab, the old content fades into the new, as TabPreview's layers do.
 */
import { useEffect, useRef, useState } from "react";
import type { BrowserTab } from "../../../../packages/contracts/src/browser";
import type { PreviewContext } from "@cadrega/contracts";
import { findConversation, useCell, useConversation } from "../ui";
import { CodePoolProvider } from "../code/CodePoolProvider";
import { PreviewContent, previewKey, type PreviewAnchor } from "../tabPreviews";
import { pageStill, rememberStill, tabStill } from "../tabStills";
import { draftText } from "../Composer";
import { useFileSession } from "../code/fileSession";
import { NEW_CHAT, workspaceStore } from "../workspaceState";
import { scopeWorkspace, useSurfaceClient, useSurfaceContext, useSurfaceLook } from "./hooks";
import "./surfaces.css";

const FADE = 120;

export function PreviewSurface() {
  return (
    <CodePoolProvider>
      <PreviewSurfaceView />
    </CodePoolProvider>
  );
}

function PreviewSurfaceView() {
  const client = useSurfaceClient(),
    context = useSurfaceContext(),
    store = workspaceStore(client),
    tabs = useCell(store.tabs),
    boot = useCell(client.bootstrap);
  const preview = context.preview ?? null;
  // The chat that owns the tab the card shows, alone: another chat at work draws nothing here.
  const previewTab = preview && !preview.chat ? tabs.find((t) => t.id === preview.tab) : undefined;
  const tabOwner = useConversation(client, previewTab?.owner && previewTab.owner !== NEW_CHAT ? previewTab.owner : undefined);
  useSurfaceLook(client, true, context.theme);
  useEffect(() => {
    document.body.classList.add("surface-preview");
  }, []);
  useEffect(() => {
    if (preview) void scopeWorkspace(client, preview.owner);
  }, [client, preview?.owner]);
  // The still the shell pictured, where the card's content looks for it.
  useEffect(() => {
    if (!preview?.still) return;
    if (preview.page) rememberStill(pageStill(preview.page.id), preview.still);
    else if (preview.tab) rememberStill(tabStill(preview.tab), preview.still);
  }, [preview?.still, preview?.page?.id, preview?.tab]);
  const directory = boot?.defaultCwd ?? "";
  const anchorOf = (p: PreviewContext): PreviewAnchor | null => {
    const element = document.body;
    if (p.chat) {
      const draft = draftText(p.chat.conversation);
      return { element, chat: { title: p.chat.title, subtitle: p.chat.subtitle, draft } };
    }
    const tab = tabs.find((t) => t.id === p.tab);
    if (!tab) return null;
    const owner = tab.owner && tab.owner !== NEW_CHAT ? (tab === previewTab ? tabOwner : findConversation(client.conversations.get(), tab.owner)) : undefined;
    const page = p.page ? ({ id: p.page.id, title: p.page.title, url: p.page.url } as BrowserTab) : undefined;
    return { element, tab, page, owner, cwd: tab.owner === NEW_CHAT ? directory : (owner?.cwd ?? directory) };
  };
  const anchor = preview ? anchorOf(preview) : null;
  // A File tab's card shows its first lines from the file's session, which the app's page has
  // for every tab it keeps drawn; this page holds one while the card shows it, reading only.
  const file = anchor?.tab?.type === "files" ? anchor.tab.file : undefined;
  useFileSession(client, file?.cwd ?? anchor?.cwd ?? "", file?.path ?? null);
  // The content it showed before, fading out under the new for FADE.
  const [outgoing, setOutgoing] = useState<PreviewAnchor | null>(null);
  const last = useRef<PreviewAnchor | null>(null);
  const key = anchor ? previewKey(anchor) : null;
  useEffect(() => {
    const before = last.current;
    last.current = anchor;
    if (!before || !anchor || previewKey(before) === previewKey(anchor)) return;
    setOutgoing(before);
    const t = setTimeout(() => setOutgoing(null), FADE);
    return () => clearTimeout(t);
    // The key decides: the anchor is a new object each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (!preview || !anchor) return null;
  const layer = (a: PreviewAnchor, state: "" | "is-entering" | "is-leaving") => (
    <div key={previewKey(a)} className={`tab-preview-layer ${state}`}>
      <PreviewContent client={client} anchor={a} />
    </div>
  );
  return (
    <div id="shell" className="surface surface-preview">
      <div
        className={`tab-preview is-visible ${anchor.chat ? "is-chat" : ""}`}
        aria-hidden="true"
        style={{ left: preview.margin, top: preview.margin }}
      >
        {outgoing && previewKey(outgoing) !== key && layer(outgoing, "is-leaving")}
        {layer(anchor, outgoing ? "is-entering" : "")}
      </div>
    </div>
  );
}

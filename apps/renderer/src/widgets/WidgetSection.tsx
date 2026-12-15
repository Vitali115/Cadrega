import { inOtherWindow } from "../inWindow";
import { useState } from "react";
import type { Client } from "@cadrega/client";
import type { WidgetEntry } from "@cadrega/contracts";
import { tPlural, useT } from "../i18n";
import { Icon } from "../ui";
import { workspaceStore } from "../workspaceState";
import { openWidget } from "./openWidget";
import { stillURL, useAssetKey, useStills, useWidgetFreshness, useWidgetPages } from "./widgetData";
import { StillPicture } from "./StillPicture";
import "./widgets.css";

const STRIP = 4;

/**
 * The activity card's «Widget», under «Media» and in its form: this chat's latest widgets as
 * stills, the fourth counting the rest, and «Visualizza tutto» for the Widget tab. Absent while
 * the chat has shown none; the title folds it. A still opens the viewer on this chat's widgets.
 */
export function WidgetSection({ client, conversationId }: { client: Client; conversationId: string }) {
  const t = useT();
  const fresh = useWidgetFreshness(client);
  const { entries, next, done } = useWidgetPages(client, { conversationId }, fresh);
  const [collapsed, setCollapsed] = useState(false);
  if (!entries.length) return null;
  const shown = entries.slice(0, STRIP);
  const rest = entries.length - STRIP;
  // Another Computer's page inside this Mac's window: shown, never opened. Neither its layout (the
  // Widget tab, a workspace store of that Computer) nor this window's viewer is reached from here.
  const other = inOtherWindow();
  const showAll = () => !other && workspaceStore(client).showTool("widgets");
  const open = (entry: WidgetEntry) => !other && openWidget({ conversationId, itemId: entry.itemId, list: { conversationId }, entries, ...(next !== undefined ? { next } : {}), ...(done ? { done } : {}), owner: conversationId });
  return (
    <div className="activity-group" data-group="widgets">
      <div className="activity-rule" />
      <button type="button" className="activity-head activity-section" aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>
        <span className="activity-head-label">{t("widgets.title")}</span>
        {collapsed && <span className="activity-count">· {entries.length}</span>}
        <svg className={collapsed ? "activity-arrow" : "activity-chevron"} viewBox={collapsed ? "0 0 12 20" : "0 0 24 24"} fill="none" aria-hidden="true">
          <path d={collapsed ? "M3 3.5L9 10L3 16.5" : "M5.75 9.5L12 15.75L18.25 9.5"} stroke="currentColor" strokeWidth={collapsed ? 2 : 2.2} strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {!collapsed && (
        <>
          <div className="activity-strip wg-strip">
            {shown.map((entry, i) => {
              // «+N» opens the Widget tab, another Computer's layout from its page inside this Mac's window (inWindow.ts).
              if (i === STRIP - 1 && rest > 0 && !inOtherWindow()) {
                return (
                  <button key={entry.itemId} type="button" className="activity-strip-more" aria-label={tPlural("widgets.section.more", rest + 1)} onClick={showAll}>
                    <StripImage client={client} entry={entry} />
                    <span>+{rest + 1}</span>
                  </button>
                );
              }
              const title = entry.visual.title || t("widgets.defaultTitle");
              return (
                // Another Computer's page: the poster, not opened (its page has no widget viewer,
                // and its door refuses `widgets.page`, `widgets.stream`).
                <button key={entry.itemId} type="button" aria-label={inOtherWindow() ? (entry.visual.title || t("widgets.defaultTitle")) : (entry.visual.title ? t("widgets.section.openNamed", { title: entry.visual.title }) : t("widgets.section.openUnnamed"))} title={title} disabled={inOtherWindow()} onClick={() => open(entry)}>
                  <StripImage client={client} entry={entry} />
                </button>
              );
            })}
          </div>
          {/* The Widget tab is that Computer's layout: never opened from its page inside this window. */}
          {!inOtherWindow() && (
            <div className="activity-row is-action is-quiet">
              <button type="button" className="activity-row-body" onClick={showAll}>
                <Icon name="codexWidget" className="activity-glyph" />
                <span className="activity-label">{t("widgets.section.showAll")}</span>
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function StripImage({ client, entry }: { client: Client; entry: WidgetEntry }) {
  const key = useAssetKey(client);
  const { posters } = useStills(client, entry, true);
  const dark = stillURL(client, key, entry, posters.dark),
    light = stillURL(client, key, entry, posters.light);
  if (!dark && !light) return <Icon name="codexWidget" />;
  return <StillPicture {...(dark ? { dark } : {})} {...(light ? { light } : {})} width={entry.visual.width} />;
}

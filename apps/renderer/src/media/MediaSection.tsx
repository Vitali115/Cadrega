import { inOtherWindow } from "../inWindow";
import { Component, createRef, useState, type ReactNode } from "react";
import type { Client } from "@cadrega/client";
import type { ChatMedia } from "@cadrega/contracts";
import { workspaceStore } from "../workspaceState";
import { tPlural, useT } from "../i18n";
import { useChatMedia } from "./chatMedia";
import { openImage } from "./viewer";

/** The card's glyph, in the frame of the diff and terminal glyphs (21 px, stroke 1.5). */
export function MediaGlyph() {
  return (
    <svg
      className="activity-glyph"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M20.25 18.25V5.75C20.25 4.64543 19.3546 3.75 18.25 3.75H5.75C4.64543 3.75 3.75 4.64543 3.75 5.75V18.25C3.75 19.3546 4.64543 20.25 5.75 20.25H18.25C19.3546 20.25 20.25 19.3546 20.25 18.25Z"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <circle
        cx="9"
        cy="9.1"
        r="1.55"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M3.9 17.3 8.3 13.2a1.3 1.3 0 0 1 1.8 0l4.1 3.9M12.7 15.7l2.2-2a1.3 1.3 0 0 1 1.8 0l3.5 3.3"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

const STRIP = 4;
/**
 * The strip's motion borrows the viewer's (image-viewer.css): Codex's snappy spring
 * and the zoom of a thumbnail. Stretched from the viewer's 150 ms so a move of one
 * place reads as a slide; a burst staggers its newcomers 45 ms apart, at most four.
 */
const SLIDE_MS = 320,
  ZOOM_MS = 320,
  STAGGER_MS = 45;
const spring = () =>
  getComputedStyle(document.documentElement)
    .getPropertyValue("--iv-spring-snappy")
    .trim() || "cubic-bezier(0.2, 0.9, 0.3, 1)";

type Seen = { rect: DOMRect; opacity: number; more: boolean };
/**
 * The strip as a conveyor: newest on the left, so each image that arrives pushes the
 * others one place to the right, the third sliding into the fourth that counts the
 * rest. Places are read just before React moves anything (getSnapshotBeforeUpdate),
 * running animations included, so a burst that lands mid-slide carries on from where
 * every thumbnail is. Newcomers zoom in where they land, the oldest of a burst first.
 */
class StripMotion extends Component<{
  chat: string;
  /** The thumbnails in their places, left to right. */
  ids: string[];
  children: ReactNode;
}> {
  strip = createRef<HTMLDivElement>();
  tiles() {
    return [
      ...(this.strip.current?.querySelectorAll<HTMLElement>("[data-strip-id]") ??
        []),
    ];
  }
  override getSnapshotBeforeUpdate(previous: { chat: string; ids: string[] }) {
    // Another chat's images replace these: nothing moves. The card redraws often
    // during a run; only a change of places starts (or redirects) a move.
    if (
      previous.chat !== this.props.chat ||
      previous.ids.join() === this.props.ids.join()
    )
      return null;
    const seen = new Map<string, Seen>();
    for (const tile of this.tiles())
      seen.set(tile.dataset.stripId!, {
        rect: tile.getBoundingClientRect(),
        opacity: Number(getComputedStyle(tile).opacity),
        more: tile.classList.contains("activity-strip-more"),
      });
    return seen;
  }
  override componentDidUpdate(
    _props: unknown,
    _state: unknown,
    seen: Map<string, Seen> | null,
  ) {
    if (!seen || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const tiles = this.tiles();
    // The last moves stop where they are; the hover's transitions keep running.
    for (const tile of tiles)
      for (const animation of tile.getAnimations({ subtree: true }))
        if (!(animation instanceof CSSTransition)) animation.cancel();
    const easing = spring();
    const arrivals = tiles.filter((tile) => !seen.has(tile.dataset.stripId!));
    for (const tile of tiles) {
      const was = seen.get(tile.dataset.stripId!);
      if (!was) {
        // The oldest of a burst sits furthest right and lands first.
        const order = arrivals.length - 1 - arrivals.indexOf(tile);
        tile.animate(
          [
            { transform: "scale(0.6)", opacity: 0 },
            { transform: "none", opacity: 1 },
          ],
          {
            duration: ZOOM_MS,
            easing,
            delay: Math.min(order, STRIP - 1) * STAGGER_MS,
            fill: "backwards",
          },
        );
        continue;
      }
      const now = tile.getBoundingClientRect();
      const dx = was.rect.left + was.rect.width / 2 - (now.left + now.width / 2),
        scale = now.width ? was.rect.width / now.width : 1;
      if (Math.abs(dx) >= 0.5 || Math.abs(scale - 1) >= 0.01 || was.opacity < 1)
        tile.animate(
          [
            {
              transform: `translateX(${dx}px) scale(${scale})`,
              opacity: was.opacity,
            },
            { transform: "none", opacity: 1 },
          ],
          { duration: SLIDE_MS, easing },
        );
      // The fourth's count comes up as the third slides under it.
      const count = tile.querySelector("span");
      if (count && !was.more)
        count.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: SLIDE_MS,
          easing,
        });
    }
  }
  override render() {
    return (
      <div className="activity-strip" ref={this.strip}>
        {this.props.children}
      </div>
    );
  }
}
/**
 * The activity card's «Media»: the latest images in a strip, the fourth
 * counting the rest, and «Visualizza tutto» for the Media tab. Absent while
 * the chat has none; the title folds it like «Pull request». New images come in
 * on the left and push the others right (StripMotion).
 */
export function MediaSection({
  client,
  conversationId,
}: {
  client: Client;
  conversationId: string;
}) {
  const t = useT();
  const media = useChatMedia(client, conversationId);
  const [collapsed, setCollapsed] = useState(false);
  if (!media?.length) return null;
  const rest = media.length - STRIP;
  const shown = media.slice(0, STRIP);
  // Another Computer's page inside this Mac's window: shown, never opened. Neither its layout (the
  // Media tab, a workspace store of that Computer) nor this window's viewer is reached from here,
  // whatever calls these: the Media tab of its chats is where its pictures open.
  const other = inOtherWindow();
  const showAll = () => {
    if (other) return;
    const store = workspaceStore(client);
    store.showTool("media");
  };
  const open = (m: ChatMedia, from: HTMLElement) =>
    !other &&
    openImage({
      conversationId,
      images: media.map((x) => ({ ...x, media: x })),
      index: media.indexOf(m),
      from: from.querySelector("img"),
    });
  return (
    <div className="activity-group" data-group="media">
      <div className="activity-rule" />
      <button
        type="button"
        className="activity-head activity-section"
        aria-expanded={!collapsed}
        onClick={() => setCollapsed(!collapsed)}
      >
        <span className="activity-head-label">{t("media.title")}</span>
        {collapsed && <span className="activity-count">· {media.length}</span>}
        {collapsed ? (
          <svg
            className="activity-arrow"
            viewBox="0 0 12 20"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M3 3.5L9 10L3 16.5"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        ) : (
          <svg
            className="activity-chevron"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M5.75 9.5L12 15.75L18.25 9.5"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )}
      </button>
      {!collapsed && (
        <>
          <StripMotion chat={conversationId} ids={shown.map((m) => m.id)}>
            {shown.map((m, i) =>
              // «+N» opens the Media tab, another Computer's layout from its page inside this Mac's window (inWindow.ts).
              i === STRIP - 1 && rest > 0 && !inOtherWindow() ? (
                <button
                  key={m.id}
                  type="button"
                  data-strip-id={m.id}
                  className="activity-strip-more"
                  aria-label={tPlural("media.section.moreMedia", rest + 1)}
                  onClick={showAll}
                >
                  <img
                    src={client.transport.attachmentURL?.(m.id)}
                    data-media-id={m.id}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    draggable={false}
                  />
                  <span>+{rest + 1}</span>
                </button>
              ) : (
                // Another Computer's page: shown, not opened (the window's viewer is not served
                // to its page; the Media tab for its chats comes with its own round).
                <button
                  key={m.id}
                  type="button"
                  data-strip-id={m.id}
                  aria-label={inOtherWindow() ? m.name : t("media.section.openNamed", { name: m.name })}
                  title={m.name}
                  disabled={inOtherWindow()}
                  onClick={(event) => open(m, event.currentTarget)}
                >
                  <img
                    src={client.transport.attachmentURL?.(m.id)}
                    data-media-id={m.id}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    draggable={false}
                  />
                </button>
              ),
            )}
          </StripMotion>
          {!inOtherWindow() && (
            <div className="activity-row is-action is-quiet">
              <button
                type="button"
                className="activity-row-body"
                onClick={showAll}
              >
                <MediaGlyph />
                <span className="activity-label">{t("media.section.showAll")}</span>
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

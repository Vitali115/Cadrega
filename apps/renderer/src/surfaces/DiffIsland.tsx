import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { DiffScope, ReviewFile } from "@cadrega/contracts";
import { CodePoolProvider } from "../code/CodePoolProvider";
import { useReviewSummary } from "../code/reviewStore";
import { loadPreview, prefetchCard, preloadPreviewWhenIdle, previewModuleNow, reviewVisible, usePreview } from "../WorkspaceDiffCard";
import { shell } from "./bridge";
import { scopeWorkspace, useIslandScrollers, useScrollerReport, useSurfaceClient, useSurfaceContext, useSurfaceLook } from "./hooks";
import "./surfaces.css";

type Rect = [number, number, number, number];

/**
 * The diff card's hover preview for the native timeline (`/?surface=island&kind=diff`,
 * docs/shell.md, "The timeline: web islands"): one page for the window, as large as the chat's
 * column from the timeline's top, transparent, drawing the web's own preview (DiffPreviewCard,
 * Pierre's code) with the web's own hover intent, fetches and closing (WorkspaceDiffCard's
 * `usePreview`). The list draws the card and says where it is and which row the pointer moved
 * onto (`diffPreview`); stand-ins at those places are what the preview measures and follows.
 * The page says where its preview shows (`island.box`), where the shell shows it and gives it
 * the pointer.
 */
export function DiffIsland({ conversationId }: { conversationId: string }) {
  return (
    <CodePoolProvider>
      <DiffIslandView conversationId={conversationId} />
    </CodePoolProvider>
  );
}

function DiffIslandView({ conversationId }: { conversationId: string }) {
  const client = useSurfaceClient(),
    context = useSurfaceContext();
  useSurfaceLook(client, true, context.theme);
  useEffect(() => {
    document.body.classList.add("surface-island", "surface-island-diff");
  }, []);
  useEffect(() => preloadPreviewWhenIdle(), []);
  useIslandScrollers();
  useScrollerReport();
  const told = context.diffPreview;
  const conversation = told?.conversationId ?? conversationId;
  // Revisione in front closes the preview and opens none: the chat's panel, as its page has it.
  useEffect(() => void scopeWorkspace(client, conversation), [client, conversation]);

  // The card last pointed at stays the preview's while it is open (the pointer in the preview
  // has left the card), with its place.
  const [card, setCard] = useState<{ runId: string; rect: Rect } | null>(null);
  useEffect(() => {
    if (told?.card) setCard(told.card);
  }, [told?.card?.runId, told?.card?.rect.join()]);
  const scope = useMemo<DiffScope | null>(() => (card ? { kind: "turn", conversationId: conversation, runId: card.runId } : null), [conversation, card?.runId]);
  const summary = useReviewSummary(client, scope).summary;
  const source = useRef<{ scope: DiffScope; summaryKey: string } | null>(null);
  source.current = scope && summary ? { scope, summaryKey: summary.key } : null;
  const prepare = useCallback(
    (file: ReviewFile, signal: AbortSignal) => {
      const current = source.current;
      if (!current || file.binary) return;
      void loadPreview()
        .then((m) => m.preparePreview({ client, ...current }, file, "hover", signal))
        .catch(() => {});
    },
    [client],
  );
  const { target, close, dismiss, moveRow, leaveRow, enterPreview, leavePreview } = usePreview(client, prepare);

  // The rows' stand-ins, by path: the row under the pointer and the one the preview follows.
  const [rows, setRows] = useState<Record<string, Rect>>({});
  const elements = useRef(new Map<string, HTMLDivElement>());
  const cardElement = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = told?.row;
    if (row) setRows((current) => (current[row.path]?.join() === row.rect.join() ? current : { ...current, [row.path]: row.rect }));
  }, [told?.row?.path, told?.row?.rect.join()]);
  // Only the stand-ins that may be measured stay.
  useEffect(() => {
    const keep = new Set([told?.row?.path, target?.file.path].filter(Boolean));
    setRows((current) => (Object.keys(current).every((path) => keep.has(path)) ? current : Object.fromEntries(Object.entries(current).filter(([path]) => keep.has(path)))));
  }, [told?.row?.path, target?.file.path]);

  // The pointer in the preview, as the page's own events say: a row left after it entered
  // (the list's word and the page's own come by two ways) does not close it.
  const inside = useRef(false);
  /** The last move the card's hover heard: a row's frame changing is no move. */
  const heard = useRef("");
  useEffect(() => {
    const path = told?.row?.path;
    if (!path) {
      heard.current = "";
      leaveRow();
      if (inside.current) enterPreview();
      return;
    }
    const move = `${path}#${told.row!.moves}`;
    const file = summary?.files.find((f) => f.path === path),
      element = elements.current.get(path);
    if (move === heard.current || !file || !element) return;
    heard.current = move;
    moveRow(file, element, true);
  }, [told?.row?.path, told?.row?.moves, summary?.key, rows]);

  // The pointer onto a card prepares its first rows; off it, what is still queued is dropped.
  const prefetched = useRef(""),
    prefetch = useRef<AbortController>(undefined);
  const onCard = !!told?.card;
  useEffect(() => {
    if (!onCard) {
      prefetch.current?.abort();
      prefetch.current = undefined;
      prefetched.current = "";
      return;
    }
    if (!scope || !summary || prefetched.current === summary.key || reviewVisible(client)) return;
    prefetched.current = summary.key;
    prefetch.current?.abort();
    const controller = (prefetch.current = new AbortController());
    prefetchCard(client, scope, summary, controller.signal);
  }, [onCard, summary?.key]);
  useEffect(() => () => prefetch.current?.abort(), []);

  // What the list saw close it: its scroll moved the row, the window lost the focus (as the
  // page's scroll and blur); Escape, as the page's own key.
  const seen = useRef({ dismiss: told?.dismiss ?? 0, escape: told?.escape ?? 0 });
  useEffect(() => {
    if (!told) return;
    if (told.dismiss !== seen.current.dismiss) dismiss();
    else if (told.escape !== seen.current.escape) close();
    seen.current = { dismiss: told.dismiss, escape: told.escape };
  }, [told?.dismiss, told?.escape]);

  // Where the preview shows, told to the shell: none while it is hidden (being highlighted).
  const lastBox = useRef("null");
  useLayoutEffect(() => {
    const tell = () => {
      const element = document.querySelector<HTMLElement>(".diff-preview");
      const r = element && !element.hasAttribute("data-pending") ? element.getBoundingClientRect() : null;
      const rect: Rect | null = r ? [r.left, r.top, r.width, r.height] : null;
      const line = JSON.stringify(rect);
      if (line === lastBox.current) return;
      lastBox.current = line;
      void shell.request({ action: "island.box", rect }).catch(() => {});
    };
    tell();
    const observer = new MutationObserver(tell);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["style", "data-pending"] });
    return () => observer.disconnect();
  }, []);

  const module = previewModuleNow();
  return (
    <div className="diff-island">
      {card && <div ref={cardElement} className="diff-island__stand-in" style={place(card.rect)} />}
      {Object.entries(rows).map(([path, rect]) => (
        <div
          key={path}
          ref={(element) => {
            if (element) elements.current.set(path, element);
            else elements.current.delete(path);
          }}
          className="diff-island__stand-in"
          style={place(rect)}
        />
      ))}
      {target && scope && summary && cardElement.current && module && (
        <module.DiffPreviewCard
          client={client}
          scope={scope}
          summaryKey={summary.key}
          file={target.file}
          row={target.row}
          card={cardElement.current}
          onPointerEnter={() => {
            inside.current = true;
            enterPreview();
          }}
          onPointerLeave={() => {
            inside.current = false;
            leavePreview();
          }}
          onDismiss={dismiss}
        />
      )}
    </div>
  );
}

const place = ([left, top, width, height]: Rect) => ({ left, top, width, height });

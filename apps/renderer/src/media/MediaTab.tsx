import { EmptyGlyph } from "../EmptyState";
import { useMemo, useState } from "react";
import { useKeptState } from "../tabView";
import type { Client } from "@cadrega/client";
import { artifactReferenceKey, type ArtifactReference, type ChatMedia } from "@cadrega/contracts";
import { mediaItemActions } from "../artifacts/artifactActions";
import { artifactPins, usePinKeys } from "../artifacts/pins";
import { useAttachOffer } from "../artifacts/attach";
import { useCell } from "../ui";
import type { CxItem } from "../CxMenu";
import { Gallery } from "../gallery/Gallery";
import type { GalleryAction } from "../gallery/types";
import { formatNumber, tPlural, useT } from "../i18n";
import {
  dayLabel,
  mine,
  shortKind,
  showInChat,
  timeLabel,
  useChatMedia,
} from "./chatMedia";
import { mediaInfo } from "./mediaFacts";
import type { ComputerMediaSource } from "./computerMediaSource";
import "./media.css";

type Filter = "all" | "mine" | "agent";
type Kind = "read" | "created" | "generated";
const KINDS: readonly Kind[] = ["read", "created", "generated"];
function kindFilterLabel(t: ReturnType<typeof useT>, kind: Kind): string {
  switch (kind) {
    case "read":
      return t("media.filter.read");
    case "created":
      return t("media.filter.screenshot");
    case "generated":
      return t("media.filter.generated");
  }
}
const isFilter = (v: unknown): v is Filter => v === "all" || v === "mine" || v === "agent";
const isKinds = (v: unknown): v is Kind[] => Array.isArray(v) && v.every((k) => KINDS.includes(k as Kind));

/** Under Agente, what the agent did (none chosen shows all); the other segments show every kind. */
const shownBy = (filter: Filter, kinds: readonly Kind[]) => (m: ChatMedia) =>
  filter === "mine" ? mine(m) : filter === "agent" ? !mine(m) && (!kinds.length || kinds.includes(m.action as Kind)) : true;

/** An image of the chat as the gallery's item: its file's name is its title. */
export type MediaItem = ChatMedia & { title: string };

/** A media tile as an artifact reference (Artefatti v3): the attachment's id, its name and type. */
export function mediaReference(m: ChatMedia, conversationId?: string): ArtifactReference {
  return { kind: "media", id: m.id, name: m.name, ...(conversationId ? { conversationId } : {}), ...(m.type ? { mimeType: m.type } : {}) };
}

/**
 * The Media tab: the chat's images in the gallery (docs/galleria.md, «Media»), newest first. Tutti /
 * Miei / Agente with their counts in the segmented control; the filter button narrows Agente to
 * what the agent did (Lette, Screenshot, Generate). Each tile is the image's own file; it opens in
 * the gallery's detail, zoomable; its menu downloads it, finds it in the chat or copies its path.
 */
export function MediaTab({
  client,
  conversationId,
  viewKey,
}: {
  client: Client;
  conversationId: string;
  /** Its tab's view kept under this key (tabView.ts): a page opened again shows it as left. */
  viewKey?: string;
}) {
  const t = useT();
  const keep = viewKey ? `media:${viewKey}` : undefined;
  const media = useChatMedia(client, conversationId);
  const pins = artifactPins(client);
  const pinKeys = usePinKeys(client);
  // «Allega alla chat»: the composer of this chat, in this same page.
  const attach = useAttachOffer(client, { panel: true, conversationId });
  const [filter, setFilter] = useKeptState<Filter>(keep, "filter", "all", isFilter);
  const [kinds, setKinds] = useKeptState<Kind[]>(keep, "kinds", [], isKinds);
  const url = (m: ChatMedia) => client.transport.attachmentURL?.(m.id);
  const all = media ?? [];
  const agent = all.filter((m) => !mine(m));
  const counts = { all: all.length, mine: all.length - agent.length, agent: agent.length };
  const items = useMemo<MediaItem[] | null>(
    () => media && media.filter(shownBy(filter, kinds)).map((m) => ({ ...m, title: m.name })),
    [media, filter, kinds],
  );
  // The kinds apply under Agente: elsewhere none is checked, and choosing one moves to Agente with it alone.
  const applied = filter === "agent" ? kinds : [];
  const kindItems: CxItem[] = KINDS.map((kind) => {
    const n = agent.filter((m) => m.action === kind).length;
    const checked = applied.includes(kind);
    return {
      key: kind,
      label: kindFilterLabel(t, kind),
      checked,
      disabled: !n && !checked,
      trailing: n,
      onSelect: () => {
        if (filter !== "agent") {
          setFilter("agent");
          setKinds([kind]);
        } else setKinds(checked ? kinds.filter((k) => k !== kind) : [...kinds, kind]);
      },
    };
  });
  return (
    <div className="media-view is-gallery">
      <Gallery<MediaItem>
        label={t("media.title")}
        title={t("media.title")}
        keep={keep}
        items={items}
        thumb={(m) => (
          <img
            src={url(m)}
            data-media-id={m.id}
            alt=""
            loading="lazy"
            decoding="async"
            draggable={false}
          />
        )}
        caption={(m) => ({
          primary: m.name,
          secondary: m.createdAt ? `${shortKind(m)} · ${timeLabel(m.createdAt)}` : shortKind(m),
        })}
        segments={{
          label: t("media.filter.label"),
          value: filter,
          onChange: (value) => isFilter(value) && setFilter(value),
          options: [
            { value: "all", label: t("media.filter.all"), count: counts.all },
            { value: "mine", label: t("media.filter.mine"), count: counts.mine },
            { value: "agent", label: t("media.filter.agent"), count: counts.agent },
          ],
        }}
        filter={{ label: t("media.filter.byAgentAction"), items: kindItems, active: applied.length > 0 }}
        // ONE list (artifacts/artifactActions.ts): the tile's menu, the capsule, «⋯»; pinned like any artifact.
        actions={(m): GalleryAction[] =>
          mediaItemActions(m, mediaReference(m, conversationId), {
            client,
            owner: conversationId,
            onOpenChat: () => void showInChat(client, m),
            ...(attach ? { onAttach: attach } : {}),
            pins,
            pinned: pinKeys.has(artifactReferenceKey(mediaReference(m, conversationId))),
            showInChat: () => void showInChat(client, m),
          })
        }
        pinned={(m) => pinKeys.has(artifactReferenceKey(mediaReference(m, conversationId)))}
        info={mediaInfo}
        // Dragged to a composer, the attachment already kept: a pointer to it, never its bytes again.
        drag={(m) => ({ ref: mediaReference(m, conversationId) })}
        detail={{
          zoom: true,
          render: (m) => <img src={url(m)} alt={m.name} draggable={false} />,
        }}
        empty={{
          icon: "image",
          title: t("media.empty.title"),
          filtered: t("media.empty.filtered"),
          text: t("media.empty.text"),
        }}
        narrowed={all.length > 0}
        count={(n) => tPlural("media.count.images", n, { count: formatNumber(n) })}
      />
    </div>
  );
}

/**
 * The Media view of another Computer's chat in this window (docs/media-studio.md), its first
 * form: the same grid and filters, fed only by that view's one client (computerMediaSource.ts). A
 * tile shows its thumbnail, held by the page once it loaded (showing it again asks nothing); with
 * that Computer not answering, only what the page holds, the others «non caricata». A
 * tile enlarges nothing (the enlarged image is a piece of its own, not part of this page), and
 * there is no ⋯: each of its actions acts on a file of that Computer or on this Mac.
 */
export function ComputerMediaGrid({ source }: { source: ComputerMediaSource }) {
  const t = useT();
  const { list } = useCell(source.view);
  return (
    <MediaGrid
      media={list}
      tile={(m) => source.source(m.id)}
      loaded={(m, img) => source.loaded(m.id, img)}
      missing={t("media.computer.notLoaded")}
    />
  );
}

/**
 * The grid of another Computer's Media view: the chat's images by day, with Tutti / Miei / Agente
 * and, under Agente, what the agent did. What a tile shows (`tile`: none binds no source, and says
 * `missing` when given), and what is told when a tile's image loaded (`loaded`). A tile is a still
 * picture, not a button; there is no ⋯. Nothing of it is kept by tab.
 */
function MediaGrid({
  media,
  tile,
  loaded,
  missing,
}: {
  media: ChatMedia[] | null;
  tile: (m: ChatMedia) => string | undefined;
  loaded?: (m: ChatMedia, img: HTMLImageElement) => void;
  missing?: string;
}) {
  const t = useT();
  const [filter, setFilter] = useState<Filter>("all");
  const [kinds, setKinds] = useState<ReadonlySet<Kind>>(() => new Set());
  if (!media) return <div className="media-view" />;
  const agent = media.filter((m) => !mine(m));
  const counts = {
    all: media.length,
    mine: media.length - agent.length,
    agent: agent.length,
  };
  const shown = media.filter((m) =>
    filter === "mine"
      ? mine(m)
      : filter === "agent"
        ? !mine(m) && (!kinds.size || kinds.has(m.action as Kind))
        : true,
  );
  const days: { label: string; items: ChatMedia[] }[] = [];
  for (const m of shown) {
    const label = dayLabel(m.createdAt);
    const day = days.at(-1);
    if (day?.label === label) day.items.push(m);
    else days.push({ label, items: [m] });
  }
  const picture = (m: ChatMedia) => {
    const src = tile(m);
    return (
      <>
        <img
          src={src}
          onLoad={loaded && ((event) => loaded(m, event.currentTarget))}
          data-media-id={m.id}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
        />
        {!src && missing && <span className="media-missing">{missing}</span>}
      </>
    );
  };
  return (
    <div className="media-view">
      <div className="media-bar" role="toolbar" aria-label={t("media.filter.label")}>
        {(
          [
            ["all", t("media.filter.all")],
            ["mine", t("media.filter.mine")],
            ["agent", t("media.filter.agent")],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            className="media-filter"
            aria-pressed={filter === value}
            onClick={() => setFilter(value)}
          >
            {label} <b>{counts[value]}</b>
          </button>
        ))}
      </div>
      {filter === "agent" && (
        <div className="media-subbar">
          {KINDS.map((kind) => {
            const n = agent.filter((m) => m.action === kind).length;
            return (
              <button
                key={kind}
                type="button"
                className="media-chip"
                aria-pressed={kinds.has(kind)}
                disabled={!n && !kinds.has(kind)}
                onClick={() => {
                  const next = new Set(kinds);
                  if (next.has(kind)) next.delete(kind);
                  else next.add(kind);
                  setKinds(next);
                }}
              >
                {kindFilterLabel(t, kind)} {n}
              </button>
            );
          })}
        </div>
      )}
      {shown.length ? (
        <div className="media-scroll">
          {days.map((day) => (
            <section key={day.label} aria-label={day.label}>
              <div className="media-day">{day.label}</div>
              <div className="media-grid">
                {day.items.map((m) => (
                  <div key={m.id} className="media-card">
                    <div
                      className="media-shot is-still"
                      role="img"
                      aria-label={m.name}
                    >
                      {picture(m)}
                    </div>
                    <div className="media-name" title={m.name}>
                      {m.name}
                    </div>
                    <div className="media-meta">
                      <span className={mine(m) ? "is-mine" : ""}>
                        {shortKind(m)}
                      </span>
                      {m.createdAt && (
                        <>
                          <span>·</span>
                          <span>{timeLabel(m.createdAt)}</span>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      ) : (
        <div className="media-empty">
          <EmptyGlyph kind="media" size={46} />
          <strong>
            {media.length
              ? t("media.empty.filtered")
              : t("media.empty.title")}
          </strong>
          <span>{t("media.empty.text")}</span>
        </div>
      )}
    </div>
  );
}

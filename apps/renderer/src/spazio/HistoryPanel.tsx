import { useEffect, useState } from "react";
import type { Client } from "@cadrega/client";
import type { SpazioAuthor, SpazioBlock, SpazioPage, SpazioVersion, SpazioVersionSummary } from "@cadrega/contracts";
import { intlLocale, useT } from "../i18n";
import { useConversationTitles } from "../ui";
import { fullURL } from "../imagine/media";
import { SpIcon } from "./SpazioUI";

function reasonLabel(reason: SpazioVersion["reason"], t: ReturnType<typeof useT>) {
  switch (reason) {
    case "author":
      return t("spazio.history.reason.author");
    case "pause":
      return t("spazio.history.reason.pause");
    case "rewrite":
      return t("spazio.history.reason.rewrite");
    case "revert":
      return t("spazio.history.reason.revert");
  }
}

function when(at: number, t: ReturnType<typeof useT>, now = Date.now()) {
  const d = new Date(at),
    today = new Date(now);
  const time = d.toLocaleTimeString(intlLocale(), { hour: "2-digit", minute: "2-digit" });
  const days = Math.round((new Date(today.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86_400_000);
  if (days === 0) return t("spazio.history.today", { time });
  if (days === 1) return t("spazio.history.yesterday", { time });
  return `${d.toLocaleDateString(intlLocale(), { day: "numeric", month: "short", ...(d.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}) })}, ${time}`;
}

/**
 * The page's Cronologia: the versions the core kept (packages/core/src/spazio.ts,
 * never one per keystroke), newest first. One chosen shows the page as it was,
 * with «Ripristina» in the bar above it (PageView).
 */
export function HistoryPanel({
  client,
  page,
  chosen,
  onChoose,
  onClose,
}: {
  client: Client;
  page: SpazioPage;
  chosen: number | null;
  onChoose: (version: SpazioVersion | null) => void;
  onClose: () => void;
}) {
  const t = useT();
  const titles = useConversationTitles(client);
  const [list, setList] = useState<SpazioVersionSummary[] | null>(null);
  useEffect(() => {
    let live = true;
    void client
      .request<SpazioVersionSummary[]>({ method: "spazio.history", id: page.id })
      .then((l) => live && setList(l))
      .catch(() => live && setList([]));
    return () => {
      live = false;
    };
  }, [client, page.id, page.revision]);
  const who = (by: SpazioAuthor) => {
    if (by.kind === "user") return t("spazio.history.authorYou");
    const chat = by.conversationId && titles.get(by.conversationId);
    return chat ? t("spazio.history.authorAgentInChat", { chat }) : t("spazio.history.authorAgent");
  };
  const choose = async (revision: number) => {
    if (chosen === revision) return onChoose(null);
    const version = await client.request<SpazioVersion | null>({ method: "spazio.version", id: page.id, revision });
    onChoose(version);
  };
  return (
    <aside className="spz-history" aria-label={t("spazio.history.ariaLabel")}>
      <header className="spz-history-head">
        <span>{t("spazio.history.title")}</span>
        <button type="button" className="spz-icon-btn" aria-label={t("spazio.history.closeAria")} data-tip={t("common.close")} onClick={onClose}>
          <SpIcon name="close" size={16} />
        </button>
      </header>
      <div className="spz-history-list">
        <button type="button" className={`spz-history-row ${chosen === null ? "is-on" : ""}`} onClick={() => onChoose(null)}>
          <span className="spz-history-when">{t("spazio.history.currentVersion")}</span>
          <span className="spz-history-who">
            {who(page.updatedBy)} · {when(page.updatedAt, t)}
          </span>
        </button>
        {list === null ? (
          <div className="spz-history-note">{t("common.loading")}</div>
        ) : !list.length ? (
          <div className="spz-history-note">{t("spazio.history.emptyNote")}</div>
        ) : (
          list.map((v) => (
            <button
              key={v.revision}
              type="button"
              className={`spz-history-row ${chosen === v.revision ? "is-on" : ""}`}
              onClick={() => void choose(v.revision)}
            >
              <span className="spz-history-when">{when(v.at, t)}</span>
              <span className="spz-history-who">
                {who(v.by)} · {reasonLabel(v.reason, t)}
              </span>
            </button>
          ))
        )}
      </div>
    </aside>
  );
}

/** A version read back: the page as it was, without editing it. */
export function VersionView({ client, version }: { client: Client; version: SpazioVersion }) {
  const t = useT();
  let n = 0;
  const block = (b: SpazioBlock) => {
    n = b.type === "numbered" ? n + 1 : 0;
    switch (b.type) {
      case "divider":
        return <hr className="spz-divider" />;
      case "image":
        return (
          <div className={`spz-image-grid n-${Math.min(b.images?.length ?? 1, 4)}`}>
            {(b.images ?? []).map((m) => (
              <figure key={m.id} className="spz-image-frame">
                <img src={fullURL(client, m.id)} alt="" />
              </figure>
            ))}
          </div>
        );
      case "file":
        return <div className="spz-file">{b.file?.name ?? b.text}</div>;
      case "table":
        return (
          <table className="spz-table">
            <tbody>
              {(b.rows ?? []).map((row, r) => (
                <tr key={r} className={r === 0 ? "is-head" : ""}>
                  {row.map((cell, c) => (
                    <td key={c}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        );
      case "bullet":
        return <div className="spz-li"><span className="spz-marker">•</span><div className="spz-edit">{b.text}</div></div>;
      case "numbered":
        return <div className="spz-li"><span className="spz-marker is-number">{n}.</span><div className="spz-edit">{b.text}</div></div>;
      case "todo":
        return (
          <div className="spz-todo">
            <span className={`spz-check ${b.checked ? "is-on" : ""}`} />
            <div className={`spz-edit ${b.checked ? "is-done" : ""}`}>{b.text}</div>
          </div>
        );
      case "code":
        return <div className="spz-edit spz-code">{b.text}</div>;
      default:
        return <div className={`spz-edit is-${b.type}`}>{b.text}</div>;
    }
  };
  return (
    <article className="spz-doc is-version">
      <div className="spz-doc-title">{version.title || t("spazio.untitled")}</div>
      <div className="spz-blocks">
        {version.blocks.map((b) => (
          <div key={b.id} className={`spz-block t-${b.type}`}>
            {block(b)}
          </div>
        ))}
      </div>
      <div className="spz-doc-tail" />
    </article>
  );
}

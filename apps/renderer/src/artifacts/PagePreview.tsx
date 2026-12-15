import { useEffect } from "react";
import type { Client } from "@cadrega/client";
import type { SpazioBlock, SpazioPage, SpazioPageSummary } from "@cadrega/contracts";
import { useT } from "../i18n";
import { useCell } from "../ui";
import { spazioStore } from "../spazio/store";
import { PageSheetThumb } from "./PageSheetThumb";

const base = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/**
 * A Spazio page opened in the Artefatti detail (Artefatti v3): read, not edited (its Pagina tab is
 * where it is written: «Apri pagina»). While it flies in or out, or until it is read, its sheet;
 * then its title, its project and tags, and its blocks as calm text in a card that scrolls.
 */
export function PagePreview({ client, page, settled }: { client: Client; page: SpazioPageSummary; settled: boolean }) {
  if (!settled) return <PageSheetThumb page={page} />;
  return <PageRead client={client} summary={page} />;
}

function PageRead({ client, summary }: { client: Client; summary: SpazioPageSummary }) {
  const store = spazioStore(client);
  const doc = useCell(store.doc(summary.id));
  const unreadable = useCell(store.unreadable).has(summary.id);
  // Opened again after a failed read: read once more.
  useEffect(() => {
    if (unreadable) void store.refetch(summary.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, summary.id]);
  // Gone, or its read failed: said quietly under the title it already has, never a sheet loading for ever.
  if (doc === null || (doc === undefined && unreadable)) return <PageUnavailable title={summary.title} />;
  if (doc === undefined) return <PageSheetThumb page={summary} />;
  return <PageBody page={doc} />;
}

export function PageUnavailable({ title }: { title: string }) {
  const t = useT();
  return (
    <div className="ar-page-read is-unavailable" role="status">
      <div className="ar-page-scroll">
        <h1 className="ar-page-title">{title || t("artifacts.untitled.page")}</h1>
        <p className="ar-page-note">{t("artifacts.pagePreview.unavailable")}</p>
      </div>
    </div>
  );
}

export function PageBody({ page }: { page: Pick<SpazioPage, "title" | "blocks" | "project" | "tags" | "color"> }) {
  const t = useT();
  let number = 0;
  return (
    <div className="ar-page-read" data-color={page.color}>
      <div className="ar-page-scroll">
        <h1 className="ar-page-title">{page.title || t("artifacts.untitled.page")}</h1>
        {(page.project || page.tags?.length) && (
          <div className="ar-page-chips">
            {page.project && (
              <span className="ar-chip is-project" title={page.project}>
                {base(page.project)}
              </span>
            )}
            {page.tags?.map((tag) => (
              <span key={tag} className="ar-chip">
                {tag}
              </span>
            ))}
          </div>
        )}
        <div className="ar-page-blocks">
          {page.blocks.map((block) => {
            number = block.type === "numbered" ? number + 1 : 0;
            return <Block key={block.id} block={block} number={number} />;
          })}
        </div>
      </div>
    </div>
  );
}

function Block({ block, number }: { block: SpazioBlock; number: number }) {
  const t = useT();
  const text = block.text;
  switch (block.type) {
    case "h1":
      return <h2 className="ar-b is-h1">{text}</h2>;
    case "h2":
      return <h3 className="ar-b is-h2">{text}</h3>;
    case "h3":
    case "h4":
    case "h5":
    case "h6":
      return <h4 className="ar-b is-h3">{text}</h4>;
    case "bullet":
      return (
        <p className="ar-b is-item">
          <span className="ar-mark">•</span>
          <span>{text}</span>
        </p>
      );
    case "numbered":
      return (
        <p className="ar-b is-item">
          <span className="ar-mark">{number}.</span>
          <span>{text}</span>
        </p>
      );
    case "todo":
      return (
        <p className={`ar-b is-item is-todo ${block.checked ? "is-checked" : ""}`}>
          <span className={`ar-tick ${block.checked ? "is-checked" : ""}`} aria-label={block.checked ? t("artifacts.pagePreview.todoDone") : t("artifacts.pagePreview.todoOpen")} />
          <span>{text}</span>
        </p>
      );
    case "quote":
      return <blockquote className="ar-b is-quote">{text}</blockquote>;
    case "highlight":
    case "instructions":
    case "prompt":
      return (
        <p className={`ar-b is-highlight is-${block.type}`}>
          {block.type !== "highlight" && <span className="ar-b-label">{block.type === "instructions" ? t("artifacts.pagePreview.agentInstructions") : t("artifacts.pagePreview.prompt")}</span>}
          {text}
        </p>
      );
    case "code":
      return (
        <pre className="ar-b is-code">
          <code>{text}</code>
        </pre>
      );
    case "divider":
      return <hr className="ar-b is-divider" />;
    case "table":
      return (
        <div className="ar-b is-table">
          <table>
            <tbody>
              {(block.rows ?? []).map((row, r) => (
                <tr key={r}>{row.map((cell, c) => (r === 0 ? <th key={c}>{cell}</th> : <td key={c}>{cell}</td>))}</tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "image":
      return <p className="ar-b is-quiet">{`${t("artifacts.pagePreview.image")}${block.images && block.images.length > 1 ? ` · ${block.images.length}` : ""}${text ? ` — ${text}` : ""}`}</p>;
    case "file":
      return <p className="ar-b is-quiet">{t("artifacts.pagePreview.file", { name: block.file?.name ?? text })}</p>;
    case "subpage":
    case "link": {
      const target = text || t("artifacts.pagePreview.pageFallback");
      return <p className="ar-b is-quiet">{block.type === "subpage" ? t("artifacts.pagePreview.subpage", { title: target }) : t("artifacts.pagePreview.link", { title: target })}</p>;
    }
    default:
      return text ? <p className="ar-b">{text}</p> : <p className="ar-b is-empty" />;
  }
}

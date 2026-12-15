import { t, useT } from "./i18n";
import { DiffNumbers } from "./DiffNumbers";
import { fileActivityDiffs } from "../../../packages/client/src/file-activity";
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useSmoothText } from "./smoothText";
import type { Item, ItemPart } from "@cadrega/contracts";
import type { Client } from "@cadrega/client";
import { Attachments } from "./Attachments";
const Markdown = lazy(() => import("./MarkdownContent"));
const labels: Record<ItemPart["kind"], string> = {
  get text() { return t("activity.activityDetails.text"); },
  get reasoning() { return t("chat.shared.thinking"); },
  input: "Input",
  output: "Output",
  get progress() { return t("activity.activityDetails.progress"); },
  get diff() { return t("activity.activityDetails.changes"); },
  get plan() { return t("chat.shared.plan"); },
  get error() { return t("activity.activityDetails.error"); },
  get summary() { return t("activity.activityDetails.summary"); },
  get metadata() { return t("activity.activityDetails.details"); },
};
export function activityStatus(item: Item) {
  const a = item.activity;
  if (a?.decision)
    return a.decision === "pending" ? t("activity.activityDetails.needsApproval") : a.decision;
  if (a?.kind === "agent")
    return a.agentStatus === "unobserved"
      ? t("activity.activityDetails.completionNotReported")
      : (a.agentStatus ?? item.status);
  return item.status === "completed"
    ? t("activity.activityDetails.done")
    : item.status === "running"
      ? t("chat.shared.running")
      : item.status;
}
export function ActivityDetails({
  item,
  client,
}: {
  item: Item;
  client: Client;
}) {
  const t = useT();
  const a = item.activity;
  const diffs = fileActivityDiffs(item);
  return (
    <div className="activity-details">
      {a && (
        <div className="activity-facts">
          {a.cwd && (
            <span title={a.cwd}>
              {t("activity.activityDetails.directory")} <code>{a.cwd}</code>
            </span>
          )}
          {a.server && (
            <span>
              Server <code>{a.server}</code>
            </span>
          )}
          {a.exitCode !== undefined && (
            <span>
              {t("activity.activityDetails.exit")} <code>{a.exitCode}</code>
            </span>
          )}
          {(a.durationMs ?? a.elapsedMs) !== undefined && (
            <span>
              {((a.durationMs ?? a.elapsedMs)! / 1000).toFixed(1)}s
              {a.durationMs === undefined && item.status === "running"
                ? t("activity.activityDetails.elapsed")
                : ""}
            </span>
          )}
          {a.background && <span>{t("activity.activityDetails.backgroundTask")}</span>}
          {a.files?.map((file, i) => (
            <span className="activity-file" key={`${file.path}:${i}`}>
              <code>{file.path}</code>
              {file.operation && <small>{file.operation}</small>}
              {diffs[i]?.diff && <DiffNumbers diff={diffs[i]!.diff!} />}
              {file.destination && <code>→ {file.destination}</code>}
            </span>
          ))}
          {a.queries?.map((query, i) => (
            <span key={i}>
              {t("chat.shared.search")} <code>{query}</code>
            </span>
          ))}
          {a.urls
            ?.filter((url) => /^https?:\/\//i.test(url))
            .map((url, i) => (
              <a key={i} href={url} target="_blank" rel="noreferrer">
                {url}
              </a>
            ))}
        </div>
      )}
      {!!item.media?.length && (
        <div className="activity-media">
          <Attachments files={item.media} client={client} />
        </div>
      )}
      {item.parts?.length ? (
        item.parts.map((p) => (
          <Part key={p.id} part={p} item={item} client={client} />
        ))
      ) : item.media?.length ? null : (
        <pre className="tool-output">{item.text || t("activity.activityDetails.waitingForOutput")}</pre>
      )}
      <details className="activity-provenance">
        <summary>{t("activity.activityDetails.eventDetails")}</summary>
        <dl>
          {a?.nativeType && (
            <>
              <dt>{t("activity.activityDetails.nativeActivity")}</dt>
              <dd>{a.nativeType}</dd>
            </>
          )}
          {item.native &&
            Object.entries(item.native).map(([key, value]) => (
              <div key={key}>
                <dt>{key}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          {a?.resolution && (
            <>
              <dt>{t("activity.activityDetails.completionSource")}</dt>
              <dd>{a.resolution}</dd>
            </>
          )}
        </dl>
      </details>
    </div>
  );
}
function Part({
  part,
  item,
  client,
}: {
  part: ItemPart;
  item: Item;
  client: Client;
}) {
  const t = useT();
  const output = useRef<HTMLPreElement>(null),
    following = useRef(true);
  const [open, setOpen] = useState(!["metadata", "input"].includes(part.kind));
  const [page, setPage] = useState<{
    text: string;
    offset: number;
    nextOffset: number | null;
    revision: number;
  } | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const generation = useRef(0);
  useEffect(() => {
    generation.current++;
    setPage(null);
  }, [item.id, part.id]);
  // Appended output rolls in; a replaced snapshot appears at once.
  const text = useSmoothText(part.text, item.status === "running" && !page);
  useLayoutEffect(() => {
    if (following.current && output.current && !page)
      output.current.scrollTop = output.current.scrollHeight;
  }, [text, open, page]);
  async function read(offset: number) {
    const gen = ++generation.current;
    setBusy(true);
    setError("");
    try {
      const value = await client.request<NonNullable<typeof page>>({
        method: "history",
        action: "show",
        conversationId: item.conversationId,
        itemId: item.id,
        partId: part.id,
        offset,
      });
      if (gen === generation.current) setPage(value);
    } catch (e) {
      if (gen === generation.current) setError(String(e));
    } finally {
      if (gen === generation.current) setBusy(false);
    }
  }
  useEffect(() => {
    if (page && output.current) output.current.scrollTop = 0;
  }, [page]);
  const truncated = Array.from(part.text).length < part.length;
  let plan: { step?: string; content?: string; status?: string }[] | null =
    null;
  if (part.kind === "plan" && !truncated && !page)
    try {
      const parsed = JSON.parse(part.text);
      const steps = Array.isArray(parsed) ? parsed : parsed?.steps;
      if (Array.isArray(steps))
        plan = steps.filter((step) => step && typeof step === "object");
    } catch {}
  return (
    <section className={`activity-part part-${part.kind}`}>
      <button
        className="activity-part-heading"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span>
          {open ? "⌄" : "›"} {part.label ?? labels[part.kind]}
        </span>
        {part.kind !== "progress" && (
          <small>{part.length.toLocaleString()} {t("activity.activityDetails.characters")}</small>
        )}
      </button>
      {open && (
        <>
          {Array.isArray(plan) ? (
            <ol className="activity-plan">
              {plan.map((step, i) => (
                <li key={i} data-state={step.status}>
                  <span>
                    {step.status === "completed"
                      ? "✓"
                      : step.status === "in_progress"
                        ? "◉"
                        : "○"}
                  </span>
                  {step.step ?? step.content}
                </li>
              ))}
            </ol>
          ) : part.kind === "plan" &&
            part.format === "text" &&
            !truncated &&
            !page ? (
            <div className="markdown">
              <Suspense fallback={<pre>{part.text}</pre>}>
                <Markdown text={part.text} />
              </Suspense>
            </div>
          ) : (
            <pre
              ref={output}
              className={`tool-output ${part.format === "diff" ? "activity-diff" : ""}`}
              onScroll={(e) => {
                const el = e.currentTarget;
                following.current =
                  el.scrollHeight - el.scrollTop - el.clientHeight < 80;
              }}
            >
              {(page?.text ?? text) || t("activity.activityDetails.noContent")}
            </pre>
          )}
          {(truncated || page) && (
            <div className="activity-page">
              {page ? (
                <>
                  <span>
                    {t("activity.activityDetails.charactersLabel")} {page.offset + 1}–
                    {page.offset + Array.from(page.text).length}
                    {page.revision !== part.revision
                      ? t("activity.activityDetails.earlierRevision")
                      : ""}
                  </span>
                  <button
                    disabled={busy || page.offset === 0}
                    onClick={() => void read(Math.max(0, page!.offset - 16384))}
                  >
                    {t("chat.shared.previous")}
                  </button>
                  <button
                    disabled={busy || page.nextOffset === null}
                    onClick={() => void read(page!.nextOffset!)}
                  >
                    {t("chat.shared.next")}
                  </button>
                  <button
                    onClick={() => {
                      generation.current++;
                      following.current = true;
                      setBusy(false);
                      setPage(null);
                    }}
                  >
                    {t("activity.activityDetails.backToLatest")}
                  </button>
                </>
              ) : (
                <>
                  <span>
                    {t("activity.activityDetails.showingLatest")}{" "}
                    {Array.from(part.text).length.toLocaleString()} {t("activity.activityDetails.charactersLabelAlt")}
                  </span>
                  <button disabled={busy} onClick={() => void read(0)}>
                    {busy ? t("activity.activityDetails.loading") : t("activity.activityDetails.readFromBeginning")}
                  </button>
                </>
              )}
            </div>
          )}
          {error && (
            <div role="alert" className="activity-read-error">
              {error}
            </div>
          )}
        </>
      )}
    </section>
  );
}

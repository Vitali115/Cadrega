import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Client } from "@cadrega/client";
import { importRef, type ImportJob, type ImportListResult, type ImportPlan, type ImportResult, type ImportSelection, type ImportThread } from "@cadrega/contracts";
import { t, tPlural, useT } from "../i18n";
import { Icon } from "../ui";
import { openChat } from "../orchestraChats";
import { useFresh } from "../ImportedBanner";
import { Button, Dialog, Group, Page, SubViewHeader, useSettingsNav } from "./controls";
import { useWhileVisible } from "./useWhileVisible";
import {
  JOB_ACTION,
  PAGE,
  STATE_LABEL,
  count,
  failure,
  folderLabel,
  folderParts,
  fullDate,
  groupByFolder,
  groupCount,
  halfwaySays,
  importable,
  jobLine,
  jobSays,
  jobTitle,
  leftOutSays,
  jobShare,
  listParams,
  mergeRows,
  planSummary,
  readSays,
  refSays,
  rowReason,
  selectionFor,
  stateFilters,
  takenByAll,
  threadFacts,
  withMade,
  type FolderGroup,
  type StateFilter,
} from "./importView";
import { useHolding } from "./holding";
import "./import.css";

/* Required as written (settings.import.forkNote): what continuing an imported chat does to the original thread. */

interface ListQuery {
  search: string;
  state: StateFilter;
  folder?: string;
}
interface Listing extends Omit<ImportListResult, "threads"> {
  key: string;
  rows: ImportThread[];
}

function useDebounced<T>(value: T, ms: number) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/**
 * The threads, a page at a time from the core: a new search or filter starts again
 * from the first page (the last list stays until it comes), `more` adds the next.
 */
function useImportList(client: Client, query: ListQuery) {
  const key = JSON.stringify(listParams(query));
  const [list, setList] = useState<Listing | null>(null);
  const [pending, setPending] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef({ key, query, list });
  latest.current = { key, query, list };
  const adding = useRef<string | null>(null);
  const fetchPage = useCallback(
    async (offset: number, options: { limit?: number; refresh?: boolean } = {}) => {
      const { key, query } = latest.current;
      setPending((n) => n + 1);
      try {
        const { threads, ...rest } = await client.request<ImportListResult>({
          method: "import.list",
          ...listParams(query),
          offset,
          limit: options.limit ?? PAGE,
          ...(options.refresh ? { refresh: true } : {}),
        });
        if (latest.current.key !== key) return;
        setList((previous) => (offset > 0 && previous?.key === key ? { ...rest, key, rows: mergeRows(previous.rows, threads) } : { ...rest, key, rows: threads }));
        setError(null);
      } catch (e) {
        if (latest.current.key === key) setError(failure(e));
      } finally {
        setPending((n) => n - 1);
      }
    },
    [client],
  );
  useEffect(() => void fetchPage(0), [key, fetchPage]);
  const more = useCallback(() => {
    const { key, list } = latest.current;
    if (!list || list.key !== key || list.rows.length >= list.total || adding.current === key) return;
    adding.current = key;
    void fetchPage(list.rows.length).finally(() => {
      if (adding.current === key) adding.current = null;
    });
  }, [fetchPage]);
  /** The pages read so far again (up to the core's 500), after something changed their states. */
  const reload = useCallback(
    (refresh = false) => {
      const { key, list } = latest.current;
      const shown = list?.key === key ? list.rows.length : 0;
      return fetchPage(0, { refresh, limit: Math.min(500, Math.max(PAGE, shown)) });
    },
    [fetchPage],
  );
  /** Only the counts again, for a batch at work: the rows read stay where the person is. */
  const recount = useCallback(async () => {
    const { key, query } = latest.current;
    try {
      const { counts, folders } = await client.request<ImportListResult>({ method: "import.list", ...listParams(query), offset: 0, limit: 1 });
      if (latest.current.key === key) setList((previous) => (previous?.key === key ? { ...previous, counts, folders } : previous));
    } catch {
      /* the next one, or the reload at the end, says more */
    }
  }, [client]);
  return { list, current: list?.key === key, loading: pending > 0, error, more, reload, recount };
}

/**
 * A key that moves when any imported chat is made, brought up to date, changed or continued
 * here, so a batch started elsewhere (an agent, a restart) is noticed, and the rows read their
 * states again, without asking the core on a clock.
 */
function useImportedKey(client: Client) {
  const derive = useCallback(() => {
    let count = 0,
      latest = 0,
      marks = "";
    for (const c of client.conversations.get()) {
      const imp = c.imported;
      if (!imp || imp.replacedBy) continue;
      count++;
      latest = Math.max(latest, imp.updatedAt, imp.at);
      if (imp.changed) marks += `${c.id}:${imp.native ? 1 : 0}${c.runId ? 1 : 0};`;
    }
    return `${count}|${latest}|${marks}`;
  }, [client]);
  const [key, setKey] = useState(derive);
  useEffect(() => {
    const read = () => setKey(derive());
    read();
    return client.conversations.subscribe(read);
  }, [client, derive]);
  return key;
}

function Check({ checked, mixed = false, disabled, label, id, onChange }: { checked: boolean; mixed?: boolean; disabled?: boolean; label: string; id?: string; onChange: (on: boolean) => void }) {
  return (
    <input
      type="checkbox"
      className="im-check"
      id={id}
      aria-label={label}
      checked={checked}
      disabled={disabled}
      ref={(el) => {
        if (el) el.indeterminate = mixed && !checked;
      }}
      onChange={(e) => onChange(e.target.checked)}
    />
  );
}

/** One thread: what it is, where it stands, and its chat if Cadrega has one. */
export const ThreadRow = memo(function ThreadRow({
  client,
  thread,
  picked,
  locked,
  showHome,
  now,
  onPick,
  onOpen,
  onFresh,
}: {
  client: Client;
  thread: ImportThread;
  picked: boolean;
  locked: boolean;
  showHome: boolean;
  now: number;
  onPick: (thread: ImportThread, on: boolean) => void;
  onOpen: (conversationId: string) => void;
  onFresh: (conversationId: string) => void;
}) {
  const t = useT();
  const title = thread.title.trim() || t("settings.import.untitled");
  const can = importable(thread.state);
  const id = `im-${thread.id}`;
  const facts = threadFacts(thread, now, showHome);
  // «Importa di nuovo da capo» only where the core says it works now (`fresh`); its reason says why not elsewhere.
  const fresh = useFresh(client, thread.fresh ? thread.id : undefined, onFresh);
  const reason = rowReason(thread);
  return (
    <div className={`st-row im-row${thread.state === "unavailable" ? " is-disabled" : ""}`} data-state={thread.state}>
      <div className="st-row-main">
        <div className="st-row-leading">
          {can ? <Check id={id} checked={picked} disabled={locked} label={t("settings.import.select", { title })} onChange={(on) => onPick(thread, on)} /> : <span className="im-check-space" />}
        </div>
        <div className="st-row-copy">
          <div className="st-row-title">
            {can ? (
              <label htmlFor={id} className="im-title" title={title}>
                {title}
              </label>
            ) : (
              <span className="im-title" title={title}>
                {title}
              </span>
            )}
          </div>
          <div className="st-row-description im-facts">
            <span className="im-state" title={thread.state === "unavailable" ? undefined : thread.reason}>
              {thread.changed ? t("settings.import.state.changed") : STATE_LABEL[thread.state]}
            </span>
            {facts.map((fact, i) => (
              <span key={i} title={i === 0 ? fullDate(thread.updatedAt) : undefined}>
                {fact}
              </span>
            ))}
          </div>
          {reason && <div className="st-row-description im-reason">{reason}</div>}
          {fresh.error && <p className="st-alert im-row-alert">{fresh.error}</p>}
        </div>
        {thread.conversationId && thread.state !== "unavailable" && (
          <div className="st-row-control im-row-actions">
            {thread.fresh && (
              <Button disabled={fresh.busy} onClick={() => void fresh.run()}>
                {fresh.busy ? t("settings.import.importing") : t("settings.import.fresh")}
              </Button>
            )}
            <Button variant="ghost" onClick={() => onOpen(thread.conversationId!)}>
              {t("settings.import.openChat")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
});

/** A folder's threads on the pages read: its header picks its importable ones, or shows only it. */
function FolderBlock({
  client,
  group,
  picked,
  all,
  filtered,
  showHome,
  now,
  onPick,
  onPickMany,
  onOnly,
  onOpen,
  onFresh,
}: {
  client: Client;
  group: FolderGroup;
  picked: ReadonlyMap<string, ImportThread>;
  all: boolean;
  filtered: boolean;
  showHome: boolean;
  now: number;
  onPick: (thread: ImportThread, on: boolean) => void;
  onPickMany: (threads: ImportThread[], on: boolean) => void;
  onOnly: (folder: string) => void;
  onOpen: (conversationId: string) => void;
  onFresh: (conversationId: string) => void;
}) {
  const t = useT();
  const ready = group.rows.filter((row) => importable(row.state));
  // With «tutte» chosen, the rows it takes are ticked: Cadrega's own threads stay out of it.
  const chosen = all ? ready.filter(takenByAll).length : ready.filter((t) => picked.has(t.id)).length;
  const missing = !!group.folder && !group.exists;
  return (
    <div className="im-group">
      <div className="im-group-head">
        {ready.length ? (
          <Check
            checked={chosen === ready.length}
            mixed={chosen > 0}
            disabled={all}
            label={t("settings.import.folder.select", { folder: folderLabel(group.folder) })}
            onChange={(on) => onPickMany(ready, on)}
          />
        ) : (
          <span className="im-check-space" />
        )}
        <FolderName folder={group.folder} />
        {missing && <span className="st-tag">{t("settings.import.folder.missing")}</span>}
        <span className="im-group-count">{groupCount(group)}</span>
        {!filtered && group.rows.length < group.total && (
          <Button variant="ghost" onClick={() => onOnly(group.key)}>
            {t("settings.import.folder.only")}
          </Button>
        )}
      </div>
      {(missing || !group.folder) && (
        <p className="im-group-note">
          {missing
            ? t("settings.import.folder.missingNote")
            : t("settings.import.folder.noneNote")}
        </p>
      )}
      <div className="st-card">
        {group.rows.map((thread) => (
          <ThreadRow
            key={thread.id}
            client={client}
            thread={thread}
            picked={all ? takenByAll(thread) : picked.has(thread.id)}
            locked={all}
            showHome={showHome}
            now={now}
            onPick={onPick}
            onOpen={onOpen}
            onFresh={onFresh}
          />
        ))}
      </div>
    </div>
  );
}

/** A folder by its name, then where it is, dimmed and cut at its start when there is no room. */
function FolderName({ folder, className = "im-folder" }: { folder: string | null; className?: string }) {
  const { name, parent } = folderParts(folder);
  return (
    <span className={className} title={folder ?? undefined}>
      <span className="im-folder-name">{name}</span>
      {parent && (
        <span className="im-folder-parent">
          {/* Isolated: the start of a path cut by «direction: rtl» keeps its slashes where they are. */}
          <bdi>{parent}</bdi>
        </span>
      )}
    </span>
  );
}

/** «Mostra altre»: pressed, or come near while scrolling. */
function More({ left, shown, loading, onMore }: { left: number; shown: number; loading: boolean; onMore: () => void }) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver !== "function") return;
    // Made again on each page, so a button still in view asks for the next one.
    const observer = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && onMore(), {
      root: el.closest(".st-scroll"),
      rootMargin: "0px 0px 600px 0px",
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [shown, onMore]);
  return (
    <div ref={ref} className="im-more">
      <Button disabled={loading} onClick={onMore}>
        {loading ? t("settings.import.more.loading") : t("settings.import.more.show", { count: count(left) })}
      </Button>
    </div>
  );
}

/** What importing the selection would do, asked of the core before anything is written. */
export function PlanDialog({
  plan,
  error,
  busy,
  replaces,
  onCancel,
  onStart,
}: {
  plan?: ImportPlan;
  error?: string;
  busy: boolean;
  /** A stopped batch with chats still to import, which this one would take the place of. */
  replaces: number;
  onCancel: () => void;
  onStart: () => void;
}) {
  const t = useT();
  const projects = plan?.projects ?? [];
  const [allProjects, setAllProjects] = useState(false);
  const shown = allProjects ? projects : projects.slice(0, 6);
  return (
    <Dialog
      className="im-plan-dialog"
      title={
        !plan
          ? t("settings.import.plan.askSelected")
          : plan.threads
            ? tPlural("settings.import.plan.ask", plan.threads, { count: count(plan.threads) })
            : t("settings.import.plan.nothing")
      }
      description={!plan ? (error ? undefined : t("settings.import.plan.working")) : planSummary(plan)}
      busy={busy}
      onCancel={onCancel}
      onSubmit={onStart}
      actions={
        <>
          <Button onClick={onCancel} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" type="submit" autoFocus disabled={busy || !plan?.threads}>
            {busy ? t("settings.import.plan.starting") : t("settings.import.import")}
          </Button>
        </>
      }
    >
      {plan && (
        <div className="im-plan">
          {plan.estimate && <p className="im-plan-estimate">{plan.estimate}</p>}
          {projects.length > 0 && (
            <>
              <div className="st-field-label">{t("settings.import.plan.inProjects")}</div>
              <ul>
                {shown.map((p) => (
                  <li key={p.folder}>
                    <FolderName folder={p.folder} className="im-folder im-plan-folder" />
                    <b>{count(p.chats)}</b>
                  </li>
                ))}
              </ul>
              {projects.length > 6 && (
                // Every project, in the plan's own scrolling body: which folders get chats is worth a look.
                <Button variant="ghost" className="im-plan-more" onClick={() => setAllProjects(!allProjects)}>
                  {allProjects ? t("settings.import.showLess") : t("settings.import.plan.showAll", { count: count(projects.length) })}
                </Button>
              )}
            </>
          )}
          {plan.skipped.length > 0 && (
            <>
              <div className="st-field-label">{t("settings.import.plan.skipped")}</div>
              <ul>
                {plan.skipped.slice(0, 8).map((s) => (
                  <li key={s.reason}>
                    <span>{s.reason}</span>
                    <b>{count(s.threads)}</b>
                  </li>
                ))}
                {plan.skipped.length > 8 && <li className="im-plan-rest">{t("settings.import.plan.moreReasons", { count: count(plan.skipped.length - 8) })}</li>}
              </ul>
            </>
          )}
          {plan.archived > 0 && (
            <p>{tPlural(plan.threads > 20 ? "settings.import.plan.archivedMany" : "settings.import.plan.archivedFew", plan.archived, { count: count(plan.archived) })}</p>
          )}
          {replaces > 0 && <p>{t("settings.import.plan.replaces", { count: count(replaces) })}</p>}
          {plan.threads > 0 && <p>{t("settings.import.plan.untouched")}</p>}
        </div>
      )}
      {error && <p className="st-alert">{error}</p>}
    </Dialog>
  );
}

/** The batch at work, or the last one: how far, what now, what went wrong, the chats it made. */
function JobCard({ job, onStop, onResume, onOpen, error }: { job: ImportJob; onStop: () => void; onResume: () => void; onOpen: (id: string) => void; error: string | null }) {
  const t = useT();
  const [allChats, setAllChats] = useState(false);
  const [allErrors, setAllErrors] = useState(false);
  const working = job.state === "running" || job.state === "stopping";
  const chats = allChats ? job.chats : job.chats.slice(0, 5);
  const errors = allErrors ? job.errors : job.errors.slice(0, 3);
  return (
    <Group
      title={jobTitle(job)}
      description={jobSays(job)}
      actions={
        job.state === "running" ? (
          <Button onClick={onStop}>{JOB_ACTION.running}</Button>
        ) : job.state === "stopping" ? (
          <Button disabled>{JOB_ACTION.stopping}</Button>
        ) : job.state === "stopped" || job.state === "failed" ? (
          <Button variant="primary" onClick={onResume}>
            {JOB_ACTION[job.state]}
          </Button>
        ) : undefined
      }
    >
      <div className="st-row im-job">
        <div className="im-progress" aria-hidden="true">
          <span style={{ transform: `scaleX(${jobShare(job)})` }} />
        </div>
        <div className="im-job-line">
          <span>{jobLine(job)}</span>
          {/* In the wait after a restart nothing is being read yet: no «Ora: …». */}
          {working && !job.resumesAt && job.current && (
            <span className="im-job-current" title={job.current.title}>
              {tPlural("settings.import.job.now", job.current.turns, { title: job.current.title, count: count(job.current.turns) })}
            </span>
          )}
        </div>
        {halfwaySays(job) && <p className="im-job-halfway">{halfwaySays(job)}</p>}
        {error && <p className="st-alert im-job-alert">{error}</p>}
      </div>
      {job.errors.length > 0 && (
        <div className="st-row">
          <div className="st-field-label">{t("settings.import.job.failedList")}</div>
          <ul className="im-job-list im-job-errors">
            {errors.map((e) => (
              <li key={e.threadId}>
                <span className="im-job-title">{t("settings.import.quoted", { title: e.title || e.threadId })}</span>
                {/* The import's sentence; the technical message only on hover. */}
                <span className="im-reason" title={e.detail}>
                  {e.error}
                </span>
              </li>
            ))}
          </ul>
          {job.errors.length > 3 && (
            <Button variant="ghost" onClick={() => setAllErrors(!allErrors)}>
              {allErrors ? t("settings.import.showLess") : t("settings.import.showAll", { count: count(job.errors.length) })}
            </Button>
          )}
        </div>
      )}
      {job.chats.length > 0 && (
        <div className="st-row">
          <div className="st-field-label">{job.done > job.chats.length ? t("settings.import.job.lastChats", { count: count(job.chats.length) }) : t("settings.import.job.chats")}</div>
          <ul className="im-job-list">
            {chats.map((c) => (
              <li key={c.threadId}>
                <span className="im-job-title" title={c.title}>
                  {c.title || t("settings.import.untitled")}
                </span>
                <Button variant="ghost" onClick={() => onOpen(c.conversationId)}>
                  {t("settings.import.openChat")}
                </Button>
              </li>
            ))}
          </ul>
          {job.chats.length > 5 && (
            <Button variant="ghost" onClick={() => setAllChats(!allChats)}>
              {allChats ? t("settings.import.showLess") : t("settings.import.showAll", { count: count(job.chats.length) })}
            </Button>
          )}
        </div>
      )}
    </Group>
  );
}

/** The link's thread, where the core says «da capo» works for its chat now. */
function RefFresh({ client, threadId, onDone }: { client: Client; threadId: string; onDone: () => void }) {
  const t = useT();
  const fresh = useFresh(client, threadId, onDone);
  return (
    <>
      <Button disabled={fresh.busy} onClick={() => void fresh.run()}>
        {fresh.busy ? t("settings.import.importing") : t("settings.import.fresh")}
      </Button>
      {fresh.error && <p className="st-alert im-ref-alert">{fresh.error}</p>}
    </>
  );
}

/** «Tutte le importabili», with the search and the folder that narrow them. */
function allSays({ search, folder, count }: { search: string; folder: string | undefined; count: string }) {
  if (folder === undefined) return search ? t("settings.import.bar.allSearch", { query: search, count }) : t("settings.import.bar.all", { count });
  const where = folderLabel(folder || null);
  return search ? t("settings.import.bar.allSearchFolder", { query: search, folder: where, count }) : t("settings.import.bar.allFolder", { folder: where, count });
}

/**
 * What is around the page: its own title where it is a page; where a bar over it already names it
 * (a view of «Chat e memoria»), only what importing is, and the page's action if the bar has not it.
 */
function Frame({ inView, actions, children }: { inView: boolean; actions?: ReactNode; children: ReactNode }) {
  const t = useT();
  if (!inView)
    return (
      <Page title={t("settings.import.title")} description={t("settings.import.intro")} actions={actions}>
        {children}
      </Page>
    );
  return (
    <div className="st-page">
      <div className="im-intro">
        <p>{t("settings.import.intro")}</p>
        {actions}
      </div>
      {children}
    </div>
  );
}

/**
 * Importa chat: Codex's threads on this computer, read without touching them, made
 * into Cadrega's chats one by one (a link) or in a batch (picked from the list, by
 * folder). The list comes in pages from the core and the batch is asked about only
 * while the page is in view.
 */
export function ImportSettingsPanel({
  client,
  onClose,
  header = false,
}: {
  client: Client;
  /** Closes Settings: opening a chat brings it in front of them. */
  onClose?: () => void;
  /** As a view of «Chat e memoria»: «‹ Chat e memoria / Importa chat» over it, «Rileggi» in that bar. */
  header?: boolean;
}) {
  const t = useT();
  const page = useRef<HTMLDivElement>(null);
  // Under a bar that already names it (its own, or the one Settings draws over a view): no title again.
  const inView = useSettingsNav().subView === "import" || header;
  const open = useCallback(
    (conversationId: string) => {
      onClose?.();
      openChat(conversationId);
    },
    [onClose],
  );

  /* The list: searched, filtered and paged by the core. */
  const [typed, setTyped] = useState("");
  const search = useDebounced(typed.trim(), 250);
  const [state, setState] = useState<StateFilter>("all");
  const [folder, setFolder] = useState<string | undefined>(undefined);
  const { list, current, loading, error, more, reload, recount } = useImportList(client, { search, state, folder });
  const importedKey = useImportedKey(client);

  /*
   * The batch: read on open (it outlives a restart), often while it runs, and at rest only
   * when something says it may have moved: the page coming into view, the window taking the
   * focus, an imported chat made or brought up to date. Nothing on a clock while it rests.
   */
  const [job, setJob] = useState<ImportJob | null | undefined>(undefined);
  const [jobError, setJobError] = useState<string | null>(null);
  const working = job?.state === "running" || job?.state === "stopping";
  const readJob = useCallback(async () => setJob(await client.request<ImportJob | null>({ method: "import.status" })), [client]);
  const wake = useWhileVisible([page], readJob, () => (working ? 700 : null));
  useEffect(() => {
    if (working) wake();
  }, [working, wake]);
  useEffect(() => {
    if (!working) wake();
  }, [importedKey]);
  useEffect(() => {
    window.addEventListener("focus", wake);
    return () => window.removeEventListener("focus", wake);
  }, [wake]);
  // When a batch ends, the rows it did not reach by name read their states again.
  const wasWorking = useRef(false);
  useEffect(() => {
    if (wasWorking.current && !working) void reload();
    wasWorking.current = working;
  }, [working, reload]);
  // While it works, the counts follow it (not more than every few seconds): «Da importare»
  // going down as the chats come, the rows read staying where the person is.
  const recounted = useRef(0);
  useEffect(() => {
    if (!working || Date.now() - recounted.current < 4000) return;
    recounted.current = Date.now();
    void recount();
  }, [job?.done, job?.failed, working, recount]);
  const madeKey = job?.chats.map((c) => `${c.threadId}:${c.conversationId}`).join() ?? "";
  const made = useMemo(() => new Map((job?.chats ?? []).map((c) => [c.threadId, c.conversationId])), [madeKey]);

  /* The selection: rows picked across searches, or every importable thread the search keeps. */
  const [picked, setPicked] = useState<ReadonlyMap<string, ImportThread>>(new Map());
  const [all, setAll] = useState(false);
  const pick = useCallback((thread: ImportThread, on: boolean) => {
    setPicked((previous) => {
      const next = new Map(previous);
      if (on) next.set(thread.id, thread);
      else next.delete(thread.id);
      return next;
    });
  }, []);
  const pickMany = useCallback((threads: ImportThread[], on: boolean) => {
    setPicked((previous) => {
      const next = new Map(previous);
      for (const thread of threads) {
        if (on) next.set(thread.id, thread);
        else next.delete(thread.id);
      }
      return next;
    });
  }, []);
  // A thread the batch imported is no longer to pick.
  useEffect(() => {
    if (!made.size) return;
    setPicked((previous) => ([...previous.keys()].some((id) => made.has(id)) ? new Map([...previous].filter(([id]) => !made.has(id))) : previous));
  }, [made]);

  /* Before importing: the plan; then the batch. */
  const [planning, setPlanning] = useState<{ selection: ImportSelection; plan?: ImportPlan; error?: string; busy?: boolean } | null>(null);
  const review = async () => {
    const selection = selectionFor({ all, ids: picked.keys(), search, folder });
    setPlanning({ selection });
    try {
      const plan = await client.request<ImportPlan>({ method: "import.plan", selection });
      setPlanning((p) => (p?.selection === selection ? { ...p, plan } : p));
    } catch (e) {
      setPlanning((p) => (p?.selection === selection ? { ...p, error: failure(e) } : p));
    }
  };
  const start = async () => {
    if (!planning?.plan?.threads || planning.busy) return;
    const { selection } = planning;
    setPlanning({ ...planning, busy: true, error: undefined });
    try {
      setJob(await client.request<ImportJob>({ method: "import.start", selection }));
      setJobError(null);
      setPicked(new Map());
      setAll(false);
      setPlanning(null);
      // The batch's card, drawn on the next frame: its progress in view.
      requestAnimationFrame(() => page.current?.querySelector("[data-setting='import-job']")?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
    } catch (e) {
      setPlanning((p) => p && { ...p, busy: false, error: failure(e) });
    }
  };
  const stop = async () => {
    setJob((j) => j && { ...j, state: "stopping" });
    try {
      setJob(await client.request<ImportJob | null>({ method: "import.stop" }));
    } catch (e) {
      setJobError(failure(e));
      void readJob().catch(() => {});
    }
  };
  const resume = async () => {
    try {
      setJob(await client.request<ImportJob | null>({ method: "import.resume" }));
      setJobError(null);
    } catch (e) {
      setJobError(failure(e));
    }
  };

  /* One thread, by its link or id. */
  const [ref, setRef] = useState("");
  // A link typed, threads picked, the plan open (settings/holding.ts): Settings is not closed meanwhile.
  useHolding({ kind: "import", link: ref, picked: picked.size, all, planning: planning !== null });
  const [single, setSingle] = useState<{ busy?: boolean; result?: ImportResult & { state?: "ready" | "importing" }; error?: string; fresh?: string }>({});
  const freshDone = useCallback(() => void reload(), [reload]);
  const importOne = async () => {
    const text = ref.trim();
    if (!text || single.busy) return;
    const parsed = importRef(text);
    if (!parsed) return setSingle({ error: t("settings.import.notARef") });
    setSingle({ busy: true });
    try {
      const result = await client.request<ImportResult & { state?: "ready" | "importing" }>({ method: "import.thread", ref: text });
      // Whether «da capo» works for its chat is the core's to say, on the thread's row.
      const row =
        result.outcome === "unchanged"
          ? (await client.request<ImportListResult>({ method: "import.list", search: parsed.id, limit: 5 }).catch(() => null))?.threads.find((thread) => thread.conversationId === result.conversationId)
          : undefined;
      setSingle({ result, ...(row?.fresh ? { fresh: row.id } : {}) });
      setRef("");
      void reload();
    } catch (e) {
      setSingle({ error: failure(e) });
    }
  };

  // To the minute: the rows' dates move on, and a poll of the batch does not draw them all again.
  const now = Math.floor(Date.now() / 60_000) * 60_000;
  const rows = useMemo(() => (list?.rows ?? []).map((thread) => withMade(thread, made)), [list?.rows, made]);
  const groups = useMemo(() => groupByFolder(rows, list?.folders ?? []), [rows, list?.folders]);
  const showHome = (list?.homes.length ?? 0) > 1;
  const counts = list?.counts;
  // What «Importa tutte» takes, the plan's own number; Cadrega's own threads are counted apart.
  const ready = list ? (list.importable ?? (counts ? counts.new + counts.behind : 0)) : 0;
  const leftOut = leftOutSays(list?.leftOut);
  // Their labels are words: drawn again with the language.
  const filters = useMemo(() => stateFilters(counts, state), [counts, state, t]);
  const chosen = all ? ready : picked.size;
  const left = list ? list.total - list.rows.length : 0;
  const stoppedLeft = job && (job.state === "stopped" || job.state === "failed") ? Math.max(0, job.total - job.done - job.failed) : 0;

  const reread = (
    <Button variant="ghost" icon="stRefresh" disabled={loading} title={t("settings.import.reread.title")} onClick={() => void reload(true)}>
      {t("settings.import.reread")}
    </Button>
  );
  return (
    <div ref={page} className={`im-page${header ? " has-header st-sub" : ""}`}>
      {header && <SubViewHeader title={t("settings.import.title")} actions={reread} />}
      <Frame inView={inView} actions={header ? undefined : reread}>
        <div className="st-notice im-fork st-found-target" data-setting="import">
          <Icon name="stInfo" />
          <span>{t("settings.import.forkNote")}</span>
        </div>

        <Group title={t("settings.import.one.title")} description={t("settings.import.one.description")}>
          <div className="st-row" data-setting="import-link">
            <form
              className="im-ref"
              onSubmit={(e) => {
                e.preventDefault();
                void importOne();
              }}
            >
              <input
                className="st-input"
                aria-label={t("settings.import.one.label")}
                placeholder="codex://threads/…"
                spellCheck={false}
                autoComplete="off"
                value={ref}
                onChange={(e) => {
                  setRef(e.target.value);
                  if (single.error) setSingle({});
                }}
              />
              <Button variant="primary" type="submit" disabled={!ref.trim() || single.busy}>
                {single.busy ? t("settings.import.importing") : t("settings.import.import")}
              </Button>
            </form>
            {single.result && (
              <div className="im-ref-result">
                <span>
                  {refSays(single.result)}
                </span>
                {single.fresh && <RefFresh client={client} threadId={single.fresh} onDone={freshDone} />}
                {single.result.conversationId && (
                  <Button variant="ghost" onClick={() => open(single.result!.conversationId)}>
                    {t("settings.import.openChat")}
                  </Button>
                )}
              </div>
            )}
            {single.error && <p className="st-alert im-ref-alert">{single.error}</p>}
          </div>
        </Group>

        {job && (
          <div className="im-job-wrap" data-setting="import-job">
            <JobCard job={job} error={jobError} onStop={() => void stop()} onResume={() => void resume()} onOpen={open} />
          </div>
        )}

        <section className="st-group im-list" data-setting="import-list">
          <div className="st-group-head">
            <div className="st-group-copy">
              <h2>{t("settings.import.list.title")}</h2>
              <p>{list ? readSays(list, now) : error ? "" : t("settings.import.list.reading")}</p>
            </div>
          </div>
          <div className="im-toolbar">
            <label className="st-search im-search">
              <Icon name="stSearch" />
              <input
                aria-label={t("settings.import.list.searchLabel")}
                placeholder={t("settings.import.list.searchPlaceholder")}
                spellCheck={false}
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && typed) {
                    e.stopPropagation();
                    setTyped("");
                  }
                }}
              />
              {typed && (
                <button type="button" className="st-search-clear" aria-label={t("settings.import.list.clear")} onClick={() => setTyped("")}>
                  <Icon name="stClear" />
                </button>
              )}
            </label>
            <div className="st-segmented im-filter" role="radiogroup" aria-label={t("settings.import.list.state")}>
              {filters.map((f) => (
                <button key={f.id} type="button" role="radio" aria-checked={state === f.id} onClick={() => setState(f.id)}>
                  {f.label}
                  {counts && <small>{count(f.count)}</small>}
                </button>
              ))}
            </div>
            {folder !== undefined && (
              <div className="im-only">
                <span>{t("settings.import.list.only")}</span>
                <FolderName folder={folder || null} className="im-folder im-only-folder" />
                <Button variant="ghost" onClick={() => setFolder(undefined)}>
                  {t("settings.import.list.allFolders")}
                </Button>
              </div>
            )}
          </div>
          {error && <p className="st-alert im-list-alert">{error}</p>}
          <div className={`im-groups${loading && !current ? " is-loading" : ""}`}>
            {groups.map((group) => (
              <FolderBlock
                key={group.key}
                client={client}
                group={group}
                picked={picked}
                all={all}
                filtered={folder !== undefined}
                showHome={showHome}
                now={now}
                onPick={pick}
                onPickMany={pickMany}
                onOnly={setFolder}
                onOpen={open}
                onFresh={freshDone}
              />
            ))}
            {list && current && !list.rows.length && (
              <div className="st-card">
                <div className="st-empty">{search ? t("settings.import.list.noMatch", { query: search }) : state === "all" ? t("settings.import.list.none") : t("settings.import.list.noneInState")}</div>
              </div>
            )}
          </div>
          {list && current && left > 0 && <More left={left} shown={list.rows.length} loading={loading} onMore={more} />}
          {list && (
            <div className="im-bar" role="region" aria-label={t("settings.import.bar.label")}>
              <span>
                {all
                  ? `${allSays({ search, folder, count: count(ready) })}${leftOut ? ` ${leftOut}` : ""}`
                  : picked.size
                    ? tPlural("settings.import.bar.picked", picked.size, { count: count(picked.size) })
                    : ready
                      ? t("settings.import.bar.pick")
                      : t("settings.import.bar.nothing")}
                {working && chosen > 0 ? ` ${t("settings.import.bar.busy")}` : ""}
              </span>
              {all || picked.size ? (
                <Button
                  variant="ghost"
                  onClick={() => {
                    setAll(false);
                    setPicked(new Map());
                  }}
                >
                  {t("settings.import.bar.deselect")}
                </Button>
              ) : (
                <Button
                  variant="ghost"
                  disabled={!ready}
                  title={leftOut || undefined}
                  onClick={() => {
                    setAll(true);
                    // «Tutte» takes the importable threads of every state the search keeps: the
                    // list shows them all, so what is selected is what is in view.
                    setState("all");
                  }}
                >
                  {t("settings.import.bar.selectAll", { count: count(ready) })}
                </Button>
              )}
              <Button variant="primary" disabled={!chosen || working} onClick={() => void review()}>
                {t("settings.import.bar.import")}
              </Button>
            </div>
          )}
        </section>
      </Frame>
      {planning && (
        <PlanDialog
          plan={planning.plan}
          error={planning.error}
          busy={!!planning.busy}
          replaces={stoppedLeft}
          onCancel={() => setPlanning(null)}
          onStart={() => void start()}
        />
      )}
    </div>
  );
}

import { useT } from "../i18n";
/**
 * The branch row and its menu under it, pressed into the card (`well`), as the native card draws them
 * (card.rs `project`, `branch_menu_view`): the row's diff glyph, the branch, «↑N ↓M» only when not
 * none, the uncommitted lines whole («+1240 −580», never «1.2k») or «pulito»; pressed, the menu with
 * what is typed and its caret, a groove, the lines with their glyphs in the card's glyph column (the
 * current one checked, «+» for «Crea branch «…»»), what Git refused. No words on the right.
 */
import { useEffect, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import type { GitSummary } from "@cadrega/contracts";
import { branchEntries, chooseBranch, entryLabel, moveHighlight, readBranches, refusal, SHOWN, type BranchEntry, type Branches } from "./branchMenu";
import { branchSync, diffWords, isClean } from "./format";
import { BranchGlyph, CheckGlyph, DiffGlyph, FolderGlyph, PlusGlyph, SearchGlyph } from "./glyphs";

/** The uncommitted lines, whole, in tabular figures, with their semantic inks; «pulito» when clean. */
export function DiffFigures({ summary }: { summary: Pick<GitSummary, "additions" | "deletions" | "files" | "partial"> }) {
  const t = useT();
  if (isClean(summary)) return <span className="act-clean">{t("activity.branchRow.clean")}</span>;
  const [added, deleted] = diffWords(summary.additions, summary.deletions);
  return (
    <span className="act-diff" aria-label={`${added} ${deleted}`}>
      <span className="act-diff-added">{added}</span>
      <span className="act-diff-deleted">{deleted}</span>
    </span>
  );
}

export function BranchRow({ summary, open, readOnly, onToggle }: { summary: GitSummary; open: boolean; readOnly: boolean; onToggle: () => void }) {
  const t = useT();
  const sync = branchSync(summary);
  const tip = [
    summary.branch,
    summary.upstream ? `${summary.upstream}${sync ? ` · ${sync}` : ""}` : "",
    summary.partial ? t("activity.branchRow.uncommittedChangesSinceHEADSomeNewFiles") : t("activity.branchRow.uncommittedChangesSinceHEADIncludingNewFiles"),
    readOnly ? "" : t("activity.branchRow.switchOrCreateBranch"),
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <div className={`activity-row act-branch-row${readOnly ? "" : " is-action"}`} data-open={open ? "" : undefined} data-branch-row="">
      <button type="button" className="activity-row-body" title={tip} disabled={readOnly} aria-haspopup={readOnly ? undefined : "listbox"} aria-expanded={readOnly ? undefined : open} onClick={onToggle}>
        <DiffGlyph />
        <span className="activity-label">{summary.branch}</span>
        <span className="act-meta">
          {sync && <span className="act-sync">{sync}</span>}
          <DiffFigures summary={summary} />
        </span>
      </button>
    </div>
  );
}

/** A folder the core reads that is no repository: said, quieter, with no action. */
export function NoGitRow() {
  const t = useT();
  return (
    <div className="activity-row is-quiet act-no-git" data-no-git="">
      <span className="activity-row-body">
        <FolderGlyph />
        <span className="activity-label">{t("activity.branchRow.folderWithoutGit")}</span>
      </span>
    </div>
  );
}

const GLYPH = (e: BranchEntry) => (e.kind === "create" ? <PlusGlyph className="act-menu-glyph" /> : e.current ? <CheckGlyph className="act-menu-glyph" /> : <BranchGlyph className="act-menu-glyph" />);

/**
 * The menu: it reads the folder's branches as it opens; ↑ ↓ move the line under the keyboard, Enter
 * chooses it, Escape closes the menu and leaves the card. Done, it closes and the branch row is read
 * again at once (`onSwitched` with the fresh summary); refused, it says why and stays.
 */
export function BranchMenu({ client, cwd, onClose, onSwitched }: { client: Pick<Client, "request">; cwd: string; onClose: () => void; onSwitched: (summary: GitSummary | null) => void }) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [branches, setBranches] = useState<Branches | null>(null);
  const [highlight, setHighlight] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let live = true;
    readBranches(client, cwd).then(
      (read) => live && setBranches(read),
      (e: unknown) => {
        if (!live) return;
        setBranches({ current: null, all: [] });
        setError(refusal(e));
      },
    );
    input.current?.focus({ preventScroll: true });
    return () => {
      live = false;
    };
  }, [client, cwd]);
  const entries = branches ? branchEntries(branches, query) : [];
  const shown = entries.slice(0, SHOWN);
  const choose = async (entry: BranchEntry) => {
    if (busy) return;
    if (entry.kind === "branch" && entry.current) return onClose();
    setBusy(true);
    setError(null);
    try {
      const done = await chooseBranch(client, cwd, entry);
      onSwitched(done.summary);
      onClose();
    } catch (e) {
      setBusy(false);
      setError(refusal(e));
    }
  };
  return (
    <div className="act-branch-menu" role="dialog" aria-label={t("activity.branchRow.switchBranch")} data-branch-menu="" data-busy={busy ? "" : undefined}>
      <label className="act-branch-field">
        <SearchGlyph className="act-menu-glyph is-quiet" />
        <input
          ref={input}
          type="text"
          className="act-branch-input"
          placeholder={t("activity.branchRow.findOrCreateBranch")}
          aria-label={t("activity.branchRow.findOrCreateBranchLabel")}
          aria-controls="act-branch-list"
          aria-activedescendant={shown[highlight] ? `act-branch-${highlight}` : undefined}
          spellCheck={false}
          autoComplete="off"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setHighlight(0);
            setError(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              // The menu closes, the card stays (the page's Escape reads `defaultPrevented`).
              event.preventDefault();
              event.stopPropagation();
              onClose();
            } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              setHighlight((h) => moveHighlight(h, shown.length, event.key === "ArrowUp" ? -1 : 1));
            } else if (event.key === "Enter") {
              event.preventDefault();
              const entry = shown[highlight];
              if (entry) void choose(entry);
            }
          }}
        />
      </label>
      <div className="act-groove" aria-hidden="true" />
      {!branches && <div className="act-menu-said">{t("activity.branchRow.readingBranches")}</div>}
      <div id="act-branch-list" role="listbox" aria-label="Branch">
        {shown.map((entry, i) => (
          <button
            key={`${entry.kind}:${entry.name}`}
            id={`act-branch-${i}`}
            type="button"
            role="option"
            aria-selected={i === highlight}
            className="act-branch-entry"
            data-current={entry.kind === "branch" && entry.current ? "" : undefined}
            data-entry={entry.kind}
            disabled={busy}
            tabIndex={-1}
            onPointerEnter={() => setHighlight(i)}
            onClick={() => void choose(entry)}
          >
            {GLYPH(entry)}
            <span className="act-branch-name">{entryLabel(entry)}</span>
          </button>
        ))}
      </div>
      {!!branches?.all.length && !entries.length && <div className="act-menu-said">{t("activity.branchRow.noBranches")}</div>}
      {busy && <div className="act-menu-said">{t("activity.branchRow.switchingBranches")}</div>}
      {error && (
        <div className="act-menu-said is-failed" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

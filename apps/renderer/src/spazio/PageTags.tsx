import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import type { Client } from "@cadrega/client";
import { SPAZIO_COLORS, type Conversation, type SpazioColor, type SpazioOp, type SpazioPage } from "@cadrega/contracts";
import { useT } from "../i18n";
import { sameItems, useCell, useCellSelector } from "../ui";
import { SideIcon } from "../sidebarIcons";
import { SpIcon, tintClass } from "./SpazioUI";
import { SpMenu, type SpMenuItem } from "./SpMenu";
import { spazioStore } from "./store";

function colorName(color: SpazioColor, t: ReturnType<typeof useT>) {
  switch (color) {
    case "brown":
      return t("spazio.color.brown");
    case "red":
      return t("spazio.color.red");
    case "orange":
      return t("spazio.color.orange");
    case "yellow":
      return t("spazio.color.yellow");
    case "green":
      return t("spazio.color.green");
    case "cyan":
      return t("spazio.color.cyan");
    case "blue":
      return t("spazio.color.blue");
    case "violet":
      return t("spazio.color.violet");
    case "magenta":
      return t("spazio.color.magenta");
  }
}

const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
const home = (path: string) => path.replace(/^\/Users\/[^/]+/, "~");

type Open = { kind: "project" | "add" | "color"; x: number; y: number } | { kind: "tag"; tag: string; x: number; y: number };

/** The folders of the chats with a project, each once, sorted: what the project menu lists of them. */
const projectFolders = (conversations: readonly Conversation[]) =>
  [...new Set(conversations.filter((c) => !c.bot && !c.projectless && c.cwd).map((c) => c.cwd))].sort();

/**
 * A page's project and tags, beside the arrow back, drawn as the home's filters
 * (PageTab): the project is one kind of tag (the sidebar's folder, chosen among
 * the chats' projects), the others are words to find the page by. A tag opens
 * its pages or comes off; «+» gives the page a colour, the tone of its card (its
 * dot then shows here), suggests the tags already used and takes a new one, as
 * Immagini's «Nuovo tag» row does.
 */
export function PageTags({
  client,
  page,
  onOps,
  onShowTag,
}: {
  client: Client;
  page: SpazioPage;
  onOps: (ops: SpazioOp[]) => void;
  /** The home, filtered by the tag. */
  onShowTag?: (tag: string) => void;
}) {
  const t = useT();
  // The chats' project folders only, sorted: drawn again when one comes or goes.
  const folders = useCellSelector(client.conversations, projectFolders, sameItems);
  const pages = useCell(spazioStore(client).pages);
  // A change sends the whole list: until the page comes back with it, the next
  // one starts from what was sent, so two quick ones do not undo each other.
  const sent = useRef<string[] | null>(null);
  useEffect(() => {
    sent.current = null;
  }, [page.tags]);
  const tags = sent.current ?? page.tags ?? [];
  const [open, setOpen] = useState<Open | null>(null);
  const [draft, setDraft] = useState("");
  const projects = useMemo(
    () => [...new Set([...folders, ...(page.project ? [page.project] : [])])].sort((a, b) => folderName(a).localeCompare(folderName(b))),
    [folders, page.project],
  );
  // Tags already used on other pages, the most used first: what to suggest.
  const known = useMemo(() => {
    const count = new Map<string, number>();
    for (const p of pages) for (const tag of p.tags ?? []) count.set(tag, (count.get(tag) ?? 0) + 1);
    return [...count.entries()].sort((a, b) => b[1] - a[1]).map(([tag]) => tag);
  }, [pages]);
  const setTags = (next: string[]) => {
    sent.current = next;
    onOps([{ op: "tags", tags: next }]);
  };
  const close = () => {
    setOpen(null);
    setDraft("");
  };
  const add = (tag: string) => {
    const clean = tag.trim().replace(/^#/, "");
    if (clean && !tags.some((item) => item.toLowerCase() === clean.toLowerCase())) setTags([...tags, clean]);
    close();
  };
  const under = (e: MouseEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: r.left, y: r.bottom + 4 };
  };
  const colors: SpMenuItem[] = [
    { kind: "heading", label: t("spazio.tags.colorHeading") },
    {
      kind: "footer",
      className: "",
      content: (
        <div className="spz-colors" role="radiogroup" aria-label={t("spazio.tags.colorAriaLabel")}>
          {([null, ...SPAZIO_COLORS] as (SpazioColor | null)[]).map((c) => (
            <button
              key={c ?? "neutral"}
              type="button"
              role="radio"
              className={`spz-color ${tintClass(c ?? undefined)}`}
              aria-checked={(page.color ?? null) === c}
              aria-label={c ? colorName(c, t) : t("spazio.tags.noColor")}
              data-tip={c ? colorName(c, t) : t("spazio.tags.noColor")}
              onClick={() => {
                onOps([{ op: "color", color: c }]);
                close();
              }}
            >
              <span className="spz-color-dot" />
            </button>
          ))}
        </div>
      ),
    },
  ];
  const typed = draft.trim().toLowerCase().replace(/^#/, "");
  const suggestions = known.filter((tag) => !tags.some((x) => x.toLowerCase() === tag.toLowerCase()) && tag.toLowerCase().includes(typed)).slice(0, 8);
  const items: SpMenuItem[] =
    open?.kind === "project"
      ? [
          { kind: "heading", label: t("spazio.filter.project") },
          ...projects.map((p): SpMenuItem => ({ label: folderName(p), desc: home(p), checked: page.project === p, onSelect: () => onOps([{ op: "project", project: p }]) })),
          ...(projects.length ? [{ kind: "sep" } as SpMenuItem] : []),
          { label: t("spazio.tags.noProject"), checked: !page.project, onSelect: () => onOps([{ op: "project", project: null }]) },
        ]
      : open?.kind === "tag"
        ? [
            ...(onShowTag ? [{ label: t("spazio.tags.showPages"), icon: "showPages", onSelect: () => onShowTag(open.tag) } as SpMenuItem] : []),
            { label: t("spazio.tags.removeTag"), icon: "remove", onSelect: () => setTags(tags.filter((x) => x !== open.tag)) },
          ]
        : open?.kind === "color"
          ? colors
          : open?.kind === "add"
          ? [
              ...colors,
              ...(suggestions.length ? [{ kind: "heading", label: t("spazio.tags.usedTags") } as SpMenuItem, ...suggestions.map((tag): SpMenuItem => ({ label: `#${tag}`, onSelect: () => add(tag) }))] : []),
              {
                kind: "footer",
                className: "spz-newtag",
                content: (
                  <form
                    className="spz-newtag-form"
                    onMouseDown={(e) => e.stopPropagation()}
                    onSubmit={(e) => {
                      e.preventDefault();
                      add(draft);
                    }}
                  >
                    <SpIcon name="tag" size={18} />
                    <input
                      autoFocus
                      value={draft}
                      placeholder={t("spazio.tags.newTagPlaceholder")}
                      aria-label={t("spazio.tags.newTagAriaLabel")}
                      maxLength={40}
                      onChange={(e) => setDraft(e.target.value)}
                    />
                  </form>
                ),
              },
            ]
          : [];
  return (
    <div className="spz-meta">
      <button
        type="button"
        className={`spz-tag ${page.project ? "" : "is-empty"} ${open?.kind === "project" ? "is-open" : ""}`}
        data-tip={page.project ? home(page.project) : t("spazio.tags.linkProject")}
        aria-haspopup="menu"
        onClick={(e) => setOpen({ kind: "project", ...under(e) })}
      >
        <SideIcon name="folderClosed" size={16} className="spz-tag-icon" />
        <span className="spz-tag-label">{page.project ? folderName(page.project) : t("spazio.filter.project")}</span>
      </button>
      {page.color && (
        <button
          type="button"
          className={`spz-tag is-color ${tintClass(page.color)} ${open?.kind === "color" ? "is-open" : ""}`}
          aria-label={t("spazio.tags.colorValue", { color: colorName(page.color, t) })}
          data-tip={t("spazio.tags.colorValue", { color: colorName(page.color, t) })}
          aria-haspopup="menu"
          onClick={(e) => setOpen({ kind: "color", ...under(e) })}
        >
          <span className="spz-color-dot" />
        </button>
      )}
      {tags.map((tag) => (
        <button
          key={tag}
          type="button"
          className={`spz-tag is-tag ${open?.kind === "tag" && open.tag === tag ? "is-open" : ""}`}
          aria-haspopup="menu"
          onClick={(e) => setOpen({ kind: "tag", tag, ...under(e) })}
        >
          <span className="spz-tag-label">#{tag}</span>
        </button>
      ))}
      <button
        type="button"
        className={`spz-tag is-add ${open?.kind === "add" ? "is-open" : ""}`}
        aria-label={t("spazio.tags.addTagOrColor")}
        data-tip={t("spazio.tags.addTagOrColor")}
        aria-haspopup="menu"
        onClick={(e) => setOpen({ kind: "add", ...under(e) })}
      >
        <SpIcon name="plus" size={16} />
      </button>
      {open && <SpMenu at={{ x: open.x, y: open.y }} width={open.kind === "project" ? 280 : 240} items={items} onClose={close} />}
    </div>
  );
}

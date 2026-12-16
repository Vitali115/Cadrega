import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import type { Client } from "@cadrega/client";
import type {
  ComposerCommands,
  Conversation,
  ModelSelection,
  SlashCommand,
  TurnMode,
} from "@cadrega/contracts";
import { selectContext } from "../../../packages/client/src/context";
import { useFooterData } from "./footerData";
import { t, useT } from "./i18n";
import { ModeIcon } from "./Goal";
import { Popover } from "./Popover";
import { Icon, providerLabel, useCell } from "./ui";

export function slashQuery(value: string, caret: number) {
  return caret > 0 &&
    /^\/[^\s/]*$/.test(value.slice(0, caret)) &&
    !/^\S/.test(value.slice(caret))
    ? value.slice(1, caret)
    : null;
}

export function toggleMode(modes: TurnMode[] = [], mode: TurnMode) {
  return modes.includes(mode)
    ? modes.filter((m) => m !== mode)
    : [...modes, mode];
}

export function applyCommand(
  text: string,
  modes: TurnMode[] = [],
  cmd: SlashCommand,
  slash: boolean,
) {
  const rest = text.replace(/^\/[^\s/]*(?=\s|$)\s*/, "");
  if (!cmd.mode) return { text: cmd.command + " " + rest, modes };
  return {
    text: slash ? rest : text,
    modes:
      slash && modes.includes(cmd.mode) ? modes : toggleMode(modes, cmd.mode),
  };
}

function title(c: SlashCommand) {
  if (c.mode === "plan") return t("composer.commands.plan");
  if (c.mode === "goal") return t("composer.commands.goal");
  return c.id === "compact" ? t("composer.commands.compact") : c.title;
}
export function matchesCommand(c: SlashCommand, query: string) {
  const needle = query.trim().replace(/^\//, "").toLowerCase();
  return [c.command, title(c), c.title].some((v) =>
    v.toLowerCase().includes(needle),
  );
}
function description(c: SlashCommand, percent: number | null) {
  if (c.mode === "plan") return t("composer.commands.planHint");
  if (c.mode === "goal") return t("composer.commands.goalHint");
  if (c.id === "compact")
    return percent === null
      ? t("composer.commands.compactHint")
      : t("composer.commands.compactUsage", { percent });
  return c.description;
}
function tip(mode: TurnMode) {
  return mode === "plan"
    ? t("composer.commands.planTip")
    : t("composer.commands.goalTip");
}
export function ModeButtons({
  modes,
  remove,
  disabled,
}: {
  modes: TurnMode[];
  remove: (mode: TurnMode) => void;
  disabled: boolean;
}) {
  const t = useT();
  return (
    <div className="composer-modes">
      {modes.map((mode) => (
        <button
          key={mode}
          type="button"
          aria-pressed="true"
          disabled={disabled}
          title={tip(mode)}
          onClick={() => remove(mode)}
        >
          <ModeIcon mode={mode} />
          <span>
            {mode === "plan"
              ? t("chat.shared.plan")
              : t("composer.commands.goal")}
          </span>
        </button>
      ))}
    </div>
  );
}

export function commandRequest(
  selection: ModelSelection,
  cwd: string,
  conversationId?: string,
) {
  return {
    method: "composer.commands" as const,
    provider: selection.provider,
    cwd: cwd || undefined,
    conversationId,
  };
}

export function CommandMenu({
  client,
  conversation,
  selection,
  cwd,
  anchor,
  slash,
  keys,
  close,
  pick,
  attach,
  modes,
}: {
  client: Client;
  conversation?: Conversation;
  selection: ModelSelection;
  cwd: string;
  anchor: HTMLElement;
  slash: string | null;
  keys: RefObject<((e: KeyboardEvent) => boolean) | null>;
  close: () => void;
  pick: (cmd: SlashCommand) => void;
  attach: () => void;
  modes: TurnMode[];
}) {
  const t = useT();
  const [commands, setCommands] = useState<SlashCommand[]>();
  const [search, setSearch] = useState("");
  const [index, setIndex] = useState(0);
  const [fade, setFade] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const view = useCell(useFooterData(client).context);
  const usage =
    conversation && selectContext(view, conversation, selection).snapshot;
  const percent =
    usage?.used != null && usage.capacity
      ? Math.round((100 * usage.used) / usage.capacity)
      : null;
  useEffect(() => {
    let current = true;
    client
      .request<ComposerCommands>(
        commandRequest(selection, cwd, conversation?.id),
      )
      .then((result) => {
        if (current) setCommands(result.commands ?? []);
      })
      .catch((error) => {
        if (current) {
          setCommands([]);
          client.error.set(String(error));
        }
      });
    return () => {
      current = false;
    };
  }, [
    client,
    selection.provider,
    selection.providerInstanceId,
    selection.model,
    cwd,
    conversation?.id,
  ]);
  const query = slash ?? search;
  const rows: (SlashCommand | null)[] = (commands ?? []).filter((c) =>
    matchesCommand(c, query),
  );
  if (
    slash === null &&
    t("composer.commands.attach")
      .toLowerCase()
      .includes(search.trim().toLowerCase())
  )
    rows.push(null);
  const active = Math.min(index, rows.length - 1);
  const choose = (i: number) => {
    const row = rows[i];
    if (row === null) attach();
    else if (row) pick(row);
  };
  function handle(e: KeyboardEvent) {
    if (
      e.nativeEvent.isComposing ||
      e.shiftKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey
    )
      return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (rows.length)
        setIndex(
          (active + (e.key === "ArrowDown" ? 1 : -1) + rows.length) %
            rows.length,
        );
    } else if (
      (e.key === "Enter" || e.key === "Tab") &&
      (active >= 0 || !commands)
    ) {
      if (!e.repeat && commands) choose(active);
    } else return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  }
  useLayoutEffect(() => {
    keys.current = slash !== null && commands && !rows.length ? null : handle;
    return () => {
      keys.current = null;
    };
  });
  useLayoutEffect(() => {
    setIndex(0);
  }, [query, commands]);
  function measure() {
    const el = list.current;
    setFade(!!el && el.scrollTop + el.clientHeight < el.scrollHeight - 1);
  }
  const hidden = slash !== null && commands && !rows.length;
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    el.querySelector('[aria-selected="true"]')?.scrollIntoView({
      block: "nearest",
    });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [active, rows.length, query]);
  if (hidden) return null;
  return (
    <Popover
      anchor={anchor}
      width={anchor.clientWidth}
      onClose={close}
      label={t("composer.composer.addContext")}
      className="composer-context-menu command-menu"
    >
      {slash === null && (
        <input
          type="search"
          value={search}
          placeholder={t("composer.commands.search")}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={handle}
        />
      )}
      <div
        ref={list}
        role="listbox"
        className="command-list"
        onScroll={measure}
      >
        {!rows.length && (
          <div className="menu-label-heading">
            {commands ? t("composer.commands.empty") : "…"}
          </div>
        )}
        {rows.map((c, i) => {
          const heading =
            slash !== null
              ? null
              : !c
                ? t("composer.commands.context")
                : c.mode
                  ? i === 0 && t("composer.commands.modes")
                  : (i === 0 || rows[i - 1]?.mode) &&
                    t("composer.commands.commands", {
                      provider: providerLabel(selection.provider),
                    });
          return (
            <div key={c ? c.command : "attach"}>
              {heading && <div className="menu-label-heading">{heading}</div>}
              <div
                className="command-row"
                role="option"
                aria-selected={active === i}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(i)}
                title={c?.mode ? tip(c.mode) : c?.command}
              >
                {c?.mode ? (
                  <ModeIcon mode={c.mode} />
                ) : c?.id === "compact" ? (
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 16 16"
                    strokeWidth="2.5"
                    stroke="currentColor"
                    fill="none"
                  >
                    <circle cx="8" cy="8" r="6.5" opacity=".22" />
                    <circle
                      cx="8"
                      cy="8"
                      r="6.5"
                      pathLength="100"
                      strokeDasharray={Math.min(100, percent ?? 0) + " 100"}
                      transform="rotate(-90 8 8)"
                    />
                  </svg>
                ) : (
                  <Icon
                    name={
                      !c ? "filePlus" : c.kind === "skill" ? "code" : "list"
                    }
                  />
                )}
                <strong>{c ? title(c) : t("composer.commands.attach")}</strong>
                {c && <span>{description(c, percent)}</span>}
                {c?.mode && slash === null && c.native && (
                  <small>{t("composer.commands.native")}</small>
                )}
                {c?.mode && modes.includes(c.mode) && <Icon name="check" />}
              </div>
            </div>
          );
        })}
      </div>
      {fade && <div className="command-fade" />}
    </Popover>
  );
}

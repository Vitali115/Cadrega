import { useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import { semanticEngine, type HistoryContents, type HistoryLogEvent } from "@cadrega/contracts";
import { t, tPlural, useT } from "../i18n";
import { Group } from "./controls";
import { useWhileVisible } from "./useWhileVisible";
import { count, size } from "./historyTree";

const PROVIDERS: Record<string, string> = { claude: "Claude", codex: "Codex", grok: "Grok", meta: "Meta", antigravity: "Antigravity", opencode: "OpenCode", mistral: "Mistral Vibe" };
const engineName = (id: string | null | undefined) => (id ? (semanticEngine(id)?.name.split(",")[0] ?? id) : t("settings.history.activity.off"));
type Filter = "all" | "search" | "index" | "problem";
const isProblem = (event: HistoryLogEvent) => event.type === "process" || event.type === "refused" || (event.type === "search" && (!!event.fellBack || !event.hits)) || (event.type === "download" && !!event.error);
const hour = (at: number) => {
  const date = new Date(at);
  return date.toDateString() === new Date().toDateString() ? date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
};
const MODES = { words: "settings.history.activity.mode.words", any: "settings.history.activity.mode.any", meaning: "settings.history.activity.mode.meaning", closest: "settings.history.activity.mode.closest" } as const;
const seconds = (ms: number) => (ms < 1000 ? `${count(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
/** One event in a line: what kind, what happened, what it took. */
function line(event: HistoryLogEvent): [string, string, string] {
  const who = (provider: string) => PROVIDERS[provider] ?? provider;
  switch (event.type) {
    case "search":
      return [
        t("settings.history.activity.kind.searched"),
        `${who(event.provider)}: «${event.query}»`,
        `${event.fellBack ? t("settings.history.activity.fellBack") : t(MODES[event.mode])} · ${tPlural("settings.history.activity.results", event.hits)} · ${seconds(event.ms)}`,
      ];
    case "opened":
      return [t("settings.history.activity.kind.opened"), `${who(event.provider)}: «${event.query}»`, t("settings.history.activity.rank", { rank: event.rank })];
    case "refused":
      return [t("settings.history.activity.kind.refused"), t("settings.history.activity.refused", { who: who(event.provider) }), ""];
    case "index":
      return [t("settings.history.activity.kind.read"), tPlural("settings.history.activity.indexed", event.added, { engine: engineName(event.engine), count: count(event.added) }), `${event.seconds} s`];
    case "download":
      return [
        t("settings.history.activity.kind.downloaded"),
        event.error ? t("settings.history.activity.downloadFailed", { engine: engineName(event.engine), error: event.error }) : `${engineName(event.engine)}, ${size(event.bytes)}`,
        `${event.seconds} s`,
      ];
    case "engine":
      return [t("settings.history.activity.kind.model"), event.to ? t("settings.history.activity.nowUsing", { engine: engineName(event.to) }) : t("settings.history.activity.vectorOff"), ""];
    case "process":
      return [t("settings.history.activity.kind.stopped"), event.event === "died" ? t("settings.history.activity.died") : event.detail, ""];
    case "benchmark":
      return [
        t("settings.history.activity.kind.measured"),
        t("settings.history.activity.benchmark", { engine: engineName(event.engine), found: event.found, asked: event.asked }),
        t("settings.history.activity.each", { ms: event.medianMs }),
      ];
    case "measure":
      return [t("settings.history.activity.kind.measured"), event.what === "disk" ? t("settings.history.activity.disk") : t("settings.history.activity.chats"), `${event.seconds} s`];
  }
}
/** What is worth a line at a glance: what agents did, and what went wrong. */
const worthSeeing = (event: HistoryLogEvent) => event.type === "search" || event.type === "opened" || isProblem(event) || event.type === "download";
const FEW = 5;
/**
 * The latest few things agents asked and the index did. It reads the log only
 * while it is on screen. All of it, with its figures, is one click away.
 */
export function HistoryActivity({ client, contents }: { client: Client; contents: HistoryContents | null }) {
  const t = useT();
  const [events, setEvents] = useState<HistoryLogEvent[] | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [all, setAll] = useState(false);
  const here = useRef<HTMLDivElement>(null);
  useWhileVisible(
    [here],
    async () => setEvents(await client.request<HistoryLogEvent[]>({ method: "history.log", limit: all ? 300 : 60 })),
    () => 8000,
  );
  const reads = contents?.reads;
  const percent = (part: number, whole: number) => `${Math.round((part / (whole || 1)) * 100)}%`;
  const list = events ?? [];
  const searches = list.flatMap((event) => (event.type === "search" ? [event.ms] : [])).sort((a, b) => a - b);
  const shown = all
    ? list.filter((event) => filter === "all" || (filter === "search" ? event.type === "search" || event.type === "opened" : filter === "problem" ? isProblem(event) : !["search", "opened", "refused"].includes(event.type))).slice(0, 60)
    : list.filter(worthSeeing).slice(0, FEW);
  return (
    <Group
      title={t("settings.history.activity.title")}
      description={t("settings.history.activity.description")}
      actions={
        <button type="button" className="hs-more" onClick={() => setAll((now) => !now)}>
          {all ? t("settings.history.activity.less") : t("settings.history.activity.all")}
        </button>
      }
    >
      <div ref={here} className="hs-latest">
        {all && (
          <div className="hs-tiles">
            <div><b>{reads ? count(reads.searches) : "–"}</b><span>{t("settings.history.activity.searches")}</span></div>
            <div><b>{reads ? percent(reads.empty, reads.searches) : "–"}</b><span>{t("settings.history.activity.foundNothing")}</span></div>
            <div><b>{reads ? percent(reads.opened, reads.searches) : "–"}</b><span>{t("settings.history.activity.openedResult")}</span></div>
            <div><b>{searches.length ? `${count(searches[searches.length >> 1]!)} ms` : "–"}</b><span>{t("settings.history.activity.usualSearch")}</span></div>
          </div>
        )}
        <div className="hs-log">
          {all && (
            <div className="hs-samples">
              {(["all", "search", "index", "problem"] as const).map((one) => (
                <button key={one} type="button" aria-pressed={filter === one} onClick={() => setFilter(one)}>
                  {t(`settings.history.activity.filter.${one}`)}
                </button>
              ))}
            </div>
          )}
          {events && !shown.length && <p className="hs-note">{t("settings.history.activity.empty")}</p>}
          {shown.map((event, i) => {
            const [kind, text, cost] = line(event);
            return (
              <div className="hs-log-row" key={`${event.at}-${i}`}>
                <time>{hour(event.at)}</time>
                <span className={`hs-log-kind${isProblem(event) ? " is-problem" : ""}`}>{kind}</span>
                <span className="hs-log-text" title={text}>{text}</span>
                <span className="hs-log-cost">{cost}</span>
              </div>
            );
          })}
        </div>
      </div>
    </Group>
  );
}

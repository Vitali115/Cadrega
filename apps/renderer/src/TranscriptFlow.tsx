import { t, useT } from "./i18n";
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import NumericText from "@numeric-text/react";
import type { Client } from "@cadrega/client";
import type { Item, ItemPart, TranscriptView, Turn } from "@cadrega/contracts";
import {
  formatDuration,
  formatTokens,
  latestChecklist,
  runOutputTokens,
  runStatus,
  isLiveExecution,
} from "../../../packages/client/src/work-log";
import { Attachments } from "./Attachments";
import { planMarkOf, planOf, stepState } from "./PlanCard";
import { PlanDockButton, PlanMark } from "./PlanMark";
import { movePlan, usePlanInPanel } from "./planPlacement";
import { inOtherWindow } from "./inWindow";
import { RunProgressGlyph } from "./RunProgressGlyph";
import { RunningChats, WaitDetail, WaitTasks } from "./AgentsStatusRow";
import { useRunRests } from "./runRest";
import { useSmoothText } from "./smoothText";
import { TabParked } from "./tabParked";
import { useCell } from "./ui";
import "./transcript-view.css";

/**
 * The pieces of the open views, Ragionamento and Dettagliata
 * (docs/transcript-view.md): an activity's card as Claude's app opens it, a
 * thought in the flow of the turn, and the live row at the end of a running
 * turn with Cadrega 2's glyph, the turn's to-do list above it.
 */

/** The text of a thought: its reasoning and summary parts, or its text. */
export function thoughtText(item: Item) {
  return (
    item.parts
      ?.filter((p) => ["reasoning", "summary", "text"].includes(p.kind))
      .map((p) => p.text)
      .join("\n\n") || item.text
  );
}

/** A thought where it happened, in grey, rolling in while it streams. */
export function FlowThought({
  item,
  fresh,
}: {
  item: Item;
  /** Just arrived: it rises into place (WorkLog's useFresh). */
  fresh?: boolean;
}) {
  const text = thoughtText(item);
  const shown = useSmoothText(text, item.status === "running");
  // A provider may think without showing it: the live row says "Thinking".
  if (!text.trim()) return null;
  return (
    <div className="flow-thought" data-item-id={item.id} data-fresh={fresh}>
      {shown}
    </div>
  );
}

/** The name on a card: the provider's tool, or what the activity is. */
function toolLabel(item: Item) {
  const a = item.activity;
  if (a?.tool) return a.tool;
  switch (a?.kind) {
    case "command":
      return "Shell";
    case "file.read":
      return t("chat.transcriptFlow.read");
    case "file.change":
      return t("chat.transcriptFlow.edit");
    case "search":
      return t("chat.shared.search");
    case "web":
      return "Web";
    case "mcp":
      return a.server ? `${a.server} · ${item.title}` : item.title;
    case "plan":
      return t("chat.transcriptFlow.toDoList");
    default:
      return item.title || t("chat.transcriptFlow.tool");
  }
}

const truncated = (part: ItemPart) =>
  Array.from(part.text).length < part.length;
const LONG_VALUE = 4000;

/** A tool's input as Claude shows it: one "key: value" line per argument. */
function Params({ part }: { part: ItemPart }) {
  const lines = useMemo(() => {
    if (part.format !== "json") return null;
    try {
      const value = JSON.parse(part.text);
      if (!value || typeof value !== "object" || Array.isArray(value))
        return null;
      return Object.entries(value).map(([key, v]) => {
        const text = typeof v === "string" ? v : JSON.stringify(v);
        return [
          key,
          text.length > LONG_VALUE ? `${text.slice(0, LONG_VALUE)}…` : text,
        ] as const;
      });
    } catch {
      return null;
    }
  }, [part.text, part.format]);
  if (!lines) return <pre className="flow-card-params">{part.text}</pre>;
  if (!lines.length) return null;
  return (
    <pre className="flow-card-params">
      {lines.map(([key, value]) => (
        <div key={key}>
          <span className="flow-card-key">{key}:</span> {value}
        </div>
      ))}
    </pre>
  );
}

type DiffRow = {
  kind: "add" | "del" | "hunk" | "same";
  n: string;
  text: string;
};
/** A unified diff, or plain text written whole (+) or replaced (−). */
function diffRows(text: string, sign?: "add" | "del"): DiffRow[] {
  const lines = text.replace(/\n$/, "").split("\n");
  if (sign)
    return lines.map((line, i) => ({
      kind: sign,
      n: String(i + 1),
      text: line,
    }));
  // Numbers come from hunk headers; a bare list of +/− lines has none to give.
  let oldN = 0,
    newN = 0,
    numbered = false;
  const at = (n: number) => (numbered ? String(n) : "");
  return lines.map((line) => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      numbered = true;
      oldN = Number(hunk[1]);
      newN = Number(hunk[2]);
      return { kind: "hunk", n: "", text: line };
    }
    if (line.startsWith("+++") || line.startsWith("---"))
      return { kind: "hunk", n: "", text: line };
    if (line.startsWith("+"))
      return { kind: "add", n: at(newN++), text: line.slice(1) };
    if (line.startsWith("-"))
      return { kind: "del", n: at(oldN++), text: line.slice(1) };
    const row: DiffRow = {
      kind: "same",
      n: at(newN),
      text: line.startsWith(" ") ? line.slice(1) : line,
    };
    newN++;
    oldN++;
    return row;
  });
}

function Diff({ text, sign }: { text: string; sign?: "add" | "del" }) {
  const rows = useMemo(() => diffRows(text, sign), [text, sign]);
  return (
    <div className="flow-diff" role="table">
      {rows.map((row, i) => (
        <div key={i} className="flow-diff-row" data-kind={row.kind} role="row">
          <span className="flow-diff-n">
            {row.kind === "add" ? "+" : row.kind === "del" ? "−" : ""}
            {row.n && ` ${row.n}`}
          </span>
          <span className="flow-diff-text">{row.text || " "}</span>
        </div>
      ))}
    </div>
  );
}

/** Output that grows while the tool runs, following its last line. */
function Output({ text, running }: { text: string; running: boolean }) {
  const shown = useSmoothText(text, running);
  const ref = useRef<HTMLPreElement>(null),
    following = useRef(true);
  useLayoutEffect(() => {
    if (following.current && ref.current)
      ref.current.scrollTop = ref.current.scrollHeight;
  }, [shown]);
  return (
    <pre
      ref={ref}
      className="flow-card-output"
      onScroll={(event) => {
        const el = event.currentTarget;
        following.current =
          el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
    >
      {shown}
    </pre>
  );
}

/**
 * An activity's card, open: its name, the command or the arguments, the
 * change as a diff, what it printed or showed, and how it ended.
 */
export function ToolCard({ item, client }: { item: Item; client: Client }) {
  const t = useT();
  const a = item.activity;
  const running = item.status === "running";
  const parts = item.parts ?? [];
  const input = parts.find((p) => p.kind === "input");
  const outputs = parts.filter((p) => p.kind === "output");
  const errors = parts.filter((p) => p.kind === "error");
  const diffs = parts.filter((p) => p.kind === "diff");
  // Claude's Edit sends the strings first and the patch once it is applied.
  const patch = diffs.filter((p) => p.id !== "before" && p.id !== "after");
  const before = diffs.find((p) => p.id === "before"),
    after = diffs.find((p) => p.id === "after");
  const command =
    a?.kind === "command"
      ? (a.command ??
        (input && input.format !== "json" ? input.text : undefined))
      : undefined;
  // Write: the whole file is the change, every line added.
  let written: string | undefined;
  if (a?.kind === "file.change" && !diffs.length && input?.format === "json")
    try {
      const value = JSON.parse(input.text);
      if (typeof value?.content === "string") written = value.content;
    } catch {}
  const steps = a?.kind === "plan" ? planOf(item).steps : null;
  const output = outputs.length
    ? outputs
        .map((p) => p.text)
        .filter((t) => t.trim())
        .join("\n")
    : // What the tool answered; a to-do list's answer is its list.
      steps
      ? ""
      : item.text;
  const paths = a?.files?.map((f) => f.path) ?? [];
  const file = a?.kind === "file.change" || a?.kind === "file.read";
  // A change shown as its diff needs no "updated successfully" under it.
  const shown = !!(patch.length || before || after || written !== undefined);
  const quiet = a?.kind === "file.change" && shown && item.status !== "failed";
  // A patch per file names its file (Codex, Claude): the path heads its diff.
  const named = patch.length > 0 && patch.every((p) => p.label);
  const cut = [...outputs, ...diffs].some(truncated);
  return (
    <div
      className="flow-card"
      data-kind={a?.kind ?? item.kind}
      data-status={item.status}
    >
      <div className="flow-card-label">{toolLabel(item)}</div>
      {command !== undefined ? (
        <pre className="flow-card-command">
          <span className="flow-card-prompt">$ </span>
          {command}
        </pre>
      ) : (
        input &&
        !steps &&
        !(file && paths.length) &&
        !shown && <Params part={input} />
      )}
      {!!paths.length &&
        !named &&
        (a?.kind === "file.change" || a?.kind === "file.read") && (
          <div className="flow-card-path">{paths.join(", ")}</div>
        )}
      {patch.length
        ? patch.map((p) => (
            <div key={p.id} className="flow-card-file">
              {named && <div className="flow-card-path">{p.label}</div>}
              <Diff text={p.text} />
            </div>
          ))
        : (before || after) && (
            <>
              {before?.text && <Diff text={before.text} sign="del" />}
              {after?.text && <Diff text={after.text} sign="add" />}
            </>
          )}
      {written !== undefined && <Diff text={written} sign="add" />}
      {steps && (
        <ol className="plan-steps flow-card-steps">
          {steps.map((step, i) => (
            <li key={i} data-state={stepState(step.status)}>
              <PlanMark className="plan-step-mark" state={planMarkOf(stepState(step.status))} />
              <span>{step.step ?? step.content}</span>
            </li>
          ))}
        </ol>
      )}
      {!!item.media?.length && (
        <div className="flow-card-media">
          <Attachments files={item.media} client={client} />
        </div>
      )}
      {!quiet && !!output.trim() && <Output text={output} running={running} />}
      {errors.map((p) => (
        <pre key={p.id} className="flow-card-error">
          {p.text}
        </pre>
      ))}
      {cut && (
        <div className="flow-card-note">
          {t("chat.shared.showingTheLatestPortionFullOriginalHistory")}{" "}
          <code>{item.id}</code>.
        </div>
      )}
      {running ? (
        <div className="flow-card-foot">
          <span className="work-shimmer">{t("chat.shared.running")}</span>
        </div>
      ) : a?.exitCode ? (
        <div className="flow-card-foot" data-failed>
          {t("chat.transcriptFlow.exitCode")} {a.exitCode}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The turn's plan above the live row (Cadrega's «Piano», or the to-do list Claude keeps): a veiled
 * card, its arrow at the top right moving it to the chat's Riepilogo (planPlacement.ts).
 */
export function Checklist({ item, onDock }: { item: Item; onDock?: () => void }) {
  const { steps } = planOf(item);
  if (!steps?.length) return null;
  return (
    <div className={`flow-checklist plan-veil${onDock ? " plan-dockable" : ""}`} data-plan-place="chat">
      {onDock && <PlanDockButton to="panel" onMove={onDock} />}
      <ol className="plan-steps">
        {steps.map((step, i) => {
          const state = stepState(step.status);
          const label =
            state === "running" &&
            typeof (step as { activeForm?: unknown }).activeForm === "string"
              ? (step as { activeForm: string }).activeForm
              : (step.step ?? step.content);
          return (
            <li key={i} data-state={state}>
              <PlanMark className="plan-step-mark" state={planMarkOf(state)} />
              <span>{label}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/**
 * The live row at the end of a running turn: Cadrega 2's glyph, the time,
 * what the model has written so far and what it is doing ("45s · 961 tokens
 * · Thinking"), with the turn's to-do list above it while there is one.
 */
export function RunFooter({
  client,
  turn,
  view,
}: {
  client: Client;
  turn: Turn;
  view: TranscriptView;
}) {
  const ids = useCell(client.ids);
  const executions = useCell(client.executions);
  // Its run says nothing, or waits for the person (runRest.ts): the glyph, the shimmer and the
  // marks rest; the time goes on counting.
  const rests = useRunRests(client, turn.conversationId, turn.runId);
  const [now, setNow] = useState(Date.now);
  // Twice a second: the seconds and the tokens roll like the work log's counts. Parked out
  // of sight, not at all.
  const parked = useContext(TabParked);
  useEffect(() => {
    if (parked) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [parked]);
  const items = useMemo(
    () =>
      ids
        .map((id) => client.items.get(id)?.get())
        .filter((item): item is Item => item?.runId === turn.runId),
    // `now` re-reads the items once a second: their text grows in place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ids, now, client, turn.runId],
  );
  const checklist = latestChecklist(items);
  // Where the plan shows (planPlacement.ts): in the chat unless it is docked in the open Riepilogo.
  const inPanel = usePlanInPanel(client, turn.conversationId);
  const tokens = formatTokens(runOutputTokens(items));
  const unit = tokens.lastIndexOf(" ");
  // Paused, the row stays and its last words become what it waits for: all the
  // live work of the session, also what an earlier turn left running.
  const awaited =
    turn.phase === "waiting_for_agents" ? executions.filter(isLiveExecution) : [];
  return (
    <div className="flow-live">
      {/* Compatta keeps the to-do list in its fold; elsewhere it is here unless docked in the Riepilogo. */}
      {view !== "compact" && checklist && !inPanel && (
        <Checklist
          item={checklist}
          onDock={inOtherWindow() ? undefined : () => movePlan(client, turn.conversationId, "panel")}
        />
      )}
      <div
        className="flow-footer"
        data-waiting={awaited.length ? true : undefined}
        aria-live="polite"
      >
        <RunProgressGlyph
          active={!rests}
          runId={turn.runId}
          startedAt={turn.startedAt}
        />
        <span className="flow-footer-meta">
          <span className="flow-footer-number">
            <NumericText
              value={formatDuration(now - turn.startedAt)}
              respectMotionPreference
            />
          </span>
          <span className="flow-footer-sep" aria-hidden="true">
            ·
          </span>
          <span className="flow-footer-number">
            <NumericText
              key={turn.runId}
              value={tokens.slice(0, unit)}
              respectMotionPreference
            />
            {tokens.slice(unit)}
          </span>
          <span className="flow-footer-sep" aria-hidden="true">
            ·
          </span>
          {awaited.length ? (
            <>
              <WaitTasks client={client} executions={executions} rest={rests} />
              {view === "detailed" && (
                <WaitDetail client={client} live={awaited} now={now} />
              )}
            </>
          ) : (
            <>
              {/* The status is a live verb, shimmering like the work log's. */}
              <span className={`flow-footer-status${rests ? "" : " work-shimmer"}`}>
                {runStatus(items, turn)}
              </span>
              {/* The chats its agent started that are at work, at the line's end. */}
              <RunningChats client={client} executions={executions} />
            </>
          )}
        </span>
      </div>
    </div>
  );
}

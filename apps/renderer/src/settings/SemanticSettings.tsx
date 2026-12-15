import { useMemo, useState } from "react";
import {
  BENCHMARK_QUESTIONS,
  SEMANTIC_ENGINES,
  WORDS_MEASURED,
  indexEstimate,
  semanticDownloadBytes,
  type SemanticEngine,
  type SemanticStatus,
} from "@cadrega/contracts";
import { t, useT } from "../i18n";
import { Button } from "./controls";
import { deleteModel, readAgain, type Ask } from "./HistoryConfirm";
import { ModelLogo } from "./HistoryLogos";
import { count, size } from "./historyTree";

const modelRequirementsBrief = () =>
  [
    ["Mac", t("settings.semantic.needs.mac")],
    ["Windows", t("settings.semantic.needs.windows")],
    ["Linux", t("settings.semantic.needs.linux")],
  ] as const;
const minutes = (seconds: number) => (seconds < 90 ? `${seconds} s` : `${(seconds / 60).toFixed(1)} min`);
/** What the index is doing, in a few words. */
export function indexSummary(status: SemanticStatus, indexBytes: number) {
  const messages = indexBytes
    ? t("settings.semantic.summary.messagesSize", { count: count(status.indexed), size: size(indexBytes) })
    : t("settings.semantic.summary.messages", { count: count(status.indexed) });
  const percent = Math.floor(status.share * 100);
  switch (status.phase) {
    case "downloading":
      return t("settings.semantic.summary.downloading");
    case "indexing":
      return [
        t("settings.semantic.summary.indexing", { percent, messages }),
        status.pace ? t("settings.semantic.summary.pace", { count: count(status.pace) }) : "",
        status.memory ? t("settings.semantic.summary.memory", { size: size(status.memory) }) : status.share > 0 ? t("settings.semantic.summary.soon") : "",
      ].filter(Boolean).join(" · ");
    case "paused":
      return t("settings.semantic.summary.paused", { percent, messages });
    case "ready":
      return t("settings.semantic.summary.ready", { messages });
    case "failed":
      return status.error ?? t("settings.semantic.summary.failed");
    default:
      return t("settings.semantic.summary.off");
  }
}
const heat = (rank: number) => (rank ? Math.round(100 - (rank - 1) * 7.5) : 0);
/** The 18 questions as squares: the brighter, the higher the right answer came. */
function QuestionsArt({ ranks }: { ranks: readonly number[] }) {
  const t = useT();
  return (
    <div className="hs-questions" aria-hidden="true">
      {ranks.map((rank, i) => (
        <span key={i} className={rank ? "found" : ""} style={{ "--hs-heat": `${heat(rank)}%` } as React.CSSProperties} title={`${BENCHMARK_QUESTIONS[i]} · ${rank ? t("settings.semantic.question.place", { rank }) : t("settings.semantic.question.notFound")}`} />
      ))}
    </div>
  );
}
/** What a model needs, in as few lines as it takes. */
function Needs({ engine }: { engine: SemanticEngine }) {
  const t = useT();
  const estimate = indexEstimate(engine.measured.indexSeconds);
  const disk = `${Math.round(semanticDownloadBytes(engine) / 1e6) + engine.measured.indexMegabytes} MB`;
  return (
    <dl className="hs-needs">
      <div><dt>{t("settings.semantic.needs.space")}</dt><dd>{t(engine.kind === "native" ? "settings.semantic.needs.spaceValueNative" : "settings.semantic.needs.spaceValue", { disk, memory: engine.measured.memory.peak })}</dd></div>
      {engine.kind === "native" ? (
        <div><dt>Mac</dt><dd>{t("settings.semantic.needs.macNative")}</dd></div>
      ) : (
        <>
          {modelRequirementsBrief().map(([system, needs]) => <div key={system}><dt>{system}</dt><dd>{needs}</dd></div>)}
          <div><dt>{t("settings.semantic.needs.time")}</dt><dd>{t("settings.semantic.needs.timeValue", { m1: estimate.m1, from: estimate.laptop[0], to: estimate.laptop[1], old: estimate.old })}</dd></div>
        </>
      )}
    </dl>
  );
}
/** Every question, and where each engine put the right answer. */
export function QuestionsTable() {
  const t = useT();
  const columns = useMemo(() => [{ name: "History", ranks: WORDS_MEASURED.ranks as readonly number[], found: WORDS_MEASURED.found }, ...SEMANTIC_ENGINES.map((e) => ({ name: e.name.split(/[ ,]/)[0]!, ranks: e.measured.ranks, found: e.measured.found }))], []);
  return (
    <table className="hs-matrix">
      <tbody>
        <tr><th>{t("settings.semantic.table.question")}</th>{columns.map((c) => <th key={c.name}>{c.name}</th>)}</tr>
        {BENCHMARK_QUESTIONS.map((question, i) => (
          <tr key={question}>
            <td title={question}>{question}</td>
            {columns.map((c) => (
              <td key={c.name}>{c.ranks[i] ? <i style={{ "--hs-heat": `${Math.round(heat(c.ranks[i]!) * 0.62)}%` } as React.CSSProperties}>{c.ranks[i]}</i> : <span>–</span>}</td>
            ))}
          </tr>
        ))}
        <tr className="total"><td>{t("settings.semantic.table.found")}</td>{columns.map((c) => <td key={c.name}>{c.found}</td>)}</tr>
      </tbody>
    </table>
  );
}
const shortName = (engine: SemanticEngine) => engine.name.split(",")[0]!;
/**
 * A model's mini sheet, behind the «?» on its tile: what it is, how it did, what
 * it needs, and what can be done with it from here.
 */
export function ModelSheet({
  engine,
  status,
  inUse,
  paused,
  onClose,
  onChoose,
  onAsk,
  onBenchmark,
  onRebuild,
  onForget,
}: {
  engine: SemanticEngine;
  status: SemanticStatus | null;
  inUse: boolean;
  paused?: boolean;
  onClose: () => void;
  onChoose: () => void;
  onAsk: (ask: Ask) => void;
  onBenchmark: () => Promise<unknown>;
  onRebuild: () => void;
  onForget: () => void;
}) {
  const t = useT();
  const state = status?.engines.find((one) => one.id === engine.id);
  const kept = (state?.modelBytes ?? 0) + (state?.indexBytes ?? 0);
  const [measuring, setMeasuring] = useState(false);
  const benchmark = state?.benchmark;
  const stats: [string, string][] = [
    [t("settings.semantic.sheet.finds"), t("settings.semantic.sheet.findsValue", { found: engine.measured.found })],
    [t("settings.semantic.sheet.answers"), `${engine.measured.answers}%`],
    [t("settings.semantic.sheet.readsAll"), minutes(engine.measured.indexSeconds)],
    [t("settings.semantic.sheet.oneSearch"), `${engine.measured.searchMs} ms`],
  ];
  return (
    <div
      className="st-scrim"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="st-dialog hs-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={shortName(engine)}
        tabIndex={-1}
        ref={(el) => el?.focus({ preventScroll: true })}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          onClose();
        }}
      >
        <header>
          <ModelLogo engine={engine} />
          <div>
            <h2>{shortName(engine)}</h2>
            <span>{engine.maker} · {engine.licence}{inUse ? ` · ${t("settings.semantic.sheet.inUse")}` : engine.recommended ? ` · ${t("settings.semantic.recommended")}` : ""}</span>
          </div>
        </header>
        <p className="hs-sheet-pitch">{engine.pitch}</p>
        <div className="hs-sheet-stats">
          {stats.map(([label, value]) => <div key={label}><b>{value}</b><span>{label}</span></div>)}
        </div>
        <div className="hs-sheet-questions">
          <QuestionsArt ranks={engine.measured.ranks} />
          <span>{t("settings.semantic.sheet.squares")}</span>
        </div>
        <ul className="hs-sheet-points">
          {engine.advantages.map((point) => <li key={point} className="is-good">{point}</li>)}
          {engine.risks.map((point) => <li key={point} className="is-risk">{point}</li>)}
        </ul>
        <Needs engine={engine} />
        {inUse && (
          <p className="hs-sheet-index">
            {status ? indexSummary(status, state?.indexBytes ?? 0) : ""}
            {benchmark
              ? ` ${t("settings.semantic.sheet.benchmark", { percent: Math.round((benchmark.found / (benchmark.asked || 1)) * 100), asked: benchmark.asked, ms: benchmark.medianMs })}`
              : ""}
          </p>
        )}
        {state?.downloadError && <p className="st-semantic-error" role="alert">{state.downloadError}</p>}
        {state?.unavailable && <p className="st-semantic-error" role="alert">{state.unavailable}</p>}
        <div className="st-dialog-actions hs-sheet-actions">
          {!inUse && kept > 0 && (
            <Button variant="ghost" onClick={() => onAsk(deleteModel(engine, kept, onForget))} aria-label={t("settings.semantic.sheet.deleteLabel", { name: engine.name })}>{t("settings.semantic.sheet.delete", { size: size(kept) })}</Button>
          )}
          {inUse && (
            <>
              <Button variant="ghost" onClick={() => onAsk(readAgain(engine, onRebuild))}>{t("settings.semantic.sheet.readAgain")}</Button>
              <Button
                variant="ghost"
                disabled={measuring || paused}
                title={t("settings.semantic.sheet.measureTitle")}
                onClick={() => {
                  setMeasuring(true);
                  void onBenchmark().finally(() => setMeasuring(false));
                }}
              >
                {measuring ? t("settings.semantic.sheet.measuring") : benchmark ? t("settings.semantic.sheet.measureAgain") : t("settings.semantic.sheet.measure")}
              </Button>
            </>
          )}
          <span className="hs-sheet-gap" />
          {!inUse && !state?.unavailable && !state?.download && (
            <Button onClick={onChoose}>{state?.installed || engine.kind === "native" ? t("settings.semantic.sheet.use") : t("settings.semantic.sheet.download")}</Button>
          )}
          <Button variant="primary" onClick={onClose}>{t("settings.semantic.sheet.done")}</Button>
        </div>
      </div>
    </div>
  );
}
/** All the models side by side, and how each did on every question. */
export function CompareModels({ status, current, onOpen }: { status: SemanticStatus | null; current: string | null; onOpen: (id: string) => void }) {
  const t = useT();
  const offered = SEMANTIC_ENGINES.filter((engine) => !status?.engines.find((e) => e.id === engine.id)?.unavailable || engine.kind !== "native");
  return (
    <>
      <div className="hs-models">
        <div className="hs-model hs-model-head" aria-hidden="true">
          <span>{t("settings.semantic.compare.model")}</span>
          <span>{t("settings.semantic.compare.finds")}</span>
          <span>{t("settings.semantic.compare.answers")}</span>
          <span>{t("settings.semantic.compare.reading")}</span>
          <span>{t("settings.semantic.compare.search")}</span>
          <span>{t("settings.semantic.compare.disk")}</span>
        </div>
        {offered.map((engine) => (
          <button key={engine.id} type="button" className={`hs-model${current === engine.id ? " is-used" : ""}`} onClick={() => onOpen(engine.id)}>
            <span className="hs-model-name">
              <ModelLogo engine={engine} />
              {shortName(engine)}
              {engine.recommended && <small>{t("settings.semantic.recommended")}</small>}
            </span>
            <span className="hs-model-found">
              <QuestionsArt ranks={engine.measured.ranks} />
              <b>{engine.measured.found}</b>
            </span>
            <span>{engine.measured.answers}%</span>
            <span>{minutes(engine.measured.indexSeconds)}</span>
            <span>{engine.measured.searchMs} ms</span>
            <span>{engine.kind === "native" ? `${engine.measured.indexMegabytes} MB` : size(semanticDownloadBytes(engine) + engine.measured.indexMegabytes * 1e6)}</span>
          </button>
        ))}
        <p className="hs-model-more hs-model-legend">
          <b>{t("settings.semantic.legend.finds")}</b> {t("settings.semantic.legend.findsText")} <b>{t("settings.semantic.legend.answers")}</b> {t("settings.semantic.legend.answersText")}{" "}
          <b>{t("settings.semantic.legend.reading")}</b> {t("settings.semantic.legend.readingText")}
        </p>
      </div>
      <div className="hs-models hs-index">
        <QuestionsTable />
      </div>
    </>
  );
}

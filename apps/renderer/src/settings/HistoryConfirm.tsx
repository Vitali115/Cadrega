import { useEffect, useState, type ReactNode } from "react";
import { semanticDownloadBytes, type SemanticEngine } from "@cadrega/contracts";
import { t } from "../i18n";
import { Button, Dialog } from "./controls";
import { size } from "./historyTree";

/** A question before something hard to undo: what will happen, and what will not. Its words are taken when it is asked. */
export interface Ask {
  steps: { title: string; body: ReactNode; confirm: string }[];
  /** The safe answer, always the default. */
  keep: string;
  /** The last step's button says it cannot be taken lightly. */
  danger?: boolean;
  onConfirm: () => void;
}
/** Long enough that a double click on one step does not answer the next. */
const SETTLE_MS = 700;
export function Confirm({ ask, onClose }: { ask: Ask; onClose: () => void }) {
  const [at, setAt] = useState(0);
  const [settled, setSettled] = useState(true);
  useEffect(() => {
    if (!at) return;
    setSettled(false);
    const timer = setTimeout(() => setSettled(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [at]);
  const step = ask.steps[at]!;
  const last = at === ask.steps.length - 1;
  const answer = () => {
    if (!settled) return;
    if (!last) return setAt(at + 1);
    onClose();
    ask.onConfirm();
  };
  return (
    <Dialog
      key={at}
      title={step.title}
      description={<span className="hs-confirm">{step.body}</span>}
      onCancel={onClose}
      onSubmit={answer}
      actions={
        <>
          <Button variant={last && ask.danger ? "danger" : "secondary"} type="submit" disabled={!settled}>{step.confirm}</Button>
          <Button variant="primary" autoFocus onClick={onClose}>{ask.keep}</Button>
        </>
      }
    />
  );
}
export const turnOffHistory = (onConfirm: () => void): Ask => ({
  keep: t("settings.history.confirm.off.keep"),
  danger: true,
  onConfirm,
  steps: [
    {
      title: t("settings.history.confirm.off.title"),
      body: (
        <>
          {t("settings.history.confirm.off.intro")}
          <ul>
            <li>{t("settings.history.confirm.off.takeover")}</li>
            <li>{t("settings.history.confirm.off.lookBack")}</li>
            <li>{t("settings.history.confirm.off.attached")}</li>
            <li>{t("settings.history.confirm.off.vector")}</li>
          </ul>
          {t("settings.history.confirm.off.kept")}
        </>
      ),
      confirm: t("settings.history.confirm.off.continue"),
    },
    {
      title: t("settings.history.confirm.off.sureTitle"),
      body: t("settings.history.confirm.off.sureBody"),
      confirm: t("settings.history.confirm.off.confirm"),
    },
  ],
});
export const showSecrets = (onConfirm: () => void): Ask => ({
  keep: t("settings.history.confirm.secrets.keep"),
  danger: true,
  onConfirm,
  steps: [
    {
      title: t("settings.history.confirm.secrets.title"),
      body: t("settings.history.confirm.secrets.body"),
      confirm: t("settings.history.confirm.secrets.confirm"),
    },
  ],
});
const short = (engine: SemanticEngine) => engine.name.split(",")[0]!;
const reading = (engine: SemanticEngine) => t("settings.history.confirm.reading", { count: Math.max(1, Math.round(engine.measured.indexSeconds / 60)) });
export const downloadModel = (engine: SemanticEngine, current: SemanticEngine | undefined, onConfirm: () => void): Ask => ({
  keep: t("settings.history.confirm.download.keep"),
  onConfirm,
  steps: [
    {
      title: t("settings.history.confirm.download.title", { name: short(engine) }),
      body: (
        <>
          {t("settings.history.confirm.download.body", { size: size(semanticDownloadBytes(engine)) })}
          <ul>
            <li>{t("settings.history.confirm.download.reads", { time: reading(engine) })}</li>
            <li>{t("settings.history.confirm.download.smooth")}</li>
            {current && <li>{t("settings.history.confirm.download.stays", { name: short(current) })}</li>}
          </ul>
        </>
      ),
      confirm: t("settings.history.confirm.download.confirm"),
    },
  ],
});
export const deleteModel = (engine: SemanticEngine, bytes: number, onConfirm: () => void): Ask => ({
  keep: t("settings.history.confirm.cancel"),
  danger: true,
  onConfirm,
  steps: [
    {
      title: t("settings.history.confirm.delete.title", { name: short(engine) }),
      body: t("settings.history.confirm.delete.body", { size: size(bytes) }),
      confirm: t("settings.history.confirm.delete.confirm"),
    },
  ],
});
export const readAgain = (engine: SemanticEngine, onConfirm: () => void): Ask => ({
  keep: t("settings.history.confirm.cancel"),
  onConfirm,
  steps: [
    {
      title: t("settings.history.confirm.readAgain.title"),
      body: t("settings.history.confirm.readAgain.body", { name: short(engine), time: reading(engine) }),
      confirm: t("settings.history.confirm.readAgain.confirm"),
    },
  ],
});

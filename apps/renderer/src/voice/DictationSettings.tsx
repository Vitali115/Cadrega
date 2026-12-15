import { useEffect } from "react";
import type { Client } from "@cadrega/client";
import {
  DICTATION_ENGINES,
  type DictationCleanupLevel,
  type DictationEngine,
  type DictationSettings as Settings,
} from "@cadrega/contracts";
import { ProviderMark } from "../ModelPicker";
import { Group, Row, Segmented, Select, Status, Switch } from "../settings/controls";
import { useCell } from "../ui";
import { ENGINE_LABELS, ENGINE_MARKS, dictationEngines } from "./engines";
import { voiceSettings } from "./settings";
import { exampleMarks } from "./dictationExample";
import { dictationEngineState } from "./voiceState";
import { LEVEL_SAID, afterSendSaid, cleanerSaid, cleanupSaid, said } from "./voiceWords";
import { GeneratorLines, type GeneratorWords } from "./GeneratorLines";
import { useT } from "../i18n";
import "./dictation.css";

const EXAMPLE_KEYS: Record<DictationCleanupLevel, "voice.dictation.example.light" | "voice.dictation.example.medium" | "voice.dictation.example.strong"> = {
  light: "voice.dictation.example.light",
  medium: "voice.dictation.example.medium",
  strong: "voice.dictation.example.strong",
};
/** A row whose control is a select: one width for the page's (voice-settings.css). */
const ROW = "st-vo-row";

/**
 * The example under «Livello»: the sentence as it was said, with what the chosen level deletes
 * crossed out. The marks are the alignment of the two texts (dictationExample.ts), each accepted
 * by the cleanup's own filter at its level: what is left standing is what goes in.
 */
function Example({ level }: { level: DictationCleanupLevel }) {
  const t = useT();
  return (
    <p className="st-vo-said" aria-live="polite">
      <small>{t("voice.dictation.example.youSaid")}</small>
      {exampleMarks(t("voice.dictation.example.said"), t(EXAMPLE_KEYS[level])).map((piece, i) => (
        <span key={i}>
          {i > 0 && " "}
          {piece.gone ? <del>{piece.text}</del> : piece.text}
        </span>
      ))}
    </p>
  );
}

/**
 * Settings › Voce › Dettatura: who transcribes what is dictated in the composer («Trascrizione»),
 * and whether the text is cleaned before it goes in («Pulizia del testo»: Wispr Flow's way, with
 * levels). What each engine needs, and why one cannot work here, is the core's word
 * (`dictation.engines`): files and the Keychain, nothing sent.
 */
export function DictationSettings({ client }: { client: Client }) {
  const t = useT();
  const store = voiceSettings(client),
    settings = useCell(store.state).dictation,
    engines = useCell(dictationEngines(client).state);
  useEffect(() => {
    void store.load();
    // Opening the page asks again: a sign-in made meanwhile shows at once.
    void dictationEngines(client).load(true);
  }, [store, client]);
  const save = (patch: Partial<Settings>) => void store.save({ dictation: { ...settings, ...patch } });
  const status = engines?.engines.find((e) => e.engine === settings.engine);
  const state = dictationEngineState(status);
  const cleaners = engines?.cleanup ?? [];
  const cleaning = cleanerSaid(settings.cleanup.provider, engines);
  const accounts = status?.accounts ?? [];
  const cleanup = settings.cleanup;
  const languages: Array<[Settings["language"], string]> = [
    ["auto", t("voice.language.auto")],
    ["it", t("voice.language.it")],
    ["en", t("voice.language.en")],
    ["es", t("voice.language.es")],
    ["fr", t("voice.language.fr")],
    ["de", t("voice.language.de")],
    ["pt", t("voice.language.pt")],
  ];
  const levels: ReadonlyArray<readonly [DictationCleanupLevel, string]> = [
    ["light", t("voice.dictation.level.light")],
    ["medium", t("voice.dictation.level.medium")],
    ["strong", t("voice.dictation.level.strong")],
  ];
  const afterSendOptions: ReadonlyArray<readonly ["review" | "send", string]> = [
    ["review", t("voice.dictation.afterSend.review")],
    ["send", t("voice.dictation.afterSend.send")],
  ];
  const cleanerWords: GeneratorWords = {
    account: t("voice.generator.account"),
    model: t("voice.generator.model"),
    unavailable: t("voice.generator.unavailable"),
    accountGone: t("voice.generator.accountGone"),
  };
  return (
    <>
      <Group title={t("voice.dictation.transcription.title")} description={t("voice.dictation.transcription.description")}>
        <Row
          id="dictation-engine"
          className={ROW}
          title={
            <>
              {t("voice.dictation.transcribes")}
              {state.tone === "off" && <Status tone="off">{said(state.word)}</Status>}
            </>
          }
          description={state.say && <span className={state.warn ? "st-vo-warn" : undefined}>{said(state.say)}</span>}
          control={
            <Select<DictationEngine>
              label={t("voice.dictation.transcribesAria")}
              value={settings.engine}
              width={250}
              options={DICTATION_ENGINES.map((engine) => {
                const known = engines?.engines.find((e) => e.engine === engine);
                return {
                  value: engine,
                  label: ENGINE_LABELS[engine],
                  glyph: <ProviderMark provider={ENGINE_MARKS[engine]} />,
                  ...(known && !known.available ? { hint: t("voice.generator.unavailable"), disabled: engine !== settings.engine } : {}),
                };
              })}
              // A new engine starts on its own default account.
              onChange={(engine) => save({ engine, account: undefined })}
            />
          }
        />
        {accounts.length > 1 && (
          <Row
            id="dictation-account"
            sub
            className={ROW}
            title={t("voice.generator.account")}
            description={t("voice.dictation.accountDescription", { engine: ENGINE_LABELS[settings.engine] })}
            control={
              <Select<string>
                label={t("voice.generator.account")}
                value={settings.account && accounts.some((a) => a.id === settings.account) ? settings.account : accounts[0]!.id}
                width={232}
                options={accounts.map((a) => ({ value: a.id, label: a.name }))}
                onChange={(account) => save({ account: account as Settings["account"] })}
              />
            }
          />
        )}
        <Row
          id="dictation-language"
          className={ROW}
          title={t("voice.dictation.languageTitle")}
          description={t("voice.dictation.languageDescription")}
          control={
            <Select<Settings["language"]>
              label={t("voice.dictation.languageAria")}
              value={settings.language}
              width={232}
              options={languages.map(([value, label]) => ({ value, label }))}
              onChange={(language) => save({ language })}
            />
          }
        />
      </Group>
      <Group title={t("voice.dictation.cleanup.title")} description={t("voice.dictation.cleanup.description")}>
        <Row
          id="dictation-cleanup"
          title={t("voice.dictation.cleanup.toggle")}
          description={cleanupSaid(cleanup.enabled)}
          control={<Switch label={t("voice.dictation.cleanup.toggle")} checked={cleanup.enabled} onChange={(enabled) => save({ cleanup: { ...cleanup, enabled } })} />}
        />
        {cleanup.enabled && (
          <>
            <Row
              id="dictation-level"
              sub
              className={ROW}
              title={t("voice.dictation.levelTitle")}
              description={LEVEL_SAID[cleanup.level]}
              control={<Segmented<DictationCleanupLevel> label={t("voice.dictation.levelAria")} value={cleanup.level} options={levels} onChange={(level) => save({ cleanup: { ...cleanup, level } })} />}
            >
              <Example level={cleanup.level} />
            </Row>
            <Row
              id="dictation-after-send"
              sub
              className={ROW}
              title={t("voice.dictation.afterSendTitle")}
              description={afterSendSaid(cleanup.afterSend)}
              control={
                <Segmented<"review" | "send">
                  label={t("voice.dictation.afterSendAria")}
                  value={cleanup.afterSend}
                  options={afterSendOptions}
                  onChange={(afterSend) => save({ cleanup: { ...cleanup, afterSend } })}
                />
              }
            />
            <GeneratorLines
              ids={{ generator: "dictation-cleaner", account: "dictation-cleaner-account", model: "dictation-cleaner-model" }}
              labels={{
                generator: t("voice.dictation.cleaner.generator"),
                automatic: t("voice.dictation.cleaner.automaticLabel"),
                account: t("voice.dictation.cleaner.account"),
                model: t("voice.dictation.cleaner.model"),
              }}
              generators={cleaners}
              value={{ ...(cleanup.provider ? { provider: cleanup.provider } : {}), ...(cleanup.model ? { model: cleanup.model } : {}) }}
              automatic={t("voice.dictation.cleaner.fastest")}
              say={cleaning.say}
              warn={cleaning.warn}
              rows={{ className: ROW, warnClass: "st-vo-warn" }}
              words={cleanerWords}
              onChange={({ provider, model }) =>
                save({
                  cleanup: {
                    enabled: true,
                    level: cleanup.level,
                    afterSend: cleanup.afterSend,
                    ...(provider ? { provider } : {}),
                    ...(provider && model ? { model } : {}),
                  },
                })
              }
            />
          </>
        )}
      </Group>
    </>
  );
}

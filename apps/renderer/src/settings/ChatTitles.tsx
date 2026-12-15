import type { ReactNode } from "react";
import type { Client } from "@cadrega/client";
import type { TranscriptView } from "@cadrega/contracts";
import { appearanceStore } from "../appearance";
import { paletteOf } from "../AppearanceSettings";
import { CommandExecutedGlyph, FileEditGlyph, FileReadGlyph } from "../EventIcons";
import { chooseDefaultView } from "../transcriptView";
import { useT } from "../i18n";
import { Icon, useCell } from "../ui";
import { Choices, Group, Keys, Row, Switch } from "./controls";
import { TitleWriterLines } from "./TitleWriterLines";
// The previews' own rules (`.st-tr*`, `.st-choices*`) live with Aspetto's.
import "./appearance.css";

const VIEWS: { id: TranscriptView; label: "compact" | "reasoning" | "detailed" }[] = [
  { id: "compact", label: "compact" },
  { id: "reasoning", label: "reasoning" },
  { id: "detailed", label: "detailed" },
];

/** One turn as each view draws it, from the screenshots of the real thing:
 * the same request, plan, edit, test and answer, folded or open. */
function TranscriptArt({ view, icons }: { view: TranscriptView; icons: boolean }) {
  const t = useT();
  const row = (verb: string, detail: string, glyph: ReactNode, open?: boolean) => (
    <div className="st-tr-row">
      {icons && <span className="st-tr-glyph">{glyph}</span>}
      <span className="st-tr-verb">{verb}</span> {detail}
      {open !== undefined && <Icon name="stChevronDown" className={`st-tr-chevron${open ? " is-open" : ""}`} />}
    </div>
  );
  return (
    <div className="st-tr" aria-hidden="true">
      <div className="st-tr-bubble">{t("settings.titles.art.request")}</div>
      {view === "compact" ? (
        <div className="st-tr-worked">
          {t("settings.titles.art.worked")} <Icon name="stChevronDown" className="st-tr-chevron is-closed" />
        </div>
      ) : (
        <>
          {row(t("settings.titles.art.updated"), t("settings.titles.art.plan"), <FileReadGlyph size={9} />)}
          <p className="st-tr-thought">{t("settings.titles.art.thought")}</p>
          {view === "reasoning" ? (
            row(t("settings.titles.art.edited"), t("settings.titles.art.editedSummary"), <FileEditGlyph size={9} />)
          ) : (
            <>
              {row(t("settings.titles.art.edited"), "src/theme.css", <FileEditGlyph size={9} />, true)}
              <div className="st-tr-card">
                <span className="st-tr-path">src/theme.css</span>
                <div className="st-tr-diff">
                  <span className="is-del">−  --raised: #1d1d1d;</span>
                  <span className="is-add">+  --raised: #232323;</span>
                </div>
              </div>
              {row(t("settings.titles.art.ran"), "pnpm test", <CommandExecutedGlyph size={9} />, true)}
              <div className="st-tr-card">
                <span className="st-tr-label">{t("settings.titles.art.shell")}</span>
                <code className="st-tr-cmd">
                  <span>$ </span>pnpm test
                </code>
                <span className="st-tr-out">✓ chromeTheme › 6 passed</span>
              </div>
            </>
          )}
        </>
      )}
      <p className="st-tr-title">{t("settings.titles.art.done")}</p>
      <p className="st-tr-answer">{t("settings.titles.art.answer")}</p>
      <div className="st-tr-foot">
        <Icon name="copy" />
        <Icon name="forkChat" />
        <span>15:59</span>
      </div>
    </div>
  );
}

/**
 * Chat e memoria › Titoli e trascrizione: who names a chat, and how its turns are drawn when it
 * opens. They are about the chats, not about the look, but they are kept with the look
 * (`appearanceStore`: `autoTitles`, `titleWriter`, `transcriptView`), as they always were.
 */
export function ChatTitles({ client }: { client: Client }) {
  const t = useT();
  const [beforeKeys, afterKeys] = t("settings.titles.transcript.description").split("{keys}");
  const store = appearanceStore(client),
    appearance = useCell(store.state),
    shown = useCell(store.theme);
  return (
    <>
      <Group title={t("settings.titles.title")} description={t("settings.titles.description")}>
        <Row
          id="auto-titles"
          title={t("settings.titles.auto.title")}
          description={t("settings.titles.auto.description")}
          control={<Switch label={t("settings.titles.auto.title")} checked={appearance.autoTitles !== false} onChange={(autoTitles) => store.update({ autoTitles })} />}
        />
        <div className="hs-title-writer">
          <TitleWriterLines client={client} value={appearance.titleWriter} onChange={(titleWriter) => store.update({ titleWriter })} />
        </div>
      </Group>
      <Group
        title={t("settings.titles.transcript.title")}
        description={
          <>
            {beforeKeys}
            <Keys keys={["⌃", "O"]} />
            {afterKeys}
          </>
        }
      >
        <div className="st-row st-choices-row" data-setting="transcript-view">
          <Choices
            label={t("settings.titles.transcript.title")}
            value={appearance.transcriptView}
            // The previews are a chat in the theme in use, whatever the sheet around them is made of.
            style={paletteOf(appearance, shown).vars}
            options={VIEWS.map((v) => ({ id: v.id, label: t(`settings.titles.view.${v.label}`), hint: t(`settings.titles.view.${v.label}Hint`), art: <TranscriptArt view={v.id} icons={appearance.timelineIcons} /> }))}
            onChange={(view) => chooseDefaultView(client, view)}
          />
        </div>
      </Group>
    </>
  );
}

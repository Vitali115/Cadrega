import { Fragment, useEffect, useState } from "react";
import type { Client } from "@cadrega/client";
import { appearanceStore } from "../appearance";
import { SURFACE } from "../surfaces/bridge";
import { surfaceContext } from "../surfaces/context";
import { Icon, useCell } from "../ui";
import { Group, PageHead, Row, SectionTabs, Segmented, Switch, useSettingsNav } from "./controls";
import { PanoramicaNumbers, PanoramicaPresets, PanoramicaPreview, PanoramicaSays } from "./PanoramicaQuality";
import { followPairedComputers } from "./movesetWords";
import { t, useT } from "../i18n";

/** What the two fingers walk in Activity, in the sidebar's own names and order (docs/shell.md, "The moveset's order"). */
const WALK_SIDEBAR = ["bots", "pinned", "needsInput", "running", "completed", "idle"] as const;
/** What they walk when only the active chats are walked. */
const WALK_ACTIVE = ["needsInput", "running", "completed", "bots"] as const;

/**
 * The «active» walk's words: with other Computers' chats in this window (the single-window switch
 * on, a Computer paired) it says it walks this Mac's alone. movesetWords.ts `walkWords` holds the
 * same two cases in English (its test pins them); the modal says them in its own language.
 */
const walkWords = (otherComputers: boolean) =>
  otherComputers
    ? {
        active: t("settings.moveset.walk.activeHere"),
        description: t("settings.moveset.walk.activeHereDescription"),
      }
    : {
        active: t("settings.moveset.walk.active"),
        description: t("settings.moveset.walk.activeDescription"),
      };

/* The gestures drawn, each beside its row. They stop (`paused`) while the page is out of sight. */

/** ⌘ pressed twice, and the Panoramica opening: still while the gesture is off. */
function CommandArt({ on, paused }: { on: boolean; paused: boolean }) {
  return (
    <div className={`pq-ill${on ? "" : " is-off"}${paused ? " is-paused" : ""}`} aria-hidden>
      <span className="pq-key">⌘</span>
      <span className="pq-pano">
        <i />
        <i />
        <i />
        <i />
      </span>
    </div>
  );
}

/** Two fingers going sideways on the trackpad, and the chat in front going to the next. */
function WalkArt({ paused }: { paused: boolean }) {
  return (
    <div className={`pq-ill${paused ? " is-paused" : ""}`} aria-hidden>
      <span className="pq-chats">
        <i />
        <i />
        <i />
        <i />
        <b />
      </span>
      <span className="pq-pad">
        <span className="pq-fingers">
          <i />
          <i />
        </span>
      </span>
    </div>
  );
}

/** Two fingers going up, and the Panoramica's spaces going by: the last is a new chat. */
function SpacesArt({ paused }: { paused: boolean }) {
  return (
    <div className={`pq-ill${paused ? " is-paused" : ""}`} aria-hidden>
      <span className="pq-spaces">
        <span className="pq-spaces-in">
          <i />
          <i />
          <i className="is-new">+</i>
          <i />
        </span>
      </span>
      <span className="pq-vpad">
        <span className="pq-vfingers">
          <i />
          <i />
        </span>
      </span>
    </div>
  );
}

/**
 * Gesti e Panoramica: how the moves between chats are asked for (docs/moveset.md), in the native
 * shell what they walk (docs/shell.md, "The moveset's order") and how alive the side chats stay in
 * the Panoramica. A page without a hero: its name, its two tabs. «Gesti» first, the three gestures
 * each beside its drawing; «Panoramica» second, a measured preview of six chats at work over the
 * five qualities, then the numbers by hand.
 */
export function MovesetSettings({ client }: { client: Client }) {
  const t = useT();
  const nav = useSettingsNav(),
    tab = nav.activeTab || "gesti";
  const store = appearanceStore(client),
    { doubleCommand, movesetWalk, panoramica } = useCell(store.state);
  const shown = useCell(surfaceContext).visible ?? true;
  // Other Computers' chats in this window: the single-window switch on and a Computer paired.
  const [otherComputers, setOtherComputers] = useState(false);
  useEffect(() => followPairedComputers(window.cadregaDesktop?.moveset, setOtherComputers), []);
  const walk = walkWords(otherComputers);
  // What the moves walk and how alive the side chats stay in the Panoramica are the native
  // shell's (docs/shell.md); the web build keeps its active chats.
  const native = !!SURFACE;
  return (
    <>
      <PageHead title={t("settings.moveset.title")} description={t("settings.moveset.description")} />
      <SectionTabs />
      {tab === "gesti" ? (
        <>
          <Group title={t("settings.moveset.open.title")} description={t("settings.moveset.open.description")}>
            <Row
              id="double-command"
              className="pq-move"
              leading={<CommandArt on={doubleCommand} paused={!shown} />}
              title={t("settings.moveset.doubleCommand.title")}
              description={t("settings.moveset.doubleCommand.description")}
              control={<Switch label={t("settings.moveset.doubleCommand.title")} checked={doubleCommand} onChange={(next) => store.update({ doubleCommand: next })} />}
            />
          </Group>
          {/* What the moves walk, and the Panoramica's spaces: the native shell's. */}
          {native && (
            <Group title={t("settings.moveset.move.title")} description={t("settings.moveset.move.description")}>
              <Row
                id="moveset-walk"
                className="pq-move"
                leading={<WalkArt paused={!shown} />}
                title={t("settings.moveset.walk.title")}
                description={
                  movesetWalk === "active"
                    ? walk.description
                    : t("settings.moveset.walk.sidebarDescription")
                }
                control={
                  <Segmented
                    label={t("settings.moveset.walk.title")}
                    value={movesetWalk}
                    options={[
                      ["sidebar", t("settings.moveset.walk.sidebar")],
                      ["active", walk.active],
                    ]}
                    onChange={(next) => store.update({ movesetWalk: next })}
                  />
                }
              >
                <div className="pq-walk">
                  <span className="pq-walk-label">{movesetWalk === "active" ? t("settings.moveset.walk.onlyThese") : t("settings.moveset.walk.inActivity")}</span>
                  {(movesetWalk === "active" ? WALK_ACTIVE : WALK_SIDEBAR).map((step, i) => (
                    <Fragment key={step}>
                      {i > 0 && movesetWalk !== "active" && <Icon name="right" />}
                      <span className="pq-step">{t(`settings.moveset.walk.step.${step}`)}</span>
                    </Fragment>
                  ))}
                </div>
              </Row>
              <Row
                id="panoramica-spaces"
                className="pq-move"
                leading={<SpacesArt paused={!shown} />}
                title={t("settings.moveset.spaces.title")}
                description={t("settings.moveset.spaces.description")}
                control={<span className="pq-always">{t("settings.moveset.spaces.always")}</span>}
              />
            </Group>
          )}
        </>
      ) : native ? (
        <>
          {/* How alive the side chats stay in it: the native shell's (docs/shell.md). The preview and the tiles are no card's rows. */}
          <Group plain title={t("settings.moveset.working.title")} description={t("settings.moveset.working.description")}>
            <PanoramicaPreview quality={panoramica} />
            <PanoramicaPresets store={store} />
            <PanoramicaSays quality={panoramica} />
          </Group>
          <Group title={t("settings.moveset.numbers.title")} description={t("settings.moveset.numbers.description")}>
            <PanoramicaNumbers store={store} />
          </Group>
        </>
      ) : (
        <Group>
          <div className="st-empty">{t("settings.moveset.webOnly")}</div>
        </Group>
      )}
    </>
  );
}

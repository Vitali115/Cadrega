import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { Client } from "@cadrega/client";
import {
  applyStylePatch,
  exceptionPaint,
  flatStyle,
  STYLE_COMPONENT_IDS,
  STYLE_COMPONENTS,
  STYLE_FAMILY_IDS,
  STYLE_MATERIAL_IDS,
  STYLE_MATERIALS,
  styleDifferences,
  styleMaterials,
  stylePaintCss,
  stylePreviewVars,
  styleWarnings,
  type StyleComponentId,
  type StyleDifference,
  type StyleDoc,
  type StyleFamilyId,
  type StyleMaterial,
  type StyleMaterialId,
  type StylePaint,
  type StylePatch,
  type StyleSummary,
  type StyleVersionSummary,
  type StyleWarning,
} from "@cadrega/contracts";
import { appearanceStore } from "../appearance";
import { styleStore } from "../styles/store";
import { Icon, useCell } from "../ui";
import { Advanced, Button, Choices, Dialog, Field, Group, Page, Row, Segmented, Select, Slider, SubViewHeader, Switch, useSettingsNav, type SelectOption } from "./controls";
import { CornersArt, RunArt, SelectionArt, STYLE_PARTS, StyleWindow, ViewsArt, type StylePart } from "./StylePreview";
import { useHolding } from "./holding";
import { formatDate, t, tPlural, useT } from "../i18n";
import "./styles.css";

type MaterialChange = Omit<Partial<StyleMaterial>, "edge"> & { edge?: StylePaint | null };
/** The values a person can set on each material; the rest of its fields mean nothing there. */
const FIELDS: Record<StyleMaterialId, { edge?: boolean; light?: boolean; shade?: boolean; drop?: boolean; ink?: boolean; stops?: 1 }> = {
  sheet: { edge: true, light: true, drop: true },
  well: { edge: true, light: true, shade: true },
  raised: { edge: true, light: true, drop: true },
  pearl: { shade: true, drop: true, ink: true },
  line: { light: true, stops: 1 },
  frame: { edge: true, light: true },
  page: { stops: 1 },
};
const FIELD_IDS = ["fill", "edge", "light", "shade", "drop", "ink", "material", "elevation", "radius", "run", "corners", "selection", "views", "exception", "blur", "colour"] as const;
/** A field's name in the words of the moment; one without a name says its own. */
const fieldLabel = (key: string) => ((FIELD_IDS as readonly string[]).includes(key) ? t(`settings.style.field.${key as (typeof FIELD_IDS)[number]}`) : key);
const WHO = (by: StyleVersionSummary["by"]) => (by.kind === "agent" ? t("settings.style.who.agent") : by.kind === "person" ? t("settings.style.who.person") : "Cadrega");
const WHEN = (at: number | Date) => formatDate(at, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
/** The names of materials, families and components as the contracts hold them (in Italian), in the words of the moment. */
const materialLabel = (id: StyleMaterialId) => t(`settings.style.material.${id}.label`);
const materialAbout = (id: StyleMaterialId) => t(`settings.style.material.${id}.description`);
const familyLabel = (id: StyleFamilyId) => t(`settings.style.family.${id}.label`);
const familyMembers = (id: StyleFamilyId) => t(`settings.style.family.${id}.members`);
const componentLabel = (id: StyleComponentId) => t(`settings.style.component.${id}`);
/** What a warning says, in the words of the moment: the contracts write it in Italian. */
function warningText(w: StyleWarning) {
  const vars = { ratio: w.ratio.toFixed(1), min: 4.5 };
  if (w.component) return t("settings.style.warning.text", { ...vars, on: componentLabel(w.component) });
  const on = materialLabel(w.material);
  if (w.material === "well") return t("settings.style.warning.labels", { ...vars, on });
  if (w.material === "pearl") return t("settings.style.warning.icon", { ...vars, on });
  return t("settings.style.warning.text", { ...vars, on });
}

/**
 * The style in use, for whoever shows it (docs/stili.md): its document, its versions, the changes
 * the person makes to it. One of these stands behind Aspetto's hero and its «Stile» tab, so the
 * window on top and the lines under it are the same style at every moment.
 *
 * Picking a style puts it on, at once. A certified one stops there, with the way to copy it; only
 * a custom one opens what it is made of.
 */
export function useStyleEditor(client: Client) {
  const store = styleStore(client),
    styles = useCell(store.styles),
    activeId = useCell(store.activeId),
    botLight = useCell(store.botLight),
    mode = useCell(appearanceStore(client).theme),
    conversations = useCell(client.conversations);
  const [doc, setDoc] = useState<StyleDoc | null>(null);
  const [previews, setPreviews] = useState<Record<string, StyleDoc>>({});
  const [history, setHistory] = useState<StyleVersionSummary[]>([]);
  const [naming, setNaming] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState("");
  const [part, setPart] = useState<StylePart>("composer");
  // The copy being made, its dialog open (settings/holding.ts): Settings is not closed meanwhile.
  useHolding({ kind: "style copy", naming: doc ? naming : null });
  /** Writes not yet answered: while there are any, the page is ahead of the core. */
  const pending = useRef<{ id: string; patch: StylePatch; timer?: ReturnType<typeof setTimeout>; writing: number }>({ id: "", patch: {}, writing: 0 });
  /** Only the latest question's answer lands: a slow one must not bring back the style left behind. */
  const asked = useRef(0);
  const certified = doc?.kind === "certified";

  const request = <T,>(command: Parameters<Client["request"]>[0]) => client.request<T>(command);
  const fail = (e: unknown) => setError(String(e).replace(/^Error: /, ""));
  const refetch = async (id: string) => {
    const turn = ++asked.current;
    const [next, kept] = await Promise.all([
      request<StyleDoc | null>({ method: "style.get", id }),
      request<StyleVersionSummary[]>({ method: "style.history", id }),
    ]);
    if (turn !== asked.current) return;
    setDoc(next);
    setHistory(kept);
  };

  useEffect(() => {
    store.load();
    void store.refresh();
  }, [store]);
  useEffect(() => {
    void refetch(activeId).catch(fail);
    setError("");
  }, [activeId]);
  // The tiles draw each style's own values: fetched once per revision.
  const revisions = styles.map((s) => `${s.id}:${s.revision}`).join();
  useEffect(() => {
    void Promise.all(styles.map((s) => request<StyleDoc | null>({ method: "style.get", id: s.id }))).then((docs) =>
      setPreviews(Object.fromEntries(docs.filter((d): d is StyleDoc => !!d).map((d) => [d.id, d]))),
    );
  }, [revisions]);
  // An agent's change shows while the page is open; the person's own are already here.
  useEffect(() => {
    const listener = (push: { type: string; id?: string; by?: { kind: string } }) => {
      if (push.type !== "style" || push.id !== activeId) return;
      if (pending.current.writing || pending.current.timer) return;
      void refetch(activeId).catch(fail);
    };
    client.pushes.add(listener as never);
    return () => void client.pushes.delete(listener as never);
  }, [client, activeId]);
  useEffect(
    () => () => {
      // Leaving with a slider just moved: write it, and let the window follow the core again.
      flush();
      store.release();
    },
    [activeId],
  );

  const flush = () => {
    const state = pending.current;
    clearTimeout(state.timer);
    state.timer = undefined;
    const patch = state.patch,
      id = state.id;
    if (!Object.keys(patch).length) return;
    state.patch = {};
    state.writing++;
    void request({ method: "style.update", id, patch })
      .then(() => request<StyleVersionSummary[]>({ method: "style.history", id }))
      .then((kept) => {
        if (id === pending.current.id) setHistory(kept);
      })
      .catch(fail)
      .finally(() => {
        state.writing--;
        // All written: the window goes back to following the core (a restore, an agent).
        if (!state.writing && !state.timer) store.release();
      });
  };
  /** A change: on the page and the window at once, in the core a moment later. */
  const change = (patch: StylePatch) => {
    if (!doc || certified) return;
    const next = applyStylePatch(doc, patch);
    setDoc(next);
    store.hold(next);
    const state = pending.current;
    if (state.id !== doc.id) flush();
    state.id = doc.id;
    state.patch = mergePatch(state.patch, patch);
    clearTimeout(state.timer);
    state.timer = setTimeout(flush, 350);
  };

  const parent = doc ? (doc.basedOn && previews[doc.basedOn]) || flatStyle() : flatStyle();
  return {
    styles,
    activeId,
    botLight,
    mode,
    conversations,
    doc,
    previews,
    history,
    certified,
    parent,
    warnings: doc ? styleWarnings(doc) : [],
    materials: doc ? styleMaterials(doc, mode) : null,
    differences: doc ? styleDifferences(doc, parent) : [],
    error,
    part,
    setPart,
    /** The name of the copy being made, its dialog open; null with none. */
    naming,
    setNaming,
    removing,
    setRemoving,
    change,
    setMaterial: (id: StyleMaterialId, value: MaterialChange) => change(mode === "light" ? { light: { [id]: value } } : { materials: { [id]: value } }),
    activate: (id: string) => void store.activate(id).catch(fail),
    duplicate: (name: string) =>
      void (async () => {
        const made = await request<StyleDoc>({ method: "style.create", from: activeId, name });
        setNaming(null);
        await store.activate(made.id);
        await store.refresh();
      })().catch(fail),
    remove: () => {
      if (!doc) return;
      setRemoving(false);
      void request({ method: "style.delete", id: doc.id })
        .then(() => store.refresh())
        .catch(fail);
    },
    restore: (revision: number) =>
      doc &&
      void request({ method: "style.revert", id: doc.id, revision })
        .then(() => refetch(doc.id))
        .catch(fail),
    nameVersion: (revision: number, note: string) =>
      doc &&
      void request({ method: "style.name", id: doc.id, revision, note })
        .then(() => refetch(doc.id))
        .catch(fail),
  };
}
export type StyleEditor = ReturnType<typeof useStyleEditor>;

/**
 * Aspetto › Stile: the styles to pick, what can be done with the one in use, its shapes, the way
 * into what it is made of (`onOpenEditor`), what it differs in and its versions. The Bots' light is
 * with the Bots now: a line here goes there.
 */
export function StylePane({ editor, onAskAgent, onOpenEditor }: { editor: StyleEditor; onAskAgent?: ((request: string) => void) | undefined; onOpenEditor: () => void }) {
  const t = useT();
  const nav = useSettingsNav();
  const { doc, styles, activeId, previews, mode, certified, parent, warnings, differences, history, error, change, setNaming } = editor;
  const tile = (s: StyleSummary) => (
    <button key={s.id} type="button" role="radio" aria-checked={s.id === activeId} className="st-theme st-style-tile" onClick={() => editor.activate(s.id)}>
      <StyleArt doc={previews[s.id]} mode={mode} />
      <span className="st-theme-label">
        {s.kind === "certified" && <Icon name="lock" className="st-style-seal" />}
        <span>{s.name}</span>
      </span>
    </button>
  );
  const copyName = t("settings.style.copyName", { name: doc?.name ?? t("settings.style.title") });
  return (
    <>
      <Group title={t("settings.style.title")} description={t("settings.style.description")}>
        <div className="st-row st-style-row" data-setting="styles">
          <div className="st-style-tiles" role="radiogroup" aria-label={t("settings.style.title")}>
            {styles.filter((s) => s.kind === "certified").map(tile)}
            <span className="st-style-rule" aria-hidden="true" />
            {styles.filter((s) => s.kind === "custom").map(tile)}
            <button type="button" className="st-theme st-style-tile" onClick={() => setNaming(copyName)}>
              <span className="st-theme-preview st-style-new" aria-hidden="true">
                <Icon name="stPlus" />
              </span>
              <span className="st-theme-label">{t("settings.style.new")}</span>
            </button>
          </div>
        </div>
        {doc && (
          <Row
            id="style-customize"
            title={certified ? t("settings.style.customize") : t("settings.style.thisStyle")}
            description={certified ? t("settings.style.certifiedDescription") : t("settings.style.customDescription", { parent: parent.name })}
            control={
              <div className="st-style-edit">
                <Button variant={certified ? "primary" : "secondary"} onClick={() => setNaming(copyName)}>
                  {t("settings.style.duplicate")}
                </Button>
                {onAskAgent && (
                  <Button
                    onClick={() =>
                      onAskAgent(
                        certified
                          ? t("settings.style.askCertified", { name: doc.name })
                          : t("settings.style.askCustom", { name: doc.name, id: doc.id }),
                      )
                    }
                  >
                    {t("settings.style.askAgent")}
                  </Button>
                )}
                {!certified && <Button variant="ghost" icon="stTrash" aria-label={t("common.delete")} title={t("common.delete")} onClick={() => editor.setRemoving(true)} />}
              </div>
            }
          />
        )}
        {(error || warnings.length > 0) && (
          <Row title={t("settings.style.warning.title")}>
            <div className="st-style-alerts" role="alert">
              {error && <span>{error}</span>}
              {warnings.map((w) => (
                <span key={`${w.mode}${w.material}${w.component ?? ""}`}>
                  {w.mode === "light" ? t("settings.style.warning.lightTheme", { message: warningText(w) }) : warningText(w)}
                </span>
              ))}
            </div>
          </Row>
        )}
        <Row
          id="bot-light-link"
          leading={<Icon name="stBots" />}
          title={t("settings.style.botLight.title")}
          description={t("settings.style.botLight.description")}
          onClick={() => nav.navigate("bots/bot-light")}
          control={
            <>
              {t("settings.style.botLight.link")}
              <Icon name="stChevronRight" />
            </>
          }
        />
      </Group>

      {doc && !certified && (
        <Group title={t("settings.style.shapes.title")} description={t("settings.style.shapes.description")}>
          <div className="st-row st-choices-row st-shape">
            <div className="st-shape-name">{t("settings.style.field.selection")}</div>
            <Choices
              label={t("settings.style.field.selection")}
              className="st-shape-choices"
              value={doc.shapes.selection}
              options={[
                { id: "veil", label: t("settings.style.word.veil"), hint: t("settings.style.hint.veil"), art: shapeArt(doc, mode, { selection: "veil" }, <SelectionArt />) },
                { id: "fill", label: t("settings.style.word.fill"), hint: t("settings.style.hint.fill"), art: shapeArt(doc, mode, { selection: "fill" }, <SelectionArt />) },
                { id: "line", label: t("settings.style.word.line"), hint: t("settings.style.hint.line"), art: shapeArt(doc, mode, { selection: "line" }, <SelectionArt />) },
              ]}
              onChange={(selection) => change({ shapes: { selection } })}
            />
          </div>
          <div className="st-row st-choices-row st-shape">
            <div className="st-shape-name">{t("settings.style.field.run")}</div>
            <Choices
              label={t("settings.style.field.run")}
              className="is-two st-shape-choices"
              value={doc.shapes.run}
              options={[
                { id: "separate", label: t("settings.style.word.separate"), art: shapeArt(doc, mode, { run: "separate" }, <RunArt />) },
                { id: "joined", label: t("settings.style.word.joined"), art: shapeArt(doc, mode, { run: "joined" }, <RunArt />) },
              ]}
              onChange={(run) => change({ shapes: { run } })}
            />
          </div>
          <div className="st-row st-choices-row st-shape">
            <div className="st-shape-name">{t("settings.style.field.corners")}</div>
            <Choices
              label={t("settings.style.field.corners")}
              className="is-two st-shape-choices"
              value={doc.shapes.corners}
              options={[
                { id: "round", label: t("settings.style.word.round"), art: shapeArt(doc, mode, { corners: "round" }, <CornersArt />) },
                { id: "squircle", label: t("settings.style.word.squircle"), art: shapeArt(doc, mode, { corners: "squircle" }, <CornersArt />) },
              ]}
              onChange={(corners) => change({ shapes: { corners } })}
            />
          </div>
          <div className="st-row st-choices-row st-shape">
            <div className="st-shape-name">{t("settings.style.field.views")}</div>
            <Choices
              label={t("settings.style.field.views")}
              className="is-two st-shape-choices"
              value={doc.shapes.views}
              options={[
                { id: "pill", label: t("settings.style.word.pill"), art: shapeArt(doc, mode, { views: "pill" }, <ViewsArt />) },
                { id: "titles", label: t("settings.style.word.titles"), art: shapeArt(doc, mode, { views: "titles" }, <ViewsArt />) },
              ]}
              onChange={(views) => change({ shapes: { views } })}
            />
          </div>
        </Group>
      )}

      {doc && !certified && (
        <Group>
          <Row
            id="style-editor"
            title={t("settings.style.makeup.title")}
            description={t("settings.style.makeup.description")}
            onClick={onOpenEditor}
            control={<Icon name="stChevronRight" />}
          />
        </Group>
      )}

      {differences.length > 0 && (
        <Advanced title={t("settings.style.differences.title", { parent: parent.name })} hint={t("settings.style.differences.hint")}>
          <Differences differences={differences} />
        </Advanced>
      )}

      {doc && !certified && (
        <Advanced title={t("settings.style.versions.title")} hint={tPlural("settings.style.versions.hint", history.length)}>
          <div className="st-card" data-setting="style-history">
            {history.map((version, i) => (
              <VersionRow key={version.revision} version={version} current={i === 0} onRestore={() => editor.restore(version.revision)} onName={(note) => editor.nameVersion(version.revision, note)} />
            ))}
          </div>
        </Advanced>
      )}
    </>
  );
}

/**
 * What a custom style is made of, in a view of its own: the seven materials (the values of the
 * theme on screen), the families made of them, the components that differ from their family.
 */
export function StyleMakeup({ editor }: { editor: StyleEditor }) {
  const t = useT();
  const { doc, materials, mode, change } = editor;
  const [shown, setShown] = useState<StyleMaterialId>("sheet");
  if (!doc || !materials || editor.certified) return null;
  return (
    <>
      <Group title={t("settings.style.materials.title")} description={t(mode === "light" ? "settings.style.materials.descriptionLight" : "settings.style.materials.description")}>
        <div className="st-row st-materials" role="radiogroup" aria-label={t("settings.style.field.material")}>
          {STYLE_MATERIAL_IDS.map((id) => (
            <button key={id} type="button" role="radio" aria-checked={shown === id} className="st-material" onClick={() => setShown(id)}>
              <span className="st-material-art" style={{ background: materials.page.fill.top }}>
                <i className={`is-${id}`} style={materialSurface(materials[id])} />
              </span>
              <span className="st-material-name">{materialLabel(id)}</span>
            </button>
          ))}
        </div>
        <div className="st-row st-material-about">{materialAbout(shown)}</div>
        <MaterialFields key={shown} id={shown} value={materials[shown]} onChange={(value) => editor.setMaterial(shown, value)} />
      </Group>
      <Group title={t("settings.style.families.title")} description={t("settings.style.families.description")}>
        {STYLE_FAMILY_IDS.map((id) => (
          <FamilyRow key={id} id={id} doc={doc} onChange={change} />
        ))}
      </Group>
      <Group title={t("settings.style.exceptions.title")} description={t("settings.style.exceptions.description")}>
        {STYLE_COMPONENT_IDS.map((id) => (
          <ExceptionRow key={id} id={id} doc={doc} mode={mode} onChange={change} />
        ))}
      </Group>
    </>
  );
}

/** The sub-modals of a style: the name of a copy, and the question before one is deleted. */
export function StyleDialogs({ editor }: { editor: StyleEditor }) {
  const t = useT();
  const { doc, naming, setNaming, removing, setRemoving } = editor;
  if (!doc) return null;
  return (
    <>
      {naming !== null && (
        <Dialog
          title={t("settings.style.newDialog.title")}
          description={t("settings.style.newDialog.description", { name: doc.name })}
          onCancel={() => setNaming(null)}
          onSubmit={() => editor.duplicate(naming.trim())}
          actions={
            <>
              <Button onClick={() => setNaming(null)}>{t("common.cancel")}</Button>
              <Button variant="primary" type="submit" disabled={!naming.trim()}>
                {t("settings.style.newDialog.create")}
              </Button>
            </>
          }
        >
          <Field label={t("settings.style.newDialog.name")}>
            <input autoFocus className="st-input" maxLength={60} value={naming} onChange={(e) => setNaming(e.target.value)} />
          </Field>
        </Dialog>
      )}
      {removing && (
        <Dialog
          title={t("settings.style.removeDialog.title", { name: doc.name })}
          description={t("settings.style.removeDialog.description")}
          onCancel={() => setRemoving(false)}
          onSubmit={editor.remove}
          actions={
            <>
              <Button onClick={() => setRemoving(false)}>{t("common.cancel")}</Button>
              <Button variant="danger" type="submit">
                {t("common.delete")}
              </Button>
            </>
          }
        />
      )}
    </>
  );
}

/** The name of the view that shows what a style is made of (`useSettingsNav().subView`). */
export const STYLE_MAKEUP_VIEW = "stile-materiali";

/**
 * Stili as a page of its own: the window to click, the bar over it, and the «Stile» lines under
 * them. The modal shows a style inside Aspetto (AppearanceSettings.tsx), which is what mounts on
 * every tab once the table of panels names it; this stays for what still opens Stili alone.
 */
export function StyleSettings({ client, onAskAgent }: { client: Client; onAskAgent?: (request: string) => void }) {
  const t = useT();
  const editor = useStyleEditor(client),
    nav = useSettingsNav();
  // Outside the modal nobody keeps the view: it is kept here.
  const [open, setOpen] = useState(false);
  const makeup = nav.section ? nav.subView === STYLE_MAKEUP_VIEW : open;
  const show = (on: boolean) => (nav.section ? nav.setSubView(on ? STYLE_MAKEUP_VIEW : null) : setOpen(on));
  const { doc } = editor;
  return (
    <Page title={t("settings.style.pageTitle")}>
      {doc && makeup && !editor.certified && (
        <>
          <SubViewHeader title={t("settings.style.makeup.title")} section={t("settings.style.pageTitle")} onBack={() => show(false)} />
          <StyleMakeup editor={editor} />
        </>
      )}
      {doc && !(makeup && !editor.certified) && (
        <>
          <section className="st-hero">
            <StyleWindow doc={doc} mode={editor.mode} conversations={editor.conversations} botLight={editor.botLight} part={editor.part} onPart={editor.setPart}>
              <div className="st-partbar" role="group" aria-label={STYLE_PARTS[editor.part]}>
                <span className="st-partbar-name">{STYLE_PARTS[editor.part]}</span>
                <span className="st-partbar-rule" />
                <StylePartFields doc={doc} part={editor.part} certified={editor.certified} onChange={editor.change} />
              </div>
            </StyleWindow>
          </section>
          <StylePane editor={editor} onAskAgent={onAskAgent} onOpenEditor={() => show(true)} />
        </>
      )}
      <StyleDialogs editor={editor} />
    </Page>
  );
}

/** A style in small, painted from its own materials in this mode: the window, and its composer. */
function StyleArt({ doc, mode }: { doc?: StyleDoc | undefined; mode: "dark" | "light" }) {
  const m = doc && styleMaterials(doc, mode);
  return (
    <span className="st-theme-preview st-style-art" style={m && { background: m.page.fill.top }} aria-hidden="true">
      {m && (
        <>
          <i className="is-side" style={{ background: m.frame.fill.top, borderRightColor: m.line.fill.top }} />
          <span className="is-field" style={materialSurface(m.sheet)}>
            <i className="is-raised" style={materialSurface(m.raised)} />
            <i className="is-well" style={materialSurface(m.well)} />
            <i className="is-pearl" style={materialSurface(m.pearl)} />
          </span>
        </>
      )}
    </span>
  );
}

const shapeArt = (doc: StyleDoc, mode: "dark" | "light", shapes: StylePatch["shapes"], art: ReactNode) => (
  <div className="st-shape-art" style={stylePreviewVars(applyStylePatch(doc, { shapes }), mode) as CSSProperties}>
    {art}
  </div>
);

/** The material as a piece of itself. */
function materialSurface(m: StyleMaterial): CSSProperties {
  const shadows = [
    m.light > 0 && `inset 0 1px 0 rgb(255 255 255 / ${m.light})`,
    m.shade > 0 && `inset 0 1px 3px rgb(0 0 0 / ${m.shade})`,
    m.drop > 0 && `0 8px 14px -7px rgb(0 0 0 / ${Math.min(1, m.drop)})`,
  ].filter(Boolean);
  const layer = (p: StylePaint) => (p.bottom ? stylePaintCss(p) : `linear-gradient(${p.top},${p.top})`);
  return {
    background: m.edge ? `${layer(m.fill)} padding-box,${layer(m.edge)} border-box` : stylePaintCss(m.fill),
    border: m.edge ? "1px solid transparent" : "0",
    boxShadow: shadows.join(",") || "none",
  };
}

/**
 * What the picked part of the window is made of, for the bar over it: in words for a certified
 * style, as its controls for the person's own.
 */
export function StylePartFields({ doc, part, certified, onChange }: { doc: StyleDoc; part: StylePart; certified: boolean; onChange: (patch: StylePatch) => void }) {
  if (part === "row")
    return certified ? (
      <span className="st-partbar-note">{word(doc.shapes.selection)}</span>
    ) : (
      <Segmented
        label={t("settings.style.field.selection")}
        value={doc.shapes.selection}
        options={[["veil", word("veil")], ["fill", word("fill")], ["line", word("line")]]}
        onChange={(selection) => onChange({ shapes: { selection } })}
      />
    );
  const target = PART_TARGETS[part],
    family = doc.families[target.family],
    exception = target.component ? doc.exceptions[target.component] : undefined,
    material = exception?.material ?? family.material,
    elevation = exception?.elevation ?? family.elevation;
  const set = (next: { material?: StyleMaterialId; elevation?: number }) =>
    onChange(target.component ? { exceptions: { [target.component]: { ...exception, ...next } } } : { families: { [target.family]: next } });
  return certified ? (
    <span className="st-partbar-note">
      {materialLabel(material)}
      {target.height ? ` · ${t("settings.style.elevationN", { n: elevation })}` : ""}
    </span>
  ) : (
    <>
      <Select label={t("settings.style.materialOf", { name: STYLE_PARTS[part] })} value={material} width={190} options={materialOptions()} onChange={(value) => set({ material: value })} />
      {target.height && (
        <>
          <span className="st-partbar-label">{t("settings.style.field.elevation")}</span>
          <div className="st-partbar-slider st-partbar-height">
            <Slider label={t("settings.style.elevationOf", { name: STYLE_PARTS[part] })} value={elevation} min={0} max={5} unit="" onChange={(value) => set({ elevation: value })} />
          </div>
        </>
      )}
    </>
  );
}
/** What each part of the window changes: its own exception where it has one, else its family. */
const PART_TARGETS: Record<Exclude<StylePart, "row">, { family: StyleFamilyId; component?: StyleComponentId; height: boolean }> = {
  sidebar: { family: "frame", component: "sidebar", height: false },
  composer: { family: "panel", component: "composer", height: true },
  message: { family: "card", component: "message", height: true },
  events: { family: "card", component: "events", height: true },
  turn: { family: "card", component: "turn", height: true },
  menu: { family: "panel", component: "menu", height: true },
  tabs: { family: "tab", height: true },
};

const materialOptions = (): SelectOption<StyleMaterialId>[] => STYLE_MATERIAL_IDS.map((id) => ({ value: id, label: materialLabel(id) }));
const elevationOptions = (): SelectOption<string>[] =>
  [0, 1, 2, 3, 4, 5].map((n) => ({
    value: String(n),
    label: n ? t("settings.style.elevationN", { n }) : t("settings.style.flush"),
  }));
const radiusOptions = (): SelectOption<string>[] => [
  { value: "own", label: t("settings.style.ownCorners") },
  ...[6, 10, 14, 18, 24, 30].map((n) => ({ value: String(n), label: `${n} px` })),
];

/** Later changes win; a part of a material given twice keeps both. */
function mergePatch(a: StylePatch, b: StylePatch): StylePatch {
  const out: Record<string, unknown> = { ...a };
  for (const [key, value] of Object.entries(b)) {
    const before = out[key];
    if (value && typeof value === "object" && before && typeof before === "object") {
      const merged: Record<string, unknown> = { ...before };
      for (const [k, v] of Object.entries(value)) {
        const old = merged[k];
        merged[k] = v && old && typeof v === "object" && typeof old === "object" ? { ...old, ...v } : v;
      }
      out[key] = merged;
    } else out[key] = value;
  }
  return out as StylePatch;
}

function FamilyRow({ id, doc, onChange }: { id: StyleFamilyId; doc: StyleDoc; onChange: (patch: StylePatch) => void }) {
  const family = doc.families[id],
    label = familyLabel(id);
  return (
    <Row
      title={label}
      description={familyMembers(id)}
      control={
        <div className="st-style-grid">
          <Select
            label={t("settings.style.materialOf", { name: label })}
            value={family.material}
            options={materialOptions()}
            onChange={(material) => onChange({ families: { [id]: { material } } })}
          />
          {["field", "selected", "button", "primary", "divider", "frame"].includes(id) ? (
            <span />
          ) : (
            <Select
              label={t("settings.style.elevationOf", { name: label })}
              value={String(family.elevation)}
              options={elevationOptions()}
              onChange={(value) => onChange({ families: { [id]: { elevation: Number(value) } } })}
            />
          )}
          {["selected", "divider", "frame", "field"].includes(id) ? (
            <span />
          ) : (
            <Select
              label={t("settings.style.cornersOf", { name: label })}
              value={family.radius === undefined ? "own" : String(family.radius)}
              options={radiusOptions()}
              onChange={(value) => onChange({ families: { [id]: { radius: value === "own" ? null : Number(value) } } })}
            />
          )}
        </div>
      }
    />
  );
}

function ExceptionRow({ id, doc, mode, onChange }: { id: StyleComponentId; doc: StyleDoc; mode: "dark" | "light"; onChange: (patch: StylePatch) => void }) {
  const exception = doc.exceptions[id],
    family = STYLE_COMPONENTS[id].family,
    label = componentLabel(id),
    own = exceptionPaint(exception, "fill", mode);
  const put = (change: Record<string, unknown>) => onChange({ exceptions: { [id]: change } } as StylePatch);
  /** The colour of the theme on screen: the other one keeps its own. */
  const putFill = (fill: StylePaint) => put(mode === "light" ? { light: { fill } } : { fill });
  return (
    <Row
      title={label}
      description={t("settings.style.familyOf", { family: familyLabel(family) })}
      control={
        <div className="st-style-grid is-exception">
          <Select
            label={t("settings.style.materialOf", { name: label })}
            value={exception?.material ?? "family"}
            options={[{ value: "family", label: t("settings.style.likeFamily") }, ...materialOptions()] as SelectOption<string>[]}
            onChange={(value) => put({ material: value === "family" ? null : value })}
          />
          <Select
            label={t("settings.style.elevationOf", { name: label })}
            value={exception?.elevation === undefined ? "family" : String(exception.elevation)}
            options={[{ value: "family", label: t("settings.style.familyElevation") }, ...elevationOptions()] as SelectOption<string>[]}
            onChange={(value) => put({ elevation: value === "family" ? null : Number(value) })}
          />
          <span className="st-style-own">
            <span>{t("settings.style.ownColour")}</span>
            <Switch
              label={t("settings.style.ownColourOf", { name: label })}
              checked={!!own}
              onChange={(on) => (on ? putFill({ top: mode === "light" ? "#f7f7f7" : "#1d1d1d" }) : put({ fill: null, light: { fill: null } }))}
            />
          </span>
        </div>
      }
    >
      {own && (
        <div className="st-style-own-fill">
          <PaintField label={t("settings.style.ownColour")} value={own} onChange={putFill} />
        </div>
      )}
    </Row>
  );
}

function MaterialFields({
  id,
  value,
  onChange,
}: {
  id: StyleMaterialId;
  value: StyleMaterial;
  onChange: (value: MaterialChange) => void;
}) {
  const fields = FIELDS[id];
  return (
    <>
      <Row title={t("settings.style.field.fill")} description={t(fields.stops === 1 ? "settings.style.fill.single" : "settings.style.fill.gradient")} control={<PaintField label={t("settings.style.field.fill")} value={value.fill} single={fields.stops === 1} onChange={(fill) => onChange({ fill })} />} />
      {fields.edge && (
        <Row
          title={t("settings.style.field.edge")}
          description={t("settings.style.edge.description")}
          control={
            <div className="st-style-values is-line">
              {value.edge && <PaintField label={t("settings.style.field.edge")} value={value.edge} onChange={(edge) => onChange({ edge })} />}
              <Switch label={t("settings.style.field.edge")} checked={!!value.edge} onChange={(on) => onChange({ edge: on ? { top: "#303030" } : null })} />
            </div>
          }
        />
      )}
      {fields.light && <AmountRow title={t("settings.style.field.light")} description={t("settings.style.light.description")} value={value.light} max={0.5} shown="share" onChange={(light) => onChange({ light })} />}
      {fields.shade && <AmountRow title={t("settings.style.field.shade")} description={t("settings.style.shade.description")} value={value.shade} max={1} shown="share" onChange={(shade) => onChange({ shade })} />}
      {fields.drop && <AmountRow title={t("settings.style.field.drop")} description={t("settings.style.drop.description")} value={value.drop} max={1.5} shown="share" onChange={(drop) => onChange({ drop })} />}
      {fields.ink && <Row title={t("settings.style.field.ink")} description={t("settings.style.ink.description")} control={<ColourField label={t("settings.style.field.ink")} value={value.ink ?? "#262626"} onChange={(ink) => onChange({ ink })} />} />}
    </>
  );
}

/** A slider in a row: a share of the way across, or the value with its unit. */
function AmountRow({
  title,
  description,
  value,
  min = 0,
  max,
  shown,
  unit = "",
  onChange,
}: {
  title: string;
  description: string;
  value: number;
  min?: number;
  max: number;
  shown?: "share";
  unit?: string;
  onChange: (value: number) => void;
}) {
  const share = shown === "share";
  return (
    <Row
      title={title}
      description={description}
      control={
        <div className="st-style-slider">
          <Slider
            label={title}
            value={share ? Math.round(((value - min) / (max - min)) * 100) : value}
            min={share ? 0 : min}
            max={share ? 100 : max}
            unit={share ? "%" : unit}
            onChange={(n) => onChange(share ? min + (n / 100) * (max - min) : n)}
          />
        </div>
      }
    />
  );
}

/** One colour, or a vertical gradient of two or three. */
function PaintField({
  label,
  value,
  single,
  onChange,
}: {
  label: string;
  value: StylePaint;
  /** Only ever one colour. */
  single?: boolean;
  onChange: (value: StylePaint) => void;
}) {
  const stops = value.middle ? "3" : value.bottom ? "2" : "1";
  return (
    <span className="st-style-values is-line">
      <ColourField label={t("settings.style.paint.top", { label })} value={value.top} onChange={(top) => onChange({ ...value, top })} />
      {value.middle && <ColourField label={t("settings.style.paint.middle", { label })} value={value.middle} onChange={(middle) => onChange({ ...value, middle })} />}
      {value.bottom && <ColourField label={t("settings.style.paint.bottom", { label })} value={value.bottom} onChange={(bottom) => onChange({ ...value, bottom })} />}
      {!single && (
        <Segmented
          label={t("settings.style.paint.stops", { label })}
          value={stops}
          options={[["1", t("settings.style.paint.one")], ["2", t("settings.style.paint.two")], ["3", t("settings.style.paint.three")]]}
          onChange={(next) => {
            const bottom = value.bottom ?? value.top;
            onChange(
              next === "1"
                ? { top: value.top }
                : next === "2"
                  ? { top: value.top, bottom }
                  : { top: value.top, middle: value.middle ?? value.top, at: value.at ?? 50, bottom },
            );
          }}
        />
      )}
    </span>
  );
}

/** The Mac's colour panel for the colour, the text for what it cannot do: transparency, a pasted hex. */
function ColourField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  useHolding({ kind: "colour", typed: text, saved: value });
  const valid = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(text);
  return (
    <span className="st-color st-style-color">
      <label className="st-color-swatch" style={{ background: value }}>
        <input type="color" aria-label={label} value={value.slice(0, 7)} onChange={(e) => onChange(e.target.value + value.slice(7))} />
      </label>
      <input
        className="st-color-hex"
        aria-label={t("settings.style.colourValue", { label })}
        aria-invalid={!valid}
        spellCheck={false}
        maxLength={9}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          if (/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(e.target.value)) onChange(e.target.value.toLowerCase());
        }}
        onBlur={() => setText(value)}
      />
    </span>
  );
}

const isPaint = (value: unknown): value is StylePaint => !!value && typeof value === "object" && "top" in value;
const WORD_IDS = ["separate", "joined", "round", "squircle", "fill", "veil", "line", "pill", "titles"] as const;
const isWord = (value: string): value is (typeof WORD_IDS)[number] => (WORD_IDS as readonly string[]).includes(value);
/** A shape's value in words. */
const word = (value: (typeof WORD_IDS)[number]) => t(`settings.style.word.${value}`);
function Paint({ value }: { value: StylePaint }) {
  return (
    <span className="st-style-paint">
      <i className="st-swatch" style={{ background: stylePaintCss(value) }} />
      <span>{[value.top, value.middle, value.bottom].filter(Boolean).join(" · ")}</span>
    </span>
  );
}
function Value({ value, field }: { value: unknown; field: string }) {
  if (value === undefined || value === null) return <span>{t("settings.style.none")}</span>;
  if (isPaint(value)) return <Paint value={value} />;
  // An exception: what it overrides, in the same words as everywhere else.
  if (typeof value === "object")
    return (
      <>
        {Object.entries(value).map(([key, part]) => (
          <span key={key} className="st-style-diff-part">
            {fieldLabel(key)}: <Value value={part} field={key} />
          </span>
        ))}
      </>
    );
  if (typeof value === "string" && isWord(value)) return <span>{word(value)}</span>;
  if (typeof value === "string" && STYLE_MATERIALS[value as StyleMaterialId]) return <span>{materialLabel(value as StyleMaterialId)}</span>;
  if (field === "radius") return <span>{String(value)} px</span>;
  return <span>{String(value)}</span>;
}
function ownerLabel(d: StyleDifference) {
  if (d.level === "material") return materialLabel(d.id as StyleMaterialId);
  if (d.level === "lightMaterial") return t("settings.style.lightMaterial", { material: materialLabel(d.id as StyleMaterialId) });
  if (d.level === "family") return familyLabel(d.id as StyleFamilyId);
  if (d.level === "exception") return componentLabel(d.id as StyleComponentId);
  if (d.level === "light") return t("settings.style.botLight.title");
  return t("settings.style.shape");
}
/** What a style differs in, by what it belongs to: a value and what it was. */
function Differences({ differences }: { differences: StyleDifference[] }) {
  const owners = new Map<string, StyleDifference[]>();
  for (const d of differences) owners.set(ownerLabel(d), [...(owners.get(ownerLabel(d)) ?? []), d]);
  return (
    <div className="st-card">
      {[...owners].map(([owner, list]) => (
        <Row key={owner} title={owner}>
          <div className="st-style-diff">
            {list.map((d) => (
              <div key={`${d.level}${d.id}${d.field}`} className="st-style-diff-line">
                <span className="st-style-diff-name">{fieldLabel(d.field)}</span>
                <span className="st-style-diff-values">
                  <span className="st-style-diff-from">
                    <Value value={d.from} field={d.field} />
                  </span>
                  <Icon name="forward" className="st-style-diff-arrow" />
                  <span>
                    <Value value={d.to} field={d.field} />
                  </span>
                </span>
              </div>
            ))}
          </div>
        </Row>
      ))}
    </div>
  );
}

function VersionRow({
  version,
  current,
  onRestore,
  onName,
}: {
  version: StyleVersionSummary;
  current: boolean;
  onRestore: () => void;
  onName: (note: string) => void;
}) {
  const t = useT();
  const [naming, setNaming] = useState(false);
  const [text, setText] = useState(version.note);
  useHolding({ kind: "version name", naming, typed: text, saved: version.note });
  return (
    <Row
      title={
        naming ? (
          <input
            autoFocus
            className="st-style-version-input"
            aria-label={t("settings.style.version.name")}
            maxLength={200}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => setNaming(false)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && text.trim()) {
                e.preventDefault();
                onName(text.trim());
                setNaming(false);
              }
              if (e.key === "Escape") {
                e.stopPropagation();
                setNaming(false);
              }
            }}
          />
        ) : (
          version.note
        )
      }
      description={`${WHO(version.by)} · ${WHEN(version.at)}`}
      control={
        <div className="st-style-values st-style-version-actions">
          {!naming && (
            <Button variant="ghost" className="st-style-version-name" onClick={() => setNaming(true)}>
              {t("settings.style.version.giveName")}
            </Button>
          )}
          {current ? <span className="st-style-now">{t("settings.style.version.current")}</span> : <Button onClick={onRestore}>{t("settings.style.version.restore")}</Button>}
        </div>
      }
    />
  );
}

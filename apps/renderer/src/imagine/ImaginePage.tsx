import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import type { Client } from "@cadrega/client";
import type { Attachment, ImagineGeneration, ImagineOutput, ImagineSettings } from "@cadrega/contracts";
import { useCell, Icon } from "../ui";
import { Composer, fillComposer, type ComposerImagine } from "../Composer";
import { intlLocale, useLocale, useT } from "../i18n";
import { mediaActions } from "../media/mediaActions";
import { imagineStore, type ImagineStore, type ImagineView } from "./store";
import { AspectGlyph } from "./ImagineControls";
import { Media, thumbURL } from "./media";
import { ImagineLibrary, libraryIcons } from "./ImagineLibrary";
import { useProviders } from "../providerState";
import { IMAGINE_DEFAULT_MODEL } from "@cadrega/contracts";
import { imageModelLabel, imageModels, imagineModelOf, selectionOf } from "./models";
import "./imagine.css";

/**
 * The Immagini page (docs/immagini.md): Grok Imagine's home, results and viewer,
 * one to one in layout and motion, with Cadrega's composer and colours. Every
 * prompt goes straight to the generator through the core (`imagine.*`), no agent.
 */
export function ImaginePage({ client }: { client: Client }) {
  const store = imagineStore(client);
  const view = useCell(store.view);
  useEffect(() => void store.load(), [store]);
  return (
    <div className="ig-page" data-page={view.page}>
      {view.page === "home" ? (
        <Home client={client} store={store} />
      ) : view.page === "library" ? (
        <Library client={client} store={store} />
      ) : view.page === "results" ? (
        <Results key={view.id} client={client} store={store} id={view.id} />
      ) : (
        <Viewer key={view.id} client={client} store={store} view={view} />
      )}
    </div>
  );
}

/** Velocità makes as many as it can (Automatico); Qualità comes back to a number. */
function settingsChange(store: ImagineStore, change: Partial<ImagineSettings>) {
  const current = store.settings.get();
  // Only Grok makes videos: the picker goes back to it.
  if (change.mode === "video" && current.model.provider !== "grok") change = { ...change, model: IMAGINE_DEFAULT_MODEL };
  if (change.speed === "speed" && current.speed !== "speed") change = { ...change, count: "auto" };
  if (change.speed === "quality" && current.count === "auto") change = { ...change, count: 4 };
  store.setSettings(change);
}

/** View Transitions morph the tile into the stage, as the chat's image viewer does. */
function go(store: ImagineStore, next: ImagineView, from?: Element | null) {
  const swap = () => flushSync(() => store.view.set(next));
  const img = from?.querySelector<HTMLElement>("img, video") ?? null;
  if (!img || typeof document.startViewTransition !== "function" || matchMedia("(prefers-reduced-motion: reduce)").matches) return swap();
  img.style.viewTransitionName = "ig-media";
  const root = document.documentElement;
  root.classList.add("ig-morph");
  const transition = document.startViewTransition(() => {
    img.style.viewTransitionName = "";
    swap();
  });
  transition.finished.finally(() => {
    img.style.viewTransitionName = "";
    root.classList.remove("ig-morph");
  });
}

/** Our model picker on the image models of the accounts in Settings. */
function useImageModels(client: Client, settings: ImagineSettings, onSettings: (change: Partial<ImagineSettings>) => void) {
  const locale = useLocale();
  const { entries } = useProviders(client);
  const models = useMemo(() => imageModels(entries), [entries, locale]);
  return {
    models,
    selection: selectionOf(settings.model),
    modelLabel: imageModelLabel(settings.model),
    onModel: (s: Parameters<ComposerImagine["onModel"]>[0]) => {
      const model = imagineModelOf(s);
      onSettings(model.provider === "codex" && settings.mode === "video" ? { model, mode: "image" } : { model });
    },
  };
}

/**
 * Immagini's composer for a prompt that lives elsewhere: an Immagine block of a
 * Spazio page (spazio/MediaBlocks.tsx), with the same models, settings and
 * controls as this page.
 */
export function useImagineComposer(
  client: Client,
  options: Pick<ComposerImagine, "draftKey" | "placeholder" | "onGenerate" | "compact" | "variant">,
): ComposerImagine {
  const store = imagineStore(client);
  const settings = useCell(store.settings);
  const onSettings = (change: Partial<ImagineSettings>) => settingsChange(store, change);
  return { settings, onSettings, ...useImageModels(client, settings, onSettings), ...options };
}

function usePageComposer(client: Client, store: ImagineStore): ComposerImagine {
  const t = useT();
  const settings = useCell(store.settings);
  const onSettings = (change: Partial<ImagineSettings>) => settingsChange(store, change);
  return {
    settings,
    onSettings,
    ...useImageModels(client, settings, onSettings),
    draftKey: "home",
    placeholder: t("imagine.page.placeholder"),
    onGenerate: async (prompt, files) => {
      const g = await store.generate({ prompt, settings: store.settings.get(), sources: files.map((f) => f.id) });
      // From images there is one result: it is made where it will be seen,
      // over the image it starts from, as the viewer's own edits are.
      store.view.set(files.length ? { page: "viewer", id: g.id, outputId: "", from: "home" } : { page: "results", id: g.id });
    },
  };
}

function Library({ client, store }: { client: Client; store: ImagineStore }) {
  const imagine = usePageComposer(client, store);
  return <ImagineLibrary client={client} store={store} composer={<Composer client={client} cwd="" onCreated={async () => {}} imagine={imagine} />} />;
}

function Home({ client, store }: { client: Client; store: ImagineStore }) {
  const t = useT();
  const generations = useCell(store.generations);
  const imagine = usePageComposer(client, store);
  const tiles = useMemo(
    () => generations.flatMap((g) => g.outputs.map((o) => ({ g, o }))).slice(0, 120),
    [generations],
  );
  return (
    <div className="ig-home">
      <div className="ig-home-column">
        <Composer client={client} cwd="" onCreated={async () => {}} imagine={imagine} />
        {tiles.length > 0 && (
          <Masonry
            items={tiles}
            columns={3}
            render={({ g, o }) => (
              <button
                type="button"
                className="ig-gallery-tile"
                key={o.id}
                style={{ aspectRatio: ratioOf(o, g) }}
                onClick={(e) => go(store, { page: "viewer", id: g.id, outputId: o.id, from: "home" }, e.currentTarget)}
              >
                <Media client={client} output={o} />
                <span className="ig-tile-caption">
                  <span>{g.prompt || t("imagine.noPrompt")}</span>
                </span>
              </button>
            )}
          />
        )}
      </div>
    </div>
  );
}

/** Columns filled shortest first, as grok.com lays its feed out. */
function Masonry<T>({ items, columns, render }: { items: T[]; columns: number; render: (item: T) => React.ReactNode }) {
  const lanes: T[][] = Array.from({ length: columns }, () => []);
  items.forEach((item, i) => lanes[i % columns]!.push(item));
  return (
    <div className="ig-masonry" style={{ "--ig-columns": columns } as CSSProperties}>
      {lanes.map((lane, i) => (
        <div className="ig-masonry-lane" key={i}>
          {lane.map(render)}
        </div>
      ))}
    </div>
  );
}

function ratioOf(o: ImagineOutput | undefined, g: ImagineGeneration) {
  if (o?.width && o.height) return `${o.width} / ${o.height}`;
  const aspect = g.settings.mode === "video" ? g.settings.videoAspect : g.settings.imageAspect;
  if (aspect === "auto") return "2 / 3";
  const [w, h] = aspect.split(":");
  return `${w} / ${h}`;
}

/** How far along a running generation is, drawn from what this model usually takes:
 * Grok's own page shows a percentage the API does not send. */
export function useProgress(g: ImagineGeneration | undefined) {
  const [now, setNow] = useState(() => Date.now());
  const running = g?.status === "running";
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [running]);
  if (!g) return 0;
  if (!running) return 1;
  const t = (now - g.createdAt) / Math.max(1000, g.etaMs);
  return Math.min(0.97, 1 - Math.exp(-1.6 * t));
}

function Results({ client, store, id }: { client: Client; store: ImagineStore; id: string }) {
  const t = useT();
  const generations = useCell(store.generations);
  const g = generations.find((x) => x.id === id);
  // What was already there when the page opened is shown at once.
  const known = useRef(new Set(g?.outputs.map((o) => o.id)));
  const imagine = usePageComposer(client, store);
  const progress = useProgress(g);
  if (!g) return <div className="ig-empty">{t("imagine.results.notFound")}</div>;
  // Always Grok's four columns: two images take half the row, not all of it.
  const columns = 4;
  const slots: (ImagineOutput | null)[] = [
    ...g.outputs,
    ...Array.from({ length: g.status === "running" ? Math.max(0, g.expected - g.outputs.length) : 0 }, () => null),
  ];
  return (
    <div className="ig-results">
      <header className="ig-results-head">
        <button type="button" className="ig-back" onClick={() => store.view.set({ page: "home" })}>
          <Icon name="back" />
          <span>{t("imagine.page.title")}</span>
        </button>
      </header>
      <div className="ig-results-scroll">
        <div className="ig-results-prompt">
          <span className="ig-prompt-chip" title={g.prompt}>{g.prompt || t("imagine.noPrompt")}</span>
          {g.status === "running" && (
            <button type="button" className="ig-text-button" onClick={() => void store.cancel(g.id)}>
              {t("common.cancel")}
            </button>
          )}
        </div>
        {g.status === "failed" && <div className="ig-error">{g.error ?? t("imagine.results.failed")}</div>}
        {g.status === "done" && g.error && <div className="ig-error is-soft">{g.error}</div>}
        <div className="ig-grid" style={{ "--ig-columns": columns } as CSSProperties}>
          {slots.map((o, i) =>
            o ? (
              <button
                type="button"
                key={o.id}
                className="ig-grid-tile"
                style={{ aspectRatio: ratioOf(o, g) }}
                onClick={(e) => go(store, { page: "viewer", id: g.id, outputId: o.id, from: "results" }, e.currentTarget)}
              >
                {known.current.has(o.id) ? (
                  <Media client={client} output={o} />
                ) : (
                  <Arriving>
                    <Media client={client} output={o} />
                  </Arriving>
                )}
                {o.type.startsWith("video/") && <span className="ig-play" aria-hidden="true" />}
              </button>
            ) : (
              <div key={`slot-${i}`} className="ig-grid-tile is-waiting" style={{ aspectRatio: ratioOf(undefined, g) }}>
                <Making progress={progress} />
              </div>
            ),
          )}
        </div>
      </div>
      <div className="ig-floating-composer">
        <Composer client={client} cwd="" onCreated={async () => {}} imagine={imagine} />
      </div>
    </div>
  );
}

/** Animated film grain on the dark tile while the image is on its way. */

/** An output that just came: from a blurred, grainy preview to sharp, as Grok's
 * stream ends. One that was already there is shown at once. */
function Arriving({ children }: { children: React.ReactNode }) {
  const box = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const media = el.querySelector("img, video");
    const reveal = () => requestAnimationFrame(() => el.classList.add("is-in"));
    if (media instanceof HTMLImageElement && !media.complete) media.addEventListener("load", reveal, { once: true });
    else reveal();
  }, []);
  return (
    <span ref={box} className="ig-arriving">
      {children}
    </span>
  );
}

// ——— Viewer ———

type Zoom = { scale: number; x: number; y: number };
const STEPS = [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500];

function Viewer({ client, store, view }: { client: Client; store: ImagineStore; view: Extract<ImagineView, { page: "viewer" }> }) {
  const t = useT();
  const generations = useCell(store.generations);
  const g = generations.find((x) => x.id === view.id);
  const output = g?.outputs.find((o) => o.id === view.outputId) ?? g?.outputs[0];
  const [panel, setPanel] = useState(() => localStorage.getItem("cadrega.imagine.panel") !== "0");
  const [zoom, setZoom] = useState<Zoom>({ scale: 1, x: 0, y: 0 });
  const [animate, setAnimate] = useState(false);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const stage = useRef<HTMLDivElement>(null);
  const media = useRef<HTMLDivElement>(null);
  const [edit, setEdit] = useState<ImagineSettings>(() => ({ ...store.settings.get(), mode: "image", editAspect: "auto" }));
  const onEdit = (change: Partial<ImagineSettings>) =>
    setEdit((s) => ({ ...s, ...change, ...(change.mode === "video" && s.model.provider !== "grok" ? { model: IMAGINE_DEFAULT_MODEL } : {}) }));
  const editModels = useImageModels(client, edit, onEdit);
  // Started from attached images and still running: the first one is on the stage.
  const source = !output && g?.status === "running" ? g.sources[0] : undefined;
  const [natural, setNatural] = useState<number | null>(null);
  // The edit that is running from this image: the stage shows it being made.
  const pending = generations.find(
    (x) => x.status === "running" && x.parentId === g?.id && (!x.parentOutputId || x.parentOutputId === output?.id),
  );
  const lineage = g && output ? store.lineage(g.id, output.id) : [];
  const root = lineage[0]?.generation;
  const uploads = root && !root.parentId ? root.sources.filter((id) => !generations.some((x) => x.outputs.some((o) => o.id === id))) : [];
  const back = () =>
    store.view.set(view.from === "results" && g ? { page: "results", id: g.id } : view.from === "library" ? { page: "library" } : { page: "home" });
  const library = useCell(store.library);

  // Once the edit lands, the viewer moves to what it made.
  const watching = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (pending) watching.current = pending.id;
  }, [pending?.id]);
  useEffect(() => {
    const id = watching.current;
    if (!id) return;
    const done = generations.find((x) => x.id === id);
    if (done && done.status !== "running") {
      watching.current = undefined;
      if (done.outputs[0]) store.view.set({ page: "viewer", id: done.id, outputId: done.outputs[0].id, from: view.from });
    }
  }, [generations]);

  // The image fitted in the stage, so the making overlay covers it exactly.
  const ratio = output?.width && output.height ? output.width / output.height : (natural ?? ratioNumber(g));
  useLayoutEffect(() => {
    const area = stage.current;
    if (!area) return;
    const measure = () => {
      const w = area.clientWidth, h = area.clientHeight;
      const width = Math.min(w, h * ratio);
      setBox({ width: Math.floor(width), height: Math.floor(width / ratio) });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    return () => observer.disconnect();
    // The stage is another element once the result replaces the image it came from.
  }, [ratio, !!output, !!source]);
  // As on grok.com, 100 % is the image fitted in the stage; 5× at most.
  const fit = 1;
  useEffect(() => setZoom({ scale: 1, x: 0, y: 0 }), [output?.id]);
  const percent = Math.round(fit * zoom.scale * 100);
  const zoomTo = (p: number | null) => {
    setAnimate(true);
    setZoom((z) => (p === null ? { scale: 1, x: 0, y: 0 } : { ...z, scale: Math.max(0.1, Math.min(5 / fit, p / 100 / fit)) }));
  };
  const step = (d: 1 | -1) => {
    const next = d > 0 ? STEPS.find((s) => s > percent) : [...STEPS].reverse().find((s) => s < percent);
    zoomTo(next ?? (d > 0 ? STEPS.at(-1)! : STEPS[0]!));
  };
  // Pinch and ⌃-wheel zoom at the pointer; a plain wheel pans a zoomed image.
  useEffect(() => {
    const area = stage.current;
    if (!area) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      setAnimate(false);
      if (e.ctrlKey) {
        const r = media.current!.getBoundingClientRect();
        setZoom((z) => {
          const scale = Math.max(0.25, Math.min(5 / fit, z.scale * Math.exp(-e.deltaY * 0.01))), ratio = scale / z.scale;
          return { scale, x: z.x + (1 - ratio) * (e.clientX - (r.left + r.width / 2)), y: z.y + (1 - ratio) * (e.clientY - (r.top + r.height / 2)) };
        });
      } else setZoom((z) => (z.scale <= 1 ? z : { ...z, x: z.x - e.deltaX, y: z.y - e.deltaY }));
    };
    area.addEventListener("wheel", wheel, { passive: false });
    return () => area.removeEventListener("wheel", wheel);
    // The stage is another element once a result replaces the image it came from.
  }, [fit, !!output, !!source]);
  // Esc goes back; ← → move along the generation's outputs.
  const outputs = g?.outputs ?? [];
  const index = outputs.findIndex((o) => o.id === output?.id);
  const move = (d: number) => {
    const next = outputs[index + d];
    if (g && next) store.view.set({ ...view, outputId: next.id });
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest("textarea, input, [role=menu]")) return;
      if (e.key === "Escape") back();
      else if (e.key === "ArrowLeft") move(-1);
      else if (e.key === "ArrowRight") move(1);
    };
    // Outside the front-only rule: Immagini's own view (no command), heard only during the window's handoff away from Immagini.
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  });
  const making = pending ?? (source ? g : undefined);
  const progress = useProgress(making);

  if (g && !output && source)
    return (
      <div className="ig-viewer">
        <div className="ig-viewer-main">
          <header className="ig-viewer-bar">
            <button type="button" className="ig-icon-button" aria-label={t("common.back")} title={t("imagine.viewer.backHint")} onClick={back}>
              <Icon name="back" />
            </button>
            <span className="ig-bar-spacer" />
            <button type="button" className="ig-text-button" onClick={() => void store.cancel(g.id)}>
              {t("common.cancel")}
            </button>
          </header>
          <div className="ig-stage-row">
            <div ref={stage} className="ig-stage">
              <div ref={media} className="ig-stage-media" style={{ width: box.width, height: box.height }}>
                <img
                  className="ig-stage-content"
                  src={client.transport.attachmentURL?.(source) ?? ""}
                  alt=""
                  draggable={false}
                  onLoad={(e) => setNatural(e.currentTarget.naturalWidth / e.currentTarget.naturalHeight)}
                />
                <Making progress={progress} />
              </div>
            </div>
          </div>
          <div className="ig-viewer-foot">
            <div className="ig-prompt-line">
              <span className="ig-prompt-chip" title={g.prompt}>{g.prompt || t("imagine.noPrompt")}</span>
            </div>
          </div>
        </div>
      </div>
    );
  if (!g || !output)
    return (
      <div className="ig-empty">
        {g?.error ?? (g?.status === "cancelled" ? t("imagine.viewer.cancelled") : t("imagine.viewer.notFound"))}
        <button type="button" className="ig-text-button" onClick={back}>{t("common.back")}</button>
      </div>
    );
  const file: Attachment = { id: output.id, name: output.name, size: output.size, type: output.type };
  const editImagine: ComposerImagine = {
    settings: edit,
    onSettings: onEdit,
    ...editModels,
    draftKey: "viewer",
    placeholder: edit.mode === "video" ? t("imagine.viewer.describeVideo") : t("imagine.viewer.describeEdit"),
    compact: true,
    variant: "edit",
    onGenerate: async (prompt, files) => {
      const sources = files.length ? files.map((f) => f.id) : [output.id];
      await store.generate({
        prompt,
        // One image per change, as Grok's viewer makes them.
        settings: { ...edit, count: 1 },
        sources,
        parentId: g.id,
        parentOutputId: output.id,
      });
    },
  };
  /** One more from this one. `sources`: what the request starts from — the image on
   * the stage for a change or a video, the generation's own for Rigenerare (a video's
   * output is an MP4, never a reference). */
  const derive = (prompt: string, settings: Partial<ImagineSettings>, sources: string[]) =>
    store.generate({
      prompt,
      settings: { ...store.settings.get(), ...settings, count: 1 },
      sources,
      parentId: g.id,
      parentOutputId: output.id,
    }).catch((e) => client.error.set(String(e)));
  const use = () => fillComposer("imagine:viewer", { text: g.prompt, files: [file] });
  const isVideo = output.type.startsWith("video/");
  const zoomStyle: CSSProperties = {
    transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})`,
    transition: animate ? "transform 150ms cubic-bezier(.2,.9,.3,1)" : "none",
  };
  return (
    <div className={`ig-viewer ${panel ? "has-panel" : ""}`}>
      <div className="ig-viewer-main">
        <header className="ig-viewer-bar">
          <button type="button" className="ig-icon-button" aria-label={t("common.back")} title={t("imagine.viewer.backHint")} onClick={back}>
            <Icon name="back" />
          </button>
          <span className="ig-bar-spacer" />
          <span className="ig-bar-group">
            <button type="button" className="ig-icon-button" aria-label={t("imagine.viewer.previous")} disabled={index <= 0} onClick={() => move(-1)}>
              <Icon name="left" />
            </button>
            <button type="button" className="ig-icon-button" aria-label={t("imagine.viewer.next")} disabled={index < 0 || index >= outputs.length - 1} onClick={() => move(1)}>
              <Icon name="right" />
            </button>
          </span>
          {!isVideo && (
            <span className="ig-zoom">
              <button type="button" aria-label={t("imagine.viewer.zoomOut")} onClick={() => step(-1)}>−</button>
              <button type="button" className="ig-zoom-value" title={t("imagine.viewer.fitToView")} onClick={() => zoomTo(null)}>
                {percent}%
              </button>
              <button type="button" aria-label={t("imagine.viewer.zoomIn")} onClick={() => step(1)}>+</button>
            </span>
          )}
          <button
            type="button"
            className="ig-icon-button"
            aria-label={panel ? t("imagine.viewer.collapsePanel") : t("imagine.viewer.expandPanel")}
            title={panel ? t("imagine.viewer.collapsePanel") : t("imagine.viewer.expandPanel")}
            aria-pressed={panel}
            onClick={() => {
              setPanel(!panel);
              localStorage.setItem("cadrega.imagine.panel", panel ? "0" : "1");
            }}
          >
            <Icon name="panel" />
          </button>
        </header>
        <div className="ig-stage-row">
          {lineage.length + uploads.length > 1 && (
            <nav className="ig-strip" aria-label={t("imagine.viewer.versions")}>
              {uploads.map((id) => (
                <span key={id} className="ig-strip-item is-source" title={t("imagine.viewer.sourceImage")}>
                  <img src={thumbURL(client, id)} alt="" draggable={false} decoding="async" />
                </span>
              ))}
              {lineage.map(({ generation, outputId }) => {
                const o = generation.outputs.find((x) => x.id === outputId) ?? generation.outputs[0];
                const current = generation.id === g.id && o?.id === output.id;
                return o ? (
                  <button
                    key={generation.id + o.id}
                    type="button"
                    className={`ig-strip-item ${current ? "is-current" : ""}`}
                    style={{ aspectRatio: ratioOf(o, generation) }}
                    title={generation.prompt}
                    onClick={() => store.view.set({ page: "viewer", id: generation.id, outputId: o.id, from: view.from })}
                  >
                    <Media client={client} output={o} />
                  </button>
                ) : generation.status === "running" ? (
                  <span key={generation.id} className="ig-strip-item is-waiting" style={{ aspectRatio: ratioOf(undefined, generation) }}>
                    <span className="ig-spinner" />
                  </span>
                ) : null;
              })}
            </nav>
          )}
          <div
            ref={stage}
            className={`ig-stage ${zoom.scale > 1 ? "is-zoomed" : ""}`}
            onPointerDown={(e) => {
              if (zoom.scale <= 1 || e.button !== 0) return;
              const start = { x: e.clientX - zoom.x, y: e.clientY - zoom.y };
              setAnimate(false);
              const moveTo = (m: PointerEvent) => setZoom((z) => ({ ...z, x: m.clientX - start.x, y: m.clientY - start.y }));
              const up = () => {
                removeEventListener("pointermove", moveTo);
                removeEventListener("pointerup", up);
              };
              // Outside the front-only rule: Immagini's own view (no command), heard only during the window's handoff away from Immagini.
              addEventListener("pointermove", moveTo);
              addEventListener("pointerup", up);
            }}
          >
            <div ref={media} className="ig-stage-media" style={{ ...zoomStyle, width: box.width, height: box.height }}>
              <Media client={client} output={output} controls={isVideo} className="ig-stage-content" full />
              {pending && <Making progress={progress} />}
            </div>
          </div>
        </div>
        <div className="ig-viewer-foot">
          <div className="ig-prompt-line">
            <span className="ig-prompt-chip" title={g.prompt}>{g.prompt || t("imagine.noPrompt")}</span>
            <button type="button" className="ig-prompt-chip is-action" onClick={use}>
              {t("imagine.viewer.use")}
            </button>
          </div>
          <Composer client={client} cwd="" onCreated={async () => {}} imagine={editImagine} />
        </div>
      </div>
      {panel && (
        <aside className="ig-panel" aria-label={t("imagine.viewer.detailsAria")}>
          <section className="ig-panel-section">
            <div className="ig-panel-title">{t("imagine.viewer.details")}</div>
            <p className="ig-panel-prompt">{g.prompt || t("imagine.noPrompt")}</p>
            <dl className="ig-panel-meta">
              <dt>{t("imagine.viewer.model")}</dt>
              <dd>{modelLabel(g, t)}</dd>
              {output.width && output.height ? (
                <>
                  <dt>{t("imagine.viewer.dimensions")}</dt>
                  <dd>
                    {output.width} × {output.height}
                  </dd>
                </>
              ) : null}
              {output.duration ? (
                <>
                  <dt>{t("imagine.controls.duration")}</dt>
                  <dd>{Math.round(output.duration)} s</dd>
                </>
              ) : null}
              {g.costUsd !== undefined && (
                <>
                  <dt>{t("imagine.viewer.cost")}</dt>
                  <dd>${g.costUsd.toFixed(g.costUsd < 0.1 ? 3 : 2)}</dd>
                </>
              )}
              <dt>{t("imagine.viewer.created")}</dt>
              <dd>{new Date(g.createdAt).toLocaleString(intlLocale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</dd>
            </dl>
          </section>
          <div className="ig-panel-spacer" />
          <div className="ig-actions">
            {!isVideo && (
              <button type="button" className="ig-action" onClick={() => void derive(t("imagine.viewer.removeBackgroundPrompt"), { mode: "image" }, [output.id])}>
                <span className="ig-action-glyph"><Icon name="brush" /></span>
                <span>{t("imagine.viewer.removeBackground")}</span>
              </button>
            )}
            <button type="button" className="ig-action" onClick={() => void derive(g.prompt, { ...g.settings }, g.sources)}>
              <span className="ig-action-glyph"><Icon name="refresh" /></span>
              <span>{t("imagine.viewer.regenerate")}</span>
            </button>
            {!isVideo && (
              <button type="button" className="ig-action" onClick={() => void derive(g.prompt, { mode: "video" }, [output.id])}>
                <span className="ig-action-glyph"><AspectGlyph aspect="16:9" /></span>
                <span>{t("imagine.viewer.createVideo")}</span>
              </button>
            )}
            <button type="button" className="ig-action is-primary" onClick={() => void mediaActions.saveAs(client, file)}>
              <span className="ig-action-glyph"><Icon name="download" /></span>
              <span>{t("imagine.download")}</span>
            </button>
          </div>
          <div className="ig-panel-tools">
            <button
              type="button"
              className={`ig-icon-button ${library.liked.includes(output.id) ? "is-liked" : ""}`}
              title={library.liked.includes(output.id) ? t("imagine.viewer.unlike") : t("imagine.viewer.like")}
              aria-label={t("imagine.viewer.like")}
              aria-pressed={library.liked.includes(output.id)}
              onClick={() => void store.like([output.id], !library.liked.includes(output.id))}
            >
              <span className="ig-glyph is-tool">{library.liked.includes(output.id) ? libraryIcons.heartFill : libraryIcons.heart}</span>
            </button>
            <button type="button" className="ig-icon-button" title={t("imagine.viewer.copyPrompt")} aria-label={t("imagine.viewer.copyPrompt")} onClick={() => void navigator.clipboard.writeText(g.prompt)}>
              <Icon name="copy" />
            </button>
            <button type="button" className="ig-icon-button" title={t("imagine.viewer.showInFinder")} aria-label={t("imagine.viewer.showInFinder")} onClick={() => void mediaActions.reveal(client, file)}>
              <Icon name="folder" />
            </button>
            <button type="button" className="ig-icon-button" title={t("common.open")} aria-label={t("common.open")} onClick={() => void mediaActions.open(client, file)}>
              <Icon name="external" />
            </button>
            <span className="ig-bar-spacer" />
            <button
              type="button"
              className="ig-icon-button"
              title={t("imagine.viewer.deleteGeneration")}
              aria-label={t("imagine.viewer.deleteGeneration")}
              onClick={() => {
                if (confirm(t("imagine.viewer.confirmDelete"))) void store.remove(g.id);
              }}
            >
              <Icon name="cxTrash" />
            </button>
          </div>
        </aside>
      )}
    </div>
  );
}

function ratioNumber(g: ImagineGeneration | undefined) {
  const aspect = g ? (g.settings.mode === "video" ? g.settings.videoAspect : g.settings.imageAspect) : "2:3";
  const [w, h] = (aspect === "auto" ? "2:3" : aspect).split(":").map(Number) as [number, number];
  return w / h;
}

function modelLabel(g: ImagineGeneration, t: ReturnType<typeof useT>) {
  if (g.provider === "codex") return g.sources.length ? t("imagine.viewer.modelGptEdit") : g.settings.speed === "speed" ? t("imagine.viewer.modelGptSpeed") : t("imagine.viewer.modelGptQuality");
  if (g.settings.mode === "video") return "Grok Imagine Video";
  if (g.sources.length) return t("imagine.viewer.modelGrokEdit");
  return g.settings.speed === "speed" ? t("imagine.viewer.modelGrokSpeed") : t("imagine.viewer.modelGrokQuality");
}

/** The image being changed, washed out under a twinkling grid, with the percentage. */
export function Making({ progress }: { progress: number }) {
  const t = useT();
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const ctx = el.getContext("2d")!;
    let frame = 0;
    const seeds = new Map<number, number>();
    const draw = (time: number) => {
      const w = el.clientWidth, h = el.clientHeight, dpr = devicePixelRatio || 1;
      if (el.width !== Math.round(w * dpr)) { el.width = Math.round(w * dpr); el.height = Math.round(h * dpr); }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const gap = 16;
      for (let y = gap / 2, row = 0; y < h; y += gap, row++)
        for (let x = gap / 2, col = 0; x < w; x += gap, col++) {
          const k = row * 997 + col;
          let seed = seeds.get(k);
          if (seed === undefined) seeds.set(k, (seed = Math.random()));
          // Each dot breathes on its own phase; a soft band travels down the image.
          const band = 0.5 + 0.5 * Math.sin((y / h) * 6 - time / 700 + seed * 0.8);
          const a = Math.max(0, Math.sin(time / (380 + seed * 520) + seed * 40)) * band;
          if (a < 0.05) continue;
          ctx.fillStyle = `rgba(255,255,255,${(a * 0.85).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(x, y, 1.1, 0, Math.PI * 2);
          ctx.fill();
        }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <div className="ig-making">
      <canvas ref={canvas} className="ig-making-dots" aria-hidden="true" />
      <span className="ig-making-pill">{t("imagine.making.progress", { percent: Math.round(progress * 100) })}</span>
    </div>
  );
}

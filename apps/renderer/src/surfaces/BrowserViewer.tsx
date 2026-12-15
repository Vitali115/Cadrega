import { t, useT } from "../i18n";
import { useEffect, useRef, useState } from "react";
import { otherComputer } from "../inWindow";
import { rowMovedWords, switchOffWords } from "../remoteBrowserWords";
import "./browser-viewer.css";
import { armAnchor, armControl, onArmRefused, useArming } from "./arming";
import { useWindowLook } from "./computerPage";
import { FrameDrawer } from "./frameDrawer";
import { PictureWait, waitingWords, type Waiting } from "./pictureWait";
import { useSurfaceContext } from "./hooks";

/**
 * Delivery 3, THE VIEWER of a browser tab of another Computer (`tab@<pin>/<owner>/browser/<row>`):
 * a page of this Mac's helper for that Computer that draws the frames it is sent and never loads the
 * site. What it shows comes from this window's shell (the context's `remoteBrowser`: the row, its
 * page and life, whether THIS window holds it, the card in place of the picture, the Panoramica's
 * pause); it keeps no list of that Computer's tabs and no copy of who holds a page.
 *
 * - The picture: asked of the helper on its own road (`shell.picture`, apps/desktop/browser-viewer.ts),
 *   at the size shown here in device pixels; each JPEG decoded off the main thread
 *   (`createImageBitmap`), handed to a `bitmaprenderer` canvas (no copy), and acknowledged once the
 *   page has had its rendering step after it (one frame in flight). Scaled to fit, never resizing
 *   that Computer's page; the margins aim nowhere.
 * - After drawing, when what can be aimed at changes (page, life, document, geometry), the shell is
 *   told (`browser.presented`); with nothing to aim at (a card, the pause, the road down), null.
 * - Watching, a click on the picture changes nothing there and says «Prendi il controllo»; holding,
 *   the input never reaches this page: the helper sends it on before (browser-viewer.ts `input`).
 * - The road: «Immagine interrotta» while the picture's road is down (the input suspended); the
 *   commands' session down closes the picture (dropped, as on a card).
 * - A download of the page held from here: said by name with «Salva qui…» (a consequential control
 *   on a page of another Computer: armed by its row, surfaces/arming.ts).
 */

/** A viewer's tab name: `browser/<row id>`. */
export const COMPUTER_BROWSER_VIEW = /^browser\/([0-9a-f-]{36})$/;

export type RemoteBrowser = {
  id: string;
  pageId: string | null;
  pageLife: number;
  document: number;
  geometry: number;
  controlGeneration: number;
  controlling: boolean;
  agentWaiting: boolean;
  card: "off" | "old" | "saved" | "closed" | null;
  paused: boolean;
  /** The visit's exposure (the shell's; else the panel's `remotePanel.exposure`). */
  exposure?: number;
};
type Presented = { pageId: string; pageLife: number; document: number; geometry: number };

/** The request that says what is aimable now in a visit (shell.ts `browser.presented`): the visit beside the action, the frame's reference or null. */
export const presentedRequest = (exposure: number, presented: Presented | null) => ({ action: "browser.presented" as const, exposure, presented });

type Header = {
  stream: string;
  frameId: number;
  pageId: string;
  pageLife: number;
  document: number;
  geometry: number;
  css: { width: number; height: number };
  image: { width: number; height: number };
  cursor: { x: number; y: number } | null;
};

type Road = "opening" | "open" | "interrupted" | "closed" | "refused";
type ToPage =
  | { t: "frame"; header: Header; jpeg: Uint8Array }
  | { t: "road"; road: Road; reason?: string }
  | { t: "dropped"; refused: string }
  | { t: "download"; downloadId: string; name: string; size: number | null; done: boolean }
  | { t: "saved"; downloadId: string; outcome: "saved" | "cancelled" | "failed" | "large" | "stalled"; path?: string }
  | { t: "chooser"; multiple: boolean };

export type Box = { x: number; y: number; width: number; height: number };

/** The picture fitted in its place, whole, centred (the margins are outside it). */
export function fitBox(place: { width: number; height: number }, css: { width: number; height: number }): Box | null {
  if (place.width <= 0 || place.height <= 0 || css.width <= 0 || css.height <= 0) return null;
  const scale = Math.min(place.width / css.width, place.height / css.height);
  const width = css.width * scale,
    height = css.height * scale;
  return { x: (place.width - width) / 2, y: (place.height - height) / 2, width, height };
}

/** Whether the picture is wanted now: shown, no card, not paused, a live page. Else its stream is closed. */
export function wantsPicture(shown: RemoteBrowser | null, visible: boolean): boolean {
  return !!shown && visible && !shown.card && !shown.paused && !!shown.pageId;
}

/** The viewer's state for the readers: a card, the pause, holding or watching; none before the shell says. */
export function viewerState(shown: RemoteBrowser | null): "none" | "card" | "paused" | "controlling" | "watching" {
  return !shown ? "none" : shown.card ? "card" : shown.paused ? "paused" : shown.controlling ? "controlling" : "watching";
}

/** The waiting words shown: never under a card, nor when the picture is not wanted (the pause, not shown). */
export function waitingShown(waiting: Waiting, card: RemoteBrowser["card"], wants: boolean): Waiting {
  return card || !wants ? null : waiting;
}

/** The card's words, in place of the picture. */
export function cardWords(card: NonNullable<RemoteBrowser["card"]>, name: string): string {
  switch (card) {
    case "off":
      return switchOffWords(name);
    case "old":
      return t("chat.browserViewer.updateCadregaOnToSeeItsBrowser", { name });
    case "saved":
      return t("chat.browserViewer.onlyHasTheSavedAddressForThis", { name });
    case "closed":
      return t("chat.browserViewer.thePageWasClosedOn", { name });
  }
}

/** What the road says in place, when the picture is not there. */
export function roadWords(road: Road | null, reason: string | undefined, name: string): string | null {
  if (road === "interrupted") return t("chat.browserViewer.streamInterrupted");
  if (road === "closed" && reason === "commands") return t("chat.browserViewer.isntRespondingStreamClosed", { name });
  if (road === "closed" && reason === "overrun") return t("chat.browserViewer.tooManyActionsPendingTheStreamWill");
  if (road === "refused" && reason === "busy") return t("chat.browserViewer.tooManyStreamsOpenOnRetryingShortly", { name });
  if (road === "refused" && reason === "unavailable") return t("chat.browserViewer.theBrowserOnIsntRespondingRetrying", { name });
  if (road === "refused") return t("chat.browserViewer.streamUnavailable");
  return null;
}

/** The page asked for a file there (the first cut: it is chosen on that Computer). */
export const chooserWords = (name: string, multiple: boolean) => t("chat.browserViewer.chooseOnThePickerCantOpenHere", { value: multiple ? t("chat.browserViewer.theFiles") : t("chat.browserViewer.theFile"), name });

/** An input that did not arrive, in words. */
export function droppedWords(refused: string): string | null {
  if (refused === "empty") return null;
  if (refused === "large") return t("chat.browserViewer.textTooLongToPaste");
  if (refused === "replace") return t("chat.browserViewer.replacementFailedOnThisPageTypeThe");
  if (refused === "field") return t("chat.browserViewer.theTextChangedOnThatPageReplacement");
  if (refused === "check") return t("chat.browserViewer.pasteIsUnavailableInThisTestWindow");
  if (refused === "consent") return t("chat.browserViewer.thatComputerDoesntHavePermissionToUse");
  if (refused === "notHolder" || refused === "control" || refused === "held") return t("chat.browserViewer.youNoLongerControlThisPage");
  if (refused === "off") return null;
  return t("chat.browserViewer.actionDidntArriveThePageChanged");
}

const DOWNLOAD_WORDS: Record<string, string> = {
  get saving() { return t("chat.browserViewer.saving"); },
  get saved() { return t("chat.browserViewer.saved"); },
  get cancelled() { return t("chat.browserViewer.notSaved"); },
  get failed() { return t("chat.browserViewer.notSavedTryAgain"); },
  get large() { return t("chat.browserViewer.tooLargeToTransferHere"); },
  get stalled() { return t("chat.browserViewer.downloadStoppedFileNotSaved"); },
};

type Download = { downloadId: string; name: string; size: number | null; done: boolean; state: keyof typeof DOWNLOAD_WORDS | null };

type PictureRoad = { send(message: unknown): void; on(listener: (message: unknown) => void): () => void };

const pictureRoad = (): PictureRoad | null =>
  (window as { cadregaDesktop?: { shell?: { picture?: PictureRoad } } }).cadregaDesktop?.shell?.picture ?? null;

/** The shell's request, through the page's bridge (loaded once, when first asked). */
let bridge: Promise<typeof import("./bridge")> | undefined;
const tellPresented = async (exposure: number, presented: Presented | null) => {
  const { shell } = await (bridge ??= import("./bridge"));
  return shell.request(presentedRequest(exposure, presented)).catch(() => {});
};

export function ComputerBrowserSurface({ row }: { row: string }) {
  const context = useSurfaceContext();
  const visible = context.visible ?? true;
  useWindowLook(context.theme, context.style, context.appearance);
  // «Salva qui…» acts only on what has been still for a moment (arming.ts).
  useArming(visible);
  const given = (context as { remoteBrowser?: RemoteBrowser | null }).remoteBrowser ?? null;
  const panel = (context as { remotePanel?: { exposure?: number } | null }).remotePanel ?? null;
  // The visit: the viewer's own exposure, else its panel's (the same numbered surface).
  const exposure = given?.exposure ?? panel?.exposure;
  const shown = given && given.id === row ? { ...given, ...(exposure ? { exposure } : {}) } : null;
  return (
    <div id="shell" className="surface surface-tab">
      <BrowserViewer row={row} shown={shown} visible={visible} road={pictureRoad()} present={tellPresented} />
    </div>
  );
}

export function BrowserViewer({
  row,
  shown,
  visible,
  road,
  present,
  name = otherComputer(),
  initialWaiting = null,
}: {
  row: string;
  shown: RemoteBrowser | null;
  visible: boolean;
  road: PictureRoad | null;
  present: (exposure: number, presented: Presented | null) => unknown;
  name?: string;
  /** Where the waiting words start (the scenes' and the tests' own; the clock sets it otherwise). */
  initialWaiting?: Waiting;
}) {
  const t = useT();
  const place = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [roadState, setRoad] = useState<{ road: Road | null; reason?: string }>({ road: null });
  // Never an empty panel: the road open and no frame drawn yet in this visit (pictureWait.ts).
  const [waiting, setWaiting] = useState<Waiting>(initialWaiting);
  const [drawnIn, setDrawnIn] = useState<string | null>(null);
  const visitKey = useRef("");
  const drawnKey = useRef<string | null>(null);
  const [box, setBox] = useState<Box | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  // The page asked for a file there: said in place for a while (and to the scenes' reader).
  const [chooser, setChooser] = useState<{ multiple: boolean } | null>(null);
  const [downloads, setDownloads] = useState<Download[]>([]);
  // What is drawn, for the aim and the readers: never a copy of who holds the page.
  const drawn = useRef<{ header: Header | null; frames: number; presented: string | null }>({
    header: null,
    frames: 0,
    presented: null,
  });
  const card = shown?.card ?? null;
  // Read when a frame is drawn: the visit it was drawn in.
  const visit = useRef<number | undefined>(undefined);
  visit.current = shown?.exposure;
  const wants = !!road && wantsPicture(shown, visible);
  // The place's size in device pixels, and the picture's box in it.
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    const node = place.current;
    if (!node) return;
    const measure = () => setSize({ width: node.clientWidth, height: node.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // The box follows the place and what the picture shows; the helper aims with it.
  useEffect(() => {
    const css = drawn.current.header?.css;
    const next = size && css ? fitBox(size, css) : null;
    setBox(next);
    road?.send({ op: "box", box: next, css: css ?? null });
  }, [size?.width, size?.height, drawn.current.header?.css.width, drawn.current.header?.css.height]);

  // Nothing to aim at: a card, the pause, the page not shown, the road down; a new visit aims only once a frame is drawn in it.
  const aimable = wants && roadState.road === "open";
  useEffect(() => {
    if (aimable && drawn.current.presented?.startsWith(`${shown?.exposure}|`)) return;
    const told = drawn.current.presented;
    if (told === null) return;
    drawn.current.presented = null;
    if (place.current) place.current.dataset.presented = "";
    // Said for the visit shown now, else the one that drew; with none known, nothing is said.
    const exposure = shown?.exposure ?? Number(told.split("|")[0]);
    if (Number.isSafeInteger(exposure) && exposure > 0) void present(exposure, null);
  }, [aimable, shown?.exposure]);

  // A card drops the last frame at once (the switch off, the pairing gone, offline, a closed page); the pause keeps it.
  useEffect(() => {
    if (!card) return;
    const node = canvas.current;
    if (node) node.width = node.height = 0;
    drawn.current.header = null;
    setCursor(null);
  }, [card]);

  // The road: asked while the picture is wanted, closed otherwise.
  const deviceWidth = size ? Math.max(1, Math.round(size.width * devicePixelRatio)) : 0,
    deviceHeight = size ? Math.max(1, Math.round(size.height * devicePixelRatio)) : 0;
  useEffect(() => {
    if (!road || !wants || !deviceWidth || !deviceHeight) return;
    road.send({ op: "open", row, width: deviceWidth, height: deviceHeight });
    return () => road.send({ op: "close" });
  }, [road, wants, row, shown?.pageId, shown?.pageLife, !!deviceWidth]);
  useEffect(() => {
    if (road && wants && deviceWidth && deviceHeight) road.send({ op: "size", width: deviceWidth, height: deviceHeight });
  }, [deviceWidth, deviceHeight]);

  useEffect(() => {
    if (!road) return;
    // One frame decoded at a time, the newest waiting, never an older one over a newer (frameDrawer.ts):
    // that Computer may keep a few frames in flight on a road with a round trip.
    const state = drawn.current;
    const drawer = new FrameDrawer<Header, ImageBitmap>({
      // Decoded off the main thread; handed to the canvas without a copy.
      decode: (jpeg) => createImageBitmap(new Blob([jpeg as BlobPart], { type: "image/jpeg" })),
      discard: (bitmap) => bitmap.close(),
      show: (header, bitmap) => {
        const node = canvas.current;
        const context = node?.getContext("bitmaprenderer");
        if (!node || !context) return false;
        if (node.width !== bitmap.width) node.width = bitmap.width;
        if (node.height !== bitmap.height) node.height = bitmap.height;
        context.transferFromImageBitmap(bitmap);
        const was = state.header;
        state.header = header;
        state.frames += 1;
        // The first frame drawn in this visit takes the waiting words away.
        if (drawnKey.current !== visitKey.current) {
          drawnKey.current = visitKey.current;
          setDrawnIn(visitKey.current);
        }
        if (!was || was.css.width !== header.css.width || was.css.height !== header.css.height) {
          const next = place.current ? fitBox({ width: place.current.clientWidth, height: place.current.clientHeight }, header.css) : null;
          setBox(next);
          road.send({ op: "box", box: next, css: header.css });
        }
        setCursor(header.cursor ? { x: header.cursor.x / header.css.width, y: header.cursor.y / header.css.height } : null);
        const root = place.current;
        if (root) {
          root.dataset.frames = String(state.frames);
          root.dataset.lastFrame = String(header.frameId);
        }
        return true;
      },
      // Acknowledged after the page's rendering step that shows it: counted presented.
      drawn: (header) =>
        requestAnimationFrame(() =>
          setTimeout(() => {
            road.send({ op: "ack", frameId: header.frameId });
            // What can be aimed at, named with the visit that drew it; with no visit known, nothing is aimable.
            const exposure = visit.current;
            const reference = exposure ? `${exposure}|${header.pageId}|${header.pageLife}|${header.document}|${header.geometry}` : null;
            if (reference && reference !== state.presented) {
              state.presented = reference;
              if (place.current) place.current.dataset.presented = reference;
              void present(exposure!, { pageId: header.pageId, pageLife: header.pageLife, document: header.document, geometry: header.geometry });
            }
          }, 0),
        ),
      // Not drawn (replaced while waiting, late, undecodable): acknowledged at once, never counted presented.
      skipped: (header) => road.send({ op: "ack", frameId: header.frameId, skipped: true }),
    });
    const draw = (header: Header, jpeg: Uint8Array) => drawer.offer(header, jpeg);
    return road.on((raw) => {
      const message = raw as ToPage;
      if (message.t === "frame") draw(message.header, message.jpeg);
      else if (message.t === "road") {
        setRoad({ road: message.road, reason: message.reason });
        if (message.road === "closed" && message.reason === "commands") {
          // The commands lost: the picture goes, nothing of it is kept.
          const node = canvas.current;
          if (node) node.width = node.height = 0;
          drawn.current.header = null;
          setCursor(null);
        }
      } else if (message.t === "dropped") {
        const words = droppedWords(message.refused);
        if (words) setHint(words);
      } else if (message.t === "download")
        setDownloads((list) => [
          ...list.filter((d) => d.downloadId !== message.downloadId),
          { downloadId: message.downloadId, name: message.name, size: message.size, done: message.done, state: list.find((d) => d.downloadId === message.downloadId)?.state ?? null },
        ]);
      else if (message.t === "saved") setDownloads((list) => list.map((d) => (d.downloadId === message.downloadId ? { ...d, state: message.outcome } : d)));
      else if (message.t === "chooser") setChooser({ multiple: message.multiple });
    });
  }, [road]);

  useEffect(() => {
    if (!chooser) return;
    const timer = setTimeout(() => setChooser(null), 8000);
    return () => clearTimeout(timer);
  }, [chooser]);

  useEffect(() => {
    if (!hint) return;
    const timer = setTimeout(() => setHint(null), 2500);
    return () => clearTimeout(timer);
  }, [hint]);

  // The waiting clock: the road open for a picture wanted, no frame drawn yet in this visit.
  const thisVisit = `${shown?.exposure ?? ""}|${shown?.pageId ?? ""}|${shown?.pageLife ?? ""}`;
  visitKey.current = thisVisit;
  const waitOpen = wants && roadState.road === "open";
  const waitDrawn = drawnIn === thisVisit;
  const wait = useRef<PictureWait | null>(null);
  useEffect(() => {
    const clock = new PictureWait(setWaiting);
    wait.current = clock;
    return () => clock.stop();
  }, []);
  useEffect(() => wait.current?.restart(waitOpen, waitDrawn), [thisVisit]);
  useEffect(() => wait.current?.update(waitOpen, waitDrawn), [waitOpen, waitDrawn]);
  const tryAgain = () => {
    road?.send({ op: "retry" });
    wait.current?.restart(waitOpen, waitDrawn);
  };
  const reloadThere = () => {
    road?.send({ op: "reload" });
    wait.current?.restart(waitOpen, waitDrawn);
  };
  const waitingNow = waitingShown(waiting, card, wants);

  // Watching: a click on the picture is consumed here and says how to use the page.
  const onPress = (event: React.PointerEvent) => {
    if (!shown || shown.controlling || card) return;
    event.preventDefault();
    setHint(t("chat.browserViewer.takeControlToUseThePage"));
  };

  const state = viewerState(shown);
  const said = card ? null : roadWords(roadState.road, roadState.reason, name);
  return (
    <div
      ref={place}
      className="browser-viewer"
      data-browser-viewer={row}
      data-viewer-state={state}
      data-viewer-card={card ?? ""}
      data-viewer-road={roadState.road ?? ""}
      data-viewer-waiting={waitingNow ?? ""}
      data-box={box ? [box.x, box.y, box.width, box.height].map((n) => Math.round(n * 100) / 100).join(",") : ""}
      onPointerDown={onPress}
    >
      <canvas
        ref={canvas}
        className="browser-viewer-picture"
        data-viewer-picture=""
        style={box && !card ? { left: box.x, top: box.y, width: box.width, height: box.height } : { display: "none" }}
      />
      {cursor && box && !card && (
        <div className="browser-viewer-cursor" data-viewer-cursor="" style={{ left: box.x + cursor.x * box.width, top: box.y + cursor.y * box.height }} />
      )}
      {card && (
        <div className="browser-viewer-card" role="status" data-viewer-card-words={card}>
          {cardWords(card, name)}
        </div>
      )}
      {said && (
        <div className={`browser-viewer-said${roadState.road === "interrupted" ? " is-over" : ""}`} role="status" data-viewer-said={roadState.road ?? ""}>
          {said}
        </div>
      )}
      {waitingNow && (
        <div className="browser-viewer-card browser-viewer-waiting" role="status" data-viewer-waiting-words={waitingNow} {...armAnchor(`waiting:${row}`)}>
          <span>{waitingWords(waitingNow, name)}</span>
          {waitingNow === "none" && (
            <span className="browser-viewer-waiting-actions">
              <button type="button" className="browser-viewer-save" data-viewer-retry="" {...armControl} onClick={tryAgain}>
                {t("chat.shared.retry")}
              </button>
              {shown?.controlling && (
                <button type="button" className="browser-viewer-save" data-viewer-reload="" {...armControl} onClick={reloadThere}>
                  {t("chat.browserViewer.reloadThePageOn", { name })}
                </button>
              )}
            </span>
          )}
        </div>
      )}
      {chooser && !card && (
        <div className="browser-viewer-said" role="status" data-viewer-chooser={chooser.multiple ? "multiple" : "one"}>
          {chooserWords(name, chooser.multiple)}
        </div>
      )}
      {hint && (
        <div className="browser-viewer-hint" role="status" data-viewer-hint="">
          {hint}
        </div>
      )}
      {downloads.length > 0 && shown?.controlling && !card && (
        <div className="browser-viewer-downloads" data-group="downloads">
          {downloads.map((d) => (
            <DownloadLine key={d.downloadId} download={d} onSave={() => (setDownloads((list) => list.map((x) => (x.downloadId === d.downloadId ? { ...x, state: "saving" } : x))), road?.send({ op: "save", downloadId: d.downloadId }))} />
          ))}
        </div>
      )}
    </div>
  );
}

function DownloadLine({ download, onSave }: { download: Download; onSave: () => void }) {
  const t = useT();
  const button = useRef<HTMLButtonElement>(null);
  const [moved, setMoved] = useState(false);
  useEffect(() => onArmRefused(button.current, () => setMoved(true)), [download.downloadId]);
  const words = download.state ? DOWNLOAD_WORDS[download.state] : null;
  return (
    <div className="browser-viewer-download" {...armAnchor(`download:${download.downloadId}`)} data-download-id={download.downloadId} data-download-state={download.state ?? ""}>
      <span className="browser-viewer-download-name">{download.name}</span>
      {download.state !== "saving" && download.state !== "saved" && (
        <button ref={button} type="button" className="browser-viewer-save" data-download-save="" {...armControl} disabled={!download.done} onClick={onSave}>
          {t("chat.browserViewer.saveHere")}
        </button>
      )}
      {(words || moved) && <span className="browser-viewer-download-said">{moved ? rowMovedWords() : words}</span>}
    </div>
  );
}

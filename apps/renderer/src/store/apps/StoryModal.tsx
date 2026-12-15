import { useT } from "../../i18n";
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Icon } from "../../ui";
import { categoryLabel, type StoreStory } from "./appsCatalog";
import { CtaPill } from "./CtaPill";
import { AppIcon, StoryArt, reducedMotion, useEscape, useStore } from "./parts";
import { SafeMarkdown } from "./SafeMarkdown";

/** A spring (stiffness 200, damping 21, about 0.68 s with 3 % overshoot) as a `linear()` easing, where the engine has it. */
function springEasing() {
  const k = 200,
    d = 21,
    points: string[] = [];
  let x = 0,
    v = 0,
    t = 0;
  const dt = 1 / 240;
  while (t < 1.2) {
    const a = -k * (x - 1) - d * v;
    v += a * dt;
    x += v * dt;
    t += dt;
    if (Math.round(t * 240) % 8 === 0) points.push(x.toFixed(4));
    if (t > 0.3 && Math.abs(x - 1) < 0.0008 && Math.abs(v) < 0.01) break;
  }
  points.push("1");
  return { easing: `linear(0, ${points.join(", ")})`, duration: Math.round(t * 1000) };
}
let spring: { easing: string; duration: number } | undefined;
const SPRING = () =>
  (spring ??= (() => {
    try {
      if (typeof CSS !== "undefined" && CSS.supports("transition-timing-function", "linear(0, 1)")) return springEasing();
    } catch {
      // An engine without `linear()`.
    }
    return { easing: "cubic-bezier(0.16, 1, 0.3, 1)", duration: 560 };
  })());

type Box = { x: number; y: number; w: number; h: number };
const boxIn = (el: Element, root: Element): Box => {
  const a = el.getBoundingClientRect(),
    b = root.getBoundingClientRect();
  return { x: a.left - b.left, y: a.top - b.top, w: a.width, h: a.height };
};
const frame = (box: Box, radius: number) => ({ left: `${box.x}px`, top: `${box.y}px`, width: `${box.w}px`, height: `${box.h}px`, borderRadius: `${radius}px` });

/**
 * A story, opened from the card it was pressed on (frames 04–08): the card's picture grows into the
 * left column's poster on a spring, the page fades in around it, and closing (the back button, the
 * backdrop, Escape) folds it back into the card if the card is still in sight.
 */
export function StoryModal({ story, source, onClose }: { story: StoreStory; source: HTMLElement | null; onClose: () => void }) {
  const t = useT();
  const api = useStore();
  const self = useRef<HTMLElement>(null);
  const poster = useRef<HTMLDivElement>(null);
  const right = useRef<HTMLDivElement>(null);
  const morph = useRef<HTMLDivElement>(null);
  const [settled, setSettled] = useState(false);
  const [morphing, setMorphing] = useState(true);
  const closing = useRef(false);
  const app = story.cta?.kind === "app" ? api.catalog.byId.get(story.cta.appId) : undefined;
  const artApps = story.id === "incluse" ? api.catalog.included : app ? [app] : undefined;

  useLayoutEffect(() => {
    const root = api.root,
      page = self.current,
      target = poster.current,
      layer = morph.current;
    if (!root || !page || !target || !layer) return;
    const done = () => {
      target.style.visibility = "";
      setMorphing(false);
      setSettled(true);
    };
    if (!source?.isConnected || reducedMotion() || !layer.animate) {
      page.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: reducedMotion() ? 1 : 220 });
      done();
      return;
    }
    const { easing, duration } = SPRING();
    const from = boxIn(source, root),
      to = boxIn(target, root);
    target.style.visibility = "hidden";
    source.style.visibility = "hidden";
    const animation = layer.animate([frame(from, 12), frame(to, 16)], { duration, easing, fill: "forwards" });
    page.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: "ease-out" });
    right.current?.animate([{ opacity: 0, transform: "translateY(18px)" }, { opacity: 1, transform: "none" }], { duration: 520, delay: 140, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "backwards" });
    let over = false;
    const finish = () => {
      if (over) return;
      over = true;
      done();
    };
    animation.finished.then(finish, finish);
    return () => {
      animation.cancel();
      source.style.visibility = "";
    };
    // Only on opening: the story is one per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const close = () => {
    if (closing.current) return;
    closing.current = true;
    const root = api.root,
      page = self.current,
      target = poster.current,
      layer = morph.current;
    const restore = () => {
      if (source) source.style.visibility = "";
      onClose();
    };
    const scroller = source?.closest(".ax-scroll");
    const seen = (() => {
      if (!source?.isConnected || !scroller) return false;
      const a = source.getBoundingClientRect(),
        b = scroller.getBoundingClientRect();
      return a.bottom > b.top + 10 && a.top < b.bottom - 10 && a.right > b.left && a.left < b.right;
    })();
    if (!root || !page || !target || !layer || !layer.animate || reducedMotion() || !seen || !source) {
      if (!page?.animate || reducedMotion()) return restore();
      page.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(0.98)" }], { duration: 220, easing: "ease-in", fill: "forwards" }).finished.then(restore, restore);
      return;
    }
    const { easing, duration } = SPRING();
    const from = boxIn(target, root),
      to = boxIn(source, root);
    setMorphing(true);
    target.style.visibility = "hidden";
    source.style.visibility = "hidden";
    const time = Math.round(duration * 0.9);
    page.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 240, easing: "ease-in", fill: "forwards" });
    layer.animate([frame(from, 16), frame(to, 12)], { duration: time, easing, fill: "forwards" }).finished.then(restore, restore);
  };
  useEscape(() => close());

  const cta = story.cta;
  return (
    <>
      <section ref={self} className={`ax-story${settled ? " is-settled" : ""}`} role="dialog" aria-modal="true" aria-label={story.title}>
        <div className="ax-st-top">
          <button type="button" className="ax-circ" aria-label={t("chat.store.storyModal.closeStory")} onClick={close}>
            <Icon name="back" />
          </button>
          <span />
        </div>
        <div className="ax-st-body" onClick={(event) => event.target === event.currentTarget && close()}>
          <div className="ax-st-left" onClick={(event) => event.target === event.currentTarget && close()}>
            <div ref={poster} className="ax-st-art">
              <StoryArt story={story} {...(artApps ? { apps: artApps } : {})} />
              <div className="ax-st-art-shade" />
              <div className="ax-st-art-copy">
                <div className="ax-eyebrow is-light">{story.eyebrow}</div>
                <div className="ax-st-art-title">{story.title}</div>
              </div>
              {app ? (
                <div className="ax-st-glass">
                  <AppIcon app={app} size={46} />
                  <button type="button" className="ax-st-glass-copy" onClick={() => { close(); api.push({ name: "detail", id: app.id }); }}>
                    <b>{app.name}</b>
                    <small>{categoryLabel(app.category)} · {app.openLabel}</small>
                  </button>
                  <CtaPill app={app} variant="glass" />
                </div>
              ) : cta && cta.kind !== "app" ? (
                <div className="ax-st-glass">
                  <span className="ax-ic" style={{ "--s": "46px", "--c": story.color } as CSSProperties}>
                    <Icon name={cta.kind === "connect" ? "lock" : cta.kind === "folder" ? "folder" : story.glyph} />
                  </span>
                  <span className="ax-st-glass-copy">
                    <b>{cta.title}</b>
                    <small>{cta.sub}</small>
                  </span>
                  <button type="button" className="ax-pill is-glass" onClick={() => { close(); followCta(); }}>
                    {cta.kind === "folder" ? t("chat.store.storyModal.choose") : t("chat.shared.open")}
                  </button>
                </div>
              ) : null}
            </div>
          </div>
          <div ref={right} className="ax-st-right">
            <div className="ax-st-col">
              {!!story.specs.length && (
                <ul className="ax-st-specs">
                  {story.specs.map(([key, value]) => (
                    <li key={key}>
                      <b>{key}:</b> {value}
                    </li>
                  ))}
                </ul>
              )}
              <div className="ax-st-hr" />
              <SafeMarkdown text={story.body} />
              {app ? (
                <div className="ax-st-appcard">
                  <AppIcon app={app} size={64} />
                  <button type="button" onClick={() => { close(); api.push({ name: "detail", id: app.id }); }}>{app.name}</button>
                  <small>{categoryLabel(app.category)}</small>
                  <CtaPill app={app} />
                </div>
              ) : cta && cta.kind !== "app" ? (
                <button type="button" className="ax-st-linkcard" onClick={() => { close(); followCta(); }}>
                  <span>
                    <b>{cta.title}</b>
                    <small>{cta.sub}</small>
                  </span>
                  <Icon name="right" />
                </button>
              ) : null}
              {story.editorial && <p className="ax-note">{t("chat.store.storyModal.aCadregaStoryItAppliesToEvery")}</p>}
            </div>
          </div>
        </div>
      </section>
      <div ref={morph} className="ax-morph" aria-hidden="true" style={{ visibility: morphing ? "visible" : "hidden", left: 0, top: 0, width: 0, height: 0 }}>
        <StoryArt story={story} {...(artApps ? { apps: artApps } : {})} />
      </div>
    </>
  );

  function followCta() {
    if (!cta || cta.kind === "app") return;
    if (cta.kind === "connect") api.openConnect();
    else if (cta.kind === "folder") api.openInstall();
    else api.push(cta.path === "included" ? { name: "included" } : cta.path === "mine" ? { name: "mine" } : { name: "home" });
  }
}

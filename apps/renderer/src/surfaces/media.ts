import { surfaceContext } from "./bridge";
import { answer, windowUnits } from "./mediaQuery";

/**
 * The stylesheets' media queries against the window, not the surface (docs/shell.md,
 * "Fidelity"). In the app the page is the window, so `@media (max-width: 760px)` asks how
 * wide the window is; a surface is one piece of it (a chat's column, a tab), so the same
 * query would ask how wide that piece is and give a 1300-wide window the narrow window's
 * composer. The shell says how big its window is, in CSS pixels (`window` in the context),
 * and each media rule's width and height features are answered for that size: replaced by
 * a feature that is always true or never, the rest of the query left to the browser.
 *
 * Lengths in viewport units mean the window too where they place what is in the page's flow:
 * the Revisione tab's empty state a sixth of the window down, the space after a chat's last
 * message, a picture's height. Those rules' `vh` and `vw` are lengths of the window
 * (`windowUnits`); the rest keep the page's (a page fills its surface with `100dvh`, a menu
 * keeps inside it).
 *
 * Rules are rewritten in place, their own text kept to be read again when the window changes;
 * sheets that come later (a lazy chunk's, the style's, the colour theme's repaint) are
 * rewritten as they come.
 */
const HAS_FEATURE = /\((min|max)-(width|height)\s*:\s*[\d.]+px\s*\)/;
const original = new WeakMap<CSSMediaRule, string>();
/** The rules whose viewport units are the window's. */
const IN_FLOW = [".rv-empty", ".timeline-spacer", ".attachment-preview"];
const unitsDone = new WeakSet<CSSStyleRule>();

function inWindowUnits(rule: CSSStyleRule) {
  if (unitsDone.has(rule) || !IN_FLOW.some((s) => rule.selectorText.includes(s))) return;
  unitsDone.add(rule);
  const style = rule.style;
  for (const name of Array.from(style)) {
    const value = style.getPropertyValue(name);
    const next = windowUnits(value);
    if (next !== value) style.setProperty(name, next, style.getPropertyPriority(name));
  }
}
let size: readonly [number, number] | null = null;

function rewrite(rules: CSSRuleList, window: readonly [number, number]) {
  for (const rule of Array.from(rules)) {
    if (rule instanceof CSSMediaRule) {
      const text = original.get(rule) ?? rule.media.mediaText;
      if (HAS_FEATURE.test(text)) {
        original.set(rule, text);
        const answered = answer(text, window);
        if (rule.media.mediaText !== answered) rule.media.mediaText = answered;
      }
    }
    if (rule instanceof CSSStyleRule) inWindowUnits(rule);
    if ("cssRules" in rule) rewrite((rule as CSSGroupingRule).cssRules, window);
  }
}

function rewriteAll() {
  if (!size) return;
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      rewrite(sheet.cssRules, size);
    } catch {
      // A sheet of another origin cannot be read; the app has none.
    }
  }
}

/** Answers media queries for the shell's window from now on. Once per page. */
export function followWindowMedia() {
  const apply = () => {
    const window = surfaceContext.get().window;
    if (!window || (size && size[0] === window[0] && size[1] === window[1])) return;
    size = window;
    document.documentElement.style.setProperty("--cc-window-vh", `${window[1] / 100}px`);
    document.documentElement.style.setProperty("--cc-window-vw", `${window[0] / 100}px`);
    rewriteAll();
  };
  surfaceContext.subscribe(apply);
  apply();
  // Sheets added or replaced later, and those whose file finishes loading.
  new MutationObserver((changes) => {
    if (!size) return;
    if (changes.some((c) => [...c.addedNodes].some((n) => n instanceof HTMLStyleElement || n instanceof HTMLLinkElement) || c.type === "characterData"))
      rewriteAll();
    for (const change of changes)
      for (const node of change.addedNodes) if (node instanceof HTMLLinkElement) node.addEventListener("load", rewriteAll, { once: true });
  }).observe(document.head, { childList: true, subtree: true, characterData: true });
}

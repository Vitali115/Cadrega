// @ts-nocheck
/* The canvas editor from the supplied canvas-ui.html, ported 1:1 in look and
   behaviour. What differs is the boundary: it mounts in a shadow root, scales
   its 1440-wide logical UI to the host, and reads and writes artifacts through
   a backend (the core's artifact folders) instead of localStorage. Tweaks,
   comments and Play are left out on purpose. */
import css from "./canvas.css?inline";
import markup from "./canvas.html?raw";
import cxCss from "../cx.css?inline";
import { icons as CX_ICONS } from "../icons";
import { subscribeLocale, t, tPlural } from "../i18n";
import { PageGutter } from "./pageGutter.js";

const ICONS = {
  'sidebar':'<rect x="3" y="3" width="18" height="18" rx="1.5"/><path d="M9 3v18"/>',
  'split':'<rect x="3" y="3" width="18" height="18" rx="1.5"/><path d="M12 3v18"/>',
  'split-horizontal':'<rect x="3" y="3" width="18" height="18" rx="1.5"/><path d="M3 14h18"/>',
  'arrow-left':'<path d="M19 12H5m6-6-6 6 6 6"/>',
  'arrow-right':'<path d="M5 12h14m-6-6 6 6-6 6"/>',
  'chevron-down':'<path d="m5 9 7 7 7-7"/>',
  'chevron-right':'<path d="m9 5 7 7-7 7"/>',
  'cursor':'<path d="m4 3 5.5 18 3.7-7.2L20 11 4 3Z"/><path d="m13.2 13.8 5 5"/>',
  'hand':'<path d="M8 12V6a1.6 1.6 0 0 1 3.2 0v5-7a1.6 1.6 0 0 1 3.2 0v7-6a1.6 1.6 0 0 1 3.2 0v6-3a1.6 1.6 0 0 1 3.2 0v6c0 5-3.2 8-7.2 8-3.2 0-4.5-1.3-6.2-3.4L3.5 14a1.7 1.7 0 0 1 2.5-2.2L8 14"/>',
  'text':'<path d="M4 4h16M12 4v17M8 21h8M4 4v3m16-3v3"/>',
  'frame':'<path d="M8 2v20M16 2v20M2 8h20M2 16h20"/>',
  'sticky':'<path d="M20 13V4H4v16h9l7-7Z"/><path d="M13 20v-7h7"/>',
  'pen':'<path d="m15.5 3.5 5 5M4 15 16 3a2 2 0 0 1 3 0l2 2a2 2 0 0 1 0 3L9 20l-6 1 1-6Z"/>',
  'shapes':'<path d="M13 8a7 7 0 1 0-5 8"/><rect x="9" y="9" width="12" height="12" rx="1.5"/>',
  'rectangle':'<rect x="3" y="5" width="18" height="14" rx=".5"/>',
  'rounded':'<rect x="3" y="5" width="18" height="14" rx="4"/>',
  'circle':'<circle cx="12" cy="12" r="9"/>',
  'line':'<path d="M4 20 20 4"/>',
  'arrow':'<path d="M4 20 20 4M9 4h11v11"/>',
  'diamond':'<path d="m12 2 10 10-10 10L2 12Z"/>',
  'triangle':'<path d="m12 3 10 18H2Z"/>',
  'star':'<path d="m12 2 3 6.5 7 1-5 5 1 7-6-3.5L6 21l1-6.5-5-5 7-1Z"/>',
  'lock':'<rect x="5" y="10" width="14" height="12" rx="2"/><path d="M8 10V6a4 4 0 0 1 8 0v4M12 14v4"/>',
  'expand':'<path d="M14 3h7v7m0-7-8 8M10 21H3v-7m0 7 8-8"/>',
  'x':'<path d="m6 6 12 12M6 18 18 6"/>',
  'check':'<path d="m4 12 5 5L20 6"/>',
  'more':'<circle cx="5" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1" fill="currentColor" stroke="none"/>',
  'zoom':'<circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 5 5M8 10.8h5.6M10.8 8v5.6"/>',
  'mic':'<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8"/>',
  'copy':'<rect x="3" y="7" width="12" height="15" rx="2"/><path d="M9 7V2h7l5 5v10a2 2 0 0 1-2 2h-4M16 2v5h5"/>',
  'duplicate':'<rect x="8" y="8" width="13" height="13" rx="1.5"/><path d="M16 8V3H3v13h5"/>',
  'plus':'<path d="M12 4v16M4 12h16"/>',
  'minus':'<path d="M4 12h16"/>',
  'download':'<path d="M12 3v12m-5-5 5 5 5-5M4 15v6h16v-6"/>',
  'upload':'<path d="M12 17V5m-5 5 5-5 5 5M4 15v6h16v-6"/>',
  'palette':'<path d="M12 3a9 9 0 1 0 0 18h1c3 0 1-4 3-5s5 1 5-4a9 9 0 0 0-9-9Z"/><circle cx="7.5" cy="9" r=".8"/><circle cx="11" cy="6.5" r=".8"/><circle cx="15" cy="7.5" r=".8"/><circle cx="17.5" cy="11" r=".8"/>',
  'share':'<path d="M12 16V2m-5 5 5-5 5 5M8 9H4v13h16V9h-4"/>',
  'refresh':'<path d="M20 8a9 9 0 1 0 .5 8M20 3v5h-5"/>',
  'pin':'<path d="m15 3 6 6-5 2-3 6-3-3-6 6 5-7-3-3 6-3 3-4Z"/>',
  'trash':'<path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/>',
  'file':'<path d="M5 2h9l5 5v15H5V2Z"/><path d="M14 2v6h5"/>',
  'folder':'<path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6Z"/>',
  'grid':'<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  'undo':'<path d="m9 4-6 6 6 6M3 10h11a7 7 0 0 1 7 7v3"/>',
  'redo':'<path d="m15 4 6 6-6 6m6-6H10a7 7 0 0 0-7 7v3"/>',
  'help':'<circle cx="12" cy="12" r="10"/><path d="M9 8a3 3 0 1 1 4 3c-1 .5-1 1-1 3m0 3h.01"/>',
  'robot':'<rect x="4" y="8" width="16" height="12" rx="2"/><path d="M12 4v4M8 13h.01M16 13h.01M9 17h6"/>'
};
const icon = (name, extra = '') => `<svg class="icon ${name.startsWith('chevron') ? 'chevron' : ''} ${extra}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ICONS.rectangle}</svg>`;
/** Cadrega's icons (icons.ts), drawn as the app's Icon draws them: the menus' glyphs. */
const cxIcon = (name, cls = '') => `<svg class="icon ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${CX_ICONS[name] ?? ''}</svg>`;
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// A colour from a canvas's data, as it may enter CSS: a hex colour, rgb()/hsl() of numbers, a
// colour's name, one of the page's own variables, or none. Anything else (a value that would add
// declarations: `red;position:fixed`) is the default: the data may come from another Computer's
// core, and with this Mac's own from what a model wrote (docs/connect.md).
const COLOR = /^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla)\([0-9.,%\s/deg]+\)|[a-z]{3,24}|var\(--[a-z0-9-]{1,40}\))$/i;
const cssColor = (value, fallback) => (typeof value === 'string' && COLOR.test(value.trim()) ? value.trim() : fallback);
const clone = (value) => JSON.parse(JSON.stringify(value));
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
const uid = (prefix = 'id') => prefix + '-' + Math.random().toString(36).slice(2, 9);
const round = (n) => Math.round(n * 100) / 100;
// A number for markup or a style: the canvas's own value only if it is a finite number. What a
// canvas says reaches the page's markup as numbers made here, colours that passed cssColor and
// text through esc: never as characters of its own (backend.ts accepts canvases by their schema
// first; this keeps the drawing safe even of one that slipped by).
const num = (value, fallback = 0) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
const INKS = {default:'#51482c',gray:'#66655f',red:'#b62226',orange:'#a25e12',green:'#2a7139',teal:'#29776b',blue:'#2964ae',purple:'#7740a1',pink:'#a73e68'};
const FILLS = {yellow:'#fff7a1',gray:'#e9e9e4',red:'#ffd3cf',orange:'#ffdcbb',green:'#d8edbb',teal:'#c5ebe4',blue:'#cbdffa',purple:'#e5d2f4',pink:'#f8cfe5',white:'#ffffff'};
const SIZES = [14, 24, 40, 72, 120];
const NAMED_SIZES = {s:14,m:24,l:40,xl:72,xxl:120};
function sizeLabel(px) {
  switch (px) {
    case 14: return t('canvas.size.small');
    case 24: return t('canvas.size.medium');
    case 40: return t('canvas.size.large');
    case 72: return t('canvas.size.extraLarge');
    case 120: return t('canvas.size.huge');
    default: return px + 'px';
  }
}
function colorLabel(name) {
  switch (name) {
    case 'default': return t('canvas.color.defaultInk');
    case 'yellow': return t('canvas.color.yellow');
    case 'gray': return t('canvas.color.gray');
    case 'red': return t('canvas.color.red');
    case 'orange': return t('canvas.color.orange');
    case 'green': return t('canvas.color.green');
    case 'teal': return t('canvas.color.teal');
    case 'blue': return t('canvas.color.blue');
    case 'purple': return t('canvas.color.purple');
    case 'pink': return t('canvas.color.pink');
    case 'white': return t('canvas.color.white');
    default: return name ? name[0].toUpperCase() + name.slice(1) : '';
  }
}
function shapeLabel(shape) {
  switch (shape) {
    case 'rectangle': return t('canvas.shape.rectangle');
    case 'rounded': return t('canvas.shape.rounded');
    case 'circle': return t('canvas.shape.circle');
    case 'line': return t('canvas.shape.line');
    case 'arrow': return t('canvas.shape.arrow');
    case 'diamond': return t('canvas.shape.diamond');
    case 'triangle': return t('canvas.shape.triangle');
    case 'star': return t('canvas.shape.star');
    default: return shape;
  }
}
function localizeStaticDom(root) {
  const set = (selector, attrs, text) => {
    const el = root.querySelector(selector);
    if (!el) return;
    if (attrs) for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    if (text !== undefined) el.textContent = text;
  };
  set('#viewport', {'aria-label': t('canvas.viewport.ariaLabel')});
  set('#menu-button', {'aria-label': t('canvas.menu.buttonAriaLabel'), 'data-tip': t('canvas.menu.buttonTip')});
  set('#fancy-toolbar', {'aria-label': t('canvas.toolbar.drawingAriaLabel')});
  set('#fancy-toolbar [data-tool="select"]', {'data-tip': t('canvas.tool.selectTip'), 'aria-label': t('canvas.tool.selectAria')});
  set('#fancy-toolbar [data-tool="hand"]', {'data-tip': t('canvas.tool.handTip'), 'aria-label': t('canvas.tool.handAria')});
  set('#fancy-toolbar [data-tool="pen"]', {'data-tip': t('canvas.tool.markerTip'), 'aria-label': t('canvas.tool.markerAria')});
  set('#fancy-toolbar [data-tool="text"]', {'data-tip': t('canvas.tool.textTip'), 'aria-label': t('canvas.tool.textAria')});
  set('#fshape-tool', {'aria-label': t('canvas.tool.shapesGroupAria'), 'data-tip': t('canvas.tool.shapesGroupTip')});
  set('#fshape-tool [data-shape="circle"]', {'aria-label': t('canvas.tool.ellipseAria')});
  set('#fshape-tool [data-shape="rectangle"]', {'aria-label': t('canvas.tool.rectangleAria')});
  set('#fancy-toolbar [data-shape="arrow"]', {'data-tip': t('canvas.tool.arrowTip'), 'aria-label': t('canvas.tool.arrowAria')});
  set('#fancy-toolbar [data-tool="note"]', {'data-tip': t('canvas.tool.noteTip'), 'aria-label': t('canvas.tool.noteAria')});
  set('#simple-toolbar', {'aria-label': t('canvas.toolbar.simpleAriaLabel')});
  set('#simple-toolbar [data-tool="select"]', {'data-tip': t('canvas.tool.selectTip'), 'aria-label': t('canvas.tool.select')});
  set('#simple-toolbar [data-tool="hand"]', {'data-tip': t('canvas.tool.simpleHandTip'), 'aria-label': t('canvas.tool.hand')});
  set('#simple-toolbar [data-tool="text"]', {'data-tip': t('canvas.tool.textTip'), 'aria-label': t('canvas.tool.text')});
  set('#simple-toolbar [data-tool="frame"]', {'data-tip': t('canvas.tool.artboardTip'), 'aria-label': t('canvas.tool.artboard')});
  set('#simple-toolbar [data-tool="note"]', {'data-tip': t('canvas.tool.noteTip'), 'aria-label': t('canvas.tool.note')});
  set('#simple-toolbar [data-tool="pen"]', {'data-tip': t('canvas.tool.drawTip'), 'aria-label': t('canvas.tool.draw')});
  set('#shapes-button', {'data-tip': t('canvas.tool.shapes'), 'aria-label': t('canvas.tool.shapes')});
  set('#empty-state .es-title', null, t('canvas.empty.title'));
  // «… o {browse}»: the link sits where the sentence puts it, in either language.
  const [lead, tail = ''] = t('canvas.empty.description', { browse: '\u0000' }).split('\u0000');
  set('#empty-state .es-lead', null, lead);
  set('#empty-state .es-tail', null, tail);
  set('#empty-state .es-browse', null, t('canvas.empty.browse'));
  set('#empty-state .es-release', null, t('canvas.empty.release'));
  for (const [hint, key] of [['.es-draw', 'canvas.empty.drawHint'], ['.es-ask', 'canvas.empty.askHint']]) {
    const words = root.querySelector(`#empty-state ${hint} .es-words`); if (!words) continue;
    const text = t(key), drawn = handwriting(text);
    words.setAttribute('aria-label', text);
    words.innerHTML = drawn ?? `<span class="es-script">${esc(text)}</span>`;
  }
}
/* The empty page's hand: single-stroke letters as the approved concept drew them
   (affiancato.dc.html), plus w, f and k for English, each [advance, path] on a
   30 px line with the baseline at y≈18. No font is loaded: the hints are paths,
   offline in every theme. A letter it lacks gives null, and the hint falls back
   to a system script face. */
const HAND = {
  ' ': [5.6], '’': [4.6, 'M1.7 -14.1L.2 -10.7'], "'": [4.6, 'M1.7 -14.1L.2 -10.7'],
  a: [9.5, 'M6.4 -6.9C5.1 -10.8 -1.9 -1.3 1.1 .1C2.5 1 5.2 -3.2 6.7 -7.7Q5 -.8 7.9 -.4'],
  b: [9.6, 'M1.5 -15Q.7 -8.9 .6 -.2C2 -5 5.1 -8.8 6.8 -7.4Q9.4 -4.5 1.4 .3'],
  c: [8.6, 'M5.9 -6.3C7.2 -11.1 -1.8 -5.8 .7 -.9Q2.2 1.5 7 -2.4'],
  d: [9.5, 'M6 -6.4C3.6 -11.7 -2.5 .1 1.6 0C6.5 .4 9.2 -16.2 8.6 -15.4Q8.2 -16.2 6.9 -6Q6.3 -2 7.3 .3'],
  e: [8.6, 'M.6 -3.3C9.5 -4.7 5.4 -11.7 1.3 -6C-1.6 -1.7 1 .6 3.1 .1Q5.4 -.4 7.1 -2.4'],
  f: [6.4, 'M.9 -4.4C6.4 -13.8 3.4 -18.9 2 -12.4Q.9 -5.6 1.1 7.6M-1.2 -7.1Q2.1 -7.9 5.6 -7.6'],
  g: [9.6, 'M6.8 -6.2C5.5 -11.3 -2.7 -.4 1.6 -.2C3.1 -.2 6 -4.5 6.8 -7.4C6.5 1.5 6 8.7 2.4 8.6C-.9 8.5 1.5 4 8.8 1.8'],
  h: [9.5, 'M2.4 -15C1.8 -10.4 .3 -3.5 .5 .3C2.3 -4.4 6.9 -11.5 6.5 -6Q5.6 .1 8 -.4'],
  i: [4.6, 'M1.5 -7.2Q.9 -4.1 1.3 -.3 M2 -11.6l.1 -.6'],
  k: [9.2, 'M2.4 -15C1.8 -10.4 .3 -3.5 .5 .3C1.6 -3.6 3.8 -7.4 6.2 -7.6C8.6 -7.7 6.6 -3.9 2.2 -3.6Q5.2 -2.6 6 -.9Q6.8 .5 8.4 -.5'],
  l: [5.6, 'M.9 -4.4C6.4 -13.8 3.1 -18.9 1.8 -12.3Q-.6 -1.2 2.8 -.1'],
  m: [13.6, 'M1 -7.1Q1.5 -5 .4 -.2C1.8 -3.7 6.7 -13.6 5.1 -.5C7 -5.8 10.1 -10.8 10.4 -6.5Q10.4 .3 12 -.8'],
  n: [9.5, 'M.8 -7.2Q1.1 -4.3 .3 -.1C3.4 -6.5 6.9 -11.3 6.4 -5.5Q6.1 -.2 8 -.5'],
  o: [9.6, 'M5.4 -8.1C1 -9 -.9 -.3 2.2 .1C6.1 .7 8.9 -7.9 4.1 -7.2'],
  p: [9.5, 'M1.3 -7.7L1 7C.7 -.8 2 -7 5.5 -7.8C9.6 -8.6 6.7 -1.4 1.5 -.1'],
  r: [7.6, 'M.8 -7.3Q1.1 -4.5 .5 0Q3.1 -8.2 6.4 -7.7'],
  s: [7.6, 'M5.8 -7.2C5.4 -9.1 -.9 -6.8 1.7 -4.6C2.7 -3.9 7.2 -2.6 4.7 -.8Q2.5 .7 .2 -.3'],
  t: [6.6, 'M2.4 -12Q-.2 1.4 4.8 -.5M-.9 -7.4Q3.2 -8.3 6 -8.1'],
  u: [9.6, 'M1.3 -7C-1 1.5 2.2 3.4 6.5 -7.4Q5.8 -.8 7.6 -.3'],
  w: [12.8, 'M.9 -7.3C-.4 -2.6 .6 .6 2.3 -.1C3.6 -.7 4.5 -3.6 5.2 -6.2C5 -2.2 5.9 .6 7.5 -.1C9.2 -.9 10.4 -4.4 10.6 -7.6Q10.9 -6 12.4 -6.3'],
  D: [12.6, 'M2 -12Q1 -7 1.3 .5 M-1 -11.8C6 -16.8 12 -14 10 -7.5Q8 -.6 1 .3'],
  O: [12.6, 'M6.5 -13.1C1.5 -14.1 -2.6 -.2 3.5 .4C10 .7 14 -14.6 7.3 -14L5 -12.4'],
};
// Each letter a little off the line, [baseline, skew, turn, height], as the concept's were.
const HAND_JITTER = [[18,-11,2.4,1],[18.89,-9.8,-2.4,1.062],[18.65,-13.3,2.39,.984],[18.06,-8.1,-2.38,.942],[18.21,-14,2.37,1.031],[18.44,-8.4,-2.35,1.05],[17.73,-12.7,2.33,.956],[17.25,-10.2,2.27,1.054],[18.39,-8.3,2.2,.939],[18.03,-14,-2.15,.991],[18.32,-8.2,2.11,1.063],[18.92,-13.1,-2.06,.993],[18.54,-10,2,.939],[17.43,-10.7,-1.95,1.023],[17.11,-12.5,1.89,1.055],[17.72,-8.6,-1.82,.963],[17.94,-13.9,1.76,.954],[17.57,-8.1,-1.69,1.049],[17.82,-13.4,1.62,1.033],[18.8,-9.6,-1.54,.943],[19.08,-11.2,1.46,.981],[18.22,-12,-1.38,1.062]];
function handwriting(text) {
  let x = 4, i = 0, paths = '';
  for (const ch of String(text)) {
    const glyph = own(HAND, ch); if (!glyph) return null;
    if (glyph[1]) { const [y, skew, turn, tall] = HAND_JITTER[i++ % HAND_JITTER.length]; paths += `<path transform="translate(${x.toFixed(1)} ${y}) skewX(${skew}) rotate(${turn}) scale(1 ${tall})" d="${glyph[1]}"/>`; }
    x += glyph[0];
  }
  const w = Math.ceil(x + 3);
  return `<svg class="es-writing" width="${w}" height="30" viewBox="0 0 ${w} 30" aria-hidden="true">${paths}</svg>`;
}
// A key that comes from a canvas (another Computer's, maybe) counts only if it is the table's own:
// "constructor" or "__proto__" are not colours or sizes.
const own = (table, key) => (typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : undefined);
const UNIT = 1.6;
const ASSET_KIND = (id) => { const m = /\.([a-z0-9]+)$/i.exec(id); const ext = m?.[1]?.toLowerCase(); return ext === 'html' || ext === 'htm' ? 'html' : ['png','jpg','jpeg','webp','gif','svg'].includes(ext) ? 'image' : null; };
const EMPTY = {v:3,title:'',pages:[{id:'page-1',name:'Page 1'}],boards:{},notes:{},shapes:{},order:[]};

/** canvas.json text, also as Files wraps it in an <artifact-file-content> tag. */
function readConfigText(text) {
  const match = text.match(/<artifact-file-content>\s*(\{[\s\S]*\})\s*<\/artifact-file-content>/);
  const cfg = JSON.parse(match ? match[1] : text);
  if (!cfg || !Array.isArray(cfg.pages) || !cfg.pages.length || typeof cfg.boards !== 'object' || cfg.boards === null || Array.isArray(cfg.boards)) throw Error(t('canvas.error.invalidConfig'));
  return cfg;
}

class CanvasEditor {
  constructor(root, host, options) {
    this.root = root; this.host = host; this.options = options; this.backend = options.backend;
    this.app = root.getElementById('app');
    this.app.innerHTML = this.app.innerHTML.replace(/\{\{([a-z-]+)\}\}/g, (_, n) => icon(n));
    this.$ = (id) => root.getElementById(id);
    localizeStaticDom(root);
    this.viewport = this.$('viewport'); this.world = this.$('world');
    this.lifetime = new AbortController();
    this.artifacts = []; this.artifact = null; this.activeId = null; this.loaded = new Map();
    this.guides = true; this.mode = 'canvas';
    this.selection = new Set(); this.tool = 'select'; this.shapeTool = 'rectangle'; this.camera = {x:0, y:0, z:.33};
    this.histories = new Map(); this.currentMenu = null; this.modalCallback = null;
    this.previewStates = new Map(); this.previewAsk = null; this.previewAskTimer = 0; this.warmTimer = 0;
    this.fontTab = 'theme'; this.clipboard = null; this.space = false; this.drag = null; this.editing = null; this.previewId = null; this.previewFit = 'fit';
    this.dirty = false; this.saving = new Set(); this.writing = Promise.resolve(); this.engaged = false; this.pageId = null;
    this.setTheme(options.theme || 'dark'); this.setToolbar(options.toolbar || 'fancy'); this.setTool('select'); this.dictation = null; this.dictationState = 'idle'; this.dictationTarget = null;
    this.gutter = new PageGutter(this.$('page-gutter'), {
      pages: () => this.config.pages,
      current: () => this.config.pages.findIndex(p => p.id === this.pageId),
      onSelect: (i) => { const p = this.config.pages[i]; if (p && p.id !== this.pageId) this.setPage(p.id); },
      map: (i) => this.pageMap(this.config.pages[i]?.id),
      onShow: (i) => { const id = this.config.pages[i]?.id; this.askPreviews(Object.entries(this.config.boards).filter(([, b]) => b.page === id).map(([k]) => k), true); },
    });
    this.resize(); this.installEvents();
    this.unsubLocale = subscribeLocale(() => {
      localizeStaticDom(this.root);
      this.closeMenus();
      if (this.artifact) this.render();
    });
    this.unsubscribe = this.backend.subscribe((push) => this.onPush(push));
    this.ready = this.boot(options.artifactId, options.page).catch((e) => { this.toast(t('canvas.toast.unavailable', { message: e.message || e })); });
  }
  get config() { return this.artifact?.config ?? EMPTY; }
  get s() { return this.camera.z * UNIT; }
  get page() { return this.config.pages.find(p => p.id === this.pageId) || this.config.pages[0]; }
  get vw() { return this.viewport.clientWidth; }
  get vh() { return this.viewport.clientHeight; }
  summaryOf(id) { return this.artifacts.find(a => a.id === id); }
  cssVar(name) { return getComputedStyle(this.app).getPropertyValue(name).trim(); }

  // ── Boot, artifacts and the backend ──
  async boot(artifactId, page) {
    await this.refreshList(false);
    let id = artifactId && this.summaryOf(artifactId) ? artifactId : this.artifacts[0]?.id;
    if (!id) { const created = await this.backend.create({title: typeof t === 'function' ? t('canvas.untitled') : 'Untitled'}); this.loaded.set(created.id, created); await this.refreshList(false); id = created.id; }
    await this.switchArtifact(id, true, page);
  }
  async refreshList(render = true) {
    this.artifacts = await this.backend.list();
    if (render) this.renderHeader();
  }
  async load(id) {
    if (this.loaded.has(id)) return this.loaded.get(id);
    const a = await this.backend.get(id);
    if (a) this.loaded.set(id, a);
    return a;
  }
  async switchArtifact(id, record = true, pageId) {
    const a = await this.load(id); if (!a) return;
    this.finishEdit(); this.rememberCamera(); this.artifact = a; this.activeId = id;
    this.pageId = pageId && a.config.pages.some(p => p.id === pageId) ? pageId : a.ui.pageId || a.config.launch?.page || a.config.pages[0].id;
    if (!this.config.pages.some(p => p.id === this.pageId)) this.pageId = this.config.pages[0].id;
    this.selection.clear(); this.mode = 'canvas'; this.closeMenus(); this.render(); this.restoreCamera();
    this.options.onArtifact?.(id, this.pageId);
  }
  /** Another writer, an agent usually, changed something: the app shows it at once. */
  onPush(push) {
    if (push.kind === 'open') return;
    if (push.kind === 'preview') { this.mergePreviews(push.artifactId, {[push.board]: {file: push.file, current: true}}); return; }
    if (push.kind === 'created' || push.kind === 'deleted') {
      if (push.artifactId !== this.activeId) this.loaded.delete(push.artifactId);
      void this.refreshList().then(() => {
        if (push.kind === 'deleted' && push.artifactId === this.activeId) {
          this.loaded.delete(push.artifactId); this.artifact = null; this.activeId = null;
          const next = this.artifacts[0]?.id;
          return next ? this.switchArtifact(next) : this.boot();
        }
      });
      return;
    }
    if (push.artifactId !== this.activeId) { this.loaded.delete(push.artifactId); void this.refreshList(); return; }
    // Our own writes come back as pushes too: an upload carries no revision, a save one we already hold.
    if (push.origin === 'ui' && (this.dirty || this.saving.size || !push.revision || push.revision <= this.artifact.revision)) return;
    void this.reloadActive(push.origin === 'agent');
  }
  async reloadActive(fromAgent = false) {
    const id = this.activeId;
    await Promise.allSettled([...this.saving]);
    const a = await this.backend.get(id);
    if (!a || this.activeId !== id) return;
    // Whatever was typed in the last moment gives way: the stored artifact wins.
    this.finishEdit(false); this.dirty = false; clearTimeout(this.saveTimer);
    // A local undo must not restore geometry from before another writer's edit.
    const {coordination: _oldContext, ...oldDesign} = this.config;
    const {coordination: _newContext, ...newDesign} = a.config;
    if (JSON.stringify(oldDesign) !== JSON.stringify(newDesign) || this.artifact.assetRevision !== a.assetRevision) this.histories.delete(id);
    this.artifact = a; this.loaded.set(id, a);
    if (!a.config.pages.some(p => p.id === this.pageId)) this.pageId = a.config.pages[0].id;
    for (const k of [...this.selection]) if (!this.entity(k).value) this.selection.delete(k);
    this.render(); void this.refreshList();
    if (fromAgent) this.toast(t('canvas.toast.updated'));
  }
  assetFor(id) {
    const a = this.artifact?.assets?.[id]; if (!a) return null;
    return {kind: a.kind, url: this.backend.assetURL(this.artifact.id, id) + '&v=' + (a.updatedAt || 0)};
  }

  // ── Geometry ──
  resize() {
    const W = this.host.clientWidth, H = this.host.clientHeight; if (!W || !H) return;
    const oldW = this.vw || 0, oldH = this.vh || 0;
    this.u = clamp(W / 1000, .6, 1);
    this.width = W / this.u; this.height = H / this.u;
    this.app.style.setProperty('--ui-scale', this.u);
    this.app.style.width = this.width + 'px'; this.app.style.height = this.height + 'px';
    this.app.classList.toggle('compact', this.width < 1100);
    if (this.autoFit && this.artifact) this.restoreCamera();
    else {
      if (oldW && this.camera) { this.camera.x += (this.vw - oldW) / 2; this.camera.y += (this.vh - oldH) / 2; }
      if (this.camera) this.updateCamera();
    }
    if (this.mode === 'preview') this.renderPreview();
    this.gutter?.layout(); this.layoutEmpty();
  }
  logicalRect(el) { const r = el.getBoundingClientRect(), b = this.app.getBoundingClientRect(); return {left:(r.left-b.left)/this.u, top:(r.top-b.top)/this.u, width:r.width/this.u, height:r.height/this.u, right:(r.right-b.left)/this.u, bottom:(r.bottom-b.top)/this.u}; }
  viewportPoint(e) { const r = this.viewport.getBoundingClientRect(); return {x:(e.clientX-r.left)/this.u, y:(e.clientY-r.top)/this.u}; }
  worldPoint(p) { return {x:(p.x-this.camera.x)/this.s, y:(p.y-this.camera.y)/this.s}; }
  pageBoards() { const order = this.config.order || Object.keys(this.config.boards); const keys = [...order, ...Object.keys(this.config.boards).filter(k => !order.includes(k))]; return keys.filter(k => this.config.boards[k]?.page === this.pageId).map(k => [k, this.config.boards[k]]); }
  pageNotes() { return Object.entries(this.config.notes || {}).filter(([, n]) => n.page === this.pageId); }
  pageShapes() { return Object.entries(this.config.shapes || {}).filter(([, n]) => n.page === this.pageId); }
  entity(key) { const i = key.indexOf(':'); const type = key.slice(0, i), id = key.slice(i + 1); const group = type === 'b' ? 'boards' : type === 'n' ? 'notes' : 'shapes'; return {type, id, group, value: this.config[group]?.[id]}; }
  allKeys() { return [...this.pageBoards().map(([k]) => 'b:' + k), ...this.pageNotes().map(([k]) => 'n:' + k), ...this.pageShapes().map(([k]) => 's:' + k)]; }
  entityElement(key) { return [...this.world.children].find(e => e.dataset.key === key); }
  box(key) {
    const {type, value: v} = this.entity(key); if (!v) return null;
    if (type !== 'n') return {x:v.x, y:v.y, w:v.w||1, h:v.h||1};
    const el = this.entityElement(key); return {x:v.x, y:v.y, w:el?.offsetWidth||v.w||240, h:el?.offsetHeight||v.maxH||120};
  }
  bounds(keys = this.allKeys()) {
    const bs = keys.map(k => this.box(k)).filter(Boolean); if (!bs.length) return {x:0, y:0, w:800, h:600};
    const x = Math.min(...bs.map(b => b.x)), y = Math.min(...bs.map(b => b.y));
    return {x, y, w:Math.max(...bs.map(b => b.x + b.w)) - x, h:Math.max(...bs.map(b => b.y + b.h)) - y};
  }
  /** Where something new lands: where it was asked for, moved right past whatever it would cover. */
  freeSpot(box, keys = this.allKeys(), gap = 80) {
    const boxes = keys.map(k => this.box(k)).filter(Boolean); let x = box.x;
    for (let i = 0; i < 60; i++) {
      const hits = boxes.filter(o => x < o.x + o.w && x + box.w > o.x && box.y < o.y + o.h && box.y + box.h > o.y);
      if (!hits.length) break;
      x = Math.max(...hits.map(o => o.x + o.w)) + gap;
    }
    return {x: Math.round(x), y: Math.round(box.y)};
  }
  screenBox(b) { return {x:this.camera.x + b.x*this.s, y:this.camera.y + b.y*this.s, w:b.w*this.s, h:b.h*this.s}; }
  isTitle(n) { return !!n.kind?.startsWith('title'); }
  ink(n) { return cssColor(n.ink, '') || (this.isTitle(n) && !n.color ? 'var(--title-ink)' : own(INKS, n.color) || INKS.default); }
  inkColor(n) { const v = this.ink(n); return v.startsWith('var(') ? this.cssVar('--title-ink') || '#eeeeeb' : v; }
  fill(n) { return cssColor(n.fill, FILLS.yellow); }
  noteSize(n) { return typeof n.size === 'number' ? n.size : own(NAMED_SIZES, n.size) || (this.isTitle(n) ? 72 : 14); }

  // ── Rendering ──
  boardMarkup(id, b, preview = false) {
    const a = this.assetFor(id);
    if (a?.kind === 'html') return `<iframe title="${esc(b.title || id)}" sandbox="allow-scripts allow-forms allow-modals" src="${esc(a.url)}" loading="lazy"${preview ? '' : ' tabindex="-1"'}></iframe>`;
    if (a) return `<img class="board-image" src="${esc(a.url)}" alt="${esc(b.title || id)}" draggable="false">`;
    if (/^(?:Artboard|Tavola)\b/i.test(b.title || '') || b.blank) return '<div class="blank-board"></div>';
    const mobile = b.w <= 450 && b.h > 600;
    return `<div class="board-placeholder ${mobile ? 'mobile' : ''}"><div class="placeholder-eyebrow">${esc(this.config.title || 'Design')}${mobile ? ' / ' : ' — '}${esc(this.config.pages.find(p => p.id === b.page)?.name || 'Design')}</div><div class="placeholder-title">${esc(b.title || id)}</div><div class="placeholder-art"></div><div class="placeholder-lines"><i></i><i></i><i></i></div>${mobile ? `<div class="placeholder-button">${esc(t('canvas.placeholder.previewButton'))}</div>` : ''}<div class="placeholder-footer"><span>${esc(b.w)} × ${esc(b.h)}</span><span>${esc(t('canvas.placeholder.missingSource'))}</span></div></div>`;
  }
  render() {
    if (!this.artifact) return;
    this.renderHeader(); this.renderWorld(); this.renderMode(); this.updateCamera();
  }
  renderHeader() {
    if (this.artifact) this.options.onTitle?.(this.config.title || t('canvas.untitled'));
    this.gutter?.sync();
    // Once the canvas is quiet, the boards' previews catch up with their sources.
    clearTimeout(this.warmTimer);
    this.warmTimer = setTimeout(() => { if (this.config.pages.length > 1 || this.mode === 'grid') this.askPreviews(Object.keys(this.config.boards), false); }, 2500);
  }
  // ── Previews: the boards' real pictures (the core's canvas.previews), for the gutter and the grid ──
  /** Asks for these boards' previews; the core makes what is missing or out of date. */
  askPreviews(boards, urgent) {
    if (!this.backend.previews || !this.activeId || !boards.length) return;
    const id = this.activeId;
    if (this.previewAsk?.id !== id) this.previewAsk = {id, boards: new Set(), urgent: false};
    for (const b of boards) this.previewAsk.boards.add(b);
    this.previewAsk.urgent ||= urgent;
    if (this.previewAskTimer) return;
    this.previewAskTimer = setTimeout(() => {
      const ask = this.previewAsk; this.previewAsk = null; this.previewAskTimer = 0;
      if (!ask || ask.id !== this.activeId) return;
      this.backend.previews(ask.id, [...ask.boards], ask.urgent).then(states => this.mergePreviews(ask.id, states), () => {});
    }, 0);
  }
  mergePreviews(id, states) {
    const map = this.previewStates.get(id) ?? new Map(); this.previewStates.set(id, map);
    let changed = false;
    for (const [board, state] of Object.entries(states)) {
      if (state ? map.get(board)?.file === state.file : !map.has(board)) continue;
      changed = true; if (state) map.set(board, state); else map.delete(board);
    }
    if (changed && id === this.activeId) { this.gutter?.refresh(); if (this.mode === 'grid') this.renderGrid(false); }
  }
  /** The board's latest preview, current or not yet caught up; null until one exists. */
  previewSrc(board) {
    const state = this.previewStates.get(this.activeId)?.get(board);
    return state && this.backend.previewURL ? this.backend.previewURL(this.activeId, state.file, board) : null;
  }
  /** A page in miniature for the gutter's card: its boards (their previews where there
   * are some) and sticky notes, at their places. */
  pageMap(pageId) {
    const boards = Object.entries(this.config.boards || {}).filter(([, b]) => b.page === pageId).map(([id, b]) => ({x: b.x, y: b.y, w: b.w, h: b.h, kind: 'board', preview: this.previewSrc(id)}));
    const notes = Object.values(this.config.notes || {}).filter(n => n.page === pageId && !this.isTitle(n)).map(n => ({x: n.x, y: n.y, w: n.w || 240, h: n.h || Math.min(n.maxH || 140, 240), kind: 'note', fill: this.fill(n)}));
    return {items: [...boards, ...notes], boards: boards.length, notes: notes.length};
  }
  /** Updates the page's elements in place: a board's iframe reloads only when
   * its source or its stacking changed, never because a note moved. */
  renderWorld() {
    this.updateEmpty();
    if (this.editing) return;
    const wanted = [];
    for (const [id, b] of this.pageBoards()) wanted.push({key: 'b:' + id, cls: 'board', style: `left:${num(b.x)}px;top:${num(b.y)}px;width:${num(b.w)}px;height:${num(b.h)}px`, html: this.boardMarkup(id, b) + this.guideMarkup(b)});
    for (const [id, n] of this.pageNotes()) {
      const title = this.isTitle(n); const max = title ? `max-width:${num(n.maxW) || 1800}px;` : `width:${num(n.w) || 240}px;${num(n.maxH) ? `max-height:${num(n.maxH)}px;` : ''}`;
      wanted.push({key: 'n:' + id, cls: `note ${title ? 'is-title' : this.noteSize(n) >= 40 ? 'note-large' : ''}`, style: `left:${num(n.x)}px;top:${num(n.y)}px;${max}--note-bg:${this.fill(n)};--note-ink:${this.ink(n)};--note-size:${num(this.noteSize(n), 14)}px;color:${this.ink(n)};font-weight:${n.bold === true || title && n.bold !== false ? 700 : 400};font-style:${n.italic ? 'italic' : 'normal'}`, html: `<div class="note-text" spellcheck="false">${esc(n.text)}</div>`});
    }
    for (const [id, s] of this.pageShapes()) wanted.push({key: 's:' + id, cls: 'shape', style: `left:${num(s.x)}px;top:${num(s.y)}px;width:${num(s.w)}px;height:${num(s.h)}px`, html: this.shapeSVG(s)});
    const existing = new Map([...this.world.children].map(el => [el.dataset.key, el]));
    let cursor = this.world.firstElementChild;
    for (const w of wanted) {
      let el = existing.get(w.key);
      if (!el) { el = document.createElement('div'); el.dataset.key = w.key; }
      else existing.delete(w.key);
      if (el.className !== w.cls) el.className = w.cls;
      if (el.dataset.style !== w.style) { el.style.cssText = w.style; el.dataset.style = w.style; }
      if (el.dataset.html !== w.html) { el.innerHTML = w.html; el.dataset.html = w.html; }
      if (el !== cursor) this.world.insertBefore(el, cursor); else cursor = cursor.nextElementSibling;
    }
    for (const el of existing.values()) el.remove();
    for (const el of this.world.querySelectorAll('.note:not(.is-title)')) { if (el.scrollHeight > el.clientHeight + 1) el.dataset.clipped = 'true'; else delete el.dataset.clipped; }
    this.renderLabels(); this.renderSelection(); this.renderFormat();
  }
  guideMarkup(b) {
    if (!this.guides || !b.guides?.length) return '';
    return b.guides.filter(g => g.kind === 'columns').map(g => `<div class="layout-guides" style="padding:0 ${num(g.margin)}px;gap:${num(g.gutter)}px">${'<i class="column"></i>'.repeat(clamp(Math.trunc(num(g.count, 12)) || 12, 1, 64))}</div>`).join('');
  }
  shapeSVG(s) {
    const w = num(s.w) || 1, h = num(s.h) || 1, sw = clamp(num(s.strokeWidth, 3) || 3, 1, 24), stroke = esc(cssColor(s.stroke, '#eeeeeb')), fill = esc(cssColor(s.fill, 'none')); let shape = '';
    switch (s.type) {
      case 'pen': shape = `<polyline points="${(Array.isArray(s.points) ? s.points : []).map(p => [num(p?.[0]), num(p?.[1])].map(round).join(',')).join(' ')}" fill="none"/>`; break;
      case 'circle': shape = `<ellipse cx="${w/2}" cy="${h/2}" rx="${w/2}" ry="${h/2}"/>`; break;
      case 'line': case 'arrow': shape = `<path d="M0 ${s.flip ? h : 0} L${w} ${s.flip ? 0 : h}"/>`; if (s.type === 'arrow') { const angle = Math.atan2(s.flip ? -h : h, w), len = Math.max(14, sw * 5), ey = s.flip ? 0 : h; shape += `<path fill="none" d="M${w - len*Math.cos(angle-.5)} ${ey - len*Math.sin(angle-.5)} L${w} ${ey} L${w - len*Math.cos(angle+.5)} ${ey - len*Math.sin(angle+.5)}"/>`; } break;
      case 'diamond': shape = `<polygon points="${w/2},0 ${w},${h/2} ${w/2},${h} 0,${h/2}"/>`; break;
      case 'triangle': shape = `<polygon points="${w/2},0 ${w},${h} 0,${h}"/>`; break;
      case 'star': { const pts = Array.from({length: 10}, (_, i) => { const a = -Math.PI/2 + i*Math.PI/5, r = i % 2 ? .22 : .5; return `${w/2 + Math.cos(a)*w*r},${h/2 + Math.sin(a)*h*r}`; }); shape = `<polygon points="${pts.join(' ')}"/>`; break; }
      default: shape = `<rect width="${w}" height="${h}" rx="${s.type === 'rounded' ? Math.min(w, h) * .12 : 0}"/>`;
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" overflow="visible">${shape}</svg>`;
  }
  renderLabels() {
    if (this.mode !== 'canvas') { this.$('board-labels').innerHTML = ''; return; }
    this.$('board-labels').innerHTML = this.pageBoards().map(([id, b]) => {
      const s = this.screenBox({x:b.x, y:b.y, w:b.w, h:b.h}); const narrow = s.w < 210, veryNarrow = s.w < 115;
      const component = b.w < 400 && b.h < 400;
      return `<div class="board-label ${this.selection.has('b:' + id) ? 'selected' : ''} ${component ? 'component' : ''}" data-key="${esc('b:' + id)}" style="left:${s.x}px;top:${s.y - 41}px;width:${Math.max(s.w, 40)}px"><span class="board-label-text" title="${esc(b.title || id)}">${esc(b.title || id)}</span><span class="board-label-buttons ${narrow ? 'narrow' : ''}">${!narrow ? `<button data-action="export-board-menu" data-id="${esc(id)}" aria-label="${esc(t('canvas.action.exportArtboard'))}" data-tip="${esc(t('canvas.action.exportArtboard'))}">${icon('download')}</button>` : ''}${!veryNarrow ? `<button data-action="preview" data-id="${esc(id)}" aria-label="${esc(t('canvas.action.openBoardAria', { title: b.title || id }))}" data-tip="${esc(t('canvas.action.openArtboard'))}">${icon('expand')}</button>` : ''}</span></div>`;
    }).join('');
  }
  renderSelection() {
    for (const k of [...this.selection]) if (!this.entity(k).value) this.selection.delete(k);
    const keys = [...this.selection]; const layer = this.$('selection-layer');
    if (!keys.length || this.mode !== 'canvas' || this.editing) { layer.innerHTML = ''; return; }
    let html = '';
    if (keys.length > 1) for (const k of keys) { const b = this.screenBox(this.box(k)); html += `<div class="selection-box secondary" style="left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px"></div>`; }
    const world = this.bounds(keys), b = this.screenBox(world);
    html += `<div class="selection-box ${keys.every(k => k.startsWith('b:')) ? 'board-selected' : ''}" style="left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px">${['nw','n','ne','e','se','s','sw','w'].map(p => `<span class="handle ${p}" data-handle="${p}"></span>`).join('')}<span class="selection-dimensions">${Math.round(world.w)} × ${Math.round(world.h)}</span></div>`;
    layer.innerHTML = html;
  }
  renderFormat() {
    const bar = this.$('floating-toolbar'); const keys = [...this.selection]; const noteKey = keys.find(k => k.startsWith('n:')); const shapeKey = keys.find(k => k.startsWith('s:'));
    if (this.mode !== 'canvas' || (!noteKey && !shapeKey) || this.drag?.kind === 'pan') { bar.hidden = true; return; }
    const b = this.screenBox(this.bounds(keys)); bar.classList.toggle('shape-format', !noteKey);
    if (noteKey) {
      const n = this.entity(noteKey).value, sz = this.noteSize(n), sizeName = sizeLabel(sz);
      const dictateTip = this.dictationState === 'recording' ? t('canvas.dictation.stopTip') : this.dictationState === 'transcribing' ? t('canvas.dictation.transcribingTip') : t('canvas.dictation.startTip');
      bar.innerHTML = `<button id="font-button" class="font-button" data-action="font-menu" aria-label="${esc(t('canvas.format.textStyle'))}" aria-haspopup="menu"><small>Aa</small><span>${esc(sizeName)}</span>${icon('chevron-down')}</button><button class="color-button" data-action="ink-menu" aria-label="${esc(t('canvas.format.textColor'))}" data-tip="${esc(t('canvas.format.textColor'))}"><span class="swatch" style="background:${esc(this.ink(n))}"></span></button><button class="format-button ${n.bold || this.isTitle(n) && n.bold !== false ? 'active' : ''}" data-action="bold" aria-label="${esc(t('canvas.format.bold'))}"><span>B</span></button><button class="format-button ${n.italic ? 'active' : ''}" data-action="italic" aria-label="${esc(t('canvas.format.italic'))}"><i>I</i></button>${!this.isTitle(n) ? `<div class="tool-divider"></div><button class="color-button" data-action="fill-menu" aria-label="${esc(t('canvas.format.noteColor'))}" data-tip="${esc(t('canvas.format.noteColor'))}"><span class="swatch" style="background:${esc(this.fill(n))}"></span></button>` : ''}<div class="tool-divider"></div>${this.options.dictation ? `<button class="format-button mic ${this.dictationState}" data-action="dictate" aria-label="${esc(t('canvas.dictation.label'))}" data-tip="${esc(dictateTip)}">${icon('mic')}</button>` : ''}<button class="format-button" data-action="delete-selection" aria-label="${esc(t('common.delete'))}" data-tip="${esc(t('common.delete'))}">${icon('trash')}</button>`;
    } else {
      const s = this.entity(shapeKey).value;
      bar.innerHTML = `<button class="color-button" data-action="shape-stroke" aria-label="${esc(t('canvas.format.strokeColor'))}"><span class="swatch" style="background:${esc(cssColor(s.stroke, '#eeeeeb'))}"></span></button><button class="color-button" data-action="shape-fill" aria-label="${esc(t('canvas.format.fillColor'))}"><span class="swatch" style="background:${esc(cssColor(s.fill === 'none' ? 'transparent' : s.fill, 'transparent'))}"></span></button><div class="tool-divider"></div><button class="format-button" data-action="stroke-minus" aria-label="${esc(t('canvas.format.thinner'))}">${icon('minus')}</button><span>${s.strokeWidth || 3}px</span><button class="format-button" data-action="stroke-plus" aria-label="${esc(t('canvas.format.thicker'))}">${icon('plus')}</button><div class="tool-divider"></div><button class="format-button" data-action="delete-selection" aria-label="${esc(t('common.delete'))}">${icon('trash')}</button>`;
    }
    bar.hidden = false;
    bar.style.left = clamp(b.x - 10, 16, this.vw - bar.offsetWidth - 16) + 'px';
    bar.style.top = clamp(b.y - 70, 92 / this.u, this.vh - 66) + 'px';
  }
  // ── The empty page («Il primo tratto») ──
  /** On while the page has nothing on it, and only on the canvas. The first board, image, note,
   * shape or stroke fades it out at once; Preview and Grid hide it outright. */
  updateEmpty() {
    const el = this.$('empty-state'), empty = this.mode === 'canvas' && !!this.artifact && !this.allKeys().length;
    clearTimeout(this.emptyTimer);
    if (empty) { el.hidden = false; el.classList.remove('is-leaving'); this.layoutEmpty(); return; }
    this.setDropping(false);
    if (el.hidden) return;
    if (this.mode !== 'canvas') { el.hidden = true; el.classList.remove('is-leaving'); return; }
    el.classList.add('is-leaving');
    this.emptyTimer = setTimeout(() => { el.hidden = true; el.classList.remove('is-leaving'); }, 200);
  }
  /** Seats the two hints in the layer's screen pixels: «Disegna a mano libera» with its arrow on
   * the pen of the toolbar in use (the toolbar's middle when the pen cannot be measured),
   * «Oppure chiedi all'agente» toward the side the chat is on. Each takes the first place, at full
   * size and then smaller, that keeps clear of the middle, the toolbar and the edges; else it hides. */
  layoutEmpty() {
    const el = this.$('empty-state'); if (!el || el.hidden || el.classList.contains('is-leaving')) return;
    const W = el.clientWidth, H = el.clientHeight, box = el.getBoundingClientRect(); if (!W || !H || !box.width) return;
    const k = box.width / W;
    const rect = (node) => { const r = node?.getBoundingClientRect(); return r && r.width ? {left: (r.left - box.left) / k, top: (r.top - box.top) / k, right: (r.right - box.left) / k, bottom: (r.bottom - box.top) / k} : null; };
    const hit = (a, b) => !!b && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    const start = rect(el.querySelector('.es-start')); if (!start) return;
    const keep = {left: start.left - 14, top: start.top - 14, right: start.right + 14, bottom: start.bottom + 14};
    const bar = this.$(this.app.classList.contains('simple') ? 'simple-toolbar' : 'fancy-toolbar'), barBox = rect(bar);
    const top = barBox ? barBox.bottom + 6 : 8;
    const place = (hint, spots, avoid) => {
      hint.hidden = false; hint.style.transform = 'none';
      const w = hint.offsetWidth, h = hint.offsetHeight;
      for (const s of [1, .86, .74]) for (const spot of spots) {
        const p = spot(s, w * s); if (!p) continue;
        const b = {left: p.x, top: p.y, right: p.x + w * s, bottom: p.y + h * s};
        if (b.left < 8 || b.top < top || b.right > W - 14 || b.bottom > H - 14 || hit(b, keep) || hit(b, barBox) || hit(b, avoid)) continue;
        hint.style.left = b.left + 'px'; hint.style.top = b.top + 'px'; hint.style.transform = `scale(${s})`; return b;
      }
      hint.hidden = true; return null;
    };
    // The arrow's tip is at (8.7, 5) of the hint, 12 px under the toolbar.
    const pen = rect(bar?.querySelector('[data-tool="pen"]')) ?? barBox, drawHint = el.querySelector('.es-draw');
    let drawn = null;
    if (pen && barBox) drawn = place(drawHint, [(s) => ({x: (pen.left + pen.right) / 2 + 4 - 8.7 * s, y: barBox.bottom + 12 - 5 * s})]);
    else drawHint.hidden = true;
    // Toward the chat: Cadrega puts it on the canvas's left, or on its right with the panes swapped.
    const ask = el.querySelector('.es-ask'), host = this.host.getBoundingClientRect(), flip = host.width > 0 && host.left + host.width / 2 < window.innerWidth / 2 - 40;
    ask.classList.toggle('is-flip', flip);
    const x = (s, w) => (flip ? W - 50 - w : 50), mid = (start.top + start.bottom) / 2;
    place(ask, [(s, w) => ({x: x(s, w), y: mid + 65}), (s, w) => ({x: x(s, w), y: keep.bottom})], drawn);
  }
  /** A file held over the empty page: the picture leans in and the line says where to let go.
   * dragover repeats while the file is held, so the look ends by itself once it stops. */
  setDropping(on) {
    clearTimeout(this.dropTimer);
    this.$('empty-state')?.classList.toggle('is-dropping', on);
    if (on) this.dropTimer = setTimeout(() => this.setDropping(false), 400);
  }
  renderMode() {
    const preview = this.mode === 'preview', grid = this.mode === 'grid';
    this.world.hidden = preview || grid; this.$('board-labels').hidden = preview || grid; this.$('selection-layer').hidden = preview || grid;
    this.$('toolbars').hidden = preview; this.$('page-gutter').hidden = preview;
    this.$('preview-toolbar').hidden = !preview; this.$('preview-stage').hidden = !preview; this.$('grid-stage').hidden = !grid;
    this.updateEmpty();
    this.viewport.querySelector('.preview-pager')?.remove();
    if (preview) this.renderPreview(); if (grid) this.renderGrid(); if (preview || grid) this.$('floating-toolbar').hidden = true;
  }
  renderPreview() {
    const b = this.config.boards[this.previewId]; if (!b) { this.mode = 'canvas'; this.renderMode(); return; }
    this.$('preview-toolbar').innerHTML = `<button class="preview-back" data-action="exit-preview">${icon('chevron-right').replace('class="icon chevron', 'style="transform:rotate(180deg)" class="icon chevron')}<span>${esc(b.title || this.previewId)}</span></button><div class="preview-controls"><button class="icon-button" data-action="export-board-menu" data-id="${esc(this.previewId)}" aria-label="${esc(t('canvas.action.export'))}">${icon('download')}</button><button class="small-button ${this.previewFit === 'fill' ? 'active' : ''}" data-action="preview-fill">${esc(t('canvas.preview.fill'))}</button><button class="small-button ${this.previewFit === 'fit' ? 'active' : ''}" data-action="preview-fit">${esc(t('canvas.preview.fit'))}</button></div>`;
    const stage = this.$('preview-stage'), w = this.vw - 90, h = this.vh - 120;
    const s = this.previewFit === 'fill' ? w / b.w : Math.min(w / b.w, h / b.h);
    stage.innerHTML = `<div class="preview-board-wrap" style="width:${b.w*s}px;height:${b.h*s}px"><div class="preview-board-inner" style="width:${b.w}px;height:${b.h}px;transform:scale(${s})">${this.boardMarkup(this.previewId, b, true)}</div></div>`;
    this.viewport.querySelector('.preview-pager')?.remove();
    const boards = this.pageBoards(); if (boards.length > 1) { const pager = document.createElement('div'); pager.className = 'preview-pager'; pager.innerHTML = `<button data-action="prev-board" aria-label="${esc(t('canvas.preview.previousBoard'))}">${icon('arrow-left')}</button><span>${boards.findIndex(([id]) => id === this.previewId) + 1} / ${boards.length}</span><button data-action="next-board" aria-label="${esc(t('canvas.preview.nextBoard'))}">${icon('arrow-right')}</button>`; this.viewport.appendChild(pager); }
  }
  /** The page's boards as cards: each one's preview, an image board's own picture
   * until then, otherwise a blank of its proportions. */
  renderGrid(ask = true) {
    const boards = this.pageBoards();
    this.$('grid-stage').innerHTML = boards.map(([id, b]) => { const a = this.assetFor(id), src = this.previewSrc(id) || (a && a.kind !== 'html' ? a.url : ''); return `<button class="grid-card" data-action="preview" data-id="${esc(id)}"><div class="grid-card-image">${src ? `<img src="${esc(src)}" alt="${esc(b.title || id)}">` : `<div class="blank-thumb" style="aspect-ratio:${Math.max(1, b.w)} / ${Math.max(1, b.h)}"></div>`}</div><div class="grid-card-title"><span>${esc(b.title || id)}</span><small>${b.w} × ${b.h}</small></div></button>`; }).join('');
    if (ask) this.askPreviews(boards.map(([id]) => id), true);
  }
  updateCamera() {
    this.world.style.transform = `translate(${this.camera.x}px,${this.camera.y}px) scale(${this.s})`;
    this.renderLabels(); this.renderSelection(); this.renderFormat();
  }
  rememberCamera() { if (this.pageId && this.artifact) { this.autoFit = false; this.artifact.ui.pageId = this.pageId; this.artifact.ui.views[this.pageId] = clone(this.camera); } }
  restoreCamera() {
    const saved = this.artifact?.ui.views[this.pageId]; this.autoFit = !saved; if (saved) { this.camera = clone(saved); this.updateCamera(); return; }
    const bounds = this.bounds();
    this.camera.z = (this.pageBoards().length === 1 && this.pageBoards()[0][1].w === 800) ? .58 : Math.min((this.vw - 180) / bounds.w, (this.vh - 210) / bounds.h) / UNIT;
    this.camera.z = clamp(this.camera.z || .33, .03, 4);
    this.centerBounds(bounds); this.updateCamera();
  }
  centerBounds(b) { this.camera.x = (this.vw - b.w*this.s)/2 - b.x*this.s - 12; this.camera.y = (this.vh - b.h*this.s)/2 - b.y*this.s + 12; }
  zoomAt(z, p = {x:this.vw/2, y:this.vh/2}) { const world = this.worldPoint(p); this.camera.z = clamp(z, .03, 8); this.camera.x = p.x - world.x*this.s; this.camera.y = p.y - world.y*this.s; this.updateCamera(); this.save(); }
  zoomStep(direction) { const vals = [.03,.05,.10,.15,.20,.25,.33,.50,.58,.75,1,1.5,2,3,4,8], z = this.camera.z; this.zoomAt(direction > 0 ? (vals.find(v => v > z + .002) || 8) : ([...vals].reverse().find(v => v < z - .002) || .03)); }
  fit(keys) { const b = this.bounds(keys); this.camera.z = clamp(Math.min((this.vw - 150)/Math.max(b.w, 1), (this.vh - 205)/Math.max(b.h, 1))/UNIT, .03, 4); this.centerBounds(b); this.updateCamera(); this.save(); }
  setTool(tool) {
    this.finishEdit(); this.tool = tool; this.closeMenus(); this.viewport.classList.toggle('hand', tool === 'hand'); this.viewport.classList.toggle('crosshair', ['frame','note','pen','shape'].includes(tool)); this.viewport.classList.toggle('text-tool', tool === 'text');
    this.$('toolbars').querySelectorAll('[data-tool]').forEach(b => { const active = b.dataset.tool === tool && (!b.dataset.shape || b.dataset.shape === this.shapeTool); b.classList.toggle('active', active); b.setAttribute('aria-pressed', active); });
    this.$('fshape-tool').classList.toggle('active', tool === 'shape' && ['circle', 'rectangle'].includes(this.shapeTool));
    this.$('shapes-button').classList.toggle('active', tool === 'shape');
  }
  select(key, add = false) { if (!add) this.selection.clear(); if (key) { if (add && this.selection.has(key)) this.selection.delete(key); else this.selection.add(key); } this.renderLabels(); this.renderSelection(); this.renderFormat(); }
  history() { if (!this.histories.has(this.activeId)) this.histories.set(this.activeId, {undo:[], redo:[]}); return this.histories.get(this.activeId); }
  checkpoint() { const h = this.history(); h.undo.push(JSON.stringify(this.config)); if (h.undo.length > 80) h.undo.shift(); h.redo = []; }
  changed() { this.renderWorld(); this.renderHeader(); this.save(); if (this.mode === 'grid') this.renderGrid(); }
  restoreHistory(snapshot) { const coordination = this.config.coordination; this.artifact.config = JSON.parse(snapshot); if (coordination) this.artifact.config.coordination = coordination; else delete this.artifact.config.coordination; this.afterUndo(); }
  undo() { this.finishEdit(); const h = this.history(); if (!h.undo.length) return; h.redo.push(JSON.stringify(this.config)); this.restoreHistory(h.undo.pop()); }
  redo() { this.finishEdit(); const h = this.history(); if (!h.redo.length) return; h.undo.push(JSON.stringify(this.config)); this.restoreHistory(h.redo.pop()); }
  afterUndo() { if (!this.config.pages.some(p => p.id === this.pageId)) this.pageId = this.config.pages[0].id; this.selection.clear(); this.closeMenus(); this.render(); this.save(); }

  // ── Saving: the whole artifact, a moment after the last change, one write at a time ──
  save() {
    if (!this.artifact) return;
    this.rememberCamera(); clearTimeout(this.saveTimer); this.dirty = true;
    this.saveTimer = setTimeout(() => this.flush(), 250);
  }
  flush() {
    clearTimeout(this.saveTimer); this.saveTimer = null;
    if (!this.dirty || !this.artifact) return this.writing;
    this.dirty = false; const a = this.artifact;
    const task = this.writing.then(async () => {
      try {
        const r = await this.backend.save(a.id, {config: a.config, ui: a.ui, pinned: a.pinned, baseRevision: a.revision});
        a.revision = r.revision;
        const summary = this.summaryOf(a.id); if (summary) { summary.title = a.config.title; summary.pinned = a.pinned; summary.revision = r.revision; }
      } catch (e) {
        if (/changed elsewhere/i.test(e.message)) { this.toast(t('canvas.toast.changedElsewhere')); void this.reloadActive(); }
        else this.toast(t('canvas.toast.saveFailed', { message: e.message || e }));
      }
    }).finally(() => { this.saving.delete(task); });
    this.saving.add(task); this.writing = task;
    return task;
  }
  setPage(id) {
    if (!this.config.pages.some(p => p.id === id)) return;
    this.finishEdit(); this.rememberCamera(); this.pageId = id; this.mode = 'canvas'; this.selection.clear(); this.closeMenus(); this.render(); this.restoreCamera(); this.save();
    this.options.onArtifact?.(this.activeId, this.pageId);
  }
  newPage() { this.checkpoint(); const id = uid('page'), count = this.config.pages.length + 1; this.config.pages.push({id, name: t('canvas.defaultPageName', { number: count })}); const bid = 'Artboard-' + id + '.dc.html'; this.config.boards[bid] = {title: t('canvas.defaultArtboardName', { number: 1 }), page: id, x: 0, y: 0, w: 800, h: 600, blank: true}; (this.config.order ??= []).push(bid); this.setPage(id); }
  deletePage(id) {
    if (this.config.pages.length <= 1) { this.toast(t('canvas.toast.minOnePage')); return; }
    const page = this.config.pages.find(p => p.id === id); if (!page) return;
    this.openModal(t('canvas.modal.deletePage.title'), `<p>${esc(t('canvas.modal.deletePage.body', { name: page.name }))}</p>`, t('common.delete'), () => { this.checkpoint(); this.artifact.config.pages = this.config.pages.filter(p => p.id !== id); for (const group of ['boards','notes','shapes']) for (const [k, v] of Object.entries(this.config[group] || {})) if (v.page === id) delete this.config[group][k]; this.config.order = (this.config.order || []).filter(k => this.config.boards[k]); if (this.config.launch?.page === id) this.config.launch.page = this.config.pages[0].id; delete this.artifact.ui.views[id]; if (this.pageId === id) this.setPage(this.config.pages[0].id); else this.changed(); }, {danger: true});
  }
  renamePage(id) { const p = this.config.pages.find(p => p.id === id); if (p) this.inputModal(t('canvas.modal.renamePage.title'), p.name, t('canvas.action.rename'), v => { this.checkpoint(); p.name = v; this.changed(); }); }
  openPreview(id) { if (!this.config.boards[id]) return; this.finishEdit(); this.closeMenus(); this.previewId = id; this.previewFit = 'fit'; this.mode = 'preview'; this.renderMode(); }
  exitPreview() { this.mode = 'canvas'; this.renderMode(); this.updateCamera(); }
  cyclePreview(dir) { const boards = this.pageBoards(), i = boards.findIndex(([id]) => id === this.previewId); if (boards.length) this.openPreview(boards[(i + dir + boards.length) % boards.length][0]); }
  toast(message) { clearTimeout(this.toastTimer); this.$('toast').textContent = message; this.$('toast').classList.add('show'); this.toastTimer = setTimeout(() => this.$('toast').classList.remove('show'), 3200); }

  // ── Menus: Cadrega's (cx.css, the markup CxMenu renders), real DOM overlays anchored independently of canvas zoom ──
  /** A row of the font and colour popovers. */
  row(action, text, ico = '', suffix = '', attrs = '') {
    return `<button class="row" role="menuitem" data-action="${action}" ${attrs}>${ico ? `<span class="row-icon">${icon(ico)}</span>` : ''}<span class="row-text">${esc(text)}</span>${suffix ? `<span class="suffix">${suffix}</span>` : ''}</button>`;
  }
  /** A menu row as CxMenu draws it. Every row of these menus has an icon, so every
   * label starts at 42; values, shortcuts, switches, checks and chevrons trail. */
  item(action, text, ico, {shortcut = '', value = '', check = false, on, submenu = '', attrs = '', disabled = false} = {}) {
    const trail = (value ? `<span class="cx-item-value">${esc(value)}</span>` : '') + (shortcut ? `<span class="cx-item-shortcut">${esc(shortcut)}</span>` : '') + (on !== undefined ? `<span class="cx-switch${on ? ' is-on' : ''}"></span>` : '') + (check ? cxIcon('check', 'cx-check') : '') + (submenu ? cxIcon('chevronRight', 'cx-item-chevron') : '');
    return `<button class="cx-item" role="menuitem" data-action="${submenu ? 'open-submenu' : action}"${submenu ? ` data-submenu="${submenu}" aria-haspopup="menu"` : ''} ${attrs}${disabled ? ' disabled' : ''}>${ico ? cxIcon(ico, 'cx-item-icon') : '<span class="cx-item-icon cx-item-slot"></span>'}<span class="cx-item-label">${esc(text)}</span>${trail}</button>`;
  }
  closeMenus() { this.$('menus').innerHTML = ''; this.currentMenu = null; this.app.querySelectorAll('button.open').forEach(b => b.classList.remove('open')); }
  showMenu(name, anchor, cls, html, sub = false) {
    if (!sub && this.currentMenu === name) { this.closeMenus(); return; }
    if (!sub) { this.closeMenus(); this.currentMenu = name; } else this.$('menus').querySelectorAll('[data-submenu-layer]').forEach(el => el.remove());
    const menu = document.createElement('div'); menu.className = 'menu cx-menu ' + cls; menu.dataset.menu = name; menu.setAttribute('role', 'menu'); if (sub) menu.dataset.submenuLayer = '1'; menu.innerHTML = html;
    this.$('menus').appendChild(menu); anchor?.classList.add('open');
    // The row a submenu opens from stays lit, as in CxMenu.
    if (sub) { this.$('menus').querySelectorAll('.cx-item.is-open').forEach(el => el.classList.remove('is-open')); anchor?.closest('.cx-item')?.classList.add('is-open'); }
    // Menus keep their real size: the layer undoes the app's scale, so it works in screen pixels.
    const W = this.width * this.u, H = this.height * this.u, base = this.app.getBoundingClientRect();
    const a = anchor?.getBoundingClientRect();
    const r = a ? {left: a.left - base.left, top: a.top - base.top, right: a.right - base.left, bottom: a.bottom - base.top} : {left: W/2, top: H/2, right: W/2, bottom: H/2};
    // CxMenu's placements: a submenu beside its row with its first row on it, a menu
    // below its trigger, a context menu with its corner at the pointer.
    let x = sub ? r.right + 2.5 : r.left, y = sub ? r.top - 4.5 : name === 'canvas-context' ? r.top : r.bottom + 4;
    const w = menu.offsetWidth, h = menu.offsetHeight;
    if (sub && x + w > W - 12) x = r.left - w - 2.5;
    if (name === 'export-board' || name === 'main') x = r.right - w;
    x = clamp(x, 10, Math.max(10, W - w - 10));
    y = clamp(y, 10, Math.max(10, H - Math.min(h, H - 20) - 12));
    menu.style.left = x + 'px'; menu.style.top = y + 'px'; menu.style.maxHeight = (H - y - 12) + 'px';
    // A row with a submenu opens it on hover; hovering any other top-level row closes it.
    menu.querySelectorAll('.row,.cx-item').forEach(el => el.addEventListener('pointerenter', () => {
      if (el.dataset.submenu) this.openSubmenu(el.dataset.submenu, el);
      else if (!sub) { this.$('menus').querySelectorAll('[data-submenu-layer]').forEach(layer => layer.remove()); menu.querySelectorAll('.cx-item.is-open').forEach(row => row.classList.remove('is-open')); }
    }));
    return menu;
  }
  /** A page's "⋯": beside its row. */
  pageContext(anchor, id) {
    const row = anchor.closest('.cx-page') ?? anchor;
    this.showMenu('page-context', row, 'page-context', this.item('rename-page', t('canvas.action.rename'), 'cxPencil', {attrs: `data-id="${esc(id)}"`}) + '<div class="cx-sep" role="separator"></div>' + this.item('delete-page', t('common.delete'), 'trash', {attrs: `data-id="${esc(id)}"`, disabled: this.config.pages.length < 2}), true);
    anchor.classList.add('open');
  }
  /** The one menu behind the ⋮: pages in full view, the rest behind hover submenus. A
   * page row is a menu row with its "⋯" in the check's place, shown under the pointer. */
  mainMenu(anchor) {
    let html = `<div class="cx-heading">${esc(t('canvas.menu.pages'))}</div>` + this.config.pages.map(p => { const current = p.id === this.pageId; return `<div class="cx-item cx-page${current ? ' is-current' : ''}" role="none"><button class="cx-page-main" role="menuitem" data-action="page-select" data-id="${esc(p.id)}"${current ? ' aria-current="page"' : ''}>${cxIcon('cxPage', 'cx-item-icon')}<span class="cx-item-label">${esc(p.name)}</span><span class="cx-page-mark">${current ? cxIcon('check', 'cx-check') : ''}</span></button><button class="cx-page-more" data-action="page-context" data-id="${esc(p.id)}" aria-label="${esc(t('canvas.menu.pageOptionsAria', { name: p.name }))}">${cxIcon('dots')}</button></div>`; }).join('') + this.item('new-page', t('canvas.menu.newPage'), 'cxPlus');
    html += '<div class="cx-sep" role="separator"></div>' + this.item('', this.config.title || t('canvas.untitled'), 'palette', {submenu: 'artifact'}) + this.item('', t('canvas.menu.zoom'), 'cxZoomIn', {value: Math.round(this.camera.z * 100) + '%', submenu: 'zoom'}) + this.item('', t('canvas.menu.view'), 'eye', {submenu: 'view'});
    if (this.options.onOpenArtifacts) {
      html = this.item('all-widgets', t('canvas.menu.allWidgets'), 'cxGrid') + '<div class="cx-sep" role="separator"></div>' + html;
    }
    this.showMenu('main', anchor, 'main-menu', html);
  }
  openSubmenu(type, anchor) {
    const h = this.history(), sep = '<div class="cx-sep" role="separator"></div>'; let html = '';
    if (type === 'artifact') {
      // Keep the switching shortcuts short when the complete collection is one click away.
      const all = this.options.onOpenArtifacts;
      const quick = all && this.artifacts.length > 5
        ? [...this.artifacts.filter(a => a.id === this.activeId), ...this.artifacts.filter(a => a.id !== this.activeId)].slice(0, 5)
        : this.artifacts;
      html = all ? this.item('all-canvases', t('canvas.menu.allCanvases'), 'cxGrid') + sep : `<div class="cx-heading">${esc(t('canvas.menu.artifacts'))}</div>`;
      html += quick.map(a => this.item('switch-artifact', a.title || t('canvas.untitled'), a.origin === 'agent' ? 'automation' : 'palette', {check: a.id === this.activeId, attrs: `data-id="${esc(a.id)}"`})).join('');
      html += sep + this.item('new-artifact', t('canvas.menu.newArtifact'), 'cxPlus') + this.item('import-config', t('canvas.menu.importConfig'), 'upload');
      html += sep + this.item('rename-artifact', t('canvas.action.rename'), 'cxPencil') + this.item('duplicate-artifact', t('canvas.action.duplicate'), 'cxDuplicate') + this.item('export-json', t('canvas.menu.exportJson'), 'download');
      html += sep + this.item('delete-artifact', t('common.delete'), 'trash', {disabled: this.artifacts.length <= 1});
    }
    else if (type === 'zoom') html = this.item('zoom-in', t('canvas.menu.zoomIn'), 'cxZoomIn', {shortcut: '⌘+'}) + this.item('zoom-out', t('canvas.menu.zoomOut'), 'cxZoomOut', {shortcut: '⌘−'}) + sep + this.item('fit', t('canvas.menu.fitArtboards'), 'expandCorners', {shortcut: '⇧1'}) + this.item('zoom-preset', t('canvas.menu.zoom100'), 'cxSearch', {shortcut: '⌘1', attrs: 'data-value="100"'});
    else if (type === 'view') html = this.item('view-toggle', t('canvas.menu.gridView'), 'cxGrid', {on: this.mode === 'grid'}) + this.item('guides', t('canvas.menu.layoutGuides'), 'cxGuides', {shortcut: '⇧G', on: this.guides}) + sep + this.item('import-assets', t('canvas.menu.importAssets'), 'upload') + sep + this.item('undo', t('canvas.menu.undo'), 'cxUndo', {shortcut: '⌘Z', disabled: !h.undo.length}) + this.item('redo', t('canvas.menu.redo'), 'cxRedo', {shortcut: '⇧⌘Z', disabled: !h.redo.length});
    else return;
    this.showMenu('sub-' + type, anchor, 'sub-menu', html, true);
  }
  selectedNote() { const k = [...this.selection].find(k => k.startsWith('n:')); return k ? this.entity(k).value : null; }
  fontMenu(anchor, replace = false) {
    const n = this.selectedNote(); if (!n) return; const title = this.isTitle(n); const size = this.noteSize(n);
    let html = `<div class="menu-tabs"><button data-action="font-tab" data-value="theme" class="${this.fontTab === 'theme' ? 'active' : ''}">${esc(t('canvas.font.tabTheme'))}</button><button data-action="font-tab" data-value="custom" class="${this.fontTab === 'custom' ? 'active' : ''}">${esc(t('canvas.font.tabCustom'))}</button></div>`;
    if (this.fontTab === 'theme') {
      html += `<div class="segmented"><button data-action="note-kind" data-value="sticky" class="${!title ? 'active' : ''}">${esc(t('canvas.font.kindSticky'))}</button><button data-action="note-kind" data-value="title" class="${title ? 'active' : ''}">${esc(t('canvas.font.kindTitle'))}</button></div>`;
      for (const s of SIZES) html += `<button role="menuitem" class="row size-option" data-action="font-size" data-value="${s}"><span class="size-name" style="font-size:${s === 14 ? 16 : s === 24 ? 17 : s === 40 ? 23 : 32}px">${esc(sizeLabel(s))}</span><span class="px">${s}px</span>${size === s ? `<span class="check">${icon('check')}</span>` : ''}</button>`;
    } else html += `<div class="font-custom"><label class="field-label" for="custom-font-size">${esc(t('canvas.font.size'))}</label><div class="number-row"><input id="custom-font-size" class="field" type="number" min="8" max="240" value="${size}" data-change="font-size"><span class="field-label">px</span></div><input aria-label="${esc(t('canvas.font.size'))}" class="range-input" type="range" min="8" max="160" value="${size}" data-change="font-size"><div class="caption">${esc(t('canvas.font.customCaption'))}</div></div>`;
    if (replace) this.currentMenu = null;
    this.showMenu('font', anchor || this.$('font-button'), 'font-menu', html);
  }
  colorMenu(anchor, target) {
    const note = this.selectedNote(), shape = this.entity([...this.selection].find(k => k.startsWith('s:')) || 's:').value;
    const isFill = target === 'fill' || target === 'shape-fill', colors = isFill ? FILLS : INKS;
    const current = target === 'fill' ? this.fill(note || {}) : target === 'ink' ? this.inkColor(note || {}) : target === 'shape-fill' ? (shape?.fill || 'none') : (shape?.stroke || '#eeeeeb');
    let html = '';
    if (target === 'shape-fill') html += this.row('set-color', t('canvas.color.noFill'), '', '', `data-target="${target}" data-value="none"`);
    for (const [name, value] of Object.entries(colors)) html += `<button class="row" role="menuitem" data-action="set-color" data-target="${target}" data-name="${name}" data-value="${value}"><span class="color-sample" style="background:${value}"></span><span class="row-text">${esc(colorLabel(name))}</span>${current.toLowerCase() === value.toLowerCase() ? `<span class="check">${icon('check')}</span>` : ''}</button>`;
    html += `<hr><label class="custom-color"><input type="color" aria-label="${esc(t('canvas.color.customAria'))}" value="${/^#[0-9a-f]{6}$/i.test(current) ? current : '#eeeeeb'}" data-change="custom-color" data-target="${target}">${esc(t('canvas.color.custom'))}</label>`;
    this.showMenu('color-' + target, anchor, 'color-menu', html);
  }
  shapesMenu(anchor) { this.showMenu('shapes', anchor, 'shapes-menu', `<div class="caption">${esc(t('canvas.tool.shapes'))}</div><div class="shape-grid">` + ['rectangle','rounded','circle','line','arrow','diamond','triangle','star'].map(shape => `<button data-action="shape-type" data-value="${shape}" aria-label="${esc(shapeLabel(shape))}" data-tip="${esc(shapeLabel(shape))}" class="${this.tool === 'shape' && this.shapeTool === shape ? 'active' : ''}">${icon(shape)}</button>`).join('') + '</div>'); }
  setToolbar(mode) { this.app.classList.toggle('simple', mode === 'simple'); this.layoutEmpty(); }
  /** Dictation into the selected note: the chat's recorder, the text appended when it stops. */
  dictate() {
    const key = [...this.selection].find(k => k.startsWith('n:')); if (!key || !this.options.dictation) return;
    if (!this.options.dictation.available()) { this.toast(t('canvas.dictation.requiresCodex')); return; }
    this.dictation ??= this.options.dictation.create({
      onState: (state) => { this.dictationState = state; this.renderFormat(); },
      onError: (message) => this.toast(message),
      onText: (text) => {
        const target = this.dictationTarget; const n = target && this.entity(target).value; if (!n || !text.trim()) return;
        const editing = this.editing?.key === target && this.entityElement(target)?.querySelector('.note-text');
        if (editing) { const current = editing.innerText.replace(/\r/g, ''); editing.innerText = (current.trim() ? current.replace(/\s+$/, '') + ' ' : '') + text.trim(); this.select(target); return; }
        this.checkpoint(); n.text = (n.text.trim() ? n.text.replace(/\s+$/, '') + ' ' : '') + text.trim(); this.changed(); this.select(target);
      },
    });
    if (this.dictation.state === 'idle') this.dictationTarget = key;
    this.dictation.toggle();
  }
  exportBoardMenu(anchor, id) {
    if (!this.config.boards[id]) return;
    const a = this.assetFor(id), attrs = `data-id="${esc(id)}"`;
    this.showMenu('export-board', anchor, 'export-menu', this.item('export-png', t('canvas.export.png'), 'download', {attrs}) + this.item('export-svg', t('canvas.export.svg'), 'file', {attrs}) + this.item('export-source', a?.kind === 'html' ? t('canvas.export.originalHtml') : t('canvas.export.originalImage'), 'file', {attrs, disabled: !a}));
  }
  canvasContext(e) {
    e.preventDefault(); const target = e.target.closest('[data-key]'); if (target && !this.selection.has(target.dataset.key)) this.select(target.dataset.key);
    const selected = this.selection.size > 0;
    const a = document.createElement('span'); const p = this.viewportPoint(e), r = this.logicalRect(this.viewport); a.style.cssText = `position:absolute;left:${r.left + p.x}px;top:${r.top + p.y}px;width:1px;height:1px;`; this.app.appendChild(a);
    // What the click landed on first, then the clipboard, the order, the view and the
    // file; Delete last on its own, as in Cadrega's other menus.
    const k = [...this.selection][0], sep = '<div class="cx-sep" role="separator"></div>', boards = [...this.selection].some(key => key.startsWith('b:')); let html = '';
    if (k?.startsWith('b:')) html += this.item('preview', t('canvas.action.openArtboard'), 'cxArrowUpRight', {attrs: `data-id="${esc(k.slice(2))}"`}) + this.item('rename-board', t('canvas.action.rename'), 'cxPencil', {attrs: `data-id="${esc(k.slice(2))}"`}) + this.item('import-assets', t('canvas.action.replaceSource'), 'cxReplace') + sep;
    if (k?.startsWith('n:')) html += this.item('edit-note', t('canvas.action.editText'), 'text') + sep;
    if (!k) html += this.item('add-board', t('canvas.action.newArtboard'), 'cxArtboard') + sep;
    html += this.item('copy', t('common.copy'), 'cxCopy', {shortcut: '⌘C', disabled: !selected}) + this.item('paste', t('canvas.action.paste'), 'cxPaste', {shortcut: '⌘V', disabled: !this.clipboard}) + this.item('duplicate-selection', t('canvas.action.duplicate'), 'cxDuplicate', {shortcut: '⌘D', disabled: !selected}) + sep
      + this.item('bring-front', t('canvas.action.bringToFront'), 'cxBringFront', {disabled: !boards}) + this.item('send-back', t('canvas.action.sendToBack'), 'cxSendBack', {disabled: !boards}) + sep
      + this.item('fit-selection', t('canvas.action.zoomToSelection'), 'cxFocus', {shortcut: '⇧2', disabled: !selected}) + this.item('fit', t('canvas.menu.fitArtboards'), 'expandCorners', {shortcut: '⇧1'}) + sep
      + this.item('import-assets', t('canvas.action.importFiles'), 'upload') + this.item('export-json', t('canvas.menu.exportJson'), 'download') + this.item('shortcuts', t('canvas.menu.shortcuts'), 'keyboard') + sep
      + this.item('delete-selection', t('common.delete'), 'trash', {shortcut: '⌫', disabled: !selected});
    this.showMenu('canvas-context', a, 'context-menu', html); a.remove();
  }
  applyNotes(prop, value) {
    const keys = [...this.selection].filter(k => k.startsWith('n:')); if (!keys.length) return;
    this.checkpoint(); for (const k of keys) { const n = this.entity(k).value; if (value === undefined) delete n[prop]; else n[prop] = value; } this.changed(); this.renderFormat();
  }
  applyColor(target, value, name) {
    const keys = [...this.selection].filter(k => target.startsWith('shape') ? k.startsWith('s:') : k.startsWith('n:')); if (!keys.length) return;
    this.checkpoint(); for (const k of keys) { const v = this.entity(k).value; if (target === 'ink') { if (name) { v.color = name; delete v.ink; } else v.ink = value; } else if (target === 'fill') v.fill = value; else v[target === 'shape-fill' ? 'fill' : 'stroke'] = value; }
    this.changed(); this.closeMenus();
  }
  setNoteKind(value) {
    const keys = [...this.selection].filter(k => k.startsWith('n:')); if (!keys.length) return;
    this.checkpoint(); for (const k of keys) { const n = this.entity(k).value; if (value === 'title') { n.kind = 'title1'; n.maxW = n.maxW || 1800; n.size = 72; n.bold = true; delete n.color; delete n.ink; } else { delete n.kind; delete n.maxW; n.size = 14; } }
    this.changed(); this.currentMenu = null; this.fontMenu(this.$('font-button'));
  }
  reorder(front) {
    const boards = [...this.selection].filter(k => k.startsWith('b:')).map(k => k.slice(2)); if (!boards.length) return;
    this.checkpoint(); const rest = (this.config.order || []).filter(id => !boards.includes(id)); this.config.order = front ? [...rest, ...boards] : [...boards, ...rest]; this.changed();
  }
  openModal(title, body, confirm, callback, options = {}) {
    this.finishEdit(); this.closeMenus(); this.$('tooltip').hidden = true; this.modalCallback = callback;
    this.$('modal-layer').innerHTML = `<div class="modal ${options.wide ? 'wide' : 'small'}" role="dialog" aria-modal="true" aria-labelledby="dialog-title"><div class="modal-header"><h2 id="dialog-title">${esc(title)}</h2><button class="icon-button" data-action="modal-close" aria-label="${esc(t('common.close'))}">${icon('x')}</button></div>${body}<div class="modal-error" id="modal-error" hidden></div><div class="modal-actions"><button class="secondary-button" data-action="modal-close">${esc(options.cancel || t('common.cancel'))}</button>${confirm ? `<button class="${options.danger ? 'danger-button' : 'primary-button'}" data-action="modal-confirm">${esc(confirm)}</button>` : ''}</div></div>`;
    this.$('modal-layer').hidden = false;
    setTimeout(() => { const field = this.$('modal-layer').querySelector('input:not([type=checkbox]),textarea'); if (field) { field.focus(); field.select(); } else this.$('modal-layer').querySelector('[data-action="modal-confirm"]')?.focus(); }, 30);
  }
  closeModal() { this.$('modal-layer').hidden = true; this.$('modal-layer').innerHTML = ''; this.modalCallback = null; this.viewport.focus({preventScroll: true}); }
  async confirmModal() {
    if (!this.modalCallback) { this.closeModal(); return; }
    try { const result = await this.modalCallback(); if (result !== false) this.closeModal(); } catch (e) { const err = this.$('modal-error'); if (err) { err.hidden = false; err.textContent = e.message || t('canvas.error.operationFailed'); } }
  }
  inputModal(title, value, confirm, callback) { this.openModal(title, `<input id="modal-input" class="field" type="text" value="${esc(value)}" autocomplete="off" aria-label="${esc(title)}">`, confirm, () => { const v = this.$('modal-input').value.trim(); if (!v) throw Error(t('canvas.error.nameRequired')); return callback(v); }); }
  newArtifact() { this.inputModal(t('canvas.modal.newArtifact.title'), t('canvas.untitled'), t('canvas.action.create'), async name => { const a = await this.backend.create({title: name}); this.loaded.set(a.id, a); await this.refreshList(false); await this.switchArtifact(a.id); }); }
  async duplicateArtifact() { this.closeMenus(); await this.flush(); const a = await this.backend.duplicate(this.activeId); this.loaded.set(a.id, a); await this.refreshList(false); await this.switchArtifact(a.id); this.toast(typeof t === 'function' ? t('canvas.toast.duplicated') : ''); }
  deleteArtifact() { if (this.artifacts.length < 2) return; const id = this.activeId; this.openModal(t('canvas.modal.deleteArtifact.title'), `<p>${esc(t('canvas.modal.deleteArtifact.body', { title: this.config.title }))}</p>`, t('common.delete'), async () => { this.dirty = false; clearTimeout(this.saveTimer); await this.backend.delete(id); this.loaded.delete(id); this.histories.delete(id); await this.refreshList(false); const next = this.artifacts[0]; if (next) await this.switchArtifact(next.id); else await this.boot(); }, {danger: true, cancel: t('common.cancel')}); }
  showShortcuts() {
    const shortcuts = [
      [t('canvas.shortcuts.selectHand'), 'V / H'],
      [t('canvas.shortcuts.textArtboardSticky'), 'T / F / N'],
      [t('canvas.shortcuts.draw'), 'P'],
      [t('canvas.shortcuts.pan'), t('canvas.shortcuts.panKey')],
      [t('canvas.shortcuts.zoom'), '⌘ + / ⌘ −'],
      [t('canvas.menu.fitArtboards'), '⇧ 1'],
      [t('canvas.action.zoomToSelection'), '⇧ 2'],
      [t('canvas.menu.layoutGuides'), '⇧ G'],
      [t('canvas.shortcuts.undoRedo'), '⌘ Z / ⇧ ⌘ Z'],
      [t('canvas.shortcuts.copyPaste'), '⌘ C / ⌘ V'],
      [t('canvas.action.duplicate'), '⌘ D'],
      [t('canvas.shortcuts.move'), t('canvas.shortcuts.arrowKeys')],
      [t('canvas.shortcuts.move10'), t('canvas.shortcuts.shiftArrows')],
      [t('canvas.shortcuts.deleteSelection'), t('canvas.shortcuts.backspaceDelete')],
      [t('canvas.shortcuts.exitClose'), 'Esc'],
    ];
    this.openModal(t('canvas.menu.shortcuts'), '<div class="shortcut-list">' + shortcuts.map(([a, b]) => `<span>${esc(a)}</span><kbd>${esc(b)}</kbd>`).join('') + '</div>', null, null, {cancel: t('common.done')});
  }

  // ── Events ──
  installEvents() {
    const {signal} = this.lifetime; const host = this.host;
    const path0 = (e) => e.composedPath?.()[0] ?? e.target;
    this.app.addEventListener('click', e => {
      const el = e.target.closest('[data-action]'); if (el && !el.disabled) { e.preventDefault(); this.action(el.dataset.action, el, e); return; }
      const tool = e.target.closest('[data-tool]'); if (tool) { e.preventDefault(); if (tool.dataset.shape) this.shapeTool = tool.dataset.shape; this.setTool(tool.dataset.tool); }
    });
    this.app.addEventListener('pointerdown', e => {
      if (!e.target.closest('#menus,.toolbar')) this.closeMenus();
      if (e.target.closest('.toolbar button,.board-label button')) e.preventDefault();
      if (e.target === this.$('modal-layer')) { this.closeModal(); return; }
      if (e.target.closest('#viewport')) this.pointerDown(e);
    });
    // A press anywhere else in the app closes the menus, and decides who owns the keyboard.
    document.addEventListener('pointerdown', e => { this.engaged = e.composedPath().includes(host); if (!this.engaged && this.currentMenu) this.closeMenus(); }, {capture: true, signal});
    const engaged = (e) => host.isConnected && host.offsetParent !== null && !host.closest('[inert]') && (e.composedPath().includes(host) || (this.engaged && (document.activeElement === document.body || document.activeElement === host)));
    window.addEventListener('pointermove', e => this.pointerMove(e), {signal});
    window.addEventListener('pointerup', e => this.pointerUp(e), {signal});
    window.addEventListener('pointercancel', e => this.pointerUp(e), {signal});
    this.viewport.addEventListener('dblclick', e => {
      if (e.target.closest('button,.toolbar')) return; const el = e.target.closest('[data-key]'); if (!el) return;
      const {type, id} = this.entity(el.dataset.key); if (type === 'n') this.beginEdit(el.dataset.key); else if (type === 'b') this.openPreview(id);
    });
    this.viewport.addEventListener('pointerover', e => { const key = e.target.closest('[data-key^="b:"]')?.dataset.key; this.$('board-labels').querySelectorAll('.board-label.hover').forEach(l => { if (l.dataset.key !== key) l.classList.remove('hover'); }); if (key) this.$('board-labels').querySelector(`.board-label[data-key="${CSS.escape(key)}"]`)?.classList.add('hover'); });
    this.viewport.addEventListener('contextmenu', e => { if (!e.target.closest('input,textarea,[contenteditable=true],.toolbar')) this.canvasContext(e); });
    this.viewport.addEventListener('wheel', e => {
      if (this.mode !== 'canvas' || e.target.closest('.toolbar')) return; e.preventDefault(); this.closeMenus(); this.$('tooltip').hidden = true;
      const p = this.viewportPoint(e); if (e.ctrlKey || e.metaKey) this.zoomAt(this.camera.z * Math.exp(-e.deltaY * .006), p);
      else { this.camera.x -= e.deltaX / this.u; this.camera.y -= e.deltaY / this.u; this.updateCamera(); this.save(); }
    }, {passive: false});
    this.app.addEventListener('change', e => this.change(e.target));
    this.app.addEventListener('input', e => { if (e.target.classList.contains('note-text') && this.editing) { this.$('floating-toolbar').hidden = true; } });
    this.app.addEventListener('focusout', e => { if (this.editing && e.target.classList.contains('note-text')) setTimeout(() => { if (this.editing && this.root.activeElement !== this.entityElement(this.editing.key)?.querySelector('.note-text')) this.finishEdit(); }, 0); });
    document.addEventListener('keydown', e => { if (engaged(e)) this.keydown(e, path0(e)); }, {signal});
    document.addEventListener('keyup', e => { if (e.code === 'Space') { this.space = false; this.viewport.classList.remove('space-pan'); } }, {signal});
    window.addEventListener('blur', () => { this.space = false; this.viewport.classList.remove('space-pan'); }, {signal});
    this.observer = new ResizeObserver(() => { this.closeMenus(); this.resize(); }); this.observer.observe(host);
    window.addEventListener('pagehide', () => { this.rememberCamera(); void this.flush(); }, {signal});
    this.app.addEventListener('pointerover', e => {
      const target = e.target.closest('[data-tip]'); if (!target || this.drag || this.currentMenu) return; clearTimeout(this.tipTimer);
      this.tipTimer = setTimeout(() => { if (!target.isConnected) return; const tip = this.$('tooltip'); tip.textContent = target.dataset.tip; tip.hidden = false; const r = this.logicalRect(target); tip.style.left = clamp(r.left + r.width/2 - tip.offsetWidth/2, 8, this.width - tip.offsetWidth - 8) + 'px'; tip.style.top = clamp(r.bottom + 8, 8, this.height - tip.offsetHeight - 8) + 'px'; }, 600);
    });
    this.app.addEventListener('pointerout', e => { if (e.target.closest('[data-tip]')) { clearTimeout(this.tipTimer); this.$('tooltip').hidden = true; } });
    this.$('file-input').addEventListener('change', e => { this.importFiles([...e.target.files]); e.target.value = ''; });
    this.viewport.addEventListener('dragover', e => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; if (!this.$('empty-state').hidden) this.setDropping(true); } });
    this.viewport.addEventListener('dragleave', e => { if (!this.viewport.contains(e.relatedTarget)) this.setDropping(false); });
    this.viewport.addEventListener('drop', e => { this.setDropping(false); if (e.dataTransfer?.files.length) { e.preventDefault(); this.importFiles([...e.dataTransfer.files]); } });
  }
  action(action, el) {
    if (!['modal-confirm','modal-close','font-tab','dictate'].includes(action) && this.editing) this.finishEdit();
    const id = el.dataset.id, value = el.dataset.value;
    switch (action) {
      case 'main-menu': this.mainMenu(el); break;
      case 'open-submenu': this.openSubmenu(el.dataset.submenu, el); break;
      case 'shapes-menu': this.shapesMenu(el); break;
      case 'shape-type': this.shapeTool = value; this.setTool('shape'); break;
      case 'dictate': this.dictate(); break;
      case 'page-context': this.pageContext(el, id); break;
      case 'page-select': this.setPage(id); break;
      case 'new-page': this.newPage(); break;
      case 'rename-page': this.renamePage(id); break;
      case 'delete-page': this.deletePage(id); break;
      case 'all-widgets':
      case 'all-canvases':
        this.closeMenus(); this.rememberCamera(); void this.flush();
        this.options.onOpenArtifacts?.(action === 'all-widgets' ? 'widget' : 'canvas');
        break;
      case 'switch-artifact': this.closeMenus(); void this.switchArtifact(id); break;
      case 'new-artifact': this.closeMenus(); this.newArtifact(); break;
      case 'rename-artifact': this.inputModal(t('canvas.modal.renameArtifact.title'), this.config.title || t('canvas.untitled'), t('canvas.action.rename'), v => { this.checkpoint(); this.config.title = v; this.changed(); }); break;
      case 'duplicate-artifact': void this.duplicateArtifact(); break;
      case 'delete-artifact': this.deleteArtifact(); break;
      case 'zoom-in': this.closeMenus(); this.zoomStep(1); break;
      case 'zoom-out': this.closeMenus(); this.zoomStep(-1); break;
      case 'zoom-preset': this.closeMenus(); this.zoomAt(Number(value) / 100); break;
      case 'fit': this.closeMenus(); this.fit(); break;
      case 'fit-selection': this.closeMenus(); if (this.selection.size) this.fit([...this.selection]); break;
      case 'guides': this.guides = !this.guides; this.closeMenus(); this.renderWorld(); break;
      case 'undo': this.undo(); break;
      case 'redo': this.redo(); break;
      case 'view-toggle': this.closeMenus(); this.mode = this.mode === 'grid' ? 'canvas' : 'grid'; this.renderMode(); this.updateCamera(); break;
      case 'font-menu': this.fontMenu(el); break;
      case 'font-tab': this.fontTab = value; this.fontMenu(this.$('font-button'), true); break;
      case 'font-size': this.applyNotes('size', Number(value)); this.closeMenus(); break;
      case 'note-kind': this.setNoteKind(value); break;
      case 'ink-menu': this.colorMenu(el, 'ink'); break;
      case 'fill-menu': this.colorMenu(el, 'fill'); break;
      case 'shape-stroke': case 'shape-fill': this.colorMenu(el, action); break;
      case 'set-color': this.applyColor(el.dataset.target, value, el.dataset.name); break;
      case 'bold': { const n = this.selectedNote(); if (n) this.applyNotes('bold', !(n.bold || this.isTitle(n) && n.bold !== false)); break; }
      case 'italic': { const n = this.selectedNote(); if (n) this.applyNotes('italic', !n.italic); break; }
      case 'stroke-minus': case 'stroke-plus': { this.checkpoint(); for (const k of this.selection) { const en = this.entity(k); if (en.type === 's') en.value.strokeWidth = clamp((en.value.strokeWidth || 3) + (action === 'stroke-plus' ? 1 : -1), 1, 24); } this.changed(); break; }
      case 'preview': this.openPreview(id); break;
      case 'exit-preview': this.exitPreview(); break;
      case 'preview-fit': this.previewFit = 'fit'; this.renderPreview(); break;
      case 'preview-fill': this.previewFit = 'fill'; this.renderPreview(); break;
      case 'next-board': this.cyclePreview(1); break;
      case 'prev-board': this.cyclePreview(-1); break;
      case 'bring-front': this.closeMenus(); this.reorder(true); break;
      case 'send-back': this.closeMenus(); this.reorder(false); break;
      case 'modal-close': this.closeModal(); break;
      case 'modal-confirm': this.confirmModal(); break;
      case 'delete-selection': this.deleteSelection(); break;
      case 'duplicate-selection': this.duplicateSelection(); break;
      case 'copy': this.copy(); this.closeMenus(); break;
      case 'paste': this.paste(); this.closeMenus(); break;
      case 'edit-note': this.closeMenus(); this.beginEdit([...this.selection].find(k => k.startsWith('n:'))); break;
      case 'rename-board': { const b = this.config.boards[id]; if (b) this.inputModal(t('canvas.modal.renameArtboard.title'), b.title || id, t('canvas.action.rename'), name => { this.checkpoint(); b.title = name; this.changed(); }); break; }
      case 'add-board': this.closeMenus(); this.addBoard(this.worldPoint({x: this.vw/2, y: this.vh/2}), true); break;
      case 'import-config': case 'import-assets': this.closeMenus(); this.importMode = action; this.$('file-input').accept = action === 'import-config' ? '.json,.txt' : '.html,.htm,.png,.jpg,.jpeg,.webp,.svg,.gif'; this.$('file-input').click(); break;
      case 'export-json': this.closeMenus(); this.download('canvas.json', JSON.stringify(this.config, null, 2), 'application/json'); this.toast(t('canvas.toast.configExported')); break;
      case 'export-board-menu': this.exportBoardMenu(el, id || this.previewId); break;
      case 'export-png': this.closeMenus(); this.exportPNG(['b:' + id]).catch(err => this.toast(t('canvas.toast.exportFailed', { message: err.message }))); break;
      case 'export-svg': this.closeMenus(); this.exportSVG(id); break;
      case 'export-source': { this.closeMenus(); const a = this.assetFor(id); if (a) fetch(a.url).then(r => r.blob()).then(blob => this.download(id, blob)).catch(err => this.toast(t('canvas.toast.exportFailed', { message: err.message }))); break; }
      case 'shortcuts': this.showShortcuts(); break;
    }
  }
  change(el) {
    const type = el.dataset.change; if (!type) return;
    if (type === 'font-size') { const v = clamp(Number(el.value) || 14, 8, 240); this.applyNotes('size', v); this.fontMenu(this.$('font-button'), true); return; }
    if (type === 'custom-color') { this.applyColor(el.dataset.target, el.value); }
  }
  beginEdit(key) {
    if (!key || !key.startsWith('n:')) return; this.finishEdit(); this.closeMenus(); this.select(key);
    const el = this.entityElement(key), n = this.entity(key).value; if (!el) return;
    this.editing = {key, original: n.text}; el.classList.add('editing'); const text = el.querySelector('.note-text'); text.contentEditable = 'true'; text.setAttribute('role', 'textbox'); text.setAttribute('aria-label', t('canvas.note.textAria')); text.focus();
    const range = document.createRange(); range.selectNodeContents(text); const sel = this.root.getSelection?.() ?? window.getSelection(); sel.removeAllRanges(); sel.addRange(range); this.renderSelection();
  }
  finishEdit(keep = true) {
    if (!this.editing) return; const editing = this.editing; const el = this.entityElement(editing.key); const text = el?.querySelector('.note-text'); const n = this.entity(editing.key).value;
    this.editing = null; if (text) { const value = text.innerText.replace(/\r/g, ''); if (keep && n && value !== editing.original) { this.checkpoint(); n.text = value; } text.contentEditable = 'false'; }
    (this.root.getSelection?.() ?? window.getSelection())?.removeAllRanges(); this.renderWorld(); if (keep) this.save();
  }
  addBoard(p, center = false) {
    this.checkpoint(); const id = uid('Artboard') + '.dc.html', number = this.pageBoards().filter(([, b]) => /^(?:Artboard|Tavola)\b/i.test(b.title || '')).length + 1;
    const spot = this.freeSpot({x: p.x - (center ? 400 : 0), y: p.y - (center ? 300 : 0), w: 800, h: 600});
    this.config.boards[id] = {title: t('canvas.defaultArtboardName', { number }), page: this.pageId, x: spot.x, y: spot.y, w: 800, h: 600, blank: true}; (this.config.order ??= []).push(id); this.changed(); this.select('b:' + id); this.setTool('select'); return id;
  }
  addNote(p, title = false) {
    this.checkpoint(); const id = uid('note'); const spot = this.freeSpot({x: p.x, y: p.y, w: title ? 600 : 240, h: title ? 90 : 60}, this.pageNotes().map(([k]) => 'n:' + k), 16); (this.config.notes ??= {})[id] = {page: this.pageId, x: spot.x, y: spot.y, w: 240, text: title ? t('canvas.note.defaultTitle') : t('canvas.note.defaultBody'), ...(title ? {kind: 'title1', size: 72, bold: true, maxW: 1800} : {size: 14})}; this.changed(); this.setTool('select'); this.select('n:' + id); setTimeout(() => this.beginEdit('n:' + id), 0); return id;
  }
  deleteSelection() {
    if (!this.selection.size) return; this.finishEdit(); this.checkpoint();
    for (const key of this.selection) { const {id, group} = this.entity(key); delete this.config[group][id]; if (group === 'boards') this.config.order = (this.config.order || []).filter(k => k !== id); /* The source stays on disk so Undo can bring the board back. */ }
    this.selection.clear(); this.closeMenus(); this.changed(); this.$('floating-toolbar').hidden = true;
  }
  copy() { if (!this.selection.size) return; this.clipboard = [...this.selection].map(key => { const e = this.entity(key); return {type: e.type, value: clone(e.value), asset: e.type === 'b' && this.artifact.assets?.[e.id] ? {artifactId: this.activeId, board: e.id} : null}; }); this.toast(t('canvas.toast.copied')); }
  paste() {
    if (!this.clipboard?.length) return; this.checkpoint(); this.selection.clear(); const copies = [];
    for (const item of this.clipboard) {
      const type = item.type, group = type === 'b' ? 'boards' : type === 'n' ? 'notes' : 'shapes';
      const id = type === 'b' ? uid('Artboard') + (item.asset ? item.asset.board.slice(item.asset.board.lastIndexOf('.')) : '.dc.html') : uid(type === 'n' ? 'note' : 'shape');
      const value = clone(item.value); value.x += 24; value.y += 24; value.page = this.pageId;
      (this.config[group] ??= {})[id] = value; if (type === 'b') { (this.config.order ??= []).push(id); if (item.asset) copies.push({from: item.asset, to: id}); } this.selection.add(type + ':' + id);
    }
    this.changed();
    if (copies.length) void Promise.all(copies.map(async ({from, to}) => { if (from.artifactId === this.activeId && await this.backend.copyAsset(this.activeId, from.board, to)) this.artifact.assets[to] = {kind: ASSET_KIND(to), updatedAt: Date.now()}; })).then(() => this.renderWorld()).catch(err => this.toast(t('canvas.toast.sourceCopyFailed', { message: err.message })));
  }
  duplicateSelection() { if (!this.selection.size) return; const oldClip = this.clipboard; this.copy(); this.paste(); this.clipboard = oldClip; this.closeMenus(); }
  pointerDown(e) {
    if (e.button === 2 || this.mode !== 'canvas' || e.target.closest('button,input,textarea,.menu,[contenteditable=true]')) return;
    this.$('tooltip').hidden = true; clearTimeout(this.tipTimer);
    const p = this.viewportPoint(e), w = this.worldPoint(p), handle = e.target.closest('[data-handle]');
    const capture = () => { try { this.viewport.setPointerCapture(e.pointerId); } catch {} };
    if (handle && this.selection.size) { this.finishEdit(); this.checkpoint(); const keys = [...this.selection]; this.drag = {kind: 'resize', start: p, worldStart: w, handle: handle.dataset.handle, bounds: this.bounds(keys), items: keys.map(key => ({key, value: clone(this.entity(key).value), box: this.box(key)})), changed: true}; capture(); e.preventDefault(); return; }
    if (this.tool === 'hand' || this.space || e.button === 1) { e.preventDefault(); this.finishEdit(); this.drag = {kind: 'pan', start: p, camera: clone(this.camera)}; this.viewport.classList.add('dragging'); this.$('floating-toolbar').hidden = true; capture(); return; }
    if (this.tool === 'note' || this.tool === 'text') { e.preventDefault(); this.addNote(w, this.tool === 'text'); return; }
    if (this.tool === 'frame') {
      e.preventDefault(); this.checkpoint(); const id = uid('Artboard') + '.dc.html', n = this.pageBoards().filter(([, b]) => /^(?:Artboard|Tavola)\b/i.test(b.title || '')).length + 1;
      this.config.boards[id] = {title: t('canvas.defaultArtboardName', { number: n }), page: this.pageId, x: w.x, y: w.y, w: 1, h: 1, blank: true}; (this.config.order ??= []).push(id); this.selection = new Set(['b:' + id]); this.drag = {kind: 'create-board', start: p, worldStart: w, key: 'b:' + id, changed: true}; this.renderWorld(); capture(); return;
    }
    if (this.tool === 'shape' || this.tool === 'pen') {
      e.preventDefault(); this.checkpoint(); const id = uid('shape'), pen = this.tool === 'pen'; (this.config.shapes ??= {})[id] = {type: pen ? 'pen' : this.shapeTool, page: this.pageId, x: w.x, y: w.y, w: 1, h: 1, stroke: '#eeede8', fill: 'none', strokeWidth: 3, ...(pen ? {points: [[0, 0]]} : {})}; this.selection = new Set(['s:' + id]); this.drag = {kind: pen ? 'draw' : 'create-shape', start: p, worldStart: w, key: 's:' + id, rawPoints: [[w.x, w.y]], changed: true}; this.renderWorld(); capture(); return;
    }
    const target = e.target.closest('[data-key]');
    if (target) {
      e.preventDefault(); this.finishEdit(); const key = target.dataset.key;
      if (e.shiftKey) { this.select(key, true); if (!this.selection.has(key)) return; } else if (!this.selection.has(key)) this.select(key);
      this.drag = {kind: 'move', start: p, worldStart: w, items: [...this.selection].map(key => ({key, x: this.entity(key).value.x, y: this.entity(key).value.y})), changed: false};
    } else {
      this.finishEdit(); if (!e.shiftKey) this.select(null); this.drag = {kind: 'marquee', start: p, base: e.shiftKey ? [...this.selection] : []}; capture();
    }
    this.viewport.focus({preventScroll: true});
  }
  pointerMove(e) {
    const d = this.drag; if (!d) return; const p = this.viewportPoint(e), delta = {x: p.x - d.start.x, y: p.y - d.start.y};
    if (d.kind === 'pan') { this.camera.x = d.camera.x + delta.x; this.camera.y = d.camera.y + delta.y; this.updateCamera(); return; }
    if (d.kind === 'move') {
      if (!d.changed && Math.hypot(delta.x, delta.y) < 2) return;
      if (!d.changed) { this.checkpoint(); d.changed = true; try { this.viewport.setPointerCapture(e.pointerId); } catch {} }
      let dx = delta.x / this.s, dy = delta.y / this.s; if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      for (const item of d.items) { const v = this.entity(item.key).value; v.x = Math.round(item.x + dx); v.y = Math.round(item.y + dy); this.syncEntity(item.key); }
      this.renderLabels(); this.renderSelection(); this.$('floating-toolbar').hidden = true; return;
    }
    if (d.kind === 'marquee') {
      const box = {x: Math.min(d.start.x, p.x), y: Math.min(d.start.y, p.y), w: Math.abs(delta.x), h: Math.abs(delta.y)};
      const el = this.$('marquee'); el.hidden = false; Object.assign(el.style, {left: box.x + 'px', top: box.y + 'px', width: box.w + 'px', height: box.h + 'px'});
      this.selection = new Set(d.base); for (const key of this.allKeys()) { const b = this.screenBox(this.box(key)); if (b.x < box.x + box.w && b.x + b.w > box.x && b.y < box.y + box.h && b.y + b.h > box.y) this.selection.add(key); }
      this.renderSelection(); this.$('floating-toolbar').hidden = true; return;
    }
    if (d.kind === 'resize') {
      const b = d.bounds, h = d.handle; let left = b.x, top = b.y, right = b.x + b.w, bottom = b.y + b.h; const dx = delta.x / this.s, dy = delta.y / this.s;
      if (h.includes('w')) left = Math.min(b.x + dx, right - 16); if (h.includes('e')) right = Math.max(b.x + b.w + dx, left + 16); if (h.includes('n')) top = Math.min(b.y + dy, bottom - 16); if (h.includes('s')) bottom = Math.max(b.y + b.h + dy, top + 16);
      if (e.shiftKey && (h === 'se' || h === 'ne')) bottom = top + (right - left) * b.h / b.w;
      const sx = (right - left) / b.w, sy = (bottom - top) / b.h;
      for (const item of d.items) { const {type, value: v} = this.entity(item.key), ib = item.box; v.x = Math.round(left + (ib.x - b.x) * sx); v.y = Math.round(top + (ib.y - b.y) * sy);
        if (type === 'n') { v.w = Math.max(64, Math.round(ib.w * sx)); if (this.isTitle(v)) v.maxW = v.w; else if (h.includes('n') || h.includes('s')) v.maxH = Math.max(30, Math.round(ib.h * sy)); }
        else { v.w = Math.max(16, Math.round(ib.w * sx)); v.h = Math.max(16, Math.round(ib.h * sy)); if (type === 's' && v.type === 'pen') v.points = item.value.points.map(([x, y]) => [x * sx, y * sy]); }
        this.syncEntity(item.key);
      }
      this.renderLabels(); this.renderSelection(); this.$('floating-toolbar').hidden = true; return;
    }
    const v = this.entity(d.key).value, w = this.worldPoint(p);
    if (d.kind === 'draw') {
      const last = d.rawPoints[d.rawPoints.length - 1]; if (Math.hypot(w.x - last[0], w.y - last[1]) * this.s < 1.8) return;
      d.rawPoints.push([w.x, w.y]); const xs = d.rawPoints.map(p => p[0]), ys = d.rawPoints.map(p => p[1]); v.x = Math.min(...xs); v.y = Math.min(...ys); v.w = Math.max(1, Math.max(...xs) - v.x); v.h = Math.max(1, Math.max(...ys) - v.y); v.points = d.rawPoints.map(([x, y]) => [round(x - v.x), round(y - v.y)]);
    } else {
      v.x = Math.min(d.worldStart.x, w.x); v.y = Math.min(d.worldStart.y, w.y); v.w = Math.max(1, Math.abs(w.x - d.worldStart.x)); v.h = Math.max(1, Math.abs(w.y - d.worldStart.y));
      if (e.shiftKey) v.h = v.w;
      if (d.kind === 'create-shape') v.flip = (w.x - d.worldStart.x) * (w.y - d.worldStart.y) < 0;
    }
    this.syncEntity(d.key); this.renderLabels(); this.renderSelection(); this.$('floating-toolbar').hidden = true;
  }
  syncEntity(key) {
    const el = this.entityElement(key), {type, value: v} = this.entity(key); if (!el || !v) return;
    el.style.left = v.x + 'px'; el.style.top = v.y + 'px';
    if (type === 'n') { if (!this.isTitle(v)) el.style.width = (v.w || 240) + 'px'; else el.style.maxWidth = (v.maxW || 1800) + 'px'; if (v.maxH && !this.isTitle(v)) el.style.maxHeight = v.maxH + 'px'; }
    else { el.style.width = v.w + 'px'; el.style.height = v.h + 'px'; if (type === 's') el.innerHTML = this.shapeSVG(v); }
  }
  pointerUp(e) {
    const d = this.drag; if (!d) return; this.drag = null; this.viewport.classList.remove('dragging'); this.$('marquee').hidden = true;
    try { if (this.viewport.hasPointerCapture(e.pointerId)) this.viewport.releasePointerCapture(e.pointerId); } catch {}
    if (d.kind === 'create-board' || d.kind === 'create-shape') {
      const v = this.entity(d.key).value; if (v.w * this.s < 5 && v.h * this.s < 5) { v.w = d.kind === 'create-board' ? 800 : 180; v.h = d.kind === 'create-board' ? 600 : 130; }
      v.x = Math.round(v.x); v.y = Math.round(v.y); v.w = Math.round(v.w); v.h = Math.round(v.h); this.setTool('select');
    }
    if (d.kind === 'draw') this.setTool('select');
    if (d.changed) this.changed(); else this.updateCamera(); this.save();
  }
  keydown(e, target) {
    const mod = e.metaKey || e.ctrlKey, key = e.key.toLowerCase(), input = target.closest?.('input,textarea,select,[contenteditable=true]');
    if (!this.$('modal-layer').hidden) {
      if (e.key === 'Escape') { e.preventDefault(); this.closeModal(); return; }
      if (e.key === 'Enter' && target.tagName !== 'TEXTAREA') { e.preventDefault(); this.confirmModal(); return; }
      if (e.key === 'Tab') { const els = [...this.$('modal-layer').querySelectorAll('button,input,textarea,select')].filter(x => !x.disabled), first = els[0], last = els[els.length - 1]; if (e.shiftKey && this.root.activeElement === first) { e.preventDefault(); last?.focus(); } else if (!e.shiftKey && this.root.activeElement === last) { e.preventDefault(); first?.focus(); } }
      return;
    }
    // «sfoglia i file» answers Enter and Space as a button does, not as the canvas would (Space pans).
    if ((e.key === 'Enter' || e.key === ' ') && target.closest?.('#empty-state button')) return;
    if (input) { if (e.key === 'Escape' && this.editing) { e.preventDefault(); this.finishEdit(); } else if (this.editing && mod && ['b', 'i'].includes(key)) { e.preventDefault(); this.finishEdit(); const n = this.selectedNote(); if (n) this.applyNotes(key === 'b' ? 'bold' : 'italic', !(key === 'b' ? (n.bold || (this.isTitle(n) && n.bold !== false)) : n.italic)); } return; }
    if (e.key === 'Escape') { e.preventDefault(); if (this.currentMenu) this.closeMenus(); else if (this.mode === 'preview') this.exitPreview(); else { this.select(null); this.setTool('select'); } return; }
    if (this.currentMenu && ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault(); const menus = [...this.$('menus').children], menu = menus[menus.length - 1], buttons = [...menu.querySelectorAll('button:not(:disabled)')];
      if (e.key === 'ArrowLeft' && menus.length > 1) { menu.remove(); return; }
      if (e.key === 'ArrowRight') { const el = this.root.activeElement; if (el?.dataset.submenu) this.openSubmenu(el.dataset.submenu, el); return; }
      const i = buttons.indexOf(this.root.activeElement), next = e.key === 'ArrowDown' ? (i + 1) % buttons.length : (i - 1 + buttons.length) % buttons.length; buttons[next]?.focus(); return;
    }
    if (this.mode === 'preview') { if (e.key === 'ArrowRight') { e.preventDefault(); this.cyclePreview(1); } if (e.key === 'ArrowLeft') { e.preventDefault(); this.cyclePreview(-1); } return; }
    if (mod) {
      if (['+', '=', '-', '0', '1', 'z', 'a', 'c', 'v', 'd', 's', 'b', 'i'].includes(key)) e.preventDefault();
      if (key === 'z') { e.shiftKey ? this.redo() : this.undo(); return; }
      if (key === '+' || key === '=') { this.zoomStep(1); return; } if (key === '-') { this.zoomStep(-1); return; } if (key === '0') { this.fit(); return; } if (key === '1') { this.zoomAt(1); return; }
      if (key === 'a') { this.selection = new Set(this.allKeys()); this.renderLabels(); this.renderSelection(); this.renderFormat(); return; }
      if (key === 'c') { this.copy(); return; } if (key === 'v') { this.paste(); return; } if (key === 'd') { this.duplicateSelection(); return; }
      if (key === 's') { void this.flush(); this.toast(t('canvas.toast.saved')); return; }
      if (key === 'b' || key === 'i') { const n = this.selectedNote(); if (n) this.applyNotes(key === 'b' ? 'bold' : 'italic', !(key === 'b' ? (n.bold || (this.isTitle(n) && n.bold !== false)) : n.italic)); return; }
    }
    if (e.code === 'Space') { e.preventDefault(); this.space = true; this.viewport.classList.add('space-pan'); return; }
    if (e.shiftKey && e.code === 'Digit1') { e.preventDefault(); this.fit(); return; }
    if (e.shiftKey && e.code === 'Digit2') { e.preventDefault(); if (this.selection.size) this.fit([...this.selection]); return; }
    if (e.shiftKey && key === 'g') { e.preventDefault(); this.guides = !this.guides; this.renderWorld(); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); this.deleteSelection(); return; }
    if (e.key === 'Enter' && this.selection.size === 1) { const k = [...this.selection][0]; if (k.startsWith('n:')) this.beginEdit(k); else if (k.startsWith('b:')) this.openPreview(k.slice(2)); return; }
    if (e.key.startsWith('Arrow') && this.selection.size) { e.preventDefault(); this.checkpoint(); const step = e.shiftKey ? 10 : 1; for (const k of this.selection) { const v = this.entity(k).value; if (e.key === 'ArrowLeft') v.x -= step; if (e.key === 'ArrowRight') v.x += step; if (e.key === 'ArrowUp') v.y -= step; if (e.key === 'ArrowDown') v.y += step; } this.changed(); return; }
    const tools = {v: 'select', h: 'hand', t: 'text', f: 'frame', n: 'note', p: 'pen', d: 'pen'}; if (tools[key] && !mod) { e.preventDefault(); this.setTool(tools[key]); return; }
    const shapes = {r: 'rectangle', o: 'circle', l: 'line', a: 'arrow'}; if (shapes[key] && !mod) { this.shapeTool = shapes[key]; this.setTool('shape'); return; }
    if (key === '?') this.showShortcuts();
  }

  // ── Import and export: files the user chose, and this artifact's own folder ──
  async importFiles(files) {
    if (!files.length) return;
    try {
      const configs = files.filter(f => /\.(json|txt)$/i.test(f.name));
      for (const file of configs) { const cfg = readConfigText(await file.text()); const a = await this.backend.create({config: cfg}); this.loaded.set(a.id, a); await this.refreshList(false); await this.switchArtifact(a.id); this.toast(t('canvas.toast.importedConfig', { pages: tPlural('canvas.count.pages', a.config.pages.length), boards: tPlural('canvas.count.boards', Object.keys(a.config.boards).length) })); }
      const assets = files.filter(f => ASSET_KIND(f.name));
      if (assets.length) {
        this.checkpoint(); const artifactId = this.activeId; this.dirty = true;
        for (const file of assets) {
          const kind = ASSET_KIND(file.name);
          let id = Object.keys(this.config.boards).find(k => k === file.name);
          if (!id && assets.length === 1) { const selected = [...this.selection].find(k => k.startsWith('b:'))?.slice(2); if (selected && ASSET_KIND(selected) === kind) id = selected; }
          const data = kind === 'html' ? await file.text() : file;
          if (!id) {
            id = file.name.replace(/[^A-Za-z0-9._-]+/g, '-'); if (this.config.boards[id]) id = uid(id.replace(/\.[a-z0-9]+$/i, '')) + id.slice(id.lastIndexOf('.'));
            let w = 800, h = 600;
            if (kind === 'image') { const url = URL.createObjectURL(file); try { const img = await this.loadImage(url); w = img.naturalWidth; h = img.naturalHeight; } catch {} finally { URL.revokeObjectURL(url); } }
            // Beside the page's last board, like an agent's board; at the view centre on an empty page.
            const boards = this.pageBoards().map(([, b]) => b); const p = this.worldPoint({x: this.vw/2, y: this.vh/2});
            const {x, y} = this.freeSpot({x: boards.length ? Math.max(...boards.map(b => b.x + b.w)) + 80 : p.x - w/2, y: boards.length ? Math.min(...boards.map(b => b.y)) : p.y - h/2, w, h});
            this.config.boards[id] = {title: file.name.replace(/\.(dc\.)?(html?|png|jpe?g|svg|webp|gif)$/i, ''), page: this.pageId, x, y, w, h, is_interactive: kind === 'html'}; (this.config.order ??= []).push(id);
          } else delete this.config.boards[id].blank;
          await this.backend.putAsset(artifactId, id, data);
          if (this.activeId === artifactId) this.artifact.assets[id] = {kind, updatedAt: Date.now()};
        }
        this.changed(); if (this.mode === 'preview') this.renderPreview(); this.toast(tPlural('canvas.toast.importedFiles', assets.length));
      }
      if (!configs.length && !assets.length) this.toast(t('canvas.toast.unsupportedFormat'));
    } catch (err) { this.openModal(t('canvas.modal.importFailed.title'), `<p>${esc(err.message || t('canvas.error.invalidFile'))}</p>`, null, null, {cancel: t('common.close')}); }
  }
  download(filename, data, type = 'application/octet-stream') {
    const blob = data instanceof Blob ? data : new Blob([data], {type}); const url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 15000);
  }
  loadImage(src) { return new Promise((resolve, reject) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = () => reject(Error(t('canvas.error.imageUnavailable'))); img.src = src; }); }
  async exportPNG(keys = this.allKeys()) {
    const bounds = this.bounds(keys), scale = Math.min(2, Math.sqrt(20000000 / Math.max(bounds.w * bounds.h, 1)));
    const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.ceil(bounds.w * scale)); canvas.height = Math.max(1, Math.ceil(bounds.h * scale)); const ctx = canvas.getContext('2d'); ctx.scale(scale, scale); ctx.translate(-bounds.x, -bounds.y);
    if (keys.length > 1) { ctx.fillStyle = this.cssVar('--canvas') || '#161615'; ctx.fillRect(bounds.x, bounds.y, bounds.w, bounds.h); }
    let htmlWarning = false;
    for (const key of keys) {
      const {type, id, value: v} = this.entity(key); if (!v) continue;
      if (type === 'b') {
        ctx.fillStyle = '#fff'; ctx.fillRect(v.x, v.y, v.w, v.h); const a = this.assetFor(id);
        if (a && a.kind !== 'html') { const image = await this.loadImage(a.url); ctx.drawImage(image, v.x, v.y, v.w, v.h); }
        else if (a?.kind === 'html') { htmlWarning = true; ctx.fillStyle = '#555'; ctx.font = '20px Arial'; ctx.fillText(v.title || id, v.x + 30, v.y + 50); }
        else if (!v.blank && !/^(?:Artboard|Tavola)\b/i.test(v.title || '')) { ctx.fillStyle = '#f3f0e7'; ctx.fillRect(v.x, v.y, v.w, v.h); ctx.fillStyle = '#22261f'; ctx.font = 'bold 42px Arial'; this.canvasText(ctx, v.title || id, v.x + 30, v.y + 70, v.w - 60, 50); }
      } else if (type === 'n') {
        const b = this.box(key), title = this.isTitle(v), size = this.noteSize(v); ctx.save(); ctx.beginPath(); ctx.rect(v.x, v.y, b.w, b.h); ctx.clip();
        if (!title) { ctx.fillStyle = this.fill(v); ctx.fillRect(v.x, v.y, b.w, b.h); }
        ctx.fillStyle = this.inkColor(v); ctx.font = `${v.italic ? 'italic ' : ''}${v.bold || title && v.bold !== false ? 'bold ' : ''}${size}px Arial`;
        this.canvasText(ctx, v.text, v.x + (title ? 18 : size >= 40 ? 16 : 12), v.y + (title ? 12 : size >= 40 ? 16 : 10) + size, b.w - (title ? 36 : size >= 40 ? 32 : 24), size * (title ? 1.22 : 1.36)); ctx.restore();
      } else if (type === 's') {
        const svg = this.shapeSVG(v), url = URL.createObjectURL(new Blob([svg], {type: 'image/svg+xml'})); try { const image = await this.loadImage(url); ctx.drawImage(image, v.x, v.y, v.w, v.h); } finally { URL.revokeObjectURL(url); }
      }
    }
    const name = keys.length === 1 ? (this.entity(keys[0]).value.title || t('canvas.export.selectionFilename')) : this.page.name;
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png')); if (!blob) throw Error(t('canvas.error.imageTooLarge'));
    this.download(name.replace(/[\\/:*?"<>|]/g, '-') + '.png', blob);
    if (htmlWarning) this.toast(t('canvas.toast.pngHtmlWarning')); else this.toast(t('canvas.toast.pngExported'));
  }
  canvasText(ctx, text, x, y, width, lineHeight) {
    for (const para of String(text).split('\n')) { let line = ''; for (const word of para.split(' ')) { const test = line ? line + ' ' + word : word; if (line && ctx.measureText(test).width > width) { ctx.fillText(line, x, y); y += lineHeight; line = word; } else line = test; } ctx.fillText(line, x, y); y += lineHeight; } return y;
  }
  exportSVG(id) {
    const b = this.config.boards[id]; if (!b) return; const a = this.assetFor(id);
    const content = a && a.kind !== 'html' ? `<image href="${esc(a.url)}" width="${b.w}" height="${b.h}"/>` : `<rect width="100%" height="100%" fill="white"/>${a?.kind === 'html' ? `<text x="30" y="50" font-family="Arial" font-size="20">${esc(b.title)}</text>` : ''}`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${b.w}" height="${b.h}" viewBox="0 0 ${b.w} ${b.h}"><title>${esc(b.title || id)}</title>${content}</svg>`;
    this.download((b.title || t('canvas.export.artboardFilename')).replace(/[\\/:*?"<>|]/g, '-') + '.svg', svg, 'image/svg+xml'); this.toast(t('canvas.toast.svgExported'));
  }

  // ── The host's controls ──
  setTheme(theme) { this.app.dataset.theme = theme === 'light' ? 'light' : 'dark'; }
  api() {
    return Object.freeze({
      ready: () => this.ready,
      setTheme: (t) => this.setTheme(t),
      setToolbar: (m) => this.setToolbar(m),
      showArtifact: (id, page) => this.ready.then(() => this.summaryOf(id) ? this.switchArtifact(id, true, page) : this.refreshList(false).then(() => this.summaryOf(id) ? this.switchArtifact(id, true, page) : undefined)),
      getArtifactId: () => this.activeId,
      getState: () => ({tool: this.tool, theme: this.app.dataset.theme, mode: this.mode, pageId: this.pageId, artifactId: this.activeId, selectedKeys: [...this.selection], camera: {...this.camera}}),
      captureSnapshot: async () => {
        const elements = this.allKeys().map(key => ({id: key.slice(2), kind: key[0] === 'b' ? 'board' : key[0] === 'n' ? 'note' : 'shape', ...this.box(key), clipped: this.entityElement(key)?.dataset.clipped === 'true'}));
        const bounds = this.bounds();
        this.camera = {x: 24, y: 24, z: Math.min((this.vw - 48) / Math.max(1, bounds.w), (this.vh - 48) / Math.max(1, bounds.h), 1) / UNIT};
        this.camera.x -= bounds.x * this.s; this.camera.y -= bounds.y * this.s;
        this.updateCamera();
        for (const id of ['toolbars', 'floating-toolbar', 'board-labels', 'menus', 'page-gutter', 'selection-layer', 'toast']) { const el = this.$(id); if (el) el.style.display = 'none'; }
        // Hidden renderers do not trigger Chromium's lazy frame loading. Force
        // every visible board to finish navigation before taking evidence.
        await Promise.all([...this.world.querySelectorAll('iframe')].map(frame => new Promise((resolve, reject) => {
          const timeout = setTimeout(() => reject(Error('Board frame did not finish loading')), 10000);
          frame.addEventListener('load', () => { clearTimeout(timeout); resolve(); }, {once: true});
          frame.loading = 'eager'; frame.src = frame.src;
        })));
        await Promise.all([...this.world.querySelectorAll('img')].map(img => img.decode().catch(() => { throw Error('Board image did not load'); })));
        return elements;
      },
      getConfig: () => clone(this.config),
      flush: () => this.flush(),

    });
  }
  destroy() {
    this.finishEdit(); this.rememberCamera(); void this.flush();
    this.dictation?.dispose(); this.gutter?.destroy(); this.unsubLocale?.(); clearTimeout(this.emptyTimer); clearTimeout(this.dropTimer); clearTimeout(this.warmTimer); clearTimeout(this.previewAskTimer); this.unsubscribe?.(); this.observer?.disconnect(); this.lifetime.abort(); clearTimeout(this.saveTimer); clearTimeout(this.toastTimer); clearTimeout(this.tipTimer);
    this.root.replaceChildren();
  }
}

/** The two toolbars as the canvas draws them, without the canvas: Settings'
 * preview of the choice. Each comes in its own #app, themed and ready for a
 * shadow root. */
export function toolbarPreview(theme = 'dark') {
  const doc = new DOMParser().parseFromString(markup, 'text/html');
  localizeStaticDom(doc);
  const bar = (id, simple) => '<div id="app" class="' + (simple ? 'simple' : '') + '" data-theme="' + theme + '"><div id="toolbars">' +
    doc.getElementById(id).outerHTML.replace(/\{\{([a-z-]+)\}\}/g, (_, n) => icon(n)) + '</div></div>';
  return {css: cxCss + css, fancy: bar('fancy-toolbar', false), simple: bar('simple-toolbar', true)};
}

export function mountCanvas(host, options = {}) {
  const root = host.shadowRoot ?? host.attachShadow({mode: 'open'});
  root.innerHTML = '<style>' + cxCss + css + '</style>' + markup;
  const editor = new CanvasEditor(root, host, options);
  return {api: editor.api(), destroy: () => editor.destroy()};
}

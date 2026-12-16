/** Cadrega Icons · Raggio corto. Keep the paint on the group so even a filled
 * host (Codex tabs, Spazio, Imagine) draws open strokes and solid details. */
export function line(body: string, width = 1.6, cap = "round", join = "round") {
  return `<g fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="${cap}" stroke-linejoin="${join}" stroke-miterlimit="2.5">${body}</g>`;
}

export function glyph(body: string) {
  return { viewBox: "0 0 24 24", body };
}

const splitRight = line('<rect x="2.9" y="4.65" width="18.2" height="14.7" rx="1.4"/><path class="ico-div" d="M12 4.8V19.2"/>');
const search = line('<circle cx="10.95" cy="10.95" r="7.15"/><path d="M16 16 20.4 20.4"/>', 1.6, 'square');
const add = line('<path d="M12 4.1V19.9M4.1 12H19.9"/>', 1.68);
const tabs = line('<rect x="3.65" y="3.65" width="16.7" height="16.7" rx="2"/>');
const more = line('<rect x="3.4" y="10.4" width="3.2" height="3.2" rx="1.05" fill="currentColor" stroke="none" opacity="1"/><rect x="10.4" y="10.4" width="3.2" height="3.2" rx="1.05" fill="currentColor" stroke="none" opacity="1"/><rect x="17.4" y="10.4" width="3.2" height="3.2" rx="1.05" fill="currentColor" stroke="none" opacity="1"/>');
const headerDots = line('<rect x="1.9" y="10.2" width="3.6" height="3.6" rx="1.15" fill="currentColor" stroke="none" opacity="1"/><rect x="10.2" y="10.2" width="3.6" height="3.6" rx="1.15" fill="currentColor" stroke="none" opacity="1"/><rect x="18.5" y="10.2" width="3.6" height="3.6" rx="1.15" fill="currentColor" stroke="none" opacity="1"/>');
const chevronRight = line('<path d="M9 5.2 15.65 12 9 18.8"/>', 2, 'square');
const pencil = line('<path d="M3.45 20.55 4.4 15.7 16.65 3.45Q17.5 2.6 18.35 3.45L20.55 5.65Q21.4 6.5 20.55 7.35L8.3 19.6ZM14.5 5.6 18.4 9.5"/>');
const pin = line('<path d="M4.55 10.65Q3.15 9.25 5.25 8.78L10.65 7.6Q11.4 7.45 11.8 6.7L13.5 3.65Q14.3 2.2 15.5 3.4L20.6 8.5Q21.8 9.7 20.35 10.5L17.3 12.2Q16.55 12.6 16.4 13.35L15.22 18.75Q14.75 20.85 13.35 19.45Z"/><path d="M8.95 15.05 3.3 20.7"/>', 1.55);
const archive = line('<rect x="2.95" y="3.8" width="18.1" height="4.35" rx="0.8"/><path d="M4.6 8.2V18.75Q4.6 20.1 5.95 20.1H18.05Q19.4 20.1 19.4 18.75V8.2M9.3 12.5H14.7"/>');
const upload = line('<path d="M3.8 14.25V19.8H20.2V14.25M12 15.35V3.45M7.5 7.95 12 3.45 16.5 7.95"/>');
const copy = line('<rect x="8.3" y="8.3" width="12.1" height="12.1" rx="1.3"/><path d="M15.7 8.15V5Q15.7 3.6 14.3 3.6H5Q3.6 3.6 3.6 5V14.3Q3.6 15.7 5 15.7H8.15"/>');
const clock = line('<circle cx="12" cy="12" r="8.95"/><path d="M12 6.25V12H7.85"/>', 1.6, 'square');
const terminal = line('<rect x="3.8" y="3.8" width="16.4" height="16.4" rx="1.2"/><path d="M7.85 10.1 10.25 12.25 7.85 14.4"/><rect x="12.85" y="13.6" width="3.95" height="1.6" rx="0.352" fill="currentColor" stroke="none" opacity="1"/>');
const file = line('<path d="M5.05 19.65V4.35Q5.05 3 6.4 3H13.7L19 8.3V19.65Q19 21 17.65 21H6.4Q5.05 21 5.05 19.65ZM13.6 3.35V8.45H18.8"/>');
const code = line('<path d="M8.1 7.25 3.4 12 8.1 16.75M15.9 7.25 20.6 12 15.9 16.75M13.35 4.9 10.65 19.1"/>');
const undo = line('<path d="M9.3 4.05 3.85 9.5 9.3 14.95M4.05 9.5H15.2A5.2 5.2 0 0 1 15.2 19.9H11"/>');
const redo = line('<g transform="translate(24 0) scale(-1 1)"><path d="M9.3 4.05 3.85 9.5 9.3 14.95M4.05 9.5H15.2A5.2 5.2 0 0 1 15.2 19.9H11"/></g>');
const folderOpen = line('<path d="M2.4 19V5.4Q2.4 4.1 3.7 4.1H9.5L11.8 6.6H18.4Q19.6 6.6 19.6 7.9V10M2.75 19.9 5 10H21.8L19.55 19.9Z"/>');
const grid = line('<rect x="3.4" y="3.4" width="7.05" height="7.05" rx="1.15"/><rect x="13.55" y="3.4" width="7.05" height="7.05" rx="1.15"/><rect x="3.4" y="13.55" width="7.05" height="7.05" rx="1.15"/><rect x="13.55" y="13.55" width="7.05" height="7.05" rx="1.15"/>');
const refresh = line('<path d="M20.4 9A8.9 8.9 0 0 0 5.1 6.55L3.5 8.65M3.5 3.7V8.65H8.5M3.6 15A8.9 8.9 0 0 0 18.9 17.45L20.5 15.35M20.5 20.3V15.35H15.5"/>');
const speaker = line('<path d="M4.6 8.3H7.4L12.1 5V19L7.4 15.7H4.6Q3.3 15.7 3.3 14.4V9.6Q3.3 8.3 4.6 8.3Z"/><path d="M15.4 8.8Q17.7 12 15.4 15.2"/><path d="M18.3 6.8Q21.9 12 18.3 17.2"/>', 1.65);
const arrowLeft = line('<path d="M10.8 5.45 4.25 12 10.8 18.55M4.5 12H19.75"/>', 1.65, 'square');
const arrowRight = line('<g transform="rotate(180 12 12)"><path d="M10.8 5.45 4.25 12 10.8 18.55M4.5 12H19.75" stroke-linecap="square"/></g>', 1.65);
const pending = line('<circle cx="12" cy="12" r="8.35" pathLength="80" stroke-dasharray="4.65 5.35" stroke-dashoffset="2.325"/>', 1.6, 'butt');
const arrowUp = line('<g transform="rotate(90 12 12)"><path d="M10.8 5.45 4.25 12 10.8 18.55M4.5 12H19.75" stroke-linecap="square"/></g>', 1.65);
const arrowDown = line('<g transform="rotate(270 12 12)"><path d="M10.8 5.45 4.25 12 10.8 18.55M4.5 12H19.75" stroke-linecap="square"/></g>', 1.65);
const done = line('<circle cx="12" cy="12" r="8.35"/><path d="M8.55 12.35 10.95 14.7 15.7 9.6"/>');
const trash = line('<path d="M3.1 6.35H20.9M8.4 6.25V4.2Q8.4 3 9.6 3H14.4Q15.6 3 15.6 4.2V6.25M5.15 6.5 6.15 19.75Q6.25 21 7.5 21H16.5Q17.75 21 17.85 19.75L18.85 6.5M9.65 10.1 10.05 17.15M14.35 10.1 13.95 17.15"/>');
export const stack = line('<rect x="3.5" y="4.5" width="14.25" height="13" rx="1.9"/><path d="M18 9Q20.5 9 20.5 11V18Q20.5 20 18.5 20H11.5Q9.5 20 9.5 17.5"/>', 1.9);
export const photo = line('<rect x="3.5" y="3.5" width="17" height="17" rx="2.85"/><path d="M3.55 14.7 8.2 10.15 18.25 20.2"/><circle cx="15.15" cy="8.85" r="1.9" fill="currentColor" stroke="none" opacity="1"/>', 1.9, 'butt', 'miter');
export const mcp = line('<circle cx="6.3" cy="6.3" r="2.95"/><circle cx="17.7" cy="17.7" r="2.95"/><circle cx="17.7" cy="6.3" r="2.95"/><circle cx="6.3" cy="17.7" r="2.95"/><path d="M8.45 15.55 15.55 8.45"/>');

export const icons: Record<string, string> = {
  modelReset: line('<path d="M3.4 4.05V9.45H8.8M3.65 9.25A8.65 8.65 0 1 1 4.75 16.6"/>'),
  model: line('<path d="M12 2.85 20.25 7.3V16.7L12 21.15 3.75 16.7V7.3ZM4 7.45 12 11.9 20 7.45M12 12V20.95"/>'),
  bolt: line('<path d="M13.45 2.65 4.75 14.1H10.9L10.35 21.35 19.35 9.65H13Z"/>'),
  grip: line('<rect x="6.85" y="3.65" width="2.9" height="2.9" rx="0.9" fill="currentColor" stroke="none" opacity="1"/><rect x="14.25" y="3.65" width="2.9" height="2.9" rx="0.9" fill="currentColor" stroke="none" opacity="1"/><rect x="6.85" y="10.55" width="2.9" height="2.9" rx="0.9" fill="currentColor" stroke="none" opacity="1"/><rect x="14.25" y="10.55" width="2.9" height="2.9" rx="0.9" fill="currentColor" stroke="none" opacity="1"/><rect x="6.85" y="17.45" width="2.9" height="2.9" rx="0.9" fill="currentColor" stroke="none" opacity="1"/><rect x="14.25" y="17.45" width="2.9" height="2.9" rx="0.9" fill="currentColor" stroke="none" opacity="1"/>'),
  sidebar: line('<rect x="2.85" y="4.8" width="18.3" height="14.4" rx="1.65"/><path class="ico-div" d="M8.25 4.95V19.05"/><path class="ico-pane" d="M3 5H8.2V19H3Z" fill="currentColor" stroke="none" fill-rule="evenodd" opacity="0.26"/><path class="ico-pane" d="M3 5H8.2V7.2H3Z" fill="currentColor" stroke="none" fill-rule="evenodd" opacity="0.48"/>', 1.65),
  panel: line('<rect x="3.75" y="4.75" width="16.5" height="14.5" rx="1.4"/><path class="ico-div" d="M14.4 4.8V19.2"/>'),
  panelLeft: line('<rect x="2.9" y="4.65" width="18.2" height="14.7" rx="1.4"/><path class="ico-div" d="M8.75 4.8V19.2"/><path d="M16.55 9 13.55 12 16.55 15"/>'),
  splitRight: splitRight,
  splitDown: line('<rect x="2.9" y="4.65" width="18.2" height="14.7" rx="1.4"/><path class="ico-div" d="M3.1 12H20.9"/>'),
  search: search,
  newChat: line('<path d="M2.65 4.45 21.65 5.4 10.75 21 8.55 11ZM8.55 11 21.4 5.55"/>'),
  automation: line('<rect x="3.35" y="7.5" width="17.3" height="12.7" rx="1.6"/><path d="M12 3.45V7.35M8.25 11.5V14.05M15.75 11.5V14.05M9.25 17H14.75"/>'),
  customize: line('<rect x="3.3" y="10.7" width="7.6" height="9.9" rx="0.85"/><rect x="14.05" y="3.4" width="6.55" height="6.55" rx="0.85"/><path d="M7.1 10.6V5.8M3.5 14.65H10.75M14.4 15.75H20.7M17.55 12.6V18.9"/>'),
  plus: add,
  // Keep the tab counter’s full header frame and independent 1.8 stroke across empty & counted states.
  tabsBox: '<g stroke-width="1.8"><rect x="1.2" y="2.3" width="21.6" height="19.4" rx="3.6"/><path d="M12 7.4V16.6M7.4 12H16.6"/></g>',
  tabsBoxEmpty: line('<rect x="1.2" y="2.3" width="21.6" height="19.4" rx="3.6"/>', 1.8),
  panelSplit: splitRight,
  // Calibrated for the 22 px header/strip slot so its corners match panelSplit & tabsBox height.
  expandCorners: line('<path d="M13.5 5.3H18.7V10.5M10.5 18.7H5.3V13.5"/>', 1.45),
  collapseCorners: line('<path d="M5 13.8H10.2V19M19 10.2H13.8V5"/>', 1.45),
  chatBubble: line('<path d="M4.5 15.4A8.1 8.1 0 0 1 3.35 11.25C3.35 6.85 7.1 3.45 12 3.45S20.65 6.85 20.65 11.25 16.9 19.05 12 19.05Q10.25 19.05 8.8 18.5L3.7 20.55Z"/>'),
  swapPanes: line('<path d="M20.35 7.4H4.25L8.35 3.3M3.65 16.6H19.75L15.65 20.7"/>'),
  environmentList: line('<path d="M11.3 6.3H21.7M11.3 17.7H21.7"/><circle cx="4.95" cy="6.3" r="3.05"/><circle cx="4.95" cy="17.7" r="3.05"/>', 1.75),
  dots: headerDots,
  chevronRight: chevronRight,
  cxPencil: pencil,
  cxPin: pin,
  cxPinFilled: line('<path d="M4.55 10.65Q3.15 9.25 5.25 8.78L10.65 7.6Q11.4 7.45 11.8 6.7L13.5 3.65Q14.3 2.2 15.5 3.4L20.6 8.5Q21.8 9.7 20.35 10.5L17.3 12.2Q16.55 12.6 16.4 13.35L15.22 18.75Q14.75 20.85 13.35 19.45Z" fill="currentColor"/><path d="M8.95 15.05 3.3 20.7"/>', 1.65),
  cxBookmark: line('<path d="M5.63 4.05Q5.63 3.13 6.55 3.13H17.45Q18.37 3.13 18.37 4.05V20.5L12 16.2 5.63 20.5Z"/>', 1.85, 'butt', 'miter'),
  cxBookmarkFilled: line('<path d="M6.5 2.2H17.5Q19.4 2.2 19.4 4.1V20.75Q19.4 22.05 18.3 21.3L12 17.12 5.7 21.3Q4.6 22.05 4.6 20.75V4.1Q4.6 2.2 6.5 2.2Z" fill="currentColor" stroke="none" fill-rule="evenodd"/>'),
  cxNote: line('<rect x="4.55" y="3.4" width="14.9" height="17.2" rx="1.35"/><path d="M8 8.4H16M8 12H13.5"/>'),
  cxArchive: archive,
  cxShare: upload,
  cxCopy: copy,
  cxChatPlus: line('<g transform="translate(24 0) scale(-1 1)"><path d="M4.5 15.4A8.1 8.1 0 0 1 3.35 11.25C3.35 6.85 7.1 3.45 12 3.45S20.65 6.85 20.65 11.25 16.9 19.05 12 19.05Q10.25 19.05 8.8 18.5L3.7 20.55Z"/></g><path d="M8.6 11.35H15.4M12 7.95V14.75"/>'),
  cxBranch: line('<circle cx="6.45" cy="5.05" r="2.1"/><circle cx="17.55" cy="5.05" r="2.1"/><circle cx="6.45" cy="18.95" r="2.1"/><path d="M6.45 7.15V16.85"/><path d="M17.55 7.15V9.8Q17.55 12.45 14.9 12.45H9.1Q6.45 12.45 6.45 15.1"/>'),
  cxClock: clock,
  cxArrowUpRight: line('<path d="M6.4 17.6 17.4 6.6M8.3 6.4H17.6V15.7"/>', 1.85, 'square'),
  cxWindow: line('<path d="M20.5 9.55V6Q20.5 4.55 19.1 4.55H4.35Q2.9 4.55 2.9 6V17.7Q2.9 19.1 4.35 19.1H9.05M6.3 11.75V7.95H10.15"/><rect x="12" y="12" width="9.25" height="7.9" rx="1.05"/>'),
  cxPlus: line('<path d="M12 2.8V21.2M2.8 12H21.2"/>', 1.8),
  cxExpand: line('<path d="M13.5 2.8H21.2V10.5M2.8 13.5V21.2H10.5"/>', 1.75),
  cxReview: line('<rect x="3.8" y="3.8" width="16.4" height="16.4" rx="1.2"/><rect x="8.65" y="9.35" width="6.7" height="1.6" rx="0.352" fill="currentColor" stroke="none" opacity="1"/><rect x="8.65" y="15.25" width="6.7" height="1.6" rx="0.352" fill="currentColor" stroke="none" opacity="1"/><rect x="11.2" y="6.8" width="1.6" height="6.7" rx="0.32" fill="currentColor" stroke="none" opacity="1"/>'),
  cxTerminal: terminal,
  cxFiles: line('<path d="M8.2 17.2H4.2Q2.95 17.2 2.95 16V4.95Q2.95 3.75 4.15 3.75H8.5L10.6 6.2H15Q16.2 6.2 16.2 7.4V10M8.2 19V9.45Q8.2 8.25 9.4 8.25H13.35L15.35 10.45H20.15Q21.35 10.45 21.35 11.65V19Q21.35 20.25 20.1 20.25H9.45Q8.2 20.25 8.2 19Z"/>'),
  cxPage: file,
  cxPageLines: line('<rect x="4.55" y="3.4" width="14.9" height="17.2" rx="1.35"/><path d="M8 8.15H16M8 12H16M8 15.85H12.65"/>'),
  cxBraces: line('<path d="M9.25 3.55H8Q6.1 3.55 6.1 5.5V9.7Q6.1 12 3.3 12 6.1 12 6.1 14.3V18.5Q6.1 20.45 8 20.45H9.25M14.75 3.55H16Q17.9 3.55 17.9 5.5V9.7Q17.9 12 20.7 12 17.9 12 17.9 14.3V18.5Q17.9 20.45 16 20.45H14.75"/>'),
  cxCodeFile: code,
  cxUndo: undo,
  cxRedo: redo,
  cxSearch: search,
  cxFolderOpen: folderOpen,
  cxZoomIn: line('<circle cx="10.65" cy="10.65" r="6.95"/><path d="M15.7 15.7 20.7 20.7M7.9 10.65H13.4M10.65 7.9V13.4"/>'),
  cxZoomOut: line('<circle cx="10.65" cy="10.65" r="6.95"/><path d="M15.7 15.7 20.7 20.7M7.9 10.65H13.4"/>'),
  cxFocus: line('<path d="M3.55 8V4.9Q3.55 3.55 4.9 3.55H8M16 3.55H19.1Q20.45 3.55 20.45 4.9V8M20.45 16V19.1Q20.45 20.45 19.1 20.45H16M8 20.45H4.9Q3.55 20.45 3.55 19.1V16"/><rect x="8" y="8" width="8" height="8" rx="1.05"/>'),
  cxGrid: grid,
  cxGuides: line('<rect x="3.65" y="3.65" width="16.7" height="16.7" rx="1.4"/><path d="M9.15 3.8V20.2M14.85 3.8V20.2" stroke-dasharray="2.1 2.65"/>'),
  cxPaste: line('<rect x="8.3" y="2.7" width="7.4" height="4" rx="0.85"/><path d="M8.25 4.6H5.85Q4.55 4.6 4.55 5.9V19.7Q4.55 21 5.85 21H18.15Q19.45 21 19.45 19.7V5.9Q19.45 4.6 18.15 4.6H15.75"/>'),
  cxDuplicate: line('<rect x="8.55" y="8.55" width="11.7" height="11.7" rx="1.15"/><path d="M14.85 5.65V5.15Q14.85 3.8 13.5 3.8H5.15Q3.8 3.8 3.8 5.15V13.5Q3.8 14.85 5.15 14.85H5.65M14.4 11.8V17M11.8 14.4H17"/>'),
  cxArtboard: line('<rect x="3.3" y="7.4" width="17.4" height="13.15" rx="1.35"/><path d="M3.5 3.55H9.7"/>'),
  cxReplace: refresh,
  cxBringFront: line('<path d="M6.55 9.25H5Q3.55 9.25 3.55 10.7V19Q3.55 20.45 5 20.45H13.25Q14.7 20.45 14.7 19V17.45" stroke-dasharray="1.85 2.65"/><rect x="9.25" y="3.55" width="11.2" height="11.2" rx="1.45"/>'),
  cxSendBack: line('<g transform="rotate(180 12 12)"><path d="M6.55 9.25H5Q3.55 9.25 3.55 10.7V19Q3.55 20.45 5 20.45H13.25Q14.7 20.45 14.7 19V17.45" stroke-dasharray="1.85 2.65"/><rect x="9.25" y="3.55" width="11.2" height="11.2" rx="1.45"/></g>'),
  minus: line('<path d="M4.1 12H19.9"/>', 1.68),
  close: line('<path d="M5.45 5.45 18.55 18.55M18.55 5.45 5.45 18.55"/>'),
  compose: line('<path d="M11 3.5H6.6A3.1 3.1 0 0 0 3.5 6.6V17.4A3.1 3.1 0 0 0 6.6 20.5H17.4A3.1 3.1 0 0 0 20.5 17.4V13"/><path class="ico-pencil" d="M9.6 14.4 10.25 11.05 17.35 3.95Q18.55 2.75 19.75 3.95L20.05 4.25Q21.25 5.45 20.05 6.65L12.95 13.75Z"/>', 1.9, 'butt', 'miter'),
  wave: line('<path d="M4.6 10.4V13.6M8.3 7.8V16.2M12 5.2V18.8M15.7 8.4V15.6M19.4 10.2V13.8"/>', 1.65),
  speaker: speaker,
  speakerOff: line('<path d="M4.6 8.3H7.4L12.1 5V19L7.4 15.7H4.6Q3.3 15.7 3.3 14.4V9.6Q3.3 8.3 4.6 8.3Z"/><path d="M15.6 9.65 20.3 14.35M20.3 9.65 15.6 14.35"/>', 1.65),
  micOff: line('<path d="M15.05 10.35V5.7A3.05 3.05 0 0 0 9 5.2M8.95 9V11.55A3.05 3.05 0 0 0 13.95 13.9M5.6 11.6A6.4 6.4 0 0 0 16.4 16.25M18.4 11.6Q18.4 12.65 18.05 13.45M12 18V21.45M9.3 21.45H14.7M3.55 3.55 20.45 20.45"/>'),
  left: line('<path d="M15 5.3 8.35 12 15 18.7"/>', 1.9),
  right: chevronRight,
  down: line('<path d="M5.9 9.25 12 15.35 18.1 9.25"/>', 2.1, 'square'),
  up: line('<path d="M5.9 14.75 12 8.65 18.1 14.75"/>', 2.1),
  back: arrowLeft,
  forward: arrowRight,
  more: more,
  folder: line('<path d="M3 4.85Q3 4.1 3.75 4.1H9.7L12.1 7.05H20.25Q21 7.05 21 7.8V19.15Q21 19.9 20.25 19.9H3.75Q3 19.9 3 19.15Z"/>'),
  folderOpen: folderOpen,
  folderPlus: line('<path d="M21 11V8.45Q21 7 19.55 7H12L9.75 4.15H4.35Q3 4.15 3 5.5V18.55Q3 19.9 4.35 19.9H11M17.9 13.95V21.45M14.15 17.7H21.65"/>'),
  file: file,
  filePlus: line('<path d="M18.8 10.75V8.4L13.5 3.1H5.65Q4.35 3.1 4.35 4.4V19.55Q4.35 20.85 5.65 20.85H10.55M13.45 3.25V8.5H18.7M17.45 13.4V21.5M13.4 17.45H21.5"/>'),
  draft: pending,
  filter: line('<rect x="3.5" y="5.45" width="17" height="1.6" rx="0.352" fill="currentColor" stroke="none" opacity="1"/><rect x="6.5" y="11.2" width="11" height="1.6" rx="0.352" fill="currentColor" stroke="none" opacity="1"/><rect x="9.5" y="16.95" width="5" height="1.6" rx="0.352" fill="currentColor" stroke="none" opacity="1"/>'),
  laptop: line('<rect x="4.4" y="4.8" width="15.2" height="11.35" rx="1.05"/><path d="M4.45 16.3 2.35 19.35H21.65L19.55 16.3"/>'),
  desktop: line('<rect x="2.75" y="4.15" width="18.5" height="12.25" rx="1.3"/><path d="M12 16.55V20.05M8.3 20.05H15.7"/>'),
  server: line('<rect x="3.65" y="3.95" width="16.7" height="6.15" rx="1"/><rect x="3.65" y="13.9" width="16.7" height="6.15" rx="1"/><circle cx="7" cy="7" r="0.95" fill="currentColor" stroke="none"/><circle cx="7" cy="16.95" r="0.95" fill="currentColor" stroke="none"/>'),
  cloud: line('<path d="M7.15 18.45A4.55 4.55 0 0 1 6.3 9.45A5.95 5.95 0 0 1 17.8 9.7A4.4 4.4 0 0 1 17 18.45Z"/>'),
  lock: line('<rect x="5.15" y="10.5" width="13.7" height="10.15" rx="1.45"/><path d="M8.1 10.4V7.15A3.9 3.9 0 0 1 15.9 7.15V10.4"/>'),
  mic: line('<rect x="8.95" y="2.65" width="6.1" height="11.95" rx="3"/><path d="M5.6 11.6A6.4 6.4 0 0 0 18.4 11.6M12 18V21.45M9.3 21.45H14.7"/>'),
  send: arrowUp,
  arrowDown: arrowDown,
  stop: line('<rect x="5.75" y="5.75" width="12.5" height="12.5" rx="1.65" fill="currentColor" stroke="none"/>'),
  settings: line('<path d="M18.798 8.075 Q19.316 9.763 20.102 9.98 L21.159 10.385 Q21.754 10.629 21.826 11.313 L21.826 12.687 Q21.754 13.371 21.159 13.615 L20.102 14.02 Q19.316 14.237 18.798 15.925 Q17.595 17.217 17.8 18.006 L17.978 19.124 Q18.064 19.762 17.508 20.166 L16.318 20.853 Q15.69 21.133 15.181 20.739 L14.302 20.027 Q13.721 19.454 12 19.85 Q10.279 19.454 9.698 20.027 L8.819 20.739 Q8.31 21.133 7.682 20.853 L6.492 20.166 Q5.936 19.762 6.022 19.124 L6.2 18.006 Q6.405 17.217 5.202 15.925 Q4.684 14.237 3.898 14.02 L2.841 13.615 Q2.246 13.371 2.174 12.687 L2.174 11.313 Q2.246 10.629 2.841 10.385 L3.898 9.98 Q4.684 9.763 5.202 8.075 Q6.405 6.783 6.2 5.994 L6.022 4.876 Q5.936 4.238 6.492 3.834 L7.682 3.147 Q8.31 2.867 8.819 3.261 L9.698 3.973 Q10.279 4.546 12 4.15 Q13.721 4.546 14.302 3.973 L15.181 3.261 Q15.69 2.867 16.318 3.147 L17.508 3.834 Q18.064 4.238 17.978 4.876 L17.8 5.994 Q17.595 6.783 18.798 8.075Z"/><circle cx="12" cy="12" r="3.15"/>', 1.55),
  github:
    '<path d="M12 2a10 10 0 0 0-3.2 19.5v-2.3c-2.7.6-3.3-1.3-3.3-1.3-.4-1-1-1.3-1-1.3-.9-.6.1-.6.1-.6 1 .1 1.5 1 1.5 1 .9 1.5 2.3 1 2.8.8.1-.7.4-1 .7-1.3-2.2-.3-4.5-1.1-4.5-5 0-1.1.4-2 1-2.7-.1-.3-.5-1.4.1-2.8 0 0 .9-.3 2.8 1.1a9.6 9.6 0 0 1 5.2 0C16.1 5.7 17 6 17 6c.6 1.4.2 2.5.1 2.8.6.7 1 1.6 1 2.7 0 3.9-2.3 4.7-4.5 5 .4.3.7.9.7 1.8v3.2A10 10 0 0 0 12 2Z" fill="currentColor" stroke="none"/>',
  external: line('<path d="M4.25 19.75 19.65 4.35M8 4.25H19.75V16"/>'),
  expand: line('<path d="M13.4 3.85H20.15V10.6M3.85 13.4V20.15H10.6M13.5 10.5 20 4M4 20 10.5 13.5"/>', 1.6, 'square'),
  minimize: line('<path d="M13.65 3.75V10.35H20.25M3.75 13.65H10.35V20.25M13.8 10.2 20.35 3.65M3.65 20.35 10.2 13.8"/>', 1.6, 'square'),
  globe: line('<circle cx="12" cy="12" r="8.95"/><path d="M12 3C6.7 6.7 6.7 17.3 12 21 17.3 17.3 17.3 6.7 12 3ZM3.1 12H20.9"/>', 1.55),
  terminal: terminal,
  changes: line('<path d="M6.1 8.4H17.9M12 2.5V14.3M6.1 20.2H17.9"/>', 1.68),
  brush: line('<path d="M3 15.1 9.4 8.7 15.3 14.6 8.9 21ZM6.5 11.65 12.35 17.5M11.1 10.3 16.75 3.7Q18.3 1.9 20.05 3.65Q21.7 5.3 20 6.85L13.5 12.7"/>'),
  pin: pin,
  edit: pencil,
  bell: line('<path d="M4 17.05H20L18.2 14.1V9.75A6.2 6.2 0 0 0 5.8 9.75V14.1ZM10 20.15Q12 22.25 14 20.15"/>'),
  // The activity card uses the three-node fork at 1.5.
  fork: line('<circle cx="6.45" cy="5.05" r="2.1"/><circle cx="17.55" cy="5.05" r="2.1"/><circle cx="6.45" cy="18.95" r="2.1"/><path d="M6.45 7.15V16.85"/><path d="M17.55 7.15V9.8Q17.55 12.45 14.9 12.45H9.1Q6.45 12.45 6.45 15.1"/>', 1.5),
  forkChat: line('<path d="M3 12H9.4Q11 12 12 11L19 4M13.8 4H19V9.2"/><path d="M13.5 14.5 19 20M13.8 20H19V14.8"/>', 1.9),
  copy: copy,
  archive: archive,
  check: line('<path d="M3.6 12.15 8.85 17.4 20.4 5.85"/>', 1.7, 'square'),
  planPending: pending,
  planRunning: line('<circle cx="12" cy="12" r="8.35"/><rect x="7.21" y="10.91" width="2.18" height="2.18" rx="0.684" fill="currentColor" stroke="none" opacity="1"/><rect x="10.91" y="10.91" width="2.18" height="2.18" rx="0.684" fill="currentColor" stroke="none" opacity="1"/><rect x="14.61" y="10.91" width="2.18" height="2.18" rx="0.684" fill="currentColor" stroke="none" opacity="1"/>'),
  planDone: done,
  planFailed: line('<circle cx="12" cy="12" r="8.35"/><path d="M9.6 9.6 14.4 14.4M9.6 14.4 14.4 9.6"/>', 1.65),
  moveRight: arrowRight,
  moveLeft: arrowLeft,
  checkDouble: line('<path d="M2.45 12.35 6.25 16.15 15.55 6.85M10.65 14.7 12.25 16.3 21.55 7"/>'),
  checkCircle: done,
  alert: line('<circle cx="12" cy="12" r="8.95"/><path d="M12 7.1V12.85"/><circle cx="12" cy="16.3" r="1.05" fill="currentColor" stroke="none"/>'),
  calendar: line('<rect x="3.2" y="5.25" width="17.6" height="15.15" rx="1.45"/><path d="M7.95 2.95V7.4M16.05 2.95V7.4M3.35 10.5H20.65"/>'),
  users: line('<circle cx="9" cy="8.1" r="3.75"/><path d="M2.7 19.9Q3.1 14.85 9 14.85T15.3 19.9M15.6 4.75A3.65 3.65 0 0 1 15.6 11.75M17.1 15Q20.75 15.4 21.35 19.5"/>'),
  handoff: line('<path d="M3 12H15.8M10.05 6.25 15.8 12 10.05 17.75M20.5 4.5V19.5"/>'),
  clock: clock,
  repo: line('<path d="M3.55 20.35V4.05H12.6V20.35M3.75 8.25H12.4M12.85 4.2 20.45 8.3V20.35M16.5 11.25V20.35"/>'),
  activity: line('<rect x="2.9" y="4.65" width="18.2" height="14.7" rx="1.4"/><rect x="12.4" y="7.8" width="5.55" height="5.6" rx="0.7"/>'),
  sort: line('<path d="M7.4 8.5 12 3.9 16.6 8.5M7.4 15.5 12 20.1 16.6 15.5"/>'),
  refresh: refresh,
  star: line('<path d="M12 2.9 14.95 8.8 21.45 9.8 16.75 14.45 17.8 20.95 12 17.95 6.2 20.95 7.25 14.45 2.55 9.8 9.05 8.8Z"/>'),
  list: line('<path d="M8.8 5.65H20.35M8.8 12H20.35M8.8 18.35H20.35"/><circle cx="4.1" cy="5.65" r="1.05" fill="currentColor" stroke="none"/><circle cx="4.1" cy="12" r="1.05" fill="currentColor" stroke="none"/><circle cx="4.1" cy="18.35" r="1.05" fill="currentColor" stroke="none"/>'),
  markdown: line('<path d="M3.1 17.9V6.1L7.8 12.05 12.5 6.1V17.9M18.35 6.1V17.9M15.5 15 18.35 17.9 21.2 15"/>'),
  thumbsUp: line('<path d="M7.55 9.35 11.45 3.1Q11.8 2.55 12.55 2.9Q14.3 3.4 14 5.8L13.6 9.35H19.15Q21.35 9.35 21 11.4L19.85 18.9Q19.6 20.4 18.15 20.4H3.15V9.35H7.55V20.15"/>'),
  thumbsDown: line('<g transform="translate(0 24) scale(1 -1)"><path d="M7.55 9.35 11.45 3.1Q11.8 2.55 12.55 2.9Q14.3 3.4 14 5.8L13.6 9.35H19.15Q21.35 9.35 21 11.4L19.85 18.9Q19.6 20.4 18.15 20.4H3.15V9.35H7.55V20.15"/></g>'),
  doubleLeft: line('<path d="M10.6 5.85 4.45 12 10.6 18.15M19.55 5.85 13.4 12 19.55 18.15"/>'),
  cube: line('<path d="M12 1.55 21.6 6.75 12 11.95 2.4 6.75ZM2.4 6.75 12 11.95V22.45L2.4 17.25Z" fill="currentColor" stroke="none" fill-rule="evenodd"/><path d="M12 11.95 21.6 6.75V17.25L12 22.45Z" fill="currentColor" stroke="none" opacity=".65"/>'),
  claude:
    '<path d="m12 1 1 7 4-6-2 7 7-3-6 5 7 1-7 2 5 5-7-3 2 7-4-6-2 7-1-8-6 5 4-7-7 1 7-4-7-2 8-1-5-6 7 4Z" fill="currentColor" stroke="none"/>',
  trash: trash,
  cxTrash: trash,
  cxPencilSolid: line('<path d="M2.7 21.3 3.55 15.6 13.95 5.2 18.8 10.05 8.4 20.45ZM15.2 3.95 16.5 2.65Q17.45 1.7 18.4 2.65L21.35 5.6Q22.3 6.55 21.35 7.5L20.05 8.8Z" fill="currentColor" stroke="none" fill-rule="evenodd"/>'),
  updateDownload: line('<path d="M2.65 14.6v6.3h18.7v-6.3M12 2.45v13.15M6.95 10.55 12 15.6l5.05-5.05"/>', 1.7),
  updateTransfer: line('<circle cx="12" cy="12" r="9.5" opacity=".72"/><path d="M12 7.6v8.65m-3.7-3.6L12 16.4l3.7-3.75"/>', 1.7),
  updatePackage: line('<path d="m3.3 7 8.7-4.7L20.7 7v10L12 21.7 3.3 17ZM3.55 7.1 12 11.7l8.45-4.6M12 11.7v9.7m-4.4-16.6 8.7 4.65v3.75"/>', 1.7),
  download: line('<path d="M3.8 14.25V19.8H20.2V14.25M12 3.45V15.35M7.5 10.85 12 15.35 16.5 10.85"/>'),
  upload: upload,
  code: code,
  text: line('<path d="M4.4 7.6V4.2H19.6V7.6M12 4.4V19.8M8.35 19.8H15.65"/>'),
  square: tabs,
  note: line('<path d="M3.55 4.95Q3.55 3.6 4.9 3.6H19.1Q20.45 3.6 20.45 4.95V14.05L14.1 20.4H4.9Q3.55 20.4 3.55 19.05ZM14 20.1V13.95H20.35"/>'),
  stash: line('<rect x="3.65" y="3.65" width="16.7" height="16.7" rx="2"/><path d="M7.4 8H16.6M7.4 12H16.6M7.4 16H13.35"/>'),
  cursor: line('<path d="M3.6 3.45 20.85 10.9 13.55 13.45 10.95 20.8Z"/>'),
  smile: line('<circle cx="12" cy="12" r="8.95"/><circle cx="8.75" cy="10" r="1" fill="currentColor" stroke="none"/><circle cx="15.25" cy="10" r="1" fill="currentColor" stroke="none"/><path d="M8.3 14.15Q12 18.5 15.7 14.15"/>'),
  smilePlus: line('<path d="M20.95 11.9A8.95 8.95 0 1 0 12 20.95M8.2 14.15Q10.3 16.7 13.3 15.9M18.35 14.95V21.75M14.95 18.35H21.75"/><circle cx="8.75" cy="10" r="1" fill="currentColor" stroke="none"/><circle cx="15.25" cy="10" r="1" fill="currentColor" stroke="none"/>'),
  reply: undo,
  replied: redo,
  info: line('<circle cx="12" cy="12" r="8.95"/><rect x="10.93" y="6.78" width="2.14" height="2.14" rx="0.672" fill="currentColor" stroke="none" opacity="1"/><path d="M12 11V16.25" stroke-linecap="square"/>'),
  swap: line('<path d="M3.65 7.4H19.75L15.65 3.3M20.35 16.6H4.25L8.35 20.7"/>'),
  undo: undo,
  moon: line('<path d="M10.4 3.15A8.95 8.95 0 1 0 20.85 13.6A7.65 7.65 0 0 1 10.4 3.15Z"/>'),
  sun: line('<circle cx="12" cy="12" r="4.1"/><g transform="rotate(0 12 12)"><path d="M12 2.05V4.45"/></g><g transform="rotate(45 12 12)"><path d="M12 2.05V4.45"/></g><g transform="rotate(90 12 12)"><path d="M12 2.05V4.45"/></g><g transform="rotate(135 12 12)"><path d="M12 2.05V4.45"/></g><g transform="rotate(180 12 12)"><path d="M12 2.05V4.45"/></g><g transform="rotate(225 12 12)"><path d="M12 2.05V4.45"/></g><g transform="rotate(270 12 12)"><path d="M12 2.05V4.45"/></g><g transform="rotate(315 12 12)"><path d="M12 2.05V4.45"/></g>'),
  wifi: line('<path d="M2.75 8.45Q12 1.65 21.25 8.45M5.85 12Q12 7.55 18.15 12M9 15.4Q12 13.3 15 15.4"/><circle cx="12" cy="18.7" r="1.12" fill="currentColor" stroke="none"/>'),
  link: line('<path d="M8.2 8.2 4.3 12.1A5.25 5.25 0 0 0 11.75 19.55L14.4 16.9M15.8 15.8 19.7 11.9A5.25 5.25 0 0 0 12.25 4.45L9.6 7.1M8.5 15.5 15.5 8.5"/>'),
  play: line('<path d="M6.7 4.45 19.9 12 6.7 19.55Z" fill="currentColor"/>'),
  volume: speaker,
  shield: line('<path d="M12 2.95 19.7 5.6V11.3Q19.7 18.3 12 21.35 4.3 18.3 4.3 11.3V5.6ZM8.45 11.95 11.1 14.6 15.75 9.75"/>'),
  branch: line('<circle cx="6.15" cy="5" r="2"/><circle cx="17.85" cy="5" r="2"/><circle cx="6.15" cy="19" r="2"/><path d="M6.15 7V17"/><path d="M6.15 11.35H12.5Q17.85 11.35 17.85 7"/>'),
  at: line('<circle cx="11.8" cy="11.75" r="3.95"/><path d="M15.75 7.8V14Q15.75 16.4 18.1 16.25C22.95 15.85 22 2.95 12 2.95A9.05 9.05 0 1 0 15.4 20.4"/>'),
  keyboard: line('<rect x="2.9" y="4.65" width="18.2" height="14.7" rx="1.4"/><circle cx="6.2" cy="8.65" r="0.76" fill="currentColor" stroke="none"/><circle cx="9.1" cy="8.65" r="0.76" fill="currentColor" stroke="none"/><circle cx="12" cy="8.65" r="0.76" fill="currentColor" stroke="none"/><circle cx="14.9" cy="8.65" r="0.76" fill="currentColor" stroke="none"/><circle cx="17.8" cy="8.65" r="0.76" fill="currentColor" stroke="none"/><circle cx="6.2" cy="12" r="0.76" fill="currentColor" stroke="none"/><circle cx="9.1" cy="12" r="0.76" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="0.76" fill="currentColor" stroke="none"/><circle cx="14.9" cy="12" r="0.76" fill="currentColor" stroke="none"/><circle cx="17.8" cy="12" r="0.76" fill="currentColor" stroke="none"/><path d="M8.5 15.55H15.5"/>'),
  layers: line('<path d="M2.85 8.1 12 3.3 21.15 8.1 12 12.9ZM3.3 12.25 12 16.8 20.7 12.25M3.3 16.4 12 20.95 20.7 16.4"/>'),
  apps: grid,
  palette: line('<path d="M12 3.1A8.9 8.9 0 0 0 12 20.9Q14.85 20.9 13.9 18.4Q12.45 15 15.85 15H17.55Q21 15 21 11.5C21 6.8 17.1 3.1 12 3.1Z"/><circle cx="7" cy="12.5" r="1.15" fill="currentColor" stroke="none"/><circle cx="8.2" cy="8.35" r="1.15" fill="currentColor" stroke="none"/><circle cx="12.3" cy="6.95" r="1.15" fill="currentColor" stroke="none"/><circle cx="16.55" cy="9.25" r="1.15" fill="currentColor" stroke="none"/>'),
  eye: line('<path d="M2.45 12Q6.5 5.4 12 5.4T21.55 12Q17.5 18.6 12 18.6T2.45 12Z"/><circle cx="12" cy="12" r="3.05"/>'),
  eyeOff: line('<path d="M5.45 8.55Q3.75 10 2.45 12Q8.6 21.65 16.15 17.3M8.25 6.4Q15.6 2.65 21.55 12L19 15.1M9.6 10.1A3.05 3.05 0 0 0 13.9 14.4M3.55 3.55 20.45 20.45"/>'),
  logIn: line('<path d="M3.25 12H13.9M9.45 7.55 13.9 12 9.45 16.45M13.15 3.55H18.8Q20.3 3.55 20.3 5.05V18.95Q20.3 20.45 18.8 20.45H13.15"/>'),
  logOut: line('<path d="M13.9 12H3.25M7.7 7.55 3.25 12 7.7 16.45M13.15 3.55H18.8Q20.3 3.55 20.3 5.05V18.95Q20.3 20.45 18.8 20.45H13.15"/>'),
  power: line('<path d="M12 2.95V11.6M6.95 5.8A8.45 8.45 0 1 0 17.05 5.8"/>'),
  moveUp: arrowUp,
  moveDown: arrowDown,
  gauge: line('<path d="M5.05 18.5A8.8 8.8 0 1 1 18.95 18.5"/><path d="M10.9 13.6 16.65 8.65 13.4 15.3A1.56 1.56 0 1 1 10.9 13.6Z" fill="currentColor" stroke="none" fill-rule="evenodd"/>'),
  image: line('<rect x="3.8" y="3.8" width="16.4" height="16.4" rx="1.2"/><circle cx="9" cy="8.9" r="1.45"/><path d="M3.9 17.15 9 12.55 14.3 17.3M12.8 15.95 16 13.05 20.2 17.2"/>'),
  deviceHome: line('<path d="M3.75 10.05 12 3.4 20.25 10.05V20.05H14.55V13.95H9.45V20.05H3.75Z"/>'),
  deviceRotate: line('<rect x="8.1" y="3.35" width="8.2" height="13.6" rx="1.25"/><path d="M3 13Q3.8 19.6 10.3 21L8.8 18.05M10.3 21 7 21.75M21 11Q20.6 7.45 18.8 5.55"/>'),
  deviceShake: line('<rect x="7.7" y="3.25" width="8.6" height="17.5" rx="1.4"/><path d="M4.65 8.3 2.8 12 4.65 15.7M19.35 8.3 21.2 12 19.35 15.7"/>'),
  deviceCamera: line('<path d="M4.5 7.5H7.4L9 4.95H15L16.6 7.5H19.5Q20.7 7.5 20.7 8.7V17.8Q20.7 19 19.5 19H4.5Q3.3 19 3.3 17.8V8.7Q3.3 7.5 4.5 7.5Z"/><circle cx="12" cy="13" r="3.3"/>'),
  deviceUsb: line('<rect x="6.85" y="2.65" width="10.3" height="14.4" rx="1.45"/><path d="M10.7 5.5H13.3M12 17.2V21.5M9.85 21.5H14.15"/>'),
};

export function lineIcon(name: string) {
  return glyph(icons[name]);
}

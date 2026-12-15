/** Drawings shared with the native shell's layered and inline icons. */
import { icons, line } from "./icons";

export const cardGlyphs = {
  laptop: icons.laptop,
  chat: icons.chatBubble,
  archive: icons.archive,
  dots: icons.more,
  left: icons.moveLeft,
  right: icons.moveRight,
  plus: icons.plus,
  railDots: icons.more,
  compose: icons.compose,
};

// Inset inside 0..24 so the 4.2 halo stroke in GPUI never clips against the viewBox.
export const agentArrow = "M4.4 5.1Q3.95 3.75 5.3 4.3L19.4 10.05Q20.75 10.65 19.35 11.2L13.65 13.5 11.25 19.2Q10.65 20.6 10.1 19.2Z";

// Dedicated 12 px disclosure chevron for timeline activity groups.
export const actArrow = line('<path d="M8.5 5 15.5 12 8.5 19"/>', 2.3);

export const prGlyphs = {
  open: line('<circle cx="6.2" cy="5.6" r="2.25"/><circle cx="6.2" cy="18.4" r="2.25"/><path d="M6.2 7.85V16.15"/><circle cx="17.8" cy="18.4" r="2.25"/><path d="M17.8 16.15V9.5Q17.8 7.2 15.5 7.2H11.2M13.6 4.8 11.2 7.2 13.6 9.6"/>', 1.85),
  merged: line('<circle cx="6.2" cy="5.6" r="2.25"/><circle cx="6.2" cy="18.4" r="2.25"/><path d="M6.2 7.85V16.15"/><circle cx="17.8" cy="14.6" r="2.25"/><path d="M6.25 8.1Q8.15 14.6 13.7 14.6H15.55"/>', 1.85),
  closed: line('<circle cx="6.2" cy="5.6" r="2.25"/><circle cx="6.2" cy="18.4" r="2.25"/><path d="M6.2 7.85V16.15"/><circle cx="17.8" cy="18.4" r="2.25"/><path d="M15.2 3.3 20.4 8.5M15.2 8.5 20.4 3.3M17.8 12.4V16.15"/>', 1.85),
  draft: line('<circle cx="6.2" cy="5.6" r="2.25"/><circle cx="6.2" cy="18.4" r="2.25"/><path d="M6.2 7.85V16.15"/><circle cx="17.8" cy="18.4" r="2.25"/><circle cx="17.8" cy="4.7" r="1.1" fill="currentColor" stroke="none"/><circle cx="17.8" cy="8.5" r="1.1" fill="currentColor" stroke="none"/><circle cx="17.8" cy="12.3" r="1.1" fill="currentColor" stroke="none"/>', 1.85),
  dot: line('<circle cx="6.2" cy="5.6" r="2.25"/><circle cx="6.2" cy="18.4" r="2.25"/><path d="M6.2 7.85V16.15"/><path d="M17.8 12.6V9.5Q17.8 7.2 15.5 7.2H11.2M13.6 4.8 11.2 7.2 13.6 9.6"/>', 1.85),
};

// The status colour belongs to this layer alone.
export const prDot = { cx: 17.8, cy: 18.4, r: 3.55 };

/**
 * The island: a Dynamic-Island-style surface for Cadrega (not wired into the
 * app yet). Push activities into a queue; mount <Island queue={…}/> where it
 * should live (the top of a window, the pill, a notch surface).
 *
 *   import { IslandQueue, Island, callActivity, noticeActivity, liveActivity } from "./island";
 *   const queue = new IslandQueue();
 *   queue.push(noticeActivity({ topic: "billing-refused", provider: "Meta", title: "Meta refused the request", badge: "402" }));
 *   <Island queue={queue} orb={({ size, phase, levels }) => <VoiceOrb mini phase={phase} levels={levels} />} />
 */
import "./island.css";

export { Island, ISLAND_SIZES, DEFAULT_SPRINGS, type IslandController, type IslandProps, type IslandShape, type IslandSprings } from "./Island";
export { IslandQueue, DEFAULT_LIMIT, DEFAULT_TTL_MS, RESUME_FLOOR_MS, rank, type HoldReason } from "./queue";
export {
  islandReducer,
  islandView,
  initialIslandState,
  nextWake,
  DEFAULT_ALERT_MS,
  QUEUED_ALERT_MS,
  DEFAULT_PEEK_MS,
  QUEUED_PEEK_MS,
  MAX_WAITING_PEEKS,
  isPeek,
  type IslandEvent,
  type IslandState,
  type IslandView,
} from "./machine";
export { SPRINGS, EASE_OUT_CUBIC, stepSpring, settleTime, springEasing, type SpringConfig } from "./spring";
export { SpringDriver } from "./motion";
export { IslandIcon, iconNames } from "./icons";
export {
  BeatMark,
  Duration,
  LevelOrb,
  RunGlyph,
  SmallButton,
  Waveform,
  compactAction,
  formatDuration,
  type OrbLevels,
  type OrbPhase,
  type OrbSlot,
} from "./parts";
export { callActivity, callStatus, orbPhase, CALL_ACTIONS, type CallData, type CallHandlers, type CallPhase, type CallTalker } from "./kinds/call";
export { noticeActivity, NOTICE_SPECS, type NoticeData, type NoticeInput, type NoticeTopic } from "./kinds/notice";
export { askActivity, askFromApproval, askText, type AskData, type AskHandlers } from "./kinds/ask";
export { doneActivity, pushDone, type DoneData } from "./kinds/done";
export { updateActivity, type UpdateData, type UpdateHandlers, type UpdatePhase } from "./kinds/update";
export { liveActivity, type LiveData, type LiveHandlers, type LiveMark, type LiveStatus, type MarkState } from "./kinds/live";
export { laterActivity, laterKey, type LaterData, type LaterHandlers } from "./kinds/later";
export * from "./types";

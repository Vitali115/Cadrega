import React from "react";
import { describe, it, expect, vi } from "vitest";
import { NOTIFICATION_DEFAULTS, type Conversation } from "@cadrega/contracts";
import { columnAnchor } from "./anchor";
import { IslandQueue } from "../island/queue";
import { noticeActivity } from "../island/kinds/notice";
import {
  initialIslandState,
  islandReducer,
  islandView,
} from "../island/machine";
import { actionFace } from "../island/types";
import { DISMISS } from "../island/parts";
import { t } from "../i18n";
import { named } from "./review-source";
import { NotchDeriver, type NotchInput } from "./derive";

it("centres a card within the exposed split or fullscreen column, bounds narrow cards, and falls back without a column", () => {
  expect(columnAnchor(1400, { left: 700, width: 240, top: 98 })).toEqual({
    left: 700,
    width: 240,
    top: 98,
    card: 216,
  });
  expect(columnAnchor(1920, { left: 0, width: 1920, top: 0 })).toEqual({
    left: 0,
    width: 1920,
    top: 56,
    card: 340,
  });
  expect(columnAnchor(820)).toEqual({
    left: 0,
    width: 820,
    top: 56,
    card: 340,
  });
});

it("closes on the first click and keeps a pointer-down on a replaced occurrence from closing its successor", () => {
  const queue = new IslandQueue();
  const make = named("apps/renderer/src/island/Island.tsx", "makeCtx", {
    queue,
    reduced: false,
    onAction: undefined,
    dispatch: vi.fn(),
    actionFace,
    DISMISS,
  });
  const held = { current: null };
  const button = named("apps/renderer/src/island/parts.tsx", "CloseButton", {
    React,
    useT: () => t,
    useRef: () => held,
    useIslandSlots: () => ({}),
    IslandIcon: () => null,
  });
  const push = (occurrence: string) =>
    queue.push(
      noticeActivity({
        id: "n",
        occurrence,
        topic: "chat-failed",
        title: "Fermata",
      }),
    );
  const draw = () => button({ ctx: make(queue.get("n"), "expanded") }).props;
  const click = { detail: 1, stopPropagation() {} };
  push("1");
  draw().onPointerDown({ button: 0 });
  draw().onClick(click);
  expect(queue.get("n")).toBeUndefined();
  push("2");
  draw().onPointerDown({ button: 0 });
  push("3");
  draw().onClick(click);
  expect(queue.get("n")?.occurrence).toBe("3");
});

it("scales visible time, freezes under the pointer, and renders quiet atomically", () => {
  let now = 100;
  const q = new IslandQueue({ now: () => now });
  q.settings = { ...NOTIFICATION_DEFAULTS, duration: "short" };
  q.present(q.push(noticeActivity({ topic: "chat-failed", title: "" })).seq);
  expect(q.nextExpiry()).toBe(6100);
  now = 6000;
  q.hold("pointer");
  now = 16000;
  q.release("pointer");
  expect(q.nextExpiry()).toBe(16100);
  let s = islandReducer(initialIslandState(), {
    type: "sync",
    activities: q.snapshot().activities,
    now,
  });
  s = islandReducer(s, { type: "quiet", on: true, now });
  expect(islandView(s)).toMatchObject({ mode: "hidden", main: null });
});

describe("Orchestra and background transitions", () => {
  const chat = (patch: Partial<Conversation>): Conversation =>
    ({
      id: "b",
      title: "Build",
      provider: "codex",
      state: "running",
      updatedAt: 0,
      ...patch,
    }) as Conversation;
  const snapshot = (c: Conversation): NotchInput => ({
    now: 40000,
    conversations: [c],
    approvals: [],
    usage: null,
    online: true,
    linked: true,
    front: "a",
  });
  it.each([
    ["manual", "orchestra-held"],
    ["failed", "orchestra-delivery-failed"],
    ["paused", "orchestra-paused"],
    ["budget", null],
    ["quota", null],
  ] as const)("derives %s once", (reason, topic) => {
    const d = new NotchDeriver();
    d.update(snapshot(chat({})));
    const input = snapshot(
      chat({ orchestraHeld: { reason, count: 2, since: 500 } }),
    );
    expect(d.update(input).moments.map((m) => m.notice.topic)).toEqual(
      topic ? [topic] : [],
    );
    expect(d.update(input).moments).toEqual([]);
  });
  it.each([
    [10000, 1],
    [10001, 0],
  ])("checks the thirty-second boundary", (start, count) => {
    const d = new NotchDeriver();
    d.update(snapshot(chat({ turnStartedAt: start })));
    expect(
      d.update(snapshot(chat({ state: "completed", turnStartedAt: start })))
        .moments,
    ).toHaveLength(count);
  });
});

it("reports the settled tree once using the same count and elapsed time as the Orchestra card", () => {
  const d = new NotchDeriver();
  const root = { id: "tree", title: "Refactor", provider: "codex", state: "completed", updatedAt: 0 } as Conversation;
  const before = { startedAt: 1000, chats: 3, atWork: 1 };
  const input: NotchInput = { front: "other", conversations: [{ ...root, orchestraWork: before }], online: true, linked: true, now: 181000, approvals: [], usage: null };
  d.update(input);
  const after = { ...input, conversations: [{ ...root, orchestraWork: { ...before, atWork: 0, endedAt: 181000 } }] };
  expect(d.update(after).moments.map(m => m.notice.title)).toEqual(["Finito, 3 chat in 3 min"]);
  expect(d.update(after).moments).toEqual([]);
});

it("keeps the compact and primary actions distinct and names Codex windows in Italian", async () => {
  const { presentationActions, usageWindowLabel, notificationAllowed } = await import("./model");
  const actions = presentationActions([{ id: "open", label: "Apri", compact: true }, { id: "more", label: "Concedi", tone: "primary" }]);
  expect(actions[0]).toMatchObject({ id: "more", requiresArming: true });
  expect(actions.find(a => a.compact)).toMatchObject({ id: "open", requiresArming: false });
  expect(usageWindowLabel("primary")).toBe("5 ore");
  expect(usageWindowLabel("secondary")).toBe("settimanale");
  const off = { ...NOTIFICATION_DEFAULTS, enabled: false };
  expect(notificationAllowed("ask", off, 1)).toBe(false);
  expect(notificationAllowed("call", off, 1)).toBe(true);
  const dnd = { ...NOTIFICATION_DEFAULTS, enabled: true, dnd: "on" as const };
  expect(notificationAllowed("orchestra-budget", dnd, 1)).toBe(true);
  expect(notificationAllowed("chat-failed", dnd, 1)).toBe(false);
});

import { expect, it } from "vitest";
import { CADREGA_THEMES, type Appearance } from "@cadrega/contracts";
import {
  MAX_CHAT_VIEWS,
  nextView,
  nudgeFor,
  viewOf,
  withChatView,
  withDefaultView,
} from "./transcript-view";

const appearance = (patch: Partial<Appearance> = {}): Appearance => ({
  theme: "dark",
  sidebar: { enabled: true, intensity: 40 },
  center: { enabled: false, intensity: 40 },
  panels: { enabled: false, intensity: 40 },
  menus: { enabled: true, intensity: 50 },
  font: "inter",
  themes: CADREGA_THEMES,
  timelineIcons: false,
  canvasToolbar: "fancy",
  doubleCommand: true,
  movesetWalk: "sidebar",
  panoramica: { preset: "balanced", live: 8, rate: 10, budget: 40 },
  transcriptView: "compact",
  planPlacement: "chat",
  transcriptViews: {},
  providers: { order: [], colors: {}, hidden: [], subagentTint: false },
  ...patch,
});

it("opens a chat in its own view, or in the default", () => {
  const a = appearance({ transcriptViews: { c1: "detailed" } });
  expect(viewOf(a, "c1")).toBe("detailed");
  expect(viewOf(a, "c2")).toBe("compact");
  expect(viewOf(a)).toBe("compact");
});

it("keeps a chat's choice only while it differs from the default", () => {
  const a = appearance({ transcriptViews: { c1: "detailed" } });
  expect(withChatView(a, "c1", "compact").transcriptViews).toEqual({});
  expect(withChatView(a, "c2", "reasoning").transcriptViews).toEqual({
    c1: "detailed",
    c2: "reasoning",
  });
});

it("forgets the oldest choices past the cap", () => {
  const views = Object.fromEntries(
    Array.from({ length: MAX_CHAT_VIEWS }, (_, i) => [`c${i}`, "detailed"]),
  ) as Appearance["transcriptViews"];
  const next = withChatView(
    appearance({ transcriptViews: views }),
    "new",
    "reasoning",
  ).transcriptViews;
  expect(Object.keys(next)).toHaveLength(MAX_CHAT_VIEWS);
  expect(next.c0).toBeUndefined();
  expect(Object.keys(next).at(-1)).toBe("new");
});

it("a new default takes along the chats that had picked it", () => {
  const a = appearance({
    transcriptViews: { c1: "reasoning", c2: "detailed" },
  });
  expect(withDefaultView(a, "reasoning")).toEqual({
    transcriptView: "reasoning",
    transcriptViews: { c2: "detailed" },
  });
});

it("offers a view as the default once a second chat picks it", () => {
  const one = appearance({ transcriptViews: { c1: "reasoning" } });
  const two = appearance({
    transcriptViews: { c1: "reasoning", c2: "reasoning" },
  });
  expect(nudgeFor(one, "reasoning", [])).toBeNull();
  expect(nudgeFor(two, "reasoning", [])).toBe("reasoning");
  expect(nudgeFor(two, "reasoning", ["reasoning"])).toBeNull();
  expect(
    nudgeFor({ ...two, transcriptView: "reasoning" }, "reasoning", []),
  ).toBeNull();
});

it("cycles through the three views", () => {
  expect(nextView("compact")).toBe("reasoning");
  expect(nextView("reasoning")).toBe("detailed");
  expect(nextView("detailed")).toBe("compact");
});

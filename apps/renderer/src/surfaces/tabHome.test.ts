import { expect, it } from "vitest";
import { isTabHome } from "./tabHome";

it("a Browser or Launcher home is a tab with no page; nothing else is", () => {
  expect(isTabHome({ id: "t", owner: "c", type: "browser" } as never)).toBe(true);
  expect(isTabHome({ id: "t", owner: "c", type: "launcher" } as never)).toBe(true);
  expect(isTabHome({ id: "t", owner: "c", type: "browser", browser: { tabId: "site", conversationId: "c", url: "https://example.test/" } } as never)).toBe(false);
  expect(isTabHome({ id: "t", owner: "c", type: "launcher", tool: "widgets" } as never)).toBe(false);
  // The Dispositivo tab as workspace.json writes it (read back as `device` before it gets here).
  expect(isTabHome({ id: "t", owner: "c", type: "launcher", device: true } as never)).toBe(false);
  for (const type of ["files", "media", "widgets", "device", "terminal", "canvas", "agents", "review", "page", "app", "chat"])
    expect(isTabHome({ id: "t", owner: "c", type } as never), type).toBe(false);
  expect(isTabHome(undefined)).toBe(false);
});

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Client } from "@cadrega/client";
import { panelChatPlace, sideConversation, type PanelState, type WorkspaceTab } from "./workspaceState";

vi.mock("@numeric-text/react", () => ({}));
vi.mock("./Composer", () => ({ Composer: ({ conversation }: { conversation: { id: string } }) => createElement("textarea", { "data-writing-to": conversation.id }) }));
vi.mock("./Transcript", () => ({ Transcript: () => null }));
vi.mock("./Approvals", () => ({ Approvals: () => null }));
vi.mock("./appearance", () => ({}));
vi.mock("./WorkspaceTools", () => ({
  SideChatView: ({ conversationId }: { conversationId: string }) =>
    createElement("textarea", { "data-side-chat": conversationId }),
}));

beforeEach(() => {
  vi.stubGlobal("window", { addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) });
  vi.stubGlobal("location", new URL("http://localhost/"));
  vi.stubGlobal("sessionStorage", { getItem: () => null });
});
afterEach(() => vi.unstubAllGlobals());

it("a pinned tab pointing back to the front conversation does not supply another composer", async () => {
  const { TabBody } = await import("./WorkspacePanel");
  const tab: WorkspaceTab = {
    id: "pinned", owner: "previous", pinned: true, type: "chat", title: "Parent",
    chat: { conversationId: "parent" },
  };
  const panel = { open: true, view: "full", active: tab.id, tabs: [tab] } as PanelState;
  const conversations = [{ id: "parent", title: "Parent", cwd: "/fixture" }];
  expect(panelChatPlace(panel, "parent", conversations)).toBe("card");
  expect(sideConversation(tab, "parent", conversations)).toBeUndefined();
  const client = new Client({ subscribe: () => () => {} } as never);
  const html = renderToStaticMarkup(createElement(TabBody, {
    client, tab, sideChat: sideConversation(tab, "parent", conversations) as never,
    chat: { id: "previous" } as never,
    cwd: "/fixture", front: true, focusInput: false, shown: true, own: true,
    parked: false, ready: false, windowed: false, view: "full", full: true,
    composerHidden: false, browserOwner: { conversationId: "parent", cwd: "/fixture" },
    onOpenChat() {},
  }));
  expect(html).not.toContain('data-side-chat="parent"');
});

it("an unavailable child cannot hide the parent's only usable composer", async () => {
  const { SideChatView } = await vi.importActual<typeof import("./WorkspaceTools")>(
    "./WorkspaceTools",
  );
  const child = "unavailable-conversation";
  const tab: WorkspaceTab = {
    id: "missing", owner: "parent", type: "chat", title: "Missing",
    chat: { conversationId: child },
  };
  const panel = { open: true, view: "full", active: tab.id, tabs: [tab] } as PanelState;
  const childHtml = renderToStaticMarkup(createElement(SideChatView, {
    conversationId: child, onTitle() {}, onOpen() {},
  }));
  expect(childHtml).toContain("Caricamento della chat");
  expect(childHtml).not.toContain("<textarea");
  expect(panelChatPlace(panel, "parent")).toBe("card");
});

it("mounts the known child's composer on its first render while its own connection loads", async () => {
  const { SideChatView } = await vi.importActual<typeof import("./WorkspaceTools")>("./WorkspaceTools");
  const tab: WorkspaceTab = { id: "side", type: "chat", title: "Child", owner: "parent", chat: { conversationId: "child" } };
  const panel = { open: true, view: "full", active: tab.id, tabs: [tab] } as PanelState;
  const conversations = [{ id: "child", title: "Child", cwd: "/fixture" }];
  expect(panelChatPlace(panel, "parent", conversations)).toBe("side");
  const html = renderToStaticMarkup(createElement(SideChatView, {
    conversationId: "child", initialConversation: sideConversation(tab, "parent", conversations) as never, onTitle() {}, onOpen() {},
  }));
  expect(html).toContain('data-writing-to="child"');
  expect(html).not.toContain("Caricamento della chat");
});

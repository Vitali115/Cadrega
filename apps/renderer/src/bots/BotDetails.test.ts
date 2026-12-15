import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Client } from "@cadrega/client";
import type { Conversation } from "@cadrega/contracts";
import { historySettingsStore } from "../settings/historyStore";
import { BotDetails } from "./BotDetails";
vi.hoisted(() => {
  (globalThis as any).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
});
vi.mock("./BotPanel", () => ({ Confirm: () => null }));

const bot = (readsChats?: boolean): Conversation => ({
  id: "bot", cwd: "/bots/bot", title: "Memorio", provider: "codex", model: "", state: "idle", runId: null, updatedAt: 1,
  bot: { name: "Memorio", label: "", description: "", shape: "hex", color: "blue", photo: "", display: "messages", ...(readsChats === undefined ? {} : { readsChats }) },
});
it("shows what a Bot can read: its own answer, or the setting for all agents until it has one", () => {
  const client = new Client({ request: async () => null, subscribe: () => () => {} } as any);
  const box = (readsChats?: boolean) => {
    const html = renderToStaticMarkup(createElement(BotDetails, { client, conversation: bot(readsChats) }));
    const at = html.indexOf("Può leggere tutte le tue chat");
    expect(at).toBeGreaterThan(-1);
    const input = html.slice(html.lastIndexOf("<input", at), at);
    return input.includes("checked");
  };
  expect(box()).toBe(true);
  expect(box(false)).toBe(false);
  historySettingsStore(client).state.set({ ...historySettingsStore(client).state.get(), acrossChats: false });
  expect(box()).toBe(false);
  expect(box(true)).toBe(true);
});

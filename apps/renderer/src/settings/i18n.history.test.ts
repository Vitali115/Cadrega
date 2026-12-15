import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { Client } from "@cadrega/client";
import { resetI18nForTests, setLocale } from "@cadrega/i18n";
import { historySettingsStore, HistorySettingsPanel } from "./HistorySettings";
import { ArchivedChatsSettingsPanel } from "./ArchivedChats";
import { ImportSettingsPanel } from "./ImportSettings";
import { agoLabel, dateLabel, durationLabel, groupCount, JOB_ACTION, JOB_TITLE, planSummary, refSays, sizeLabel, stateFilters } from "./importView";
import { chatsTree } from "./historyTree";
import { measuredWhen, share } from "./HistoryMap";
import { automaticTitles, titleWriterSay } from "./titleWriterSay";
import { SettingsNavContext, type SettingsNav } from "./controls";
import { MODAL_SECTIONS } from "./sections";

vi.mock("@numeric-text/react", () => ({ default: ({ value }: { value: string }) => value }));
vi.mock("../orchestraChats", () => ({ openChat: () => {} }));

afterEach(() => resetI18nForTests());

const clientWith = (request: (command: any) => Promise<unknown>) => new Client({ request, subscribe: () => () => {} } as any);
const historyAt = (client: Client, activeTab: string) => {
  const def = MODAL_SECTIONS.find((s) => s.id === "history")!;
  const nav: SettingsNav = {
    section: "history",
    sectionLabel: def.label,
    tabs: def.tabs,
    activeTab,
    setActiveTab: () => {},
    subView: null,
    setSubView: () => {},
    navigate: () => {},
    openWalletScreen: () => {},
    closeSettings: () => {},
    scroller: () => null,
    claimTabs: () => () => {},
  };
  return renderToStaticMarkup(createElement(SettingsNavContext.Provider, { value: nav }, createElement(HistorySettingsPanel, { client })));
};

it("says History, its rows and its titles tab in English", () => {
  setLocale("en");
  const client = clientWith(async () => ({ acrossChats: true, maskSecrets: true, semantic: { engine: null, paused: false } }));
  const memory = historyAt(client, "memoria");
  expect(memory).toContain("<h1>Chats and memory</h1>");
  expect(memory).toContain("Agents can read other chats");
  expect(memory).toContain("Hide secrets from agents");
  expect(memory).toContain("Works with");
  expect(memory).toContain("Recommended");
  expect(memory).toContain("Finds 14 of 18 · 67%");
  expect(memory).toContain('aria-label="About Bekko a8m"');
  for (const view of ["Mosaic", "Contents", "Chats", "Disk"]) expect(memory).toContain(`>${view}</button>`);
  expect(memory).toContain("Vector off: agents find by words");
  expect(memory).toContain("words only");
  expect(memory).not.toContain("Gli agenti");
  const titles = historyAt(client, "titoli");
  expect(titles).toContain("Automatic titles");
  expect(titles).toContain("Transcript view");
  for (const view of ["Compact", "Reasoning", "Detailed"]) expect(titles).toContain(view);
  const archive = historyAt(client, "archivio");
  expect(archive).toContain("Codex threads, from the app and the CLI, become Cadrega chats.");
  expect(archive).toContain("No archived chats.");
});

it("with History off, says so in English", () => {
  setLocale("en");
  const client = clientWith(async () => ({ enabled: false, acrossChats: true, maskSecrets: true, semantic: { engine: null, paused: false } }));
  historySettingsStore(client).state.set({ enabled: false, acrossChats: true, maskSecrets: true, semantic: { engine: null, paused: false } });
  const html = renderToStaticMarkup(createElement(HistorySettingsPanel, { client }));
  expect(html).toContain("History is off");
  expect(html).toContain("Turn On History");
  expect(html).toContain("Requires History.");
});

it("names the map's boxes and its readings in the language in use", () => {
  const contents = { perChat: Array.from({ length: 60 }, (_, i) => ({ id: `c${i}`, title: "T", project: "P", provider: "codex", copied: i === 0, bytes: 100, records: 2, tools: 50, subagents: 0, dialogue: 50, thinking: 0 })) } as any;
  setLocale("en");
  const tree = chatsTree(contents, { measure: "size", copies: true });
  expect(tree.name).toBe("All chats");
  expect(tree.children![0]!.children!.at(-1)!.name).toBe("4 more chats");
  expect(tree.children![0]!.children![0]!.children!.map((c) => c.label)).toEqual(expect.arrayContaining(["Tools", "Dialogue"]));
  expect(share(1, 1000)).toBe("0.1%");
  expect(share(1, 100000)).toBe("under 0.1%");
  expect(measuredWhen(Date.now() - 5 * 60_000)).toBe("5 min ago");
  setLocale("it");
  expect(share(1, 1000)).toBe("0,1%");
  expect(chatsTree(contents, { measure: "size", copies: true }).name).toBe("Tutte le chat");
});

it("says the import in English: states, dates, plan, batch and its page", () => {
  setLocale("en");
  const now = new Date(2026, 10, 15, 16).getTime();
  expect(sizeLabel(1_250_000)).toBe("1.3 MB");
  expect(durationLabel(4 * 60_000)).toBe("about 4 minutes");
  expect(dateLabel(new Date(2026, 10, 12).getTime(), now)).toBe("3 days ago");
  expect(agoLabel(now - 60_000, now)).toBe("1 minute ago");
  expect(agoLabel(now - 3 * 3_600_000, now)).toBe("3 hours ago");
  expect(groupCount({ total: 12, ready: 1 })).toBe("12 chats · 1 importable");
  expect(stateFilters({ new: 2, imported: 1, behind: 0, cadrega: 0, unavailable: 0 }, "all").map((f) => f.label)).toEqual(["All", "To import", "Already imported", "Not importable"]);
  expect(JOB_TITLE.failed).toBe("Import finished with errors");
  expect(JOB_ACTION.stopped).toBe("Resume");
  expect(planSummary({ threads: 1, projects: [{ folder: "/a", chats: 1 }], projectless: 0, updates: 0, skipped: [], bytes: 2_000_000, ms: 1000, archived: 0 })).toBe(
    "1 chat, in 1 project; about 2 MB in the database, less than a minute.",
  );
  expect(refSays({ conversationId: "c", turns: 34, items: 0, title: "Orione", outcome: "created" })).toBe("“Orione” is now a Cadrega chat: 34 turns.");
  const html = renderToStaticMarkup(createElement(ImportSettingsPanel, { client: clientWith(async () => null) }));
  expect(html).toContain("<h1>Import chats</h1>");
  expect(html).toContain("without changing them");
  expect(html).toContain("Reading Codex threads…");
  expect(html).toContain(">Refresh<");
});

it("says the archived chats and who writes titles in English", () => {
  setLocale("en");
  const client = clientWith(async () => null);
  const html = renderToStaticMarkup(createElement(ArchivedChatsSettingsPanel, { client }));
  expect(html).toContain("Archived chats");
  expect(html).toContain("Archiving takes a chat out of the sidebar");
  expect(titleWriterSay(undefined, null).say).toBe(automaticTitles());
  expect(titleWriterSay({ provider: "claude" }, { generators: [] }).say).toContain("Not configured");
});

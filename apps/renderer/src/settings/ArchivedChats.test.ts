import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Client } from "@cadrega/client";
import type { Conversation, Push } from "@cadrega/contracts";
import { sidebarStore } from "../sidebarState";
import { ArchivedChatsSettingsPanel } from "./ArchivedChats";

it("lists the archived chats, the last archived first, each with where it goes back to; restoring puts it back", async () => {
  const sent: unknown[] = [];
  let push: (push: Push) => void = () => {};
  const client = new Client({
    request: async (command: any) => {
      if (command.method === "sidebar.apply") sent.push(...command.ops);
      return command.method === "sidebar.apply" ? { revision: 2 } : null;
    },
    subscribe: (listener: (push: Push) => void) => {
      push = listener;
      return () => {};
    },
  } as any);
  const chat = (id: string, title: string, cwd: string, extra: Partial<Conversation> = {}): Conversation => ({
    id, title, cwd, provider: "codex", model: "", state: "idle", runId: null, updatedAt: Date.UTC(2026, 9, 29, 12), ...extra,
  });
  client.conversations.set([
    chat("a", "Alpha", "/Users/x/Orione"),
    chat("b", "Beta", "/Users/x/Cadrega-3"),
    chat("c", "Gamma", "/tmp/recents/gamma", { projectless: true }),
  ]);
  const store = sidebarStore(client);
  // "gone" was archived and no longer exists: nothing is shown for it.
  const sidebar = (archived: string[]) => ({ ...store.state.get(), archived });
  push({ type: "sidebar", sidebar: sidebar(["c", "a", "gone"]), revision: 1 });
  const html = renderToStaticMarkup(createElement(ArchivedChatsSettingsPanel, { client }));
  expect(html.indexOf("Gamma")).toBeGreaterThan(-1);
  expect(html.indexOf("Gamma")).toBeLessThan(html.indexOf("Alpha"));
  expect(html).toContain("Recents · ultima attività 29 ott 2026");
  expect(html).toContain("Orione · ultima attività 29 ott 2026");
  expect(html).not.toContain("Beta");
  expect(html.match(/>Ripristina</g)).toHaveLength(2);
  // What archiving is, said once: the page says it, the list under it does not say it again.
  expect(html.match(/Archiviare toglie una chat dalla sidebar/g)).toHaveLength(1);
  store.toggleArchived("a");
  expect(store.state.get().archived).toEqual(["c", "gone"]);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(sent).toEqual([{ type: "chat.archive", id: "a", archived: false }]);
  push({ type: "sidebar", sidebar: sidebar([]), revision: 3 });
  expect(renderToStaticMarkup(createElement(ArchivedChatsSettingsPanel, { client }))).toContain("Nessuna chat archiviata.");
});

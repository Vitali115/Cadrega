import { expect, it } from "vitest";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chatDay, chatFolderName, createChatFolder, defaultChatsRoot, VOICE_CHAT_FOLDER } from "./chat-workspace";

it("names a chat's folder after the first six words, folding accents and dropping symbols", () => {
  expect(chatFolderName("Avrò bisogno di un riassunto del README, per favore!")).toBe("avro-bisogno-di-un-riassunto-del");
  expect(chatFolderName("  Perché   così?? ")).toBe("perche-cosi");
  expect(chatFolderName("🙂 …")).toBe("nuova-chat");
  expect(chatFolderName("")).toBe("nuova-chat");
  expect(chatFolderName("a".repeat(90))).toHaveLength(60);
  expect(chatFolderName(VOICE_CHAT_FOLDER)).toBe("chat-vocale");
});

it("puts each chat in <root>/<day>/<name> with outputs and work, numbering repeats of a name", async () => {
  const root = await mkdtemp(join(tmpdir(), "cadrega-chats-"));
  try {
    const now = new Date(2026, 9, 2, 9, 30);
    const first = await createChatFolder(root, "Ciao, come andiamo?", now);
    const second = await createChatFolder(root, "ciao come andiamo", now);
    expect(first).toBe(join(root, "2026-10-02", "ciao-come-andiamo"));
    expect(second).toBe(join(root, "2026-10-02", "ciao-come-andiamo-2"));
    expect((await readdir(first)).sort()).toEqual(["outputs", "work"]);
    expect((await stat(join(second, "work"))).isDirectory()).toBe(true);
    expect(chatDay(now)).toBe("2026-10-02");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("defaults to a visible folder in Documents, apart from the app data and the Bots", () => {
  expect(defaultChatsRoot("/Users/x")).toBe("/Users/x/Documents/Cadrega 3");
});

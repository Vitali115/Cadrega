import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { app } from "electron";
import { SaveDrafts } from "../../packages/workspace/src/save-drafts";
import { UnsavedFiles } from "./unsaved-files";
import { dialogs, type AppHost } from "./app-host";

vi.mock("electron", () => ({ ipcMain: {}, app: { getPath: vi.fn() }, session: {}, shell: {}, globalShortcut: {}, nativeImage: {}, systemPreferences: {} }));
vi.mock("./app-host", () => ({ dialogs: { message: vi.fn(), save: vi.fn() } }));

it("names the original and private recovery file, keeps a declined copy, and exports only to a new path", async () => {
  const root = await mkdtemp(join(tmpdir(), "recover-save-"));
  try {
    vi.mocked(app.getPath).mockReturnValue(root);
    const target = join(root, "project.txt"), chosen = join(root, "copy.txt");
    await writeFile(target, "on disk");
    const drafts = new SaveDrafts(root);
    const id = await drafts.stage(target, "the draft");
    const desktop = new UnsavedFiles(() => ({} as AppHost));
    const message = vi.mocked(dialogs.message);
    message.mockResolvedValue({ response: 0, checkboxChecked: false });
    await desktop.recover([id]);
    expect(message.mock.calls[0]![1].detail).toContain(target);
    expect(message.mock.calls[0]![1].detail).toContain((await drafts.read(id))!.file);

    message.mockResolvedValue({ response: 1, checkboxChecked: false });
    vi.mocked(dialogs.save).mockResolvedValue({ canceled: false, filePath: target });
    await desktop.recover([id]);
    expect(await readFile(target, "utf8")).toBe("on disk");
    expect(await drafts.previous()).toEqual([id]);

    vi.mocked(dialogs.save).mockResolvedValue({ canceled: false, filePath: chosen });
    await desktop.recover([id]);
    expect(await readFile(chosen, "utf8")).toBe("the draft");
    expect(await drafts.previous()).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

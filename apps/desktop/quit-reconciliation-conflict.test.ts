import { afterEach, expect, it, vi } from "vitest";
import { FileSession } from "../renderer/src/code/fileSession";

const openFile = (request: (request: { method: string; text?: string; expectedVersion?: string }) => Promise<unknown>) =>
  new FileSession({ watchFolder: () => () => {}, request } as never, "/fixture", "conflict.txt");

const content = (text: string, version: string) =>
  ({ text, version, size: text.length, eol: "none", binary: false, truncated: false });

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

it("honors explicit overwrite after a lost acknowledgement exposes an external version", async () => {
  vi.useFakeTimers();
  let disk = content("original", "v1");
  const write = vi.fn(async ({ text, expectedVersion }: { text?: string; expectedVersion?: string }) => {
    if (expectedVersion === "v1") {
      disk = content("external change", "v3");
      throw new Error("response lost");
    }
    expect(expectedVersion).toBe("v3");
    return disk = content(text!, "v4");
  });
  const editor = openFile(async request => request.method === "files.write" ? write(request) : disk);
  try {
    editor.retain();
    await vi.advanceTimersByTimeAsync(0);
    editor.edit("my draft");
    await editor.save();
    expect(editor.get()).toMatchObject({ conflict: { current: "v3" }, dirty: true, text: "my draft" });
    expect(disk.text).toBe("external change");

    await editor.overwrite();

    expect({ disk: disk.text, state: editor.get(), writeCount: write.mock.calls.length }).toMatchObject({
      disk: "my draft", state: { conflict: null, dirty: false }, writeCount: 2,
    });
  } finally {
    editor.dispose();
  }
});

it("takes the newest buffer after a second edit during reconciliation and keeps one write in flight", async () => {
  vi.useFakeTimers();
  let disk = content("original", "v1");
  let lose!: (error: Error) => void;
  const firstWrite = new Promise<never>((_resolve, reject) => { lose = reject; });
  let finishRead!: (snapshot: typeof disk) => void;
  const reconcile = new Promise<typeof disk>(resolve => { finishRead = resolve; });
  const read = vi.fn().mockResolvedValueOnce(disk).mockReturnValueOnce(reconcile);
  const write = vi.fn().mockReturnValueOnce(firstWrite).mockImplementationOnce(async ({text}) => {
    return disk = content(text, "v3");
  });
  const editor = openFile(async request => request.method === "files.write" ? write(request) : read());
  try {
    editor.retain();
    await vi.advanceTimersByTimeAsync(0);
    editor.edit("first edit");
    const save = editor.save();
    disk = content("first edit", "v2");
    lose(new Error("lost answer"));
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(2);
    editor.edit("newer edit");
    expect(editor.save()).toBe(save);
    expect(write).toHaveBeenCalledTimes(1);
    finishRead(disk);
    await save;
    expect(write).toHaveBeenLastCalledWith(expect.objectContaining({ text: "newer edit", expectedVersion: "v2" }));
    expect(editor.get()).toMatchObject({ text: "newer edit", dirty: false, version: "v3" });
    expect(disk.text).toBe("newer edit");
  } finally {
    editor.dispose();
  }
});

it("keeps undo to the in-flight bytes dirty until reconciled, then avoids a duplicate write", async () => {
  vi.useFakeTimers();
  let disk = content("original", "v1");
  let lose!: (error: Error) => void;
  const firstWrite = new Promise<never>((_resolve, reject) => { lose = reject; });
  const write = vi.fn().mockReturnValue(firstWrite);
  const editor = openFile(async request => request.method === "files.write" ? write(request) : disk);
  try {
    editor.retain();
    await vi.advanceTimersByTimeAsync(0);
    editor.edit("in flight");
    const save = editor.save();
    editor.edit("further edit");
    editor.edit("in flight");
    expect(editor.get().dirty).toBe(true);
    disk = content("in flight", "v2");
    lose(new Error("lost answer"));
    await save;
    expect(editor.get()).toMatchObject({ text: "in flight", dirty: false, version: "v2" });
    expect(write).toHaveBeenCalledTimes(1);
  } finally {
    editor.dispose();
  }
});

it("keeps the intended undo outstanding when the reconciliation read fails", async () => {
  vi.useFakeTimers();
  const read = vi.fn().mockResolvedValueOnce(content("original", "v1"))
    .mockRejectedValueOnce(new Error("delayed read timed out"));
  let lose!: (error: Error) => void;
  const firstWrite = new Promise<never>((_resolve, reject) => { lose = reject; });
  const write = vi.fn().mockReturnValue(firstWrite);
  const editor = openFile(async request => request.method === "files.write" ? write(request) : read());
  try {
    editor.retain();
    await vi.advanceTimersByTimeAsync(0);
    editor.edit("in flight");
    const save = editor.save();
    editor.edit("original");
    lose(new Error("lost answer"));
    await save;
    expect(editor.get()).toMatchObject({ text: "original", dirty: true, saveError: "delayed read timed out" });
    expect(write).toHaveBeenCalledTimes(1);
  } finally {
    editor.dispose();
  }
});

it("shows the next disk conflict if the displayed version changes before overwrite", async () => {
  vi.useFakeTimers();
  const read = vi.fn().mockResolvedValueOnce(content("original", "v1"))
    .mockResolvedValueOnce(content("external", "v3"));
  const write = vi.fn().mockRejectedValueOnce(new Error("lost acknowledgement"))
    .mockRejectedValueOnce({code:"conflict", current:"v4"});
  const editor = openFile(request => request.method === "files.write" ? write(request) : read());
  try {
    editor.retain();
    await vi.advanceTimersByTimeAsync(0);
    editor.edit("draft");
    await editor.save();
    await editor.overwrite();
    expect(write).toHaveBeenLastCalledWith(expect.objectContaining({text:"draft", expectedVersion:"v3"}));
    expect(write).toHaveBeenCalledTimes(2);
    expect(editor.get()).toMatchObject({text:"draft", dirty:true, conflict:{current:"v4"}});
  } finally {
    editor.dispose();
  }
});

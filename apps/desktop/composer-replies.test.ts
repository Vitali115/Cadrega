import { describe, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ app: {}, BrowserWindow: class {}, dialog: {}, ipcMain: {}, screen: {}, systemPreferences: {} }));
vi.mock("./app-frames", () => ({ confineAppFrames() {}, holdAppPages() {} }));
vi.mock("./devtools", () => ({ holdDevTools() {}, releaseDevTools() {} }));
vi.mock("./media-files", () => ({ watchViewerZoom() {} }));
vi.mock("./remote", () => ({ loadRemote() {} }));
vi.mock("./shell-cursor", () => ({ ShellPointer: class {} }));
import { helperToShellSchema } from "@cadrega/contracts";
import { ShellHost } from "./shell-host";
import { INPUT_SCRIPT } from "./shell-input";

const makeHost = (
  id: string,
  composer: Record<string, unknown>,
  pageAnswers: {
    caret?: () => Promise<unknown>;
    next?: () => Promise<unknown>;
    insert?: () => Promise<unknown>;
  },
) => {
  const sent: any[] = [];
  const host = Object.create(ShellHost.prototype) as any;
  host.surfaces = new Map();
  host.say = (m: unknown) => sent.push(m);
  host.warn = () => {};
  const surface: any = {
    id,
    kind: "page",
    seq: 5,
    epoch: 1,
    revision: 1,
    confirmed: typeof composer.keyboard === "string" ? composer.keyboard : composer.front,
    context: { composer },
    contents: {
      isDestroyed: () => false,
      getZoomFactor: () => 1,
      send: () => {},
    },
  };
  host.surfaces.set(id, surface);
  host.isolated = async (_s: any, code: string) => {
    if (code.includes("caretStamped")) return pageAnswers.caret ? pageAnswers.caret() : { caret: [3, 4, 1, 14], chat: null, bandGeneration: null };
    if (code.includes("nextStamped")) return pageAnswers.next ? pageAnswers.next() : [1, null, null, null];
    if (code.includes("field.insert")) return pageAnswers.insert ? pageAnswers.insert() : "refused";
    return null;
  };
  host.caret = async () => null;
  return { host, surface, sent };
};

describe("Delivery 4 (ac46b1cd): composer replies carry chat and bandGeneration, never publish without recipient or across A->B->A", () => {
  it("stamps surface.caret with chat and bandGeneration on a Job band and drops it when band changes mid-read (A->B->A)", async () => {
    let release!: (v: unknown) => void;
    const { host, surface, sent } = makeHost(
      "composer@KKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKK#8",
      { generation: 1, front: "same", chats: [{ conversation: "same", width: 520, height: 420, side: true }], zoom: 1, keyboard: "same", bandGeneration: 12 },
      { caret: () => new Promise((r) => (release = r)) },
    );

    // 1. Valid reply while band 12 stays active
    const p1 = host.handle({ type: "surface.caret", id: surface.id }, 1, "same", undefined, undefined, 12);
    await Promise.resolve();
    release({ caret: [3, 4, 1, 14], chat: "same", bandGeneration: 12 });
    await p1;
    await new Promise((r) => setTimeout(r, 10));
    const carets = sent.filter((m) => m.type === "surface.caret");
    expect(carets).toEqual([{ type: "surface.caret", id: surface.id, rect: [3, 4, 1, 14], chat: "same", bandGeneration: 12 }]);
    expect(helperToShellSchema.safeParse(carets[0]).success).toBe(true);

    // 2. Band changes A(12) -> B(13) -> A(14) mid-read: stale caret reply for band 12 is dropped
    sent.length = 0;
    const p2 = host.handle({ type: "surface.caret", id: surface.id }, 1, "same", undefined, undefined, 12);
    await Promise.resolve();
    surface.context.composer = { ...surface.context.composer, bandGeneration: 14 };
    release({ caret: [3, 4, 1, 14], chat: "same", bandGeneration: 12 });
    await p2;
    await new Promise((r) => setTimeout(r, 10));
    expect(sent.filter((m) => m.type === "surface.caret")).toEqual([]);
  });

  it("never publishes surface.caret or surface.field when keyboard is null (no recipient)", async () => {
    let calls = 0;
    const { host, surface, sent } = makeHost(
      "composer:side#2",
      { generation: 1, front: "same", chats: [{ conversation: "same", width: 520, height: 420, side: true }], zoom: 1, keyboard: null, bandGeneration: 11 },
      {
        caret: async () => ({ caret: [3, 4, 1, 14], chat: null, bandGeneration: 11 }),
        next: async () => {
          calls += 1;
          if (calls > 1) surface.watching = undefined;
          return [2, null, null, 11];
        },
      },
    );
    await host.handle({ type: "surface.caret", id: surface.id }, 1, undefined, undefined, undefined, 11);
    await host.watch(surface);
    expect(sent.filter((m) => m.type === "surface.caret" || m.type === "surface.field")).toEqual([]);
  });

  it("stamps surface.field on a banded Job composer and drops stale page reads", async () => {
    let calls = 0;
    const { host, surface, sent } = makeHost(
      "composer:side#2",
      { generation: 1, front: "same", chats: [{ conversation: "same", width: 520, height: 420, side: true }], zoom: 1, keyboard: "same", bandGeneration: 11 },
      {
        next: async () => {
          calls += 1;
          if (calls === 1) return [2, null, "same", 10]; // stale page band 10 -> dropped
          if (calls === 2) return [3, null, "same", 11]; // matching band 11 -> published
          surface.watching = undefined;
          return [3, null, "same", 11];
        },
      },
    );
    await host.watch(surface);
    const fields = sent.filter((m) => m.type === "surface.field");
    expect(fields).toEqual([{ type: "surface.field", id: "composer:side#2", seq: 5, field: null, chat: "same", bandGeneration: 11 }]);
    expect(helperToShellSchema.safeParse(fields[0]).success).toBe(true);
  });

  it("stamps surface.dropped with chat and bandGeneration on banded composers and keeps unbanded local composers unstamped", async () => {
    // Banded composer: carries chat & bandGeneration
    const banded = makeHost(
      "composer#4",
      { generation: 1, front: "same", chats: [{ conversation: "same", width: 640, height: 420 }], zoom: 1, keyboard: "same", bandGeneration: 13 },
      { insert: async () => "refused" },
    );
    await banded.host.named(banded.surface, 'text "x"', "same", "insert", { chat: "same", band: 13, text: "x" });
    expect(banded.sent).toEqual([{ type: "surface.dropped", id: "composer#4", gesture: "edit", chat: "same", bandGeneration: 13 }]);
    expect(helperToShellSchema.safeParse(banded.sent[0]).success).toBe(true);

    // Ordinary unbanded local composer: stays unstamped
    const local = makeHost(
      "composer#1",
      { generation: 1, front: "same", chats: [{ conversation: "same", width: 640, height: 420 }], zoom: 1 },
      { insert: async () => "refused" },
    );
    await local.host.named(local.surface, 'text "x"', "same", "insert", { chat: "same", text: "x" });
    expect(local.sent).toEqual([{ type: "surface.dropped", id: "composer#1", gesture: "edit" }]);
    expect(helperToShellSchema.safeParse(local.sent[0]).success).toBe(true);
  });

  it("shell-input INPUT_SCRIPT exports nextStamped and caretStamped", () => {
    expect(INPUT_SCRIPT).toContain("nextStamped");
    expect(INPUT_SCRIPT).toContain("caretStamped");
    expect(INPUT_SCRIPT).toContain("data-composer-front");
    expect(INPUT_SCRIPT).toContain("data-composer-band");
  });
});

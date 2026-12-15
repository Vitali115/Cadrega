import { expect, it } from "vitest";
import {
  WORKSPACE_NEW_CHAT,
  workspaceStateSchema,
  type SidebarState,
  type WorkspaceOp,
  type WorkspaceState,
} from "@cadrega/contracts";
import {
  SharedDocument,
  sidebarDocument,
  workspaceDocument,
  type SharedChange,
} from "./shared-documents";

const A = "0a0a0a0a-0000-4000-8000-00000000000a";
const tab = (n: number) => `1111111${n}-1111-4111-8111-111111111111`;
/** workspace.json in memory, with what happened to it in order. */
function file<T>(saved: unknown = null) {
  const log: string[] = [];
  const f = {
    value: saved as T | null,
    log,
    fail: false,
    async get() {
      if (f.value === "corrupt") throw new SyntaxError("Unexpected token");
      return f.value;
    },
    async save(value: T) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (f.fail) throw new Error("disk full");
      f.value = JSON.parse(JSON.stringify(value));
      log.push("written");
    },
  };
  return f;
}
const open = (id: string): WorkspaceOp => ({ type: "tool.open", owner: A, tool: "canvas", id });

it("applies a batch, writes it, then tells every page with the revision and who sent it", async () => {
  const disk = file<WorkspaceState>(),
    doc = workspaceDocument(disk),
    pushes: SharedChange<unknown>[] = [];
  doc.listeners.add((change) => {
    disk.log.push("pushed");
    pushes.push(change);
  });
  const before = (await doc.get()).revision;
  const { revision } = await doc.apply({ ops: [open(tab(1))], clientId: "page", seq: 1 });
  expect(revision).toBe(before + 1);
  // Durable before anyone hears of it.
  expect(disk.log).toEqual(["written", "pushed"]);
  expect(pushes).toEqual([{ doc: expect.anything(), revision, clientId: "page" }]);
  expect(workspaceStateSchema.parse(disk.value).tabs).toEqual([
    { id: tab(1), owner: A, type: "canvas", title: "Canvas" },
  ]);
  // A batch that changes nothing is answered, and nothing is written or pushed.
  expect(await doc.apply({ ops: [{ type: "tab.select", owner: A, tabId: tab(1) }], clientId: "page", seq: 2 })).toEqual({ revision });
  expect(disk.log).toEqual(["written", "pushed"]);
});

it("does not apply a batch twice when a page sends it again", async () => {
  const doc = workspaceDocument(file<WorkspaceState>());
  const first = doc.apply({ ops: [open(tab(1)), { type: "tab.move", owner: A, from: tab(1), to: tab(1) }], clientId: "page", seq: 7 });
  // Sent again while the first is still being written (its request timed out).
  const again = doc.apply({ ops: [open(tab(1))], clientId: "page", seq: 7 });
  expect(await again).toEqual(await first);
  const second = await doc.apply({ ops: [open(tab(2))], clientId: "page", seq: 8 });
  // An older batch of the same page coming late changes nothing either.
  expect(await doc.apply({ ops: [open(tab(3))], clientId: "page", seq: 7 })).toEqual(second);
  expect((await doc.get()).doc.tabs.map((t) => t.id)).toEqual([tab(1), tab(2)]);
  // Another page's numbers are its own.
  await doc.apply({ ops: [open(tab(3))], clientId: "other", seq: 7 });
  expect((await doc.get()).doc.tabs).toHaveLength(3);
});

it("commits one batch at a time, in the order they came, and pushes in revision order", async () => {
  const doc = workspaceDocument(file<WorkspaceState>()),
    revisions: number[] = [];
  doc.listeners.add(({ revision }) => revisions.push(revision));
  await Promise.all([1, 2, 3, 4].map((n) => doc.apply({ ops: [open(tab(n))], clientId: `page-${n}`, seq: 1 })));
  expect((await doc.get()).doc.tabs.map((t) => t.id)).toEqual([1, 2, 3, 4].map(tab));
  expect(revisions).toEqual([...revisions].sort((a, b) => a - b));
  expect(new Set(revisions).size).toBe(4);
});

it("refuses a batch the file could not hold, and one the disk refuses, keeping the document", async () => {
  const disk = file<WorkspaceState>(),
    doc = workspaceDocument(disk);
  const { revision } = await doc.apply({ ops: [open(tab(1))] });
  // Not a tab id the file accepts.
  await expect(doc.apply({ ops: [open("not-a-uuid")], clientId: "page", seq: 1 })).rejects.toThrow();
  disk.fail = true;
  await expect(doc.apply({ ops: [open(tab(2))], clientId: "page", seq: 1 })).rejects.toThrow("disk full");
  expect(await doc.get()).toMatchObject({ revision, doc: { tabs: [{ id: tab(1) }] } });
  // Refused, the batch was not remembered: sent again, it is applied.
  disk.fail = false;
  await doc.apply({ ops: [open(tab(2))], clientId: "page", seq: 1 });
  expect((await doc.get()).doc.tabs).toHaveLength(2);
});

it("reads an old save into the document every page receives, and starts over from a corrupt one", async () => {
  const doc = workspaceDocument(
    file<WorkspaceState>(
      workspaceStateSchema.parse({
        open: true,
        active: tab(1),
        tabs: [{ id: tab(1), type: "launcher", title: "New Tab" }],
      }),
    ),
  );
  const { doc: read } = await doc.get();
  expect(read.layouts[WORKSPACE_NEW_CHAT]).toMatchObject({ open: true, active: tab(1) });
  expect(read.tabs).toEqual([{ id: tab(1), owner: WORKSPACE_NEW_CHAT, type: "browser", title: "Nuova scheda" }]);
  const broken = workspaceDocument(file<WorkspaceState>("corrupt"));
  expect((await broken.get()).doc).toMatchObject({ tabs: [], layouts: {} });
});

it("starts each core's revisions past the last one's", async () => {
  const disk = file<WorkspaceState>();
  const first = workspaceDocument(disk);
  const { revision } = await first.apply({ ops: [open(tab(1))] });
  await new Promise((resolve) => setTimeout(resolve, 2));
  const restarted = workspaceDocument(disk);
  expect((await restarted.get()).revision).toBeGreaterThan(revision);
});

it("keeps the sidebar's arrangement, its width and whether it is put away", async () => {
  const disk = file<SidebarState>({ pinned: ["x"] }),
    doc = sidebarDocument(disk);
  expect((await doc.get()).doc).toMatchObject({ pinned: ["x"], bots: "sidebar" });
  await doc.apply({
    ops: [
      { type: "chat.pin", id: "y", pinned: true },
      { type: "width.set", width: 9999 },
      { type: "hidden.set", hidden: true },
    ],
  });
  expect(disk.value).toMatchObject({ pinned: ["y", "x"], width: 460, hidden: true });
});

it("generic documents read once, even when asked twice at once", async () => {
  let reads = 0;
  const doc = new SharedDocument<number, number>({
    read: async () => {
      reads++;
      return 0;
    },
    write: async () => {},
    apply: (n, op) => n + op,
  });
  expect(doc.current()).toBeUndefined();
  await Promise.all([doc.get(), doc.apply({ ops: [1] })]);
  expect(reads).toBe(1);
  expect(doc.current()?.doc).toBe(1);
});

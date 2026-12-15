import type { Conversation } from "@cadrega/contracts";
import { mkdirSync, readFileSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { createServer as netServer, type Socket as NetSocket } from "node:net";
import { afterEach, expect, it } from "vitest";
import { BROWSER_DOWNLOAD_MAX, BROWSER_STREAMS_MAX, BROWSER_STREAMS_PER_COMPUTER, BROWSER_STREAM_HEADER, PEER_HEADER, WINDOW_HEADER, encodePageOpen, type BrowserPageState, type BrowserPush, type EnvironmentSnapshot } from "@cadrega/contracts";
import { connectSettingsWriter } from "../../connect/src/app-files";
import { BROWSER_COPIES_MAX, BrowserRemoteService, openDownload } from "./browser-remote";

/**
 * Delivery 3, the core's side of another Computer's browser (browser-remote.ts), against a fake
 * helper on the desktop link: the switch at every use, the page's chat asked of the helper before any
 * page command, «Apri» only for a port a resource of that chat holds now, a copy's text for its holder
 * alone, who asked in every answer, and a window's presence with its grace.
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

const page = (pageId: string, conversationId: string): BrowserPageState => ({
  pageId, pageLife: 1, conversationId, url: "http://localhost:5173/", title: "t", document: 1, geometry: 1,
  viewport: { width: 1280, height: 800, scale: 2 }, controlGeneration: 0, holder: { kind: "agent" }, held: null, takenOver: false,
  agentWaiting: false, back: false, forward: false, loading: false,
});
const ME = { computer: "A".repeat(43), window: "w-1" };
/** Another window of ME's Computer, and a window of another Computer. */
const SIBLING = { computer: ME.computer, window: "w-3" };
const OTHER = { computer: "B".repeat(43), window: "w-2" };
/** The remote clients of the events stream each push is offered to (null: one that did not say who it is). */
const WINDOWS = { ME, SIBLING, OTHER, nobody: null } as const;
type WindowName = keyof typeof WINDOWS;

async function world(options: { desktopUp?: boolean; environment?: EnvironmentSnapshot; graceMs?: number; answer?: (op: any) => object | undefined | Promise<object | undefined>; downloadsDir?: string } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "browser-remote-"));
  cleanup.push(() => rm(dataDir, { recursive: true, force: true }));
  // p5 is a page of a Bot's chat: the helper would answer for it; the core never asks.
  const pages = [page("p1", "c1"), page("p9", "c9"), page("p5", "bot-1")];
  const asked: any[] = [];
  const listeners: Array<(m: any) => void> = [];
  const received = new Map<WindowName, BrowserPush[]>(Object.keys(WINDOWS).map((name) => [name as WindowName, []]));
  const say = (m: unknown) => setImmediate(() => listeners.forEach((l) => l(m)));
  const service = new BrowserRemoteService({
    dataDir,
    link: {
      up: options.desktopUp ?? true,
      send: async (message: any) => {
        const op = message.request;
        asked.push(op);
        const reply = (body: object) => say({ type: "browser.remoteReply", id: message.id, ...body });
        const own = await options.answer?.(op);
        if (own) reply(own);
        else if (op.op === "state") reply({ result: { states: pages.filter((p) => p.conversationId === op.conversationId && (!op.pageId || p.pageId === op.pageId)) } });
        else if (["take", "release", "navigate", "back", "forward", "reload", "open"].includes(op.op)) reply({ result: { state: { ...pages[0], holder: { kind: "remote", computer: op.computer, window: op.window } } } });
        else reply({ result: { done: true } });
      },
      onMessage: (l) => void listeners.push(l),
    },
    // As server.ts does: once per remote client, with its asker.
    broadcast: (pushFor) => {
      for (const [name, asker] of Object.entries(WINDOWS)) {
        const push = pushFor(asker);
        if (push) received.get(name as WindowName)!.push(push);
      }
    },
    environment: async () => options.environment ?? { resources: [] },
    chatOffered: (id) => id === "c1" || id === "c9",
    answerWithin: 1000,
    ...(options.graceMs ? { graceMs: options.graceMs } : {}),
    ...(options.downloadsDir ? { downloadsDir: options.downloadsDir } : {}),
  });
  cleanup.push(() => service.close());
  const allow = async (on: boolean) => {
    await connectSettingsWriter(dataDir).patch({ browserFromOthers: on });
    await service.switchChanged();
  };
  const refusal = (p: Promise<unknown>) => p.then(() => "admitted", (e: { name?: string; code?: string }) => (e?.name === "BrowserRefusal" ? e.code : String(e)));
  return { service, asked, pushes: received.get("ME")!, to: (name: WindowName) => received.get(name)!, pages, say, allow, refusal, dataDir };
}
const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));

/** A page's stream as this Computer's host hands it to the core: the asker's headers and the opening. */
const streamRequest = (open: object, who: { computer: string; window: string } = ME) =>
  ({ headers: { [PEER_HEADER]: who.computer, [WINDOW_HEADER]: who.window, [BROWSER_STREAM_HEADER]: encodePageOpen(open as any) } }) as any;
const downloadOpen = (downloadId = "d1") => ({ mode: "download", stream: randomUUID(), conversationId: "c1", pageId: "p1", downloadId });
/** The channel's side of a spliced socket: what the core writes to it, with a hook on each write. */
function channel(onWrite?: (all: Buffer) => void) {
  const chunks: Buffer[] = [];
  const socket = new Duplex({
    write(chunk, _enc, cb) {
      chunks.push(Buffer.from(chunk));
      onWrite?.(Buffer.concat(chunks));
      cb();
    },
    read() {},
  });
  cleanup.push(() => socket.destroy());
  const text = () => Buffer.concat(chunks).toString("latin1");
  return { socket, text, admitted: () => text().startsWith("HTTP/1.1 101"), body: () => text().slice(text().indexOf("\r\n\r\n") + 4) };
}
/** The helper's own picture socket, said to the service: it takes each opening and keeps the connection. */
async function pictures(w: { say(m: unknown): void; service: BrowserRemoteService }) {
  const held: NetSocket[] = [];
  const server = netServer((socket) => void held.push(socket));
  const path = join(await folder("pics-"), "s.sock");
  await new Promise<void>((resolve) => server.listen(path, resolve));
  cleanup.push(() => new Promise<void>((resolve) => (held.forEach((s) => s.destroy()), server.close(() => resolve()))));
  w.say({ type: "browser.streams", socket: path, token: "t" });
  await settle();
  return async (who: { computer: string; window: string }) => {
    const c = channel();
    await w.service.acceptStream(streamRequest({ mode: "picture", stream: randomUUID(), conversationId: "c1", pageId: "p1", pageLife: 1, width: 800, height: 600 }, who), c.socket);
    await settle(30);
    return c;
  };
}
async function folder(name: string) {
  const dir = await mkdtemp(join(tmpdir(), name));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const target = { pageId: "p1", pageLife: 1, document: 1, geometry: 1, controlGeneration: 0 };

it("off by default: every command but the switch's read is refused `off`, nothing reaches the helper; on, the answers name who asked", async () => {
  const w = await world();
  expect(await w.service.command({ method: "browser.access" } as any, ME)).toMatchObject({ allowed: false, setOn: expect.stringMatching(/Impostazioni › Computer › Browser da altri Computer$/) });
  for (const cmd of [{ method: "browser.state", conversationId: "c1" }, { method: "browser.take", conversationId: "c1", pageId: "p1", pageLife: 1, controlGeneration: 0 }])
    expect(await w.refusal(w.service.command(cmd as any, ME))).toBe("off");
  expect(w.asked).toEqual([]);
  await w.allow(true);
  expect(w.pushes.at(-1)).toMatchObject({ type: "browserAccess", access: { allowed: true } });
  expect(await w.service.command({ method: "browser.state", conversationId: "c1" } as any, ME)).toEqual({ states: [page("p1", "c1")], you: ME });
  expect(await w.service.command({ method: "browser.take", conversationId: "c1", pageId: "p1", pageLife: 1, controlGeneration: 0 } as any, ME)).toMatchObject({ you: ME, state: { holder: { kind: "remote", ...ME } } });
});

it("a page command names a page of THAT chat or is refused `gone`, before the helper is asked to act; exact fields or nothing", async () => {
  const w = await world();
  await w.allow(true);
  expect(await w.refusal(w.service.command({ method: "browser.back", conversationId: "c1", target: { ...target, pageId: "p9" } } as any, ME))).toBe("gone");
  expect(await w.refusal(w.service.command({ method: "browser.close", conversationId: "nope", target } as any, ME))).toBe("gone");
  expect(w.asked.filter((op) => op.op !== "state")).toEqual([]);
  await expect(w.service.command({ method: "browser.state", conversationId: "c1", extra: 1 } as any, ME)).rejects.toThrow(/fields/);
  await w.service.command({ method: "browser.navigate", conversationId: "c1", target, url: "http://localhost:5173/admin" } as any, ME);
  expect(w.asked.at(-1)).toEqual({ op: "navigate", ...ME, target, url: "http://localhost:5173/admin" });
});

it("«Apri»: only a port a running resource of that chat holds now; the helper is asked to open that port alone, for who asked", async () => {
  const resources = [
    { id: "r1", conversationId: "c1", kind: "server", source: "agent", title: "vite", pid: 1, status: "running", startedAt: 0, ports: [5173] },
    { id: "r2", conversationId: "c9", kind: "server", source: "user", title: "other", pid: 2, status: "running", startedAt: 0, ports: [8080] },
    { id: "r3", conversationId: "c1", kind: "server", source: "user", title: "gone", pid: 3, status: "exited", startedAt: 0, ports: [9000] },
  ] as EnvironmentSnapshot["resources"];
  const w = await world({ environment: { resources } });
  await w.allow(true);
  const open = (resourceId: string, port: number) => w.refusal(w.service.command({ method: "browser.openServer", conversationId: "c1", resourceId, port, requestId: "6a1f3c2e-8b7d-4e5f-9a0b-1c2d3e4f5a6b" } as any, ME));
  expect(await open("r1", 3000)).toBe("port");
  expect(await open("r2", 8080)).toBe("port");
  expect(await open("r3", 9000)).toBe("port");
  expect(w.asked.filter((op) => op.op === "open")).toEqual([]);
  expect(await open("r1", 5173)).toBe("admitted");
  expect(w.asked.filter((op) => op.op === "open")).toEqual([{ op: "open", ...ME, conversationId: "c1", port: 5173, requestId: "6a1f3c2e-8b7d-4e5f-9a0b-1c2d3e4f5a6b" }]);
});

it("«Apri» is refused `port` when the last discovery of the servers failed: the list then is an older scan's", async () => {
  const resources = [{ id: "r1", conversationId: "c1", kind: "server", source: "agent", title: "vite", pid: 1, status: "running", startedAt: 0, ports: [5173] }] as EnvironmentSnapshot["resources"];
  const w = await world({ environment: { resources, discoveryError: "Error: lsof exited with 1" } });
  await w.allow(true);
  expect(await w.refusal(w.service.command({ method: "browser.openServer", conversationId: "c1", resourceId: "r1", port: 5173, requestId: "6a1f3c2e-8b7d-4e5f-9a0b-1c2d3e4f5a6b" } as any, ME))).toBe("port");
  expect(w.asked.filter((op) => op.op === "open")).toEqual([]);
});

it("a copy's text stays for its holder: the push says only that there is one; the clipboard read gives it to that window alone", async () => {
  const w = await world();
  await w.allow(true);
  await w.service.command({ method: "browser.state", conversationId: "c1" } as any, ME);
  w.say({ type: "browser.copied", pageId: "p1", text: "segreto", holder: { kind: "remote", ...ME } });
  await new Promise((r) => setTimeout(r, 20));
  const pushed = w.pushes.find((p) => p.type === "browserCopied");
  expect(pushed).toEqual({ type: "browserCopied", conversationId: "c1", pageId: "p1", holder: { kind: "remote", ...ME } });
  expect(JSON.stringify(w.pushes)).not.toContain("segreto");
  expect(await w.service.command({ method: "browser.clipboard", conversationId: "c1", pageId: "p1" } as any, ME)).toEqual({ text: "segreto" });
  expect(await w.service.command({ method: "browser.clipboard", conversationId: "c1", pageId: "p1" } as any, OTHER)).toEqual({ text: null });
});

it("a page's state is pushed only while the switch is on; a window's command session gone tells the helper, back tells it again", async () => {
  const w = await world({ graceMs: 50 });
  w.say({ type: "browser.pageState", state: page("p1", "c1") });
  await new Promise((r) => setTimeout(r, 20));
  expect(w.pushes.filter((p) => p.type === "browserState")).toEqual([]);
  await w.allow(true);
  w.say({ type: "browser.pageState", state: page("p1", "c1") });
  await new Promise((r) => setTimeout(r, 20));
  expect(w.pushes.filter((p) => p.type === "browserState")).toHaveLength(1);
  w.service.presence(ME, true);
  w.service.presence(ME, true);
  w.service.presence(ME, false);
  expect(w.asked.filter((op) => op.op === "gone")).toEqual([]);
  w.service.presence(ME, false);
  w.service.presence(ME, true);
  await new Promise((r) => setTimeout(r, 20));
  expect(w.asked.filter((op) => op.op === "gone" || op.op === "back.window").map((op) => op.op)).toEqual(["gone", "back.window"]);
});

it("each push to its recipients: a holder elsewhere named in full to itself alone, `{kind: \"remote\"}` to every other window; a copy and a download to the holding window alone", async () => {
  const w = await world();
  await w.allow(true);
  await w.service.command({ method: "browser.state", conversationId: "c1" } as any, ME);
  w.say({ type: "browser.pageState", state: { ...page("p1", "c1"), holder: { kind: "remote", ...ME } } });
  w.say({ type: "browser.download", downloadId: "d-7", pageId: "p1", name: "estratto-conto-novembre.pdf", size: 81234, done: true, holder: { kind: "remote", ...ME } });
  w.say({ type: "browser.copied", pageId: "p1", text: "segreto", holder: { kind: "remote", ...ME } });
  await settle();
  const states = (name: WindowName) => w.to(name).flatMap((p) => (p.type === "browserState" ? [p.state] : []));
  expect(states("ME").map((s) => s.holder)).toEqual([{ kind: "remote", ...ME }]);
  expect(w.to("ME").map((p) => p.type)).toEqual(["browserAccess", "browserState", "browserDownload", "browserCopied"]);
  expect(w.to("ME").find((p) => p.type === "browserDownload")).toMatchObject({ name: "estratto-conto-novembre.pdf", downloadId: "d-7", holder: { kind: "remote", ...ME } });
  for (const name of ["SIBLING", "OTHER", "nobody"] as const) {
    // The page's state, «held from elsewhere», and nothing of the copy or the download.
    expect(states(name).map((s) => s.holder), name).toEqual([{ kind: "remote" }]);
    expect(w.to(name).map((p) => p.type), name).toEqual(["browserAccess", "browserState"]);
    const all = JSON.stringify(w.to(name));
    for (const word of [ME.computer, `"${ME.window}"`, "estratto-conto", "d-7", "segreto"]) expect(all, `${name}: ${word}`).not.toContain(word);
  }
  // A page the agents or the person here hold: said as it is, to every window.
  w.say({ type: "browser.pageState", state: { ...page("p1", "c1"), holder: { kind: "local" } } });
  await settle();
  for (const name of Object.keys(WINDOWS) as WindowName[]) expect(states(name).at(-1)?.holder, name).toEqual({ kind: "local" });
  // A download or a copy of a page nobody elsewhere holds is said to nobody.
  w.say({ type: "browser.download", downloadId: "d-8", pageId: "p1", name: "a.pdf", size: 1, done: true, holder: { kind: "local" } });
  await settle();
  for (const name of Object.keys(WINDOWS) as WindowName[]) expect(w.to(name).some((p) => p.type === "browserDownload" && p.downloadId === "d-8"), name).toBe(false);
});

it("every answer names the holder as the asking window may see it: in full to the holding window alone, `{kind: \"remote\"}` to any other", async () => {
  const held = { kind: "remote" as const, ...ME };
  const w = await world({ answer: (op) => (op.op === "navigate" ? { result: { state: { ...page("p1", "c1"), holder: held } } } : undefined) });
  await w.allow(true);
  w.pages[0]!.holder = held;
  expect(await w.service.command({ method: "browser.state", conversationId: "c1" } as any, ME)).toEqual({ states: [{ ...page("p1", "c1"), holder: held }], you: ME });
  for (const who of [SIBLING, OTHER]) {
    const answer = (await w.service.command({ method: "browser.state", conversationId: "c1" } as any, who)) as any;
    expect(answer).toEqual({ states: [{ ...page("p1", "c1"), holder: { kind: "remote" } }], you: who });
    // (SIBLING's own `you` carries the same Computer key: the states never do.)
    expect(JSON.stringify(answer.states)).not.toContain(ME.computer);
    expect(JSON.stringify(answer.states)).not.toContain(`"${ME.window}"`);
  }
  // The state a command answers with (the helper would refuse this one; its answer shape is what is read).
  expect(((await w.service.command({ method: "browser.navigate", conversationId: "c1", target, url: "http://localhost:5173/" } as any, OTHER)) as any).state.holder).toEqual({ kind: "remote" });
  expect(((await w.service.command({ method: "browser.navigate", conversationId: "c1", target, url: "http://localhost:5173/" } as any, ME)) as any).state.holder).toEqual(held);
});

it("server.ts: each remote client keeps its asker, and the service decides its pushes from it", () => {
  const server = readFileSync("packages/core/src/server.ts", "utf8");
  expect(server).toContain("for (const [client, { actor, asker }] of clients) {");
  expect(server).toContain("const push = pushFor(asker);");
  expect(server).toContain("asker: actor === \"remote\" ? asker : null });");
  // Both roads of the events stream name it: the WebSocket upgrade and the event stream.
  expect(server).toContain("const left = attach(client, url, actor, asker);");
  expect(server).toContain("attach(streamClient(res), url, actor, actor === \"remote\" ? askerOf(req.headers) : null)");
});

it("a download is sent from the file opened when checked: the name swapped for a link once the head is out still sends the file's bytes", async () => {
  const downloads = await folder("downloads-");
  const elsewhere = await folder("elsewhere-");
  const file = join(downloads, "report.pdf");
  const secret = join(elsewhere, "id_ed25519");
  writeFileSync(file, "%PDF-1.7 harmless");
  writeFileSync(secret, "-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n");
  const w = await world({ downloadsDir: downloads, answer: (op) => (op.op === "download" ? { result: { download: { name: "report.pdf", size: 17, path: file, mime: null } } } : undefined) });
  await w.allow(true);
  let swapped = false;
  const c = channel((all) => {
    if (swapped || !all.includes("101 Switching")) return;
    swapped = true;
    unlinkSync(file);
    symlinkSync(secret, file);
  });
  await w.service.acceptStream(streamRequest(downloadOpen()), c.socket);
  await settle(100);
  expect(swapped).toBe(true);
  expect(c.text()).toContain("content-length: 17\r\n");
  expect(c.body()).toBe("%PDF-1.7 harmless");
});

it("a download's file: refused when its name is a link, outside the helper's downloads folder, reached through a folder that is a link, or over the bound", async () => {
  const downloads = await folder("downloads-");
  const elsewhere = await folder("elsewhere-");
  writeFileSync(join(elsewhere, "report.pdf"), "outside");
  writeFileSync(join(downloads, "real.pdf"), "inside");
  symlinkSync(join(elsewhere, "report.pdf"), join(downloads, "link.pdf"));
  symlinkSync(elsewhere, join(downloads, "folder-link"));
  mkdirSync(join(downloads, ".cadrega-download-x"));
  writeFileSync(join(downloads, ".cadrega-download-x", "kept.pdf"), "kept");
  const big = join(downloads, "big.bin");
  writeFileSync(big, "");
  truncateSync(big, BROWSER_DOWNLOAD_MAX + 1);
  const opened = (path: string) => {
    const got = openDownload(path, downloads);
    if (got) cleanup.push(() => import("node:fs").then((fs) => fs.closeSync(got.fd)));
    return got ? got.size : null;
  };
  expect(opened(join(downloads, "real.pdf"))).toBe(6);
  // A download the helper kept in its staging folder, inside Downloads.
  expect(opened(join(downloads, ".cadrega-download-x", "kept.pdf"))).toBe(4);
  expect(opened(join(downloads, "link.pdf"))).toBeNull();
  expect(opened(join(elsewhere, "report.pdf"))).toBeNull();
  expect(opened(join(downloads, "folder-link", "report.pdf"))).toBeNull();
  expect(opened(join(downloads, "..", elsewhere.split("/").at(-1)!, "report.pdf"))).toBeNull();
  expect(opened("report.pdf")).toBeNull();
  expect(opened(big)).toBeNull();
  // Through the stream: refused `download`, nothing of the file sent.
  const w = await world({ downloadsDir: downloads, answer: (op) => (op.op === "download" ? { result: { download: { name: "report.pdf", size: 7, path: join(downloads, "link.pdf"), mime: null } } } : undefined) });
  await w.allow(true);
  const c = channel();
  await w.service.acceptStream(streamRequest(downloadOpen()), c.socket);
  await settle(50);
  expect(c.text()).toMatch(/^HTTP\/1\.1 403[^]*cadrega-page: download/);
  expect(c.text()).not.toContain("outside");
});

it("at most 2 downloads at once, counted before the helper answers: four opened together, two admitted; a refused one frees its slot", async () => {
  const downloads = await folder("downloads-");
  const file = join(downloads, "big.bin");
  writeFileSync(file, Buffer.alloc(4096, 1));
  let answer: "file" | "refused" = "file";
  const w = await world({
    downloadsDir: downloads,
    answer: async (op) => {
      if (op.op !== "download") return undefined;
      await settle(60);
      return answer === "file" ? { result: { download: { name: "big.bin", size: 4096, path: file, mime: null } } } : { refused: "download", error: "no" };
    },
  });
  await w.allow(true);
  const four = [0, 1, 2, 3].map(() => channel());
  await Promise.all(four.map((c) => w.service.acceptStream(streamRequest(downloadOpen()), c.socket)));
  await settle(50);
  expect(four.filter((c) => c.admitted())).toHaveLength(2);
  expect(four.filter((c) => /cadrega-page: busy/.test(c.text()))).toHaveLength(2);
  // Both slots freed by their connections' close: two refused by the helper free theirs too.
  for (const c of four) c.socket.destroy();
  await settle();
  answer = "refused";
  const refused = [0, 1].map(() => channel());
  await Promise.all(refused.map((c) => w.service.acceptStream(streamRequest(downloadOpen()), c.socket)));
  expect(refused.map((c) => /cadrega-page: download/.test(c.text()))).toEqual([true, true]);
  answer = "file";
  const after = [0, 1].map(() => channel());
  await Promise.all(after.map((c) => w.service.acceptStream(streamRequest(downloadOpen()), c.socket)));
  await settle(50);
  expect(after.filter((c) => c.admitted())).toHaveLength(2);
});

it("a Bot's chat is refused `gone` by every command and the page's stream, before the helper is asked; its pages' states, copies and downloads are said to nobody", async () => {
  const resources = [{ id: "r5", conversationId: "bot-1", kind: "server", source: "agent", title: "bot", pid: 5, status: "running", startedAt: 0, ports: [7000] }] as EnvironmentSnapshot["resources"];
  const w = await world({ environment: { resources } });
  await w.allow(true);
  const bot = { ...target, pageId: "p5" };
  for (const cmd of [
    { method: "browser.state", conversationId: "bot-1" },
    { method: "browser.take", conversationId: "bot-1", pageId: "p5", pageLife: 1, controlGeneration: 0 },
    { method: "browser.navigate", conversationId: "bot-1", target: bot, url: "http://localhost:7000/" },
    { method: "browser.paste", conversationId: "bot-1", target: bot, text: "x" },
    { method: "browser.clipboard", conversationId: "bot-1", pageId: "p5" },
    { method: "browser.openServer", conversationId: "bot-1", resourceId: "r5", port: 7000, requestId: "6a1f3c2e-8b7d-4e5f-9a0b-1c2d3e4f5a6b" },
  ])
    expect(await w.refusal(w.service.command(cmd as any, ME)), cmd.method).toBe("gone");
  for (const open of [{ ...downloadOpen(), conversationId: "bot-1", pageId: "p5" }, { mode: "picture", stream: randomUUID(), conversationId: "bot-1", pageId: "p5", pageLife: 1, width: 800, height: 600 }]) {
    const c = channel();
    await w.service.acceptStream(streamRequest(open), c.socket);
    expect(c.text(), open.mode).toMatch(/^HTTP\/1\.1 403[^]*cadrega-page: gone/);
  }
  expect(w.asked).toEqual([]);
  w.say({ type: "browser.pageState", state: { ...page("p5", "bot-1"), holder: { kind: "remote", ...ME } } });
  w.say({ type: "browser.copied", pageId: "p5", text: "t", holder: { kind: "remote", ...ME } });
  w.say({ type: "browser.download", downloadId: "d5", pageId: "p5", name: "n.pdf", size: 1, done: true, holder: { kind: "remote", ...ME } });
  await settle();
  for (const name of Object.keys(WINDOWS) as WindowName[]) expect(w.to(name).map((p) => p.type), name).toEqual(["browserAccess"]);
});

it("engine.ts chatForBrowser: a chat the windows' list offers, an Orchestra child included; never a Bot's, a group of Bots, a deleted Bot, or one not yet committed", async () => {
  const { Engine } = await import("./engine");
  const chat = (id: string, over: Partial<Conversation> = {}) => ({ id, title: `Chat ${id}`, cwd: "/w", provider: "codex", model: "m", state: "idle", runId: null, updatedAt: 1, ...over }) as Conversation;
  const records = [
    chat("c1"),
    chat("child", { orchestra: { parent: "c1", root: "c1", depth: 1 } as Conversation["orchestra"] }),
    chat("bot-1", { bot: { name: "Neon" } as Conversation["bot"] }),
    chat("group-1", { group: { members: ["bot-1"], createdBy: "c1" } as unknown as Conversation["group"] }),
    chat("bot-2", { bot: { name: "Old" } as Conversation["bot"], botDeletedAt: 1 }),
  ];
  const fake = { committed: new Map(records.map((c) => [c.id, c])), conversations: new Map([...records, chat("fresh")].map((c) => [c.id, c])) };
  const offered = (id: string) => Engine.prototype.chatForBrowser.call(fake as never, id);
  expect(["c1", "child", "bot-1", "group-1", "bot-2", "fresh", "nope"].map((id) => [id, offered(id)])).toEqual([
    ["c1", true],
    ["child", true],
    ["bot-1", false],
    ["group-1", false],
    ["bot-2", false],
    ["fresh", false],
    ["nope", false],
  ]);
  // The working record turned into a Bot's before its commit: refused as well.
  fake.conversations.set("c1", chat("c1", { bot: { name: "Neon" } as Conversation["bot"] }));
  expect(offered("c1")).toBe(false);
});

it("a copy is forgotten when its hold ends (another holder, the page closed, «Rilascia»), at the end of its window's grace and at off; none is kept while off", async () => {
  const w = await world({ graceMs: 50 });
  await w.allow(true);
  await w.service.command({ method: "browser.state", conversationId: "c1" } as any, ME);
  const held = { kind: "remote" as const, ...ME };
  const read = async (who: { computer: string; window: string } = ME) => ((await w.service.command({ method: "browser.clipboard", conversationId: "c1", pageId: "p1" } as any, who)) as { text: string | null }).text;
  const copy = async (text: string) => {
    w.say({ type: "browser.copied", pageId: "p1", text, holder: held });
    await settle();
    expect(await read()).toBe(text);
  };
  // The holder's own states keep it.
  await copy("uno");
  w.say({ type: "browser.pageState", state: { ...page("p1", "c1"), holder: held } });
  await settle();
  expect(await read()).toBe("uno");
  // Another holder: the person here, then the agents.
  w.say({ type: "browser.pageState", state: { ...page("p1", "c1"), holder: { kind: "local" } } });
  await settle();
  expect(await read()).toBeNull();
  await copy("due");
  w.say({ type: "browser.pageState", state: { ...page("p1", "c1"), holder: { kind: "remote", ...OTHER } } });
  await settle();
  expect(await read()).toBeNull();
  // The page closed.
  await copy("tre");
  w.say({ type: "browser.pageState", state: { ...page("p1", "c1"), holder: held, closed: true } });
  await settle();
  w.say({ type: "browser.pageState", state: { ...page("p1", "c1"), holder: held } });
  await settle();
  expect(await read()).toBeNull();
  // «Rilascia».
  await copy("quattro");
  await w.service.command({ method: "browser.release", conversationId: "c1", pageId: "p1", pageLife: 1, controlGeneration: 0 } as any, ME);
  expect(await read()).toBeNull();
  // The window gone past its grace (its command session closed, never back).
  await copy("cinque");
  w.service.presence(ME, true);
  w.service.presence(ME, false);
  await settle(80);
  expect(await read()).toBeNull();
  // A copy and, heard right after it, a state that ends the hold: not kept.
  w.say({ type: "browser.copied", pageId: "p1", text: "fretta", holder: held });
  w.say({ type: "browser.pageState", state: { ...page("p1", "c1"), holder: { kind: "agent" } } });
  await settle();
  expect(await read()).toBeNull();
  // The switch off, then on again: nothing kept; a copy said while off is not kept either.
  await copy("sei");
  await w.allow(false);
  w.say({ type: "browser.copied", pageId: "p1", text: "sette", holder: held });
  await settle();
  await w.allow(true);
  expect(await read()).toBeNull();
});

it("copies are bounded: at most BROWSER_COPIES_MAX texts and 4,000,000 characters together, the oldest going first", async () => {
  const w = await world();
  await w.allow(true);
  const count = BROWSER_COPIES_MAX + 8;
  for (let i = 0; i < count; i++) {
    w.pages.push(page(`q${i}`, "c1"));
    w.say({ type: "browser.pageState", state: { ...page(`q${i}`, "c1"), holder: { kind: "remote", ...ME } } });
  }
  await settle();
  for (let i = 0; i < count; i++) w.say({ type: "browser.copied", pageId: `q${i}`, text: `testo ${i}`, holder: { kind: "remote", ...ME } });
  await settle(40);
  const read = async (pageId: string) => ((await w.service.command({ method: "browser.clipboard", conversationId: "c1", pageId } as any, ME)) as { text: string | null }).text;
  expect(await read("q0")).toBeNull();
  expect(await read("q7")).toBeNull();
  expect(await read("q8")).toBe("testo 8");
  expect(await read(`q${count - 1}`)).toBe(`testo ${count - 1}`);
  // Five texts of a million characters: the four most recent stay.
  for (let i = 0; i < 5; i++) w.say({ type: "browser.copied", pageId: `q${i}`, text: String(i).repeat(1_000_000), holder: { kind: "remote", ...ME } });
  await settle(60);
  expect(await read("q0")).toBeNull();
  expect((await read("q1"))?.length).toBe(1_000_000);
  expect((await read("q4"))?.length).toBe(1_000_000);
  // The small ones older than them are gone first.
  expect(await read("q8")).toBeNull();
});

it("pictures: at most BROWSER_STREAMS_MAX at once, and each paired Computer its own share of them, one Computer's windows together", async () => {
  const w = await world();
  await w.allow(true);
  const open = await pictures(w);
  expect(BROWSER_STREAMS_PER_COMPUTER).toBeLessThan(BROWSER_STREAMS_MAX);
  const mine: Array<ReturnType<typeof channel>> = [];
  for (let i = 0; i < BROWSER_STREAMS_PER_COMPUTER; i++) mine.push(await open(i % 2 ? SIBLING : ME));
  expect(mine.every((c) => c.admitted())).toBe(true);
  // ME's Computer has its share, from either of its windows; another Computer still has its own.
  expect((await open(SIBLING)).text()).toMatch(/cadrega-page: busy/);
  const third = { computer: "C".repeat(43), window: "w-9" };
  const theirs: Array<ReturnType<typeof channel>> = [];
  for (let i = 0; i < BROWSER_STREAMS_MAX - BROWSER_STREAMS_PER_COMPUTER; i++) theirs.push(await open(OTHER));
  expect(theirs.every((c) => c.admitted())).toBe(true);
  // All of them taken: busy for anyone.
  expect((await open(third)).text()).toMatch(/cadrega-page: busy/);
  // One of ME's closed: ME's Computer may open one again.
  mine[0]!.socket.destroy();
  await settle();
  expect((await open(ME)).admitted()).toBe(true);
});

it("a window with no command session here: its take, its «Apri» and its streams start the grace's clock; its session arriving within the grace stops it", async () => {
  const resources = [{ id: "r1", conversationId: "c1", kind: "server", source: "agent", title: "vite", pid: 1, status: "running", startedAt: 0, ports: [5173] }] as EnvironmentSnapshot["resources"];
  const w = await world({ graceMs: 60, environment: { resources } });
  await w.allow(true);
  const open = await pictures(w);
  const ops = (who: { computer: string; window: string }) => w.asked.filter((op) => (op.op === "gone" || op.op === "back.window") && op.window === who.window).map((op) => op.op);
  // ME never opens the events stream: its take tells the helper it is gone (the hold's grace from now)...
  await w.service.command({ method: "browser.take", conversationId: "c1", pageId: "p1", pageLife: 1, controlGeneration: 0 } as any, ME);
  expect(ops(ME)).toEqual(["gone"]);
  // ... its picture meets the grace here, and so does its copy.
  const picture = await open(ME);
  expect(picture.admitted()).toBe(true);
  expect(ops(ME)).toEqual(["gone"]);
  await settle(100);
  expect(picture.socket.destroyed).toBe(true);
  // Past the grace, a new use starts a new clock: «Apri» (the tab made is held by the asker).
  await w.service.command({ method: "browser.openServer", conversationId: "c1", resourceId: "r1", port: 5173, requestId: "6a1f3c2e-8b7d-4e5f-9a0b-1c2d3e4f5a6b" } as any, ME);
  expect(ops(ME)).toEqual(["gone", "gone"]);
  // A window whose session is here: nothing of the kind.
  w.service.presence(OTHER, true);
  await w.service.command({ method: "browser.take", conversationId: "c1", pageId: "p1", pageLife: 1, controlGeneration: 0 } as any, OTHER);
  const theirs = await open(OTHER);
  await settle(100);
  expect(ops(OTHER)).toEqual([]);
  expect(theirs.socket.destroyed).toBe(false);
  // A window whose session comes just after its picture: the clock stops, the picture stays.
  const late = await open(SIBLING);
  w.service.presence(SIBLING, true);
  await settle(100);
  expect(ops(SIBLING)).toEqual(["gone", "back.window"]);
  expect(late.socket.destroyed).toBe(false);
});

it("no helper on the link: `unavailable`, said in time", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "browser-remote-"));
  cleanup.push(() => rm(dataDir, { recursive: true, force: true }));
  const service = new BrowserRemoteService({ dataDir, broadcast: () => {}, environment: async () => ({ resources: [] }), chatOffered: () => true });
  cleanup.push(() => service.close());
  await connectSettingsWriter(dataDir).patch({ browserFromOthers: true });
  await expect(service.command({ method: "browser.state", conversationId: "c1" } as any, ME)).rejects.toMatchObject({ code: "unavailable" });
});

it("server.ts: the windows' registry exists before the browser's service can publish, and before the storage opens", () => {
  // The service answers its first read of the switch, and hears this Computer's helper, while the
  // start is still awaiting the storage (a cold start takes seconds); what it says goes through
  // `clients`. Declared after `await startWithStorage`, that first push threw («Cannot access
  // 'clients' before initialization») and the start's guard ended the core with «Avvio non riuscito:
  // errore interno»: seen on 24 November in a window scene, at Studio's cold start.
  const server = readFileSync("packages/core/src/server.ts", "utf8");
  const at = (text: string) => {
    const index = server.indexOf(text);
    expect(index, text).toBeGreaterThan(0);
    expect(server.indexOf(text, index + 1), `${text} once`).toBe(-1);
    return index;
  };
  const registry = at("\nconst clients = new Map<");
  expect(registry).toBeLessThan(at("new BrowserRemoteService("));
  expect(registry).toBeLessThan(at("\nvoid browserRemote.switchChanged();"));
  expect(registry).toBeLessThan(at("\nawait startWithStorage("));
  // What the service's `broadcast` names besides the registry is a hoisted function.
  expect(server).toContain("\nfunction sendPush(client: LiveClient, actor: RequestActor, push: Push) {");
});


it("a remote chat disconnecting and reconnecting leaves a sleeping helper alone", async () => {
  const w = await world({ desktopUp: false });
  await w.allow(true);
  w.service.presence(ME, true);
  w.service.presence(ME, false);
  w.service.presence(ME, true);
  expect(w.asked).toEqual([]);
});

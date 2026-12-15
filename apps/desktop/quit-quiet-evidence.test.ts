import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {join} from "node:path";
import {mkdir,mkdtemp,writeFile,rename,rm,symlink} from "node:fs/promises";
import {readFileText,savedFileDigest} from "../../packages/workspace/src/files";
import { readFileSync } from "node:fs";
import { ipcMain } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { dialogs } from "./app-host";
import { EditorSeal } from "./editor-seal";
import { UnsavedFiles } from "./unsaved-files";
import { FileSession, readOnlyReason } from "../renderer/src/code/fileSession";

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return { ipcMain: new EventEmitter(), app: {}, session: {}, shell: {}, globalShortcut: {}, nativeImage: {}, systemPreferences: {} };
});
vi.mock("./remote", () => ({loadRemote: () => undefined}));
vi.mock("./app-host", () => ({ dialogs: { message: vi.fn() } }));

afterEach(() => {
  ipcMain.removeAllListeners();
  vi.unstubAllGlobals();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const name = "/fixture/same-path.txt";
const digest = (text: string) => "sha256:" + createHash("sha256").update(text).digest("hex");
const contents = (text: string) => ({ text, version: digest(text), size: text.length, binary: false, truncated: false, eol: "none" });
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
};

function fixture() {
  const page = Object.assign(new EventEmitter(), {id:9, isDestroyed: ():boolean => false, send: vi.fn()});
  const sibling = Object.assign(new EventEmitter(), {id:10, isDestroyed: ():boolean => false, send: vi.fn()});
  const host = {pages: () => [page,sibling], owns: (p:unknown) => p === page || p === sibling};
  const files = new UnsavedFiles(() => host as never);
  const inventory = vi.fn();
  files.onInventory = inventory;
  files.installIpc();
  return {page, sibling, host, files, inventory};
}

it("preserves a departed draft when a stale disk read of the same path answers after a newer read", async () => {
  vi.useFakeTimers();
  const {page,sibling,inventory} = fixture();
  const oldReply = deferred<ReturnType<typeof contents>>();
  let disk = "original";
  let readCount = 0;
  let change!: (notice: {paths:string[]}) => void;
  const request = vi.fn(async () => {
    readCount++;
    return readCount === 2 ? oldReply.promise : contents(disk);
  });
  const bridge = { saved: vi.fn((path:string, digest:string, owner:string, revision:number, source:string) =>
    ipcMain.emit("files.saved", {sender:sibling}, {kind:"saved", path, digest, owner, revision, source})) };
  vi.stubGlobal("window", {cadregaDesktop:{files:bridge}});
  const session = new FileSession({ request, watchFolder: (_:string, receive: typeof change) => { change = receive; return () => {}; } } as never,
    "/fixture", "same-path.txt");
  try {
    session.retain();
    await vi.advanceTimersByTimeAsync(0);
    expect(session.get().text).toBe("original");
    // The read takes these bytes from disk, but its response is delayed.
    disk = "draft";
    const oldContents = contents(disk);
    change({paths:["same-path.txt"]});
    expect(request).toHaveBeenCalledTimes(2);
    disk = "the newer disk bytes";
    ipcMain.emit("files.owner",{sender:page},"first",true,1);
    ipcMain.emit("files.unsaved",{sender:page},[name],[{owner:"first",revision:7,bytes:"draft"}]);
    change({paths:["same-path.txt"]});
    await vi.advanceTimersByTimeAsync(0);
    expect(session.get().text).toBe(disk);
    oldReply.resolve(oldContents);
    await vi.advanceTimersByTimeAsync(0);
    expect(session.get().text).toBe(disk); // FileSession rejects the old response for itself.
    expect(bridge.saved.mock.calls.map(([,version]) => version)).toEqual([digest("original"),digest(disk)]);
    page.isDestroyed = () => true;
    page.emit("destroyed");
    expect(inventory.mock.lastCall![0]).toEqual([
      expect.objectContaining({owner:"first",revision:7,path:name,status:"closed",closed:true}),
    ]);
  } finally {
    session.dispose();
  }
});

it.each([false,true])("lets an admitted helper write finish inside the quiet exit's eight-second budget (shell disconnect: %s)", async disconnect => {
  vi.useFakeTimers();
  const {page,host,files,inventory} = fixture();
  const editor = new EditorSeal();
  ipcMain.emit("files.owner",{sender:page},"editor",true,1);
  page.send.mockImplementation((event, ref, ticket) => {
    if (event !== "files.flush") return;
    const receipt = editor.seal(ticket);
    ipcMain.emit("files.sealed",{sender:page},ref,receipt);
    ipcMain.emit("files.flushed",{sender:page},ref,[],receipt,[],editor.admittedRevision());
  });
  files.awaitQuestion(11);
  const publish = deferred<void>();
  const diskWrite = vi.fn();
  const writing = files.writes.run(name, async admit => {
    admit();
    await publish.promise;
    diskWrite();
  });
  expect(files.writes.busy).toBe(true);
  const source = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
  const beforeQuit = source.match(/  app\.on\("before-quit", \(event\) => \{[\s\S]+?\n  \}\);/)![0];
  const app = Object.assign(new EventEmitter(), {quit:vi.fn(), exit:vi.fn()});
  const processExit = vi.fn();
  app.quit.mockImplementation(() => {
    const preventDefault = vi.fn();
    app.emit("before-quit", {preventDefault});
    if (!preventDefault.mock.calls.length) processExit();
  });
  const core = {connected:false};
  const helper = {requestQuit:vi.fn()};
  new Function("app","unsaved","host","helper","core",
    "let quitting = false; const forked = undefined; const cleanup = async () => {};\n" + beforeQuit
  )(app,files,host,helper,core);
  app.quit();
  if (disconnect) {
    files.shellDisconnected();
    files.ending = true; // The socket-close handler also calls app.quit().
    app.quit();
  }
  try {
    await vi.advanceTimersByTimeAsync(2000);
    expect(inventory.mock.calls.some(([entries]) => entries.some((entry:{path:string}) => entry.path === name))).toBe(true);
    expect(processExit).not.toHaveBeenCalled();
    expect(app.exit).not.toHaveBeenCalled();
    expect(dialogs.message).not.toHaveBeenCalled();
  } finally {
    publish.resolve();
    await writing;
  }
  await vi.advanceTimersByTimeAsync(5000);
  expect(diskWrite).toHaveBeenCalledOnce();
  expect(processExit).toHaveBeenCalledOnce();
});

it.each(["chooser","permission","filesystem"] as const)("quiet exit accounts for an unanswered %s at the filesystem boundary", async phase => {
  vi.useFakeTimers();
  const {files,inventory} = fixture();
  const resume = deferred<void>();
  const release = files.writes.run(name, async (admit,rename,check) => {
    if (phase !== "chooser") rename("/fixture/destination");
    check();
    if (phase === "filesystem") admit();
    await resume.promise;
  });
  files.awaitQuestion(11);
  let ended = false;
  const finish = files.settle("helper-exit").then(() => { ended = true; });
  await vi.advanceTimersByTimeAsync(0);
  expect(ended).toBe(phase !== "filesystem");
  if (phase === "filesystem") {
    await vi.advanceTimersByTimeAsync(7999);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
  }
  await finish;
  expect(inventory.mock.lastCall![0]).toMatchObject([{path:phase === "chooser" ? name : "/fixture/destination",status:"unconfirmed"}]);
  expect(dialogs.message).not.toHaveBeenCalled();
  resume.resolve();
  await release;
});

it("an owner's acknowledgement applies only to its named revision, including on a shared page", () => {
  const {page,inventory} = fixture();
  const send = (owner:string,revision:number,source = "write") => ipcMain.emit("files.saved",{sender:page},
    {kind:"saved",path:name,owner,revision,source,digest:digest("same")});
  ipcMain.emit("files.unsaved",{sender:page},[name,name],[
    {owner:"one",revision:3,bytes:"same"}, {owner:"two",revision:3,bytes:"same"},
  ]);
  send("two",2);
  send("two",3,"read");
  send("one",3);
  page.isDestroyed = () => true;
  page.emit("destroyed");
  expect(inventory.mock.lastCall![0]).toMatchObject([{owner:"two",revision:3,path:name,closed:true}]);
});

it("reads the departed paths of a displaced helper before the replacement opens any page", async () => {
  vi.useFakeTimers();
  const { ShellHost } = await import("./shell-host");
  const files = new UnsavedFiles(() => undefined);
  const replacement = new ShellHost("fixture-preload", async () => true, undefined, files);
  // The native peer sends core.ready and immediately replays the quit on its new socket.
  const peer = replacement as unknown as {receive(line:string):void; say:ReturnType<typeof vi.fn>};
  peer.say = vi.fn();
  const fetchVersion = vi.fn(async () => Response.json({result:digest("draft")}));
  vi.stubGlobal("fetch", fetchVersion);
  peer.receive(JSON.stringify({type:"core.ready", url:"http://fixture.test/", token:"fixture", link:{path:"/fixture/link",token:"fixture-link"}}));
  peer.receive(JSON.stringify({type:"quit", attemptId:24, mode:"ordinary", durationMs:15000, decisionMs:10500, checkKey:"fixture:24", checkPaths:[{cwd:"/fixture", path:"same-path.txt"}]}));
  await vi.advanceTimersByTimeAsync(0);
  expect(fetchVersion).toHaveBeenCalledWith(new URL("http://fixture.test/rpc"), expect.objectContaining({
    method:"POST", headers:{authorization:"Bearer fixture","content-type":"application/json"},
    body:JSON.stringify({method:"files.savedDigest",cwd:"/fixture",path:"same-path.txt",checkKey:"fixture:24"}),
  }));
  const messages = peer.say.mock.calls.map(([message]) => message);
  const evidence = messages.findIndex(message => message.evidence?.kind === "checked");
  expect(evidence).toBeGreaterThanOrEqual(0);
  expect(messages[evidence].evidence).toEqual({kind:"checked",attemptId:24,path:name,digest:{file:{cwd:"/fixture",path:"same-path.txt"},value:digest("draft")},entries:[]});
  expect(messages.findIndex(message => message.state === "allow")).toBeGreaterThan(evidence);
  peer.receive(JSON.stringify({type:"quit",attemptId:24,mode:"ordinary",durationMs:0,release:true}));
});

it.each(["file", "symlink", "linked-parent", "cr-only"] as const)("requires matching bytes at the saved file itself during a fresh check (%s)", async kind => {
  const {files,page} = fixture();
  const folder = await mkdtemp(join(process.cwd(), ".test-quit-file-identity-"));
  const workspace = join(folder,"workspace");
  const parent = join(workspace,"src");
  const draft = join(parent, "draft.txt");
  const bytes = kind === "cr-only" ? "one\rtwo\r" : "the departed revision";
  try {
    await mkdir(parent,{recursive:true});
    await writeFile(draft,"the bytes originally on disk");
    ipcMain.emit("files.owner",{sender:page},"file",true,1);
    ipcMain.emit("files.unsaved",{sender:page},[draft],[{owner:"file",revision:7,bytes,file:{cwd:workspace,path:"src/draft.txt"}}]);
    page.isDestroyed = () => true;
    page.emit("destroyed");

    if (kind === "file" || kind === "cr-only") await writeFile(draft,bytes);
    else if (kind === "symlink") {
      await rename(draft,join(parent,"old-draft.txt"));
      await writeFile(join(parent,"different-file.txt"),bytes);
      await symlink("different-file.txt", draft);
    } else {
      const outside = join(folder,"outside");
      await mkdir(outside);
      await writeFile(join(outside,"draft.txt"),bytes);
      await rename(parent,join(workspace,"old-src"));
      await symlink(outside,parent);
      await expect(readFileText(workspace,"src/draft.txt")).rejects.toThrow("outside the chat");
    }
    // Same RPC payload the real workspace returns, with actual synthetic files.
    const fetchVersion = vi.fn(async (_:URL, options:RequestInit) => {
      const {method,cwd,path} = JSON.parse(String(options.body));
      expect({method,cwd,path}).toEqual({method:"files.savedDigest",cwd:workspace,path:"src/draft.txt"});
      try { return Response.json({result:await savedFileDigest(cwd,path)}); }
      catch { return Response.json({error:"unreadable"},{status:400}); }
    });
    vi.stubGlobal("fetch", fetchVersion);
    files.connectCore({url:"http://fixture.test/",token:"fixture"});
    const report = vi.fn();
    try {
      await files.preflight({type:"quit",attemptId:11,mode:"force-seal",decisionMs:3000,durationMs:5000}, report);
      expect(fetchVersion).toHaveBeenCalledOnce();
      expect(report.mock.lastCall![0]).toMatchObject({
        state:"allow",
        confirmed:true,
        entries:kind === "file" ? [] : [{owner:"file",revision:7,path:draft,status:"closed",closed:true}],
      });
    } finally {
      await files.preflight({type:"quit",attemptId:11,mode:"force-seal",durationMs:0,release:true}, report);
    }
  } finally {
    await rm(folder,{recursive:true,force:true});
  }
});

it("checks at most two paths at once and checks each once across a retry", async () => {
  const {files,page} = fixture();
  const paths = ["a","b","c","d"].map(path => ({cwd:"/fixture",path}));
  ipcMain.emit("files.unsaved",{sender:page},paths.map(f => "/fixture/"+f.path),
    paths.map(file => ({owner:file.path,revision:7,bytes:"draft",file})));
  page.isDestroyed = () => true;
  page.emit("destroyed");
  const first = deferred<void>();
  let active = 0, high = 0;
  const read = vi.fn(async () => {
    high = Math.max(high,++active);
    await first.promise;
    active--;
    return null;
  });
  files.readVersion = read;
  vi.mocked(dialogs.message).mockResolvedValueOnce({response:2,checkboxChecked:false})
    .mockResolvedValueOnce({response:0,checkboxChecked:false});
  const report = vi.fn();
  const result = files.preflight({type:"quit",attemptId:12,mode:"ordinary",durationMs:5000},report);
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  first.resolve();
  await result;
  expect(high).toBe(2);
  expect(read.mock.calls).toHaveLength(4);
  expect(dialogs.message).toHaveBeenCalledTimes(2);
  expect(report.mock.lastCall![0]).toMatchObject({state:"cancel",files:paths.map(f => "/fixture/"+f.path)});
});

it("refuses quit evidence for a legacy CR-only file that File considers read-only", async () => {
  const root = await mkdtemp(join(process.cwd(),".test-quit-cr-file-"));
  try {
    await writeFile(join(root,"draft.txt"),"one\rtwo\r");
    expect(readOnlyReason(await readFileText(root,"draft.txt"))).toBe("eol");
    expect(await savedFileDigest(root,"draft.txt")).toBeNull();
  } finally {
    await rm(root,{recursive:true,force:true});
  }
});

it.each(["opened","cancelled"] as const)("commits a clean quit immediately while an in-flight page opening is %s", async outcome => {
  vi.useFakeTimers();
  const {ShellHost} = await import("./shell-host");
  const {page,files} = fixture();
  const helper = new ShellHost("fixture-preload",async () => true,undefined,files);
  const peer = helper as unknown as {
    receive(line:string):void; say:ReturnType<typeof vi.fn>; openPage:ReturnType<typeof vi.fn>;
    surfaces:Map<string,{id:string;kind:"page";contents:typeof page}>;
  };
  const queued = deferred<void>();
  const id = "late#3";
  peer.say = vi.fn();
  peer.openPage = vi.fn(async () => {
    await queued.promise;
    if (outcome === "opened") peer.surfaces.set(id,{id,kind:"page",contents:page});
  });
  try {
    peer.receive(JSON.stringify({type:"surface.open",id,epoch:0,
      width:200,height:100,query:{surface:"tab",tab:"tab",conversation:"conv"}}));
    peer.receive(JSON.stringify({type:"quit",attemptId:14,mode:"ordinary",durationMs:15000,decisionMs:10500}));
    await vi.advanceTimersByTimeAsync(0);
    expect(peer.openPage).toHaveBeenCalledOnce();
    const allows = () => peer.say.mock.calls.map(([message]) => message)
      .filter(message => message.type === "quit.state" && message.state === "allow");
    expect(allows()).toEqual([expect.objectContaining({attemptId:14,entries:[],pages:[]})]);
    queued.resolve();
    await vi.advanceTimersByTimeAsync(10);
    expect(peer.surfaces.has(id)).toBe(outcome === "opened");
    peer.receive(JSON.stringify({type:"quit.commit",attemptId:14}));
    await vi.advanceTimersByTimeAsync(0);
    expect(peer.say).toHaveBeenCalledWith({type:"quit.committed",attemptId:14,accepted:true,entries:[]});
    expect(allows()).toHaveLength(1);
    if (outcome === "opened") {
      const registration = {sender:page, returnValue:null};
      ipcMain.emit("files.owner", registration, "later-document", true, 1);
      expect(registration.returnValue).toMatchObject({attemptId:14,mode:"ordinary",durationMs:15000});
      expect(peer.say).toHaveBeenCalledWith(expect.objectContaining({
        type:"quit.inventory", pages:[expect.objectContaining({owner:"page"})],
      }));
    }
  } finally {
    queued.resolve();
    peer.receive(JSON.stringify({type:"quit",attemptId:14,mode:"ordinary",durationMs:0,release:true}));
    await vi.advanceTimersByTimeAsync(0);
  }
});

it("preserves the committed ordinary editing seal while shell disconnect starts helper teardown", async () => {
  vi.useFakeTimers();
  const {page,sibling,files} = fixture();
  const editor = new EditorSeal();
  const lateEditor = new EditorSeal();
  ipcMain.emit("files.owner",{sender:page},"editor",true,1);
  page.send.mockImplementation((event,ref,ticket) => {
    if (event === "files.release") { editor.release(ref); return; }
    if (event !== "files.flush") return;
    const seal = editor.seal(ticket);
    ipcMain.emit("files.sealed",{sender:page},ref,seal);
    ipcMain.emit("files.flushed",{sender:page},ref,[],seal,[],editor.admittedRevision());
  });
  await files.preflight({type:"quit",attemptId:14,mode:"ordinary",durationMs:15000,decisionMs:10500}, vi.fn());
  expect(files.committed(14)).toMatchObject({accepted:true});
  expect(editor.admit()).toBe(false);

  // Shell Drop signals teardown by closing the socket. Its close callback
  // requests Electron quit, which may defer cleanup.
  files.shellDisconnected();
  files.ending = true;
  const registration = {sender:sibling,returnValue:null as unknown};
  ipcMain.emit("files.owner",registration,"late-editor",true,1);
  if (registration.returnValue && typeof registration.returnValue === "object") {
    lateEditor.seal(registration.returnValue as Parameters<EditorSeal["seal"]>[0]);
  }
  expect({existingEdit:editor.admit(),newEdit:lateEditor.admit()}).toEqual({existingEdit:false,newEdit:false});
});

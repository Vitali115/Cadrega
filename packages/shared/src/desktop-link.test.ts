import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { createConnection } from "node:net";
import { createInterface } from "node:readline";
import { CoreLink, SocketLink } from "./desktop-link";
import { walletDesktopBridge } from "../../core/src/wallet/seal";

// A short folder: a Unix socket's path is at most 104 bytes on macOS.
const folders: string[] = [];
const links: SocketLink[] = [];
async function listen(wait = 300) {
  const folder = mkdtempSync("/tmp/cadrega-link-");
  folders.push(folder);
  const link = await SocketLink.listen(join(folder, "core.sock"), { wait });
  links.push(link);
  return link;
}
afterEach(async () => {
  await Promise.all(links.splice(0).map((link) => link.close()));
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A desktop as the helper is: connected with a token, answering what it is asked. */
async function desktop(link: SocketLink, answer: (message: any, reply: (message: object) => void) => void = () => {}, token = link.token) {
  const core = await CoreLink.connect(link.path, token);
  const heard: any[] = [];
  core.on("message", (message) => {
    heard.push(message);
    answer(message, (reply) => core.send(reply));
  });
  const gone = new Promise<void>((resolve) => core.once("exit", () => resolve()));
  return { core, heard, gone };
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (test: () => boolean, ms = 2000) => {
  const deadline = Date.now() + ms;
  while (!test()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await wait(5);
  }
};

it("lets in a desktop with the token, greets it, and carries messages both ways", async () => {
  const link = await listen();
  expect(statSync(link.path).mode & 0o777).toBe(0o600);
  link.greet({ type: "ready", url: "http://127.0.0.1:1", token: "t" });
  const heard: any[] = [];
  link.onMessage((message) => heard.push(message));
  const { core, heard: told } = await desktop(link);
  await link.whenUp();
  expect([link.up, link.generation]).toEqual([true, 1]);
  await until(() => told.length > 0);
  expect(told[0]).toEqual({ type: "ready", url: "http://127.0.0.1:1", token: "t" });
  core.send({ type: "wallet.reply", id: "1" });
  await until(() => heard.length > 0);
  expect(heard).toEqual([{ type: "wallet.reply", id: "1" }]);
  await link.send({ type: "wallet.request", id: "2" });
  await until(() => told.length > 1);
  expect(told[1]).toEqual({ type: "wallet.request", id: "2" });
});

it("closes on a desktop without the token, and stays down", async () => {
  const link = await listen();
  const { gone } = await desktop(link, undefined, "0".repeat(64));
  await gone;
  expect(link.up).toBe(false);
  expect(link.generation).toBe(0);
});

it("holds a message while no desktop is there, delivers it to the one that comes, and fails it past the wait", async () => {
  const link = await listen(400);
  const held = link.send({ type: "canvas.preview.request", id: "a" });
  await wait(100);
  const first = await desktop(link);
  await held;
  await until(() => first.heard.length > 0);
  expect(first.heard[0]).toEqual({ type: "canvas.preview.request", id: "a" });
  let downs = 0;
  link.onDown(() => downs++);
  first.core.close();
  await until(() => !link.up);
  expect(downs).toBe(1);
  // A hint is dropped rather than held.
  link.post({ type: "browser.activity", runId: "r", state: "idle" });
  const started = Date.now();
  await expect(link.send({ type: "canvas.preview.request", id: "b" })).rejects.toThrow("did not come back in time");
  expect(Date.now() - started).toBeGreaterThanOrEqual(380);
});

it("fails a request its desktop had when it went; one asked meanwhile waits for the next desktop", async () => {
  const link = await listen(2000);
  const wallet = walletDesktopBridge(link);
  // The first desktop answers whether there is a secret store, and never seals.
  const first = await desktop(link, (message, reply) => {
    if (message.type === "wallet.request" && message.operation === "available") reply({ type: "wallet.reply", id: message.id, result: true });
  });
  await link.whenUp();
  expect(await wallet.sealer.available()).toBe(true);
  const sealing = wallet.sealer.seal("secret");
  await until(() => first.heard.some((m) => m.operation === "seal"));
  first.core.close();
  await expect(sealing).rejects.toThrow("Desktop disconnected");
  // Asked while no desktop is there: it goes to the next one, which answers.
  const unsealing = wallet.sealer.unseal("sealed");
  await wait(150);
  await desktop(link, (message, reply) => {
    if (message.type === "wallet.request") reply({ type: "wallet.reply", id: message.id, result: `opened ${message.value}` });
  });
  await expect(unsealing).resolves.toBe("opened sealed");
  expect(link.generation).toBe(2);
});

it("lets a new desktop take the place of the one before, and hears only it", async () => {
  const link = await listen();
  const heard: any[] = [];
  link.onMessage((message) => heard.push(message));
  const first = await desktop(link);
  await link.whenUp();
  const second = await desktop(link);
  await first.gone;
  expect(link.generation).toBe(2);
  expect(link.up).toBe(true);
  second.core.send({ type: "from", who: "second" });
  await until(() => heard.length > 0);
  expect(heard).toEqual([{ type: "from", who: "second" }]);
});

it("says when the desktop has left, for a core waiting on it to go first", async () => {
  const link = await listen();
  const { core } = await desktop(link);
  await link.whenUp();
  let left = false;
  const leaving = link.whenDown(5000).then(() => (left = true));
  await wait(50);
  expect(left).toBe(false);
  core.close();
  await leaving;
  expect(link.up).toBe(false);
});

it("drops what is sent between its own end and the socket's close, and says it to the callback", async () => {
  const link = await listen();
  const { core, gone } = await desktop(link);
  await link.whenUp();
  const failed = vi.spyOn(console, "error");
  const uncaught = vi.fn();
  process.on("uncaughtException", uncaught);
  try {
    // The helper quitting: its end of the link closed, a reply still on its way out.
    core.close();
    expect(core.connected).toBe(true);
    const told: (Error | null)[] = [];
    expect(core.send({ type: "browser.reply", id: "late" }, (error) => told.push(error))).toBe(false);
    expect(told.map((error) => error?.message)).toEqual(["The core link is closed"]);
    core.close();
    await gone;
    await wait(20);
    expect(uncaught).not.toHaveBeenCalled();
    expect(failed.mock.calls.filter(([first]) => first === "Core link failed")).toEqual([]);
  } finally {
    process.off("uncaughtException", uncaught);
    failed.mockRestore();
  }
});

it("wakes the authenticated shell for waiting bridge calls without treating it as a desktop", async () => {
  const link = await listen(2000);
  const control = createConnection(link.path);
  try {
    const lines: unknown[] = [];
    createInterface({input: control}).on("line", line => lines.push(JSON.parse(line)));
    control.write(JSON.stringify({type: "link.supervise", token: link.token}) + "\n");
    link.greet({type: "ready", token: "core credential"});
    link.post({type: "hint"});
    const requests = [link.send({type: "one"}), link.send({type: "two"})];
    await until(() => lines.length > 0);
    expect(lines).toEqual([{type: "link.demand"}]);
    expect(link.up).toBe(false);
    expect(link.generation).toBe(0);
    const received = await desktop(link);
    await Promise.all(requests);
    await until(() => received.heard.length === 3);
    expect(received.heard.map(m => m.type)).toEqual(["ready", "one", "two"]);
    expect(lines).toEqual([{type: "link.demand"}]);
  } finally {
    control.destroy();
  }
});

it("authenticates the wallet separately and wakes only for legacy ciphertext and web requests", async () => {
  const link = await listen(2000);
  const wallet = walletDesktopBridge(link, link.wallet);
  const bad = createConnection(link.path);
  const denied = new Promise(resolve => bad.once("close", resolve));
  bad.write(JSON.stringify({ type: "link.wallet", token: "0".repeat(64) }) + "\n");
  await denied;
  expect(link.walletUp).toBe(false);

  const native = createConnection(link.path);
  const supervisor = createConnection(link.path);
  const demands: unknown[] = [], nativeCalls: string[] = [];
  createInterface({ input: supervisor }).on("line", line => demands.push(JSON.parse(line)));
  supervisor.write(JSON.stringify({ type: "link.supervise", token: link.token }) + "\n");
  createInterface({ input: native }).on("line", line => {
    const msg = JSON.parse(line);
    nativeCalls.push(msg.operation);
    const result = ({ available: true, seal: "v2-native:envelope", unseal: "plaintext", open: null })[msg.operation as string];
    native.write(JSON.stringify({ type: "wallet.reply", id: msg.id, result }) + "\n");
  });
  const first = wallet.sealer.available();
  native.write(JSON.stringify({ type: "link.wallet", token: link.token }) + "\n");
  try {
    expect(await first).toBe(true);
    const sealed = await wallet.sealer.seal("plaintext");
    expect(sealed).toMatch(/^v2-native:/);
    expect(await wallet.sealer.unseal(sealed)).toBe("plaintext");
    await wallet.open("https://example.test");
    expect(nativeCalls).toEqual(["available", "seal", "unseal", "open"]);
    expect([link.up, link.generation, demands]).toEqual([false, 0, []]);
    const legacy = wallet.sealer.unseal("bGVnYWN5");
    await until(() => demands.length === 1);
    expect(demands[0]).toEqual({ type: "link.demand" });
    const electron = await desktop(link, (msg, reply) => reply({ type: "wallet.reply", id: msg.id, result: "legacy value" }));
    expect(await legacy).toBe("legacy value");
    await wallet.checkPage({ url: "about:blank", hosts: [], checks: [] });
    await wallet.prepareView({ partition: "p", core: "c", hosts: [], peers: false });
    await wallet.revokePeers("p");
    expect(electron.heard.map(m => m.operation)).toEqual(["unseal", "check", "view", "revoke"]);
    // Even a forked desktop can never be given a native envelope.
    await expect(walletDesktopBridge(link).sealer.unseal(sealed)).rejects.toThrow("native Wallet");
    expect(electron.heard).toHaveLength(4);
  } finally {
    native.destroy();
    supervisor.destroy();
  }
});

it("a replacement shell fails only the displaced wallet's requests", async () => {
  const link = await listen();
  const old = createConnection(link.path), next = createConnection(link.path);
  const oldFrames: any[] = [];
  createInterface({ input: old }).on("line", line => oldFrames.push(JSON.parse(line)));
  const hello = JSON.stringify({ type: "link.wallet", token: link.token }) + "\n";
  const wallet = walletDesktopBridge(link, link.wallet);
  try {
    old.write(hello);
    const pending = wallet.sealer.seal("secret");
    await until(() => oldFrames.length > 0);
    const helper = await desktop(link);
    await link.whenUp();
    helper.core.send({ type: "wallet.reply", id: oldFrames[0].id, result: "wrong socket" });
    const displaced = expect(pending).rejects.toThrow("disconnected");
    createInterface({ input: next }).on("line", line => {
      const { id } = JSON.parse(line);
      next.write(JSON.stringify({ type: "wallet.reply", id, result: true }) + "\n");
    });
    next.write(hello);
    await displaced;
    await until(() => oldFrames.length === 2);
    expect(oldFrames[1]).toEqual({ type: "link.wallet.replaced" });
    expect(await wallet.sealer.available()).toBe(true);
    expect(link.generation).toBe(1);
    expect(helper.heard).toEqual([]);
  } finally { old.destroy(); next.destroy(); }
});

it("drains in wire order and wakes a new generation for a waiting wallet call", async () => {
  const link = await listen(2000);
  const control = createConnection(link.path);
  const lines: string[] = [];
  createInterface({input: control}).on("line", line => lines.push(JSON.parse(line).type));
  control.write(JSON.stringify({type: "link.supervise", token: link.token}) + "\n");
  try {
    const wallet = walletDesktopBridge(link);
    const echo = (message: any, reply: (message: object) => void) =>
      reply({type: "wallet.reply", id: message.id, result: message.value});
    const old = await desktop(link, echo);
    await link.whenUp();
    const first = wallet.sealer.unseal("before");
    expect(await old.core.drain()).toBe(true);
    expect(await first).toBe("before");
    expect(link.up).toBe(false);
    const next = wallet.sealer.unseal("after");
    await until(() => lines.includes("link.demand"));
    old.core.close();
    await old.gone;
    const fresh = await desktop(link, echo);
    expect(await next).toBe("after");
    expect(fresh.heard.map(m => m.value)).toEqual(["after"]);
    expect(old.heard.map(m => m.value)).toEqual(["before"]);
  } finally { control.destroy(); }
});

it("resuming a refused drain serves queued requests on the same connection", async () => {
  const link = await listen();
  const helper = await desktop(link);
  await link.whenUp();
  expect(await helper.core.drain()).toBe(true);
  const held = link.send({type: "test"});
  helper.core.resume();
  await held;
  await until(() => helper.heard.length === 1);
  expect(link.generation).toBe(1);
});

it("routes pending demand to the surviving registered shell", async () => {
  const link = await listen(2000);
  const register = async () => {
    const socket = createConnection(link.path), frames: string[] = [];
    createInterface({input: socket}).on("line", line => frames.push(JSON.parse(line).type));
    socket.write(JSON.stringify({type: "link.supervise", token: link.token, ack: true}) + "\n");
    await until(() => frames.includes("link.supervised"));
    return {socket, frames};
  };
  const old = await register(), current = await register();
  try {
    const waiting = link.whenUp();
    await until(() => current.frames.includes("link.demand"));
    expect(old.frames).toEqual(["link.supervised"]);
    current.socket.destroy();
    await until(() => old.frames.includes("link.demand"));
    await desktop(link);
    await waiting;
  } finally { old.socket.destroy(); current.socket.destroy(); }
});

import { once } from "node:events";
import { chmod, lstat, mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { admitCheckPromptData, nativeInteraction } from "./check-shield";

vi.mock("electron", () => ({}));

it("does not consult the check presenter in the owner's lane", async () => {
  const key = Symbol.for("cadrega.repository-check-shield");
  const previous = Object.getOwnPropertyDescriptor(globalThis, key);
  Reflect.deleteProperty(globalThis, key);
  try {
    const present = vi.fn(async () => ({ response: 0, checkboxChecked: false }));
    // If the check path is reached it reads the request immediately.
    const forbidden = new Proxy({}, { get() { throw new Error("owner consulted the check prompt"); } });
    expect(await nativeInteraction(present, "show a discard sheet", forbidden as never)).toEqual({ response: 0, checkboxChecked: false });
    expect(present).toHaveBeenCalledOnce();
  } finally {
    if (previous) Object.defineProperty(globalThis, key, previous);
  }
});

it("delivers a logical discard response without invoking the native presenter", async () => {
  const key = Symbol.for("cadrega.repository-check-shield");
  const previous = Object.getOwnPropertyDescriptor(globalThis, key);
  const data = await realpath(await mkdtemp(join(tmpdir(), "check-discard-")));
  const socket = join(data, ".prompt.sock");
  const requests: unknown[] = [];
  const server = createServer((client) => {
    client.once("data", (request) => {
      requests.push(JSON.parse(request.toString()));
      client.end("2\n");
    });
  });
  const prompt = { source: "helper" as const, level: "warning", title: "Chiudere la scheda?", detail: "note.txt", buttons: [
    { label: "Annulla", default: true, focus: false, cancel: true },
    { label: "Chiudi senza salvare", default: false, focus: false, cancel: false },
    { label: "Riprova il salvataggio", default: false, focus: true, cancel: false },
  ] };
  try {
    const listening = once(server, "listening");
    server.listen(socket);
    await listening;
    await chmod(socket, 0o600);
    const { dev, ino } = await lstat(data, { bigint: true });
    Object.defineProperty(globalThis, key, { value: {}, configurable: true });
    admitCheckPromptData(JSON.stringify({ path: data, dev: String(dev), ino: String(ino) }));
    const present = vi.fn(async () => ({ response: 0, checkboxChecked: false }));
    expect(await nativeInteraction(present, "show a discard sheet", prompt)).toEqual({ response: 2, checkboxChecked: false });
    expect(requests).toEqual([prompt]);
    expect(present).not.toHaveBeenCalled();
  } finally {
    if (previous) Object.defineProperty(globalThis, key, previous);
    else Reflect.deleteProperty(globalThis, key);
    if (server.listening) await new Promise<void>((done) => server.close(() => done()));
    await rm(data, { recursive: true, force: true });
  }
});

import { EventEmitter } from "node:events";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  clientReadyOf,
  computerKeyOf,
  computerPlaces,
  connectClientArguments,
  readClientReady,
  shellRefusedHere,
  standaloneComputerFolders,
  standaloneComputerLaunch,
  standaloneDesktop,
} from "./standalone";

const key = Buffer.alloc(32, 9).toString("base64url");
const dashKey = "-" + key.slice(1);
const PREFIX = "cadrega-core-ready ";

describe("the standalone desktop's admission", () => {
  it("is standalone only off macOS and with no shell named", () => {
    expect(standaloneDesktop("linux", undefined)).toBe(true);
    expect(standaloneDesktop("win32", undefined)).toBe(true);
    expect(standaloneDesktop("linux", "")).toBe(true);
    // macOS never: its repository desktop still needs its admitted shell, as it always did.
    expect(standaloneDesktop("darwin", undefined)).toBe(false);
    expect(standaloneDesktop("darwin", "/tmp/shell.sock")).toBe(false);
    expect(standaloneDesktop("linux", "/tmp/shell.sock")).toBe(false);
  });

  it("refuses a shell's socket off macOS in words, and says nothing on macOS", () => {
    expect(shellRefusedHere("linux", "/tmp/shell.sock")).toMatch(/only on macOS.*linux/);
    expect(shellRefusedHere("win32", "\\\\.\\pipe\\shell")).toMatch(/win32/);
    expect(shellRefusedHere("linux", undefined)).toBeUndefined();
    expect(shellRefusedHere("darwin", "/tmp/shell.sock")).toBeUndefined();
  });
});

describe("a standalone window on another Computer", () => {
  it("reads its key from --computer=<key> or --computer <key>, a key that starts with «-» too", () => {
    expect(computerKeyOf(["electron", ".", `--computer=${key}`])).toBe(key);
    expect(computerKeyOf(["electron", ".", "--computer", key])).toBe(key);
    expect(computerKeyOf(["electron", `--computer=${dashKey}`])).toBe(dashKey);
    expect(computerKeyOf(["electron", "."])).toBeUndefined();
    for (const bad of [["--computer"], ["--computer=short"], ["--computer", "../x"], [`--computer=${key}/`]]) expect(computerKeyOf(["electron", ...bad])).toBeNull();
  });

  it("is started as this same Electron with its folder and pairing named, the app's folder first from a repository", () => {
    const data = join("/data", "Cadrega 3");
    const packaged = standaloneComputerLaunch({ execPath: "/opt/Cadrega/cadrega", data, key });
    expect(packaged.command).toBe("/opt/Cadrega/cadrega");
    expect(packaged.args).toEqual([`--computer=${key}`]);
    expect(packaged.env).toEqual({ CADREGA_DATA_DIR: join(data, "computers", key), CADREGA_COMPUTER: join(data, "connect", "computers", `${key}.json`) });
    const repository = standaloneComputerLaunch({ execPath: "/repo/node_modules/electron/dist/electron", appPath: "/repo", data, key });
    expect(repository.args).toEqual(["/repo", `--computer=${key}`]);
    expect(() => standaloneComputerLaunch({ execPath: "x", data, key: "../../etc" })).toThrow();
  });

  it("takes only its own folder and pairing, of one data folder", () => {
    const data = join("/data", "Cadrega 3");
    const { folder, pairing } = computerPlaces(data, key);
    expect(standaloneComputerFolders(key, folder, pairing)).toEqual({ data, folder, pairing });
    expect(() => standaloneComputerFolders(key, folder, undefined)).toThrow(/its own folder and pairing/);
    expect(() => standaloneComputerFolders(key, join(data, "elsewhere", key), pairing)).toThrow();
    expect(() => standaloneComputerFolders(key, folder, join("/other", "connect", "computers", `${key}.json`))).toThrow();
    const other = Buffer.alloc(32, 1).toString("base64url");
    expect(() => standaloneComputerFolders(key, computerPlaces(data, other).folder, pairing)).toThrow();
  });

  it("starts its Connect client on the pairing, on its stdin's life line", () => {
    expect(connectClientArguments("/d/connect/computers/k.json")).toEqual(["client", "--computer", "/d/connect/computers/k.json", "--until-stdin-ends"]);
  });

  it("reads the client's ready line in exactly its form", () => {
    const ready = { url: "http://127.0.0.1:4100", token: "secret", link: { path: "/tmp/cadrega-connect-1.sock", token: "link" } };
    expect(clientReadyOf(PREFIX + JSON.stringify(ready), PREFIX)).toEqual(ready);
    expect(clientReadyOf(PREFIX + JSON.stringify({ ...ready, extra: 1 }), PREFIX)).toEqual(ready);
    expect(clientReadyOf("connect-door {}", PREFIX)).toBeUndefined();
    expect(clientReadyOf(PREFIX + "{not json", PREFIX)).toBeUndefined();
    expect(clientReadyOf(PREFIX + JSON.stringify({ ...ready, url: "http://example.com:1" }), PREFIX)).toBeUndefined();
    expect(clientReadyOf(PREFIX + JSON.stringify({ ...ready, token: "" }), PREFIX)).toBeUndefined();
    expect(clientReadyOf(PREFIX + JSON.stringify({ ...ready, link: { path: "/x" } }), PREFIX)).toBeUndefined();
  });

  const client = () => Object.assign(new EventEmitter(), { stdout: new PassThrough() });

  it("waits for the ready line past other lines, and refuses a client that ends, fails or stays silent", async () => {
    const ready = { url: "http://127.0.0.1:4100", token: "secret", link: { path: "/tmp/x.sock", token: "link" } };
    const good = client();
    const reading = readClientReady(good, PREFIX);
    good.stdout.write("something else\n");
    good.stdout.write(PREFIX + JSON.stringify(ready) + "\n");
    await expect(reading).resolves.toEqual(ready);

    const ended = client();
    const endedReading = readClientReady(ended, PREFIX);
    ended.emit("exit", 1, null);
    await expect(endedReading).rejects.toThrow(/ended before it was ready \(1\)/);

    const failed = client();
    const failedReading = readClientReady(failed, PREFIX);
    failed.emit("error", Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }));
    await expect(failedReading).rejects.toThrow(/did not start \(ENOENT\)/);

    await expect(readClientReady(client(), PREFIX, 20)).rejects.toThrow(/did not say it was ready/);
    await expect(readClientReady(Object.assign(new EventEmitter(), { stdout: null }), PREFIX)).rejects.toThrow(/no stdout/);
  });
});

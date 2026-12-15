import { closeSync, constants, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pairingIncarnation, servedPairings, type PairingFiles } from "./broker";
import { localSocket, pipeNameFor, socketIsFile } from "../../shared/src/local-socket";

/**
 * The broker's reading of a pairing's file on every platform (broker.ts `pairingIncarnation`):
 * macOS and Linux exactly as always (`O_RDONLY | O_NOFOLLOW`, the descriptor's stat), Windows by
 * the name first (`lstat`: a link, a junction, a folder refused before any open), then the
 * descriptor, which must be the same file. The POSIX cases run on real files; the Windows ones on
 * real files where the platform lets them (a link is a link to `lstat` everywhere) and on a
 * stand-in of node:fs for what only NTFS does (a name swapped between the look and the open).
 */
const INCARNATION = /^[0-9]{1,20}:[0-9]{1,20}:[0-9]{1,20}$/;
let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "broker-win32-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const pin = (c: string) => c.repeat(43);
function pairing(name = `${pin("A")}.json`) {
  const file = join(root, name);
  writeFileSync(file, "{}", { mode: 0o600 });
  return file;
}
function taken(seen: ReturnType<typeof pairingIncarnation>) {
  if (seen) closeSync(seen.fd);
  return seen?.incarnation ?? null;
}

describe("macOS and Linux: the same reading as before", () => {
  for (const platform of ["darwin", "linux"] as const) {
    it(`${platform}: a regular file's incarnation, a link, a folder and a missing name refused`, () => {
      const file = pairing();
      const incarnation = taken(pairingIncarnation(file, platform));
      expect(incarnation).toMatch(INCARNATION);
      // The same file, read again: the same incarnation.
      expect(taken(pairingIncarnation(file, platform))).toBe(incarnation);
      const link = join(root, `${pin("B")}.json`);
      symlinkSync(file, link);
      expect(pairingIncarnation(link, platform)).toBeNull();
      const folder = join(root, `${pin("C")}.json`);
      mkdirSync(folder);
      expect(pairingIncarnation(folder, platform)).toBeNull();
      expect(pairingIncarnation(join(root, `${pin("D")}.json`), platform)).toBeNull();
    });
  }

  it("opens with O_NOFOLLOW and never looks at the name first", () => {
    const calls: string[] = [];
    const fs: PairingFiles = {
      lstatSync: () => {
        calls.push("lstat");
        return undefined;
      },
      openSync: (_file, flags) => {
        calls.push(`open ${flags}`);
        return 7;
      },
      fstatSync: () => ({ isFile: () => true, dev: 1n, ino: 2n, birthtimeNs: 3n }),
      closeSync: () => calls.push("close"),
    };
    expect(pairingIncarnation("/d/connect/computers/x.json", "darwin", fs)).toEqual({ fd: 7, incarnation: "1:2:3" });
    expect(calls).toEqual([`open ${constants.O_RDONLY | constants.O_NOFOLLOW}`]);
  });
});

describe("Windows: the name looked at first, then the same file opened", () => {
  it("a real link is refused by its name, before anything is opened", () => {
    const file = pairing();
    const link = join(root, `${pin("B")}.json`);
    symlinkSync(file, link);
    expect(pairingIncarnation(link, "win32")).toBeNull();
    const folder = join(root, `${pin("C")}.json`);
    mkdirSync(folder);
    expect(pairingIncarnation(folder, "win32")).toBeNull();
    expect(pairingIncarnation(join(root, `${pin("D")}.json`), "win32")).toBeNull();
    // A regular file reads as before, in the incarnation's one form.
    expect(taken(pairingIncarnation(file, "win32"))).toMatch(INCARNATION);
  });

  type Stat = { file?: boolean; link?: boolean; dev?: bigint; ino?: bigint };
  function ntfs(name: Stat | undefined, opened: Stat & { birth?: bigint }, opens: { flags: number[]; closed: number[] } = { flags: [], closed: [] }) {
    const fs: PairingFiles = {
      lstatSync: () => (name ? { isFile: () => name.file ?? true, isSymbolicLink: () => name.link ?? false, dev: name.dev ?? 10n, ino: name.ino ?? 20n } : undefined),
      openSync: (_file, flags) => {
        opens.flags.push(flags);
        return 9;
      },
      fstatSync: () => ({ isFile: () => opened.file ?? true, dev: opened.dev ?? 10n, ino: opened.ino ?? 20n, birthtimeNs: opened.birth ?? 30n }),
      closeSync: (fd) => void opens.closed.push(fd),
    };
    return { fs, opens };
  }

  it("a reparse point (link or junction) or a folder is refused without an open", () => {
    for (const name of [{ link: true }, { file: false }, undefined]) {
      const { fs, opens } = ntfs(name, {});
      expect(pairingIncarnation("C:\\d\\connect\\computers\\x.json", "win32", fs)).toBeNull();
      expect(opens.flags).toEqual([]);
    }
  });

  it("opens without O_NOFOLLOW (Windows has none) and takes the descriptor's identity", () => {
    const { fs, opens } = ntfs({}, { birth: 133_000_000_000n });
    expect(pairingIncarnation("C:\\d\\connect\\computers\\x.json", "win32", fs)).toEqual({ fd: 9, incarnation: "10:20:133000000000" });
    expect(opens.flags).toEqual([constants.O_RDONLY]);
    expect(opens.closed).toEqual([]);
  });

  it("a name swapped between the look and the open (another volume or file index) is refused, its descriptor closed", () => {
    for (const opened of [{ dev: 11n }, { ino: 21n }, { file: false }]) {
      const { fs, opens } = ntfs({}, opened);
      expect(pairingIncarnation("C:\\d\\connect\\computers\\x.json", "win32", fs)).toBeNull();
      expect(opens.closed).toEqual([9]);
    }
  });

  it("a file system that gives no volume or file index (zero) is not compared on it", () => {
    const { fs } = ntfs({ dev: 0n, ino: 0n }, { dev: 5n, ino: 6n });
    expect(pairingIncarnation("C:\\d\\connect\\computers\\x.json", "win32", fs)?.incarnation).toBe("5:6:30");
    const other = ntfs({ dev: 5n, ino: 6n }, { dev: 0n, ino: 0n });
    expect(pairingIncarnation("C:\\d\\connect\\computers\\x.json", "win32", other.fs)?.incarnation).toBe("0:0:30");
  });

  it("an lstat or an open that throws is no pairing", () => {
    const throwing: PairingFiles = {
      lstatSync: () => {
        throw Object.assign(new Error("EPERM"), { code: "EPERM" });
      },
      openSync: () => {
        throw new Error("never opened");
      },
      fstatSync: () => {
        throw new Error("never read");
      },
      closeSync: () => {},
    };
    expect(pairingIncarnation("C:\\x.json", "win32", throwing)).toBeNull();
    const { fs } = ntfs({}, {});
    expect(pairingIncarnation("C:\\x.json", "win32", { ...fs, openSync: () => { throw new Error("EBUSY"); } })).toBeNull();
  });

  it("Windows incarnations order the served pairings by their birth, as POSIX ones do", () => {
    const found = new Map(Array.from({ length: 66 }, (_, i) => [pin(String.fromCharCode(65 + (i % 26))) + i, { incarnation: `12345:${1000 + i}:${200_000 - i}` }]));
    const { served, left } = servedPairings(found);
    expect(left).toBe(2);
    // The two latest-born are the ones left out.
    expect([...found.keys()].filter((k) => !served.has(k))).toEqual([[...found.keys()][0], [...found.keys()][1]]);
  });
});

describe("the broker's control socket on Windows is a named pipe, never a file", () => {
  it("listens where the shell connects: the pipe made from the same path, nothing to chmod or remove", () => {
    const path = "C:\\Users\\a\\AppData\\Local\\Temp\\cadrega-broker-x\\broker.sock";
    expect(localSocket(path, "win32")).toBe(pipeNameFor(path));
    expect(localSocket(path, "win32")).toMatch(/^\\\\\.\\pipe\\cadrega-[0-9a-f]{32}$/);
    // Windows' paths are case-insensitive: the same pipe whatever the case.
    expect(pipeNameFor(path.toUpperCase())).toBe(pipeNameFor(path));
    expect(socketIsFile("win32")).toBe(false);
    expect(localSocket("/tmp/cadrega-broker-x/broker.sock", "linux")).toBe("/tmp/cadrega-broker-x/broker.sock");
    expect(socketIsFile("linux")).toBe(true);
  });
});

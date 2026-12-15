import { Readable } from "node:stream";
import { expect, it, vi } from "vitest";
import { LIMITS } from "../../../services/relay/src/protocol";
import { readPiece, TooMuch } from "./read";

it("copies at most one frame when assembling a fragmented event", async () => {
  const parts = [...Array.from({ length: 16 }, () => Buffer.from("sample. ".repeat(8))), Buffer.from("\n"), Buffer.from("\n")];
  const bytes = parts.reduce((n, part) => n + part.length, 0);
  const stream = Readable.from(parts);
  const concat = Buffer.concat;
  let copied = 0;
  const probe = vi.spyOn(Buffer, "concat").mockImplementation((pieces, length) => {
    copied += pieces.reduce((n, part) => n + part.length, 0);
    return concat(pieces, length);
  });
  try {
    expect((await readPiece(stream, "event", { delimiter: "\n\n" })).length).toBe(bytes - 2);
  } finally {
    probe.mockRestore();
    stream.destroy();
  }
  expect(copied).toBeLessThanOrEqual(bytes);
});

it("matches a delimiter with an overlapping prefix across fragments and leaves the tail unread", async () => {
  const stream = Readable.from(["before-abab", "ab", "acaafter"].map((part) => Buffer.from(part)));
  expect((await readPiece(stream, "head", { delimiter: "ababaca" })).toString()).toBe("before-ab");
  expect((await readPiece(stream, "head")).toString()).toBe("after");
});

it("checks the cumulative bound, including a split delimiter, before assembly", async () => {
  const limit = LIMITS.head.value;
  const stream = Readable.from([Buffer.alloc(limit - 1, "x"), Buffer.from("\n"), Buffer.from("\n")]);
  const probe = vi.spyOn(Buffer, "concat");
  try {
    await expect(readPiece(stream, "head", { delimiter: "\n\n" })).rejects.toBeInstanceOf(TooMuch);
    expect(probe).not.toHaveBeenCalled();
  } finally {
    probe.mockRestore();
    stream.destroy();
  }
});

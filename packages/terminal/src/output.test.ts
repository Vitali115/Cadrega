import { expect, it } from "vitest";
import { OutputRing } from "./output";

it("caps even output without newlines and reports lost data to slow readers", () => {
  const ring = new OutputRing(1024);
  for (let i = 0; i < 10000; i++) ring.append("a".repeat(100));
  ring.append("END");
  const read = ring.read(0);
  expect(read.reset).toBe(true);
  expect(read.data.length).toBeLessThanOrEqual(1024);
  expect(read.data.endsWith("END")).toBe(true);
  expect(read.offset).toBe(1000003);
  expect(read.dropped).toBe(1000003 - 1024);
});
it("pages exact incremental Unicode output, including through a surrogate boundary", () => {
  const ring = new OutputRing(100);
  ring.append("ab🙂cd");
  const a = ring.read(0, 3),
    b = ring.read(a.offset, 4);
  expect(a.data + b.data).toBe("ab🙂cd");
  expect(b.offset).toBe(6);
  ring.append("e");
  expect(ring.read(b.offset).data).toBe("e");
  const tiny = new OutputRing(3);
  tiny.append("a🙂bc");
  expect(tiny.read(0).data).toBe("bc");
});
it("clear advances no clock and stale readers reset without replaying old output", () => {
  const ring = new OutputRing();
  ring.append("old");
  ring.clear();
  ring.append("new");
  expect(ring.read(0)).toEqual({
    data: "new",
    offset: 6,
    reset: true,
    dropped: 3,
  });
  expect(ring.read(6).data).toBe("");
});
it("tails the end of the output without splitting a surrogate pair", () => {
  const ring = new OutputRing(100);
  ring.append("line 1\nline 2\n🙂end");
  expect(ring.tail(5).data).toBe("🙂end");
  const tail = ring.tail(4);
  expect(tail.data).toBe("end");
  expect(tail.offset).toBe(19);
  expect(ring.tail(1000).data).toBe("line 1\nline 2\n🙂end");
  expect(ring.read(tail.offset).data).toBe("");
});

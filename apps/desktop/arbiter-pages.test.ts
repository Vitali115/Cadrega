import { EventEmitter } from "node:events";
import { expect, it } from "vitest";
import { pageDocuments } from "./arbiter-pages";

/** Stage 3: a grant's document, as the helper's main process tells one from the next. */
function contents(id: number) {
  return Object.assign(new EventEmitter(), { id });
}

it("each document has its own token; a reload in the same webContents is a new document, the old one gone at once", () => {
  const gone: string[] = [];
  const docs = pageDocuments((doc) => gone.push(doc));
  const page = contents(7);
  const first = docs.hello(page);
  expect(docs.current(7, first)).toBe(true);
  // A reload: the navigation leaves the document, then the new one says hello.
  page.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  expect(gone).toEqual([first]);
  expect(docs.current(7, first)).toBe(false);
  const second = docs.hello(page);
  expect(second).not.toBe(first);
  expect(docs.current(7, second)).toBe(true);
  expect(gone, "the new document is not taken for gone").toEqual([first]);
});

it("a navigation inside the document, or of a subframe, leaves it as it is", () => {
  const gone: string[] = [];
  const docs = pageDocuments((doc) => gone.push(doc));
  const page = contents(1);
  const doc = docs.hello(page);
  page.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
  page.emit("did-start-navigation", { isMainFrame: false, isSameDocument: false });
  // The positional form of the same details.
  page.emit("did-start-navigation", {}, "about:blank#x", true, true);
  expect(gone).toEqual([]);
  expect(docs.current(1, doc)).toBe(true);
});

it("a hello with no navigation seen (a reload the events did not tell) still ends the document before it", () => {
  const gone: string[] = [];
  const docs = pageDocuments((doc) => gone.push(doc));
  const page = contents(2);
  const first = docs.hello(page);
  const second = docs.hello(page);
  expect(gone).toEqual([first]);
  expect(docs.current(2, second)).toBe(true);
});

it("a renderer gone or the webContents destroyed: its document is gone, a late call naming it refused", () => {
  const gone: string[] = [];
  const docs = pageDocuments((doc) => gone.push(doc));
  const crashing = contents(3),
    closing = contents(4);
  const a = docs.hello(crashing),
    b = docs.hello(closing);
  crashing.emit("render-process-gone", {}, { reason: "crashed" });
  closing.emit("destroyed");
  expect(gone).toEqual([a, b]);
  expect(docs.current(3, a)).toBe(false);
  expect(docs.current(4, b)).toBe(false);
  expect(docs.current(4, "not-a-document")).toBe(false);
});

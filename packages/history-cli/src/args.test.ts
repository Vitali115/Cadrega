import { expect, it } from "vitest";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { HISTORY_NAME } from "../../shared/src/history-version";
import { USAGE, answerHistory, historyOutput, parseHistoryArgs } from "./args";

it("reads the command line as a request", () => {
  expect(parseHistoryArgs([])).toMatchObject({ action: "stats", limit: 10, offset: 0, after: 0, all: false, dialog: false, oldest: false, match: "all" });
  expect(parseHistoryArgs(["show", "--tail", "20", "--dialog", "--chat", "c1", "--oldest"])).toMatchObject({ action: "show", limit: 20, dialog: true, chat: "c1", oldest: true, itemId: undefined });
  expect(parseHistoryArgs(["show", "item-1", "--offset", "100", "--part", "p"])).toMatchObject({ itemId: "item-1", offset: 100, partId: "p" });
  expect(parseHistoryArgs(["show", "item-1", "--around", "3", "--kind", "user, assistant"])).toMatchObject({ around: 3, kinds: ["user", "assistant"] });
  expect(parseHistoryArgs(["search", "--all", "contratto", "atlas", "--any"])).toMatchObject({ query: "contratto atlas", all: true, match: "any" });
  expect(parseHistoryArgs(["search", "exact words", "--phrase", "--limit", "5"])).toMatchObject({ query: "exact words", match: "phrase", limit: 5 });
  expect(parseHistoryArgs(["chats", "orione"])).toMatchObject({ action: "chats", query: "orione" });
  expect(parseHistoryArgs(["chats"]).query).toBeUndefined();
  expect(parseHistoryArgs(["turns", "--chat", "c1", "--turn", "t"])).toMatchObject({ action: "turns", chat: "c1", turn: "t" });
  expect(parseHistoryArgs(["turns", "--after", "81234", "--oldest"])).toMatchObject({ action: "turns", after: 81234, oldest: true });
  expect(USAGE).toContain("after a switch: turns --after");
  expect(parseHistoryArgs(["search", "->"]).query).toBe("->");
  // Limits are the API's: past them it answers with what it can.
  expect(parseHistoryArgs(["show", "--tail", "500"]).limit).toBe(50);
  expect(parseHistoryArgs(["show", "x", "--around", "99"]).around).toBe(20);
});
it("says what is wrong instead of sending it", () => {
  for (const [args, message] of [
    [["nope"], /Unknown action/],
    [["show", "--nope"], /Unknown option/],
    [["show", "--tail"], /needs a value/],
    [["show", "--tail", "x"], /whole number/],
    [["search"], /needs terms/],
    [["search", "*"], /word or symbol/],
    [["search", '""', "--phrase"], /word or symbol/],
    [["turns", "--after", "-1"], /whole number/],
    [["search", "x", "--all", "--chat", "c"], /not both/],
  ] as const)
    expect(() => parseHistoryArgs([...args])).toThrow(message);
  for (const word of ["turns", "chats", "--chat", "--all", "--dialog", "--around", "--turn"])
    expect(USAGE).toContain(word);
  expect(USAGE).toContain("Cadrega History 3");
});
it("prints rows one per line, still JSON", () => {
  const rows = [{ id: "a", text: "x\ny" }, { id: "b" }];
  const out = historyOutput(rows);
  expect(out.split("\n")).toHaveLength(4);
  expect(JSON.parse(out)).toEqual(rows);
  expect(historyOutput([])).toBe("[]");
  expect(JSON.parse(historyOutput({ items: 1 }))).toEqual({ items: 1 });
});

it("answers a command line as text, in one place for every CLI", async () => {
  const asked: unknown[] = [];
  const read = async (request: unknown) => (asked.push(request), [{ id: "a" }, { id: "b" }]);
  expect(await answerHistory(["--version"], read)).toEqual({ ok: true, text: HISTORY_NAME });
  expect(await answerHistory(["help"], read)).toEqual({ ok: true, text: USAGE });
  expect(asked).toEqual([]);
  expect(await answerHistory(["search", "menu", "--dialog"], read)).toEqual({ ok: true, text: '[\n{"id":"a"},\n{"id":"b"}\n]' });
  expect(asked[0]).toMatchObject({ action: "search", query: "menu", dialog: true });
  expect(await answerHistory(["nope"], read)).toEqual({ ok: false, text: "Unknown action nope. Run: help" });
  expect(await answerHistory(["stats"], async () => { throw new Error("History is off"); })).toEqual({ ok: false, text: "History is off" });
});

// The native CLI against a core that answers as /history does: what an agent types arrives as
// typed, and what the core says is what the agent reads, exit code included.
const binary = join(__dirname, "../../../target/release", process.platform === "win32" ? "cadrega-history.exe" : "cadrega-history");
it.skipIf(!existsSync(binary))("carries the command line through the native CLI", async () => {
  const seen: string[][] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (req.headers.authorization !== "Bearer k") {
      res.writeHead(401, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ error: "Unauthorized" }));
    }
    const { argv } = JSON.parse(body) as { argv: string[] };
    seen.push(argv);
    const answer = await answerHistory(argv, async (request) => ({ asked: request.query ?? request.action }));
    const text = Buffer.from(answer.text);
    res.writeHead(answer.ok ? 200 : 400, { "Content-Type": "text/plain; charset=utf-8", "Content-Length": text.length });
    res.end(text);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/history`;
  const run = (args: string[], token = "k") =>
    new Promise<{ code: number | null; out: string; err: string }>((done) => {
      execFile(binary, args, { env: { ...process.env, CADREGA_HISTORY_URL: url, CADREGA_HISTORY_TOKEN: token } }, (error, out, err) =>
        done({ code: error ? (error.code as number) : 0, out, err }),
      );
    });
  try {
    expect(await run(["search", "menu \"tagliato\" è 😀", "--any"])).toEqual({ code: 0, out: '{\n  "asked": "menu \\"tagliato\\" è 😀"\n}\n', err: "" });
    expect(seen.at(-1)).toEqual(["search", "menu \"tagliato\" è 😀", "--any"]);
    expect(await run(["--version"])).toEqual({ code: 0, out: HISTORY_NAME + "\n", err: "" });
    expect(await run(["bogus"])).toEqual({ code: 1, out: "", err: "Unknown action bogus. Run: help\n" });
    expect(await run(["stats"], "wrong")).toEqual({ code: 1, out: "", err: "Unauthorized\n" });
  } finally {
    server.close();
  }
});

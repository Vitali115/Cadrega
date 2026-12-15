/**
 * GPT-6.2 Astra's fourth reading of 446c0915 (review-tests/fourth-board.review.test.ts), copied as
 * she wrote it, only the import paths moved here: F4, two revisions of one board as the timeline's
 * own URL expression issues them get two capabilities; and her control of the six routes.
 */
import { it, expect, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { httpTransport } from "./index";
import { CanvasStore } from "../../core/src/canvas";

it("F4 two legitimate publications of different board sources get distinct resource capabilities", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fourth-board-"));
  try {
    vi.stubGlobal("location", {
      hash: "",
      pathname: "/",
      protocol: "http:",
      host: "127.0.0.1:4321",
    });
    vi.stubGlobal("sessionStorage", { getItem: () => "a".repeat(64) });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ result: { key: null, atClient: true } }),
      })),
    );
    const transport = httpTransport();
    const { key } = await transport.request<{ key: string }>({
      method: "canvas.access",
    });
    const store = new CanvasStore(dir);
    const { id: artifactId } = await store.create({ title: "Fixture" });
    const board = "Study.dc.html";
    // Evaluate exactly the single URL expression the visual component uses for boards.
    const source = await readFile(
      "apps/renderer/src/visual/VisualBlock.tsx",
      "utf8",
    );
    const expr = source
      .match(/\? (`\$\{transport\.canvasAssetURL[^\n]+`)/)![1]
      .replace(/!(?=[,)])/g, "");
    const makeURL = new Function(
      "transport",
      "board",
      "key",
      "themeKey",
      "return " + expr,
    );
    const issued = [];
    for (const version of ["one", "two"]) {
      const bytes = Buffer.from("<p>" + version + "</p>");
      await store.putAsset(artifactId, board, bytes);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const url = new URL(
        makeURL(transport, { artifactId, board, sha256 }, key, "fixture"),
        "http://localhost",
      );
      issued.push({ url, version });
    }
    for (const { url, version } of issued) {
      let status = 0,
        body = "";
      const response = {
        writeHead(n: number) {
          status = n;
          return this;
        },
        end(data: Buffer) {
          body = data.toString();
        },
      };
      await store.serveAsset(
        artifactId,
        board,
        response as never,
        url.searchParams.get("hash")!,
      );
      expect(status).toBe(200);
      expect(body).toContain("<p>" + version + "</p>");
    }
    expect(issued[0].url.searchParams.get("key")).not.toBe(
      issued[1].url.searchParams.get("key"),
    );
  } finally {
    vi.unstubAllGlobals();
    await rm(dir, { recursive: true, force: true });
  }
});

it("control: the registry refuses HEAD and OPTIONS for all six capability routes; forwarding preserves MIME parameters and byte ranges", async () => {
  const { CAPABILITY_ROUTES } = await import(
    "../../contracts/src/read-capability"
  );
  const { CORE_ROUTES, allowsMethod } = await import(
    "../../shared/src/core-routes"
  );
  const { forwarded } = await import("../../connect/src/mux");
  const { sealAnswer } = await import("../../connect/src/client");
  for (const id of Object.keys(CAPABILITY_ROUTES)) {
    const route = CORE_ROUTES.find((route) => route.id === id)!;
    expect(allowsMethod(route, "GET")).toBe(true);
    for (const method of ["HEAD", "OPTIONS"])
      expect(allowsMethod(route, method)).toBe(false);
  }
  const type = "multipart/form-data; boundary=fixture-boundary";
  expect(
    forwarded({
      "content-type": type,
      range: "bytes=0-3",
      accept: "*/*",
      "if-none-match": "fixture",
    }),
  ).toEqual({ "content-type": type, range: "bytes=0-3" });
  for (const status of [301, 302, 307, 308])
    expect(sealAnswer({ ":status": status, location: "/other" })).toMatchObject(
      { status: 502 },
    );
});

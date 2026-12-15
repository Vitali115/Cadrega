import { requireElectronEntry } from "../../../scripts/electron-entry.cjs";
requireElectronEntry();
import { app } from "electron";
import { createServer } from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import { join, extname, resolve } from "node:path";
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { CanvasStore } from "./canvas";
import { runCanvasTool, serveCanvasMcp } from "./canvas-mcp";
import { CanvasRenderer } from "../../../apps/desktop/canvas-renderer";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
const directory = process.env.CADREGA_CANVAS_SMOKE_DATA!;
app.setPath("userData", directory);
app.setName("Cadrega canvas verification");
app.on("window-all-closed", () => {});
void app
  .whenReady()
  .then(async () => {
    const store = new CanvasStore(join(directory, "artifacts"));
    const renderer = new CanvasRenderer();
    const server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url!, "http://localhost");
        if (url.pathname.startsWith("/canvas/")) {
          if (url.searchParams.get("key") !== store.assetKey) {
            res.writeHead(403).end();
            return;
          }
          const parts = url.pathname.split("/");
          await store.serveAsset(
            parts[2]!,
            decodeURIComponent(parts[4]!),
            res,
            url.searchParams.get("hash") ?? undefined,
          );
          return;
        }
        const path = resolve("dist/renderer", "." + url.pathname);
        assert.ok(path.startsWith(resolve("dist/renderer") + "/"));
        res.setHeader(
          "Content-Type",
          (
            {
              ".js": "text/javascript",
              ".css": "text/css",
              ".html": "text/html",
            } as Record<string, string>
          )[extname(path)] ?? "application/octet-stream",
        );
        res.setHeader(
          "Content-Security-Policy",
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'",
        );
        res.end(await readFile(path));
      } catch (e) {
        res.writeHead(500).end(String(e));
      }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const mcp = await serveCanvasMcp(store, (artifact, options) =>
      renderer.render(randomUUID(), {
        artifact,
        options,
        origin,
        assetKey: store.assetKey,
      }),
    );
    const access = mcp.issue();
    const client = new Client({ name: "canvas-native-test", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(access.access.url), {
        requestInit: {
          headers: { Authorization: `Bearer ${access.access.token}` },
        },
      }),
    );
    try {
      const a = await store.create({
        title: "Verification",
        config: {
          v: 3,
          title: "Verification",
          pages: [{ id: "p", name: "Measured" }],
        },
      });
      await runCanvasTool(store, "canvas_apply", {
        artifactId: a.id,
        operations: [
          {
            tool: "canvas_note_put",
            arguments: {
              id: "first",
              page: "p",
              x: 0,
              y: 0,
              w: 240,
              text: "A real sticky note with enough words to wrap onto several lines, measured by the same renderer as the editor.",
            },
          },
          {
            tool: "canvas_note_put",
            arguments: {
              id: "second",
              page: "p",
              x: 0,
              y: 10,
              w: 240,
              text: "Overlapping note",
            },
          },
          {
            tool: "canvas_board_put",
            arguments: {
              id: "interactive.html",
              page: "p",
              x: 400,
              y: 0,
              w: 420,
              h: 240,
              html: '<!doctype html><html><body style="background:#141414;color:#fff;font:20px sans-serif;margin:24px"><h1>Canvas verification</h1><input id="name" aria-label="Name"><button id="go" onclick="document.querySelector(\'#result\').textContent=document.querySelector(\'#name\').value">Apply</button><p id="result">Ready</p></body></html>',
            },
          },
        ],
      });
      const call = async (name: string, args: any) => {
        const before = store.version((await store.get(a.id))!);
        const response: any = await client.callTool({
          name,
          arguments: { artifactId: a.id, ...args },
        });
        assert.ok(!response.isError, response.content[0]?.text);
        if (
          [
            "canvas_inspect",
            "canvas_render",
            "canvas_test",
            "canvas_check",
          ].includes(name)
        )
          assert.equal(
            store.version((await store.get(a.id))!),
            before,
            `${name} must not change the saved design version`,
          );
        return {
          response,
          report: JSON.parse(
            response.content.find((c: any) => c.type === "text").text,
          ),
        };
      };
      const page = await call("canvas_render", { page: "p" });
      assert.equal(page.report.elements.length, 3);
      assert.ok(page.report.elements.find((e: any) => e.id === "first").h > 40);
      assert.ok(
        page.report.overlaps.some(
          (p: string[]) =>
            p.includes("note:first") && p.includes("note:second"),
        ),
      );
      await writeFile(
        join(directory, "page.png"),
        Buffer.from(
          page.response.content.find((c: any) => c.type === "image").data,
          "base64",
        ),
      );
      const layout = await call("canvas_layout", {
        page: "p",
        mode: "stack",
        items: [
          { kind: "note", id: "first" },
          { kind: "note", id: "second" },
        ],
        gap: 32,
      });
      assert.equal(layout.report.applied, true);
      assert.equal(
        layout.report.positions[1].y,
        layout.report.positions[0].h + 32,
      );
      const laidOut = await call("canvas_inspect", { page: "p" });
      assert.equal(laidOut.report.overlaps.length, 0);
      await runCanvasTool(store, "canvas_note_put", {
        artifactId: a.id,
        id: "clipped",
        page: "p",
        x: 900,
        y: 0,
        w: 100,
        maxH: 25,
        text: "A long sticky note deliberately constrained to be shorter than its actual text.",
      });
      const clipping = await call("canvas_inspect", { page: "p" });
      assert.equal(
        clipping.report.elements.find((e: any) => e.id === "clipped").clipped,
        true,
      );
      const board = await call("canvas_test", {
        boardId: "interactive.html",
        steps: [
          { action: "type", selector: "#name", text: "Verified" },
          { action: "click", selector: "#go" },
          { action: "assert", selector: "#result", text: "Verified" },
        ],
      });
      assert.equal(board.report.tests.length, 3);
      assert.ok(
        board.report.tests.every((t: any) => t.passed),
        JSON.stringify(board.report.tests),
      );
      assert.equal(
        board.report.diagnostics.errors.length,
        0,
        JSON.stringify(board.report.diagnostics.errors),
      );
      await writeFile(
        join(directory, "board.png"),
        Buffer.from(
          board.response.content.find((c: any) => c.type === "image").data,
          "base64",
        ),
      );
      const failed = await call("canvas_test", {
        boardId: "interactive.html",
        steps: [{ action: "assert", selector: "#missing" }],
      });
      assert.equal(failed.report.passed, false);
      assert.equal(failed.report.testsPassed, false);
      // A valid scrolling page is not a failed functional assertion. Keep the
      // strict aggregate status, but expose enough detail to interpret it.
      await runCanvasTool(store, "canvas_board_put", {
        artifactId: a.id,
        id: "scrolling.html",
        html: '<!doctype html><html><body style="margin:0"><p id="ok">Working</p><div style="height:1800px">Scroll below the fold</div></body></html>',
      });
      const scroll = await call("canvas_test", {
        boardId: "scrolling.html",
        viewport: { width: 390, height: 844 },
        screenshot: false,
        steps: [{ action: "assert", selector: "#ok", text: "Working" }],
      });
      assert.equal(scroll.report.passed, false);
      assert.equal(scroll.report.testsPassed, true);
      assert.equal(scroll.report.layoutPassed, false);
      assert.equal(scroll.report.diagnostics.overflowX, false);
      assert.equal(scroll.report.diagnostics.overflowY, true);
      assert.equal(scroll.report.diagnostics.scrollWidth, 390);
      assert.ok(scroll.report.diagnostics.scrollHeight > 1800);
      assert.ok(!scroll.response.content.some((c: any) => c.type === "image"));
      assert.equal(scroll.report.screenshotPath, undefined);
      const scrollImage = await call("canvas_test", {
        boardId: "scrolling.html",
        viewport: { width: 390, height: 844 },
        steps: [{ action: "assert", selector: "#ok", text: "Working" }],
      });
      assert.ok(
        scrollImage.response.content.some((c: any) => c.type === "image"),
      );
      assert.equal(scrollImage.report.testsPassed, scroll.report.testsPassed);
      assert.deepEqual(
        scrollImage.report.diagnostics,
        scroll.report.diagnostics,
      );
      const wrongText = await call("canvas_test", {
        boardId: "scrolling.html",
        screenshot: false,
        steps: [{ action: "assert", selector: "#ok", text: "Missing text" }],
      });
      assert.equal(wrongText.report.testsPassed, false);
      assert.match(wrongText.report.tests[0].error, /expected "Missing text"/);
      assert.match(wrongText.report.tests[0].error, /actual text "Working"/);
      await runCanvasTool(store, "canvas_board_put", {
        artifactId: a.id,
        id: "broken.html",
        page: "p",
        html: '<script>throw new Error("fixture-error")</script><img src="https://example.invalid/x.png">',
      });
      const broken = await call("canvas_inspect", { boardId: "broken.html" });
      assert.ok(
        broken.report.diagnostics.errors.some((e: string) =>
          e.includes("fixture-error"),
        ),
        JSON.stringify(broken.report),
      );
      await writeFile(
        join(directory, "module.js"),
        'export const message="Packed module executed";',
      );
      await writeFile(
        join(directory, "style.css"),
        "body{background:#163333;color:white;font:22px sans-serif}",
      );
      await writeFile(
        join(directory, "pack.html"),
        '<link rel="stylesheet" href="style.css"><p id="packed">Waiting</p><script type="module">import {message} from "./module.js";document.querySelector("#packed").textContent=message;</script>',
      );
      const packed = await call("canvas_pack", {
        id: "packed.html",
        page: "p",
        w: 500,
        h: 240,
        sourcePath: join(directory, "pack.html"),
      });
      assert.equal(
        packed.report.published,
        true,
        JSON.stringify(packed.report),
      );
      const testedPack = await call("canvas_test", {
        boardId: "packed.html",
        steps: [
          {
            action: "assert",
            selector: "#packed",
            text: "Packed module executed",
          },
        ],
      });
      assert.equal(
        testedPack.report.passed,
        true,
        JSON.stringify(testedPack.report),
      );
      await runCanvasTool(store, "canvas_board_put", {
        artifactId: a.id,
        id: "keyboard.html",
        html: '<p id="key">Ready</p><script>document.onkeydown=e=>document.querySelector("#key").textContent=e.key</script>',
      });
      const keyboard = await call("canvas_test", {
        boardId: "keyboard.html",
        steps: [
          { action: "press", key: "ArrowRight" },
          { action: "assert", selector: "#key", text: "ArrowRight" },
          { action: "press", key: "Enter" },
          { action: "assert", selector: "#key", text: "Enter" },
        ],
      });
      assert.equal(
        keyboard.report.passed,
        true,
        JSON.stringify(keyboard.report),
      );
      const beforePublish = (await store.get(a.id))!;
      const scrollHtml =
        '<!doctype html><html><body style="margin:0;font:18px sans-serif"><h1>Reach the action</h1><div style="height:1500px">Scroll down</div><button id="finish" onclick="this.textContent=\'Done\'">Completa →</button></body></html>';
      const publication = await call("canvas_publish", {
        baseVersion: store.version(beforePublish),
        requestId: "publish-matrix",
        boards: [
          { id: "flow.html", html: scrollHtml, owner: "designer" },
          {
            id: "flow-variant.html",
            variantOf: "keyboard.html",
            html: scrollHtml,
            brief: "Reachable action",
          },
        ],
      });
      assert.equal(publication.report.published, true);
      assert.equal(
        (await store.get(a.id))!.revision,
        beforePublish.revision + 1,
      );
      const checkInput = {
        boardIds: ["flow.html", "flow-variant.html"],
        steps: [
          {
            action: "assert",
            selector: "#finish",
            text: "Completa →",
            inViewport: false,
          },
          { action: "scroll", selector: "#finish" },
          { action: "assert", selector: "#finish", inViewport: true },
          { action: "click", selector: "#finish" },
          {
            action: "assert",
            selector: "#finish",
            text: "Done",
            inViewport: true,
          },
        ],
      };
      const check = await call("canvas_check", { ...checkInput, detail: true });
      assert.equal(check.report.passed, true, JSON.stringify(check.report));
      assert.equal(check.report.cases.length, 4);
      assert.ok(
        check.report.cases.every(
          (c: any) =>
            c.warnings.length === 1 &&
            c.result.tests.length === 5 &&
            c.result.timing.renderMs > 0,
        ),
      );
      assert.ok(!check.response.content.some((c: any) => c.type === "image"));
      const compactCheck = await call("canvas_check", checkInput);
      assert.equal(compactCheck.report.passed, true);
      assert.equal(compactCheck.report.cases[0].result, undefined);
      assert.deepEqual(compactCheck.report.cases[0].tests, {
        total: 5,
        passed: 5,
        failures: [],
      });
      const strictCheck = await call("canvas_check", {
        boardIds: ["flow.html"],
        allowVerticalScroll: false,
      });
      assert.equal(strictCheck.report.passed, false);
      const unreachable = await call("canvas_check", {
        boardIds: ["flow.html"],
        steps: [{ action: "click", selector: "#finish" }],
      });
      assert.equal(unreachable.report.passed, false);
      let peakActive = 0,
        peakQueued = 0;
      const meter = setInterval(() => {
        const d = renderer.diagnostics();
        peakActive = Math.max(peakActive, d.active);
        peakQueued = Math.max(peakQueued, d.queued);
      }, 10);
      let simultaneous;
      try {
        simultaneous = await Promise.all(
          Array.from({ length: 10 }, () => call("canvas_check", checkInput)),
        );
      } finally {
        clearInterval(meter);
      }
      assert.ok(
        simultaneous.every((c) => c.report.passed),
        JSON.stringify(simultaneous.map((c) => c.report)),
      );
      assert.equal(peakActive, 2);
      assert.ok(
        peakQueued >= 18,
        `Expected contention, observed ${peakQueued} waiting`,
      );
      assert.equal(renderer.diagnostics().jobs, 0);
      const snapshot = (await store.get(a.id))!;
      const request = {
        artifact: snapshot,
        options: {
          artifactId: a.id,
          boardId: "interactive.html",
          theme: "dark" as const,
          settleMs: 1000,
        },
        origin,
        assetKey: store.assetKey,
      };
      // Cancelling an active job and a queued job must leave capacity for new work.
      const first = renderer.render("cancel-active", request).then(
        () => "completed",
        () => "cancelled",
      );
      const second = renderer.render("complete-active", request);
      const queued = renderer.render("cancel-queued", request).then(
        () => "completed",
        () => "cancelled",
      );
      renderer.cancel("cancel-queued");
      renderer.cancel("cancel-active");
      assert.equal(await queued, "cancelled");
      assert.equal(await first, "cancelled");
      await second;
      await renderer.render("after-cancellation", request);
      console.log(
        JSON.stringify(
          {
            ok: true,
            checks: [
              "actual sticky geometry, clipping and overlap detection",
              "MCP image evidence",
              "read-only inspect, render and test preserve the design version",
              "measured layout removes overlap in one commit",
              "isolated HTML type, click and assertion",
              "failed assertions remain failures",
              "functional results separated from vertical scroll and lightweight tests omit PNG",
              "console errors and sandbox restrictions",
              "packaged CSS and JS modules execute under real canvas CSP",
              "keyboard arrows and Enter reach the board",
              "atomic publication of final boards and variants through MCP",
              "four compact desktop/mobile cases test explicit scrolling, viewport assertions and reachable actions",
              "strict vertical overflow and offscreen clicks remain failures",
              "active and queued cancellation release renderer capacity",
              "ten simultaneous checks finish forty cases with only two active renderers",
            ],
            screenshots: [
              join(directory, "page.png"),
              join(directory, "board.png"),
            ],
            sameScrollingTestResponseCharacters: {
              withPng: JSON.stringify(scrollImage.response).length,
              withoutPng: JSON.stringify(scroll.response).length,
            },
            multiBoardCheck: {
              cases: check.report.cases.length,
              characters: JSON.stringify(check.response).length,
              compactCharacters: JSON.stringify(compactCheck.response).length,
              timings: check.report.cases.map((c: any) => c.result.timing),
            },
            simultaneousChecks: {
              calls: simultaneous.length,
              cases: simultaneous.reduce(
                (n, c) => n + c.report.cases.length,
                0,
              ),
              peakActive,
              peakQueued,
            },
            bounds: page.report.elements,
          },
          null,
          2,
        ),
      );
    } finally {
      await client.close();
      access.revoke();
      await mcp.close();
      renderer.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  })
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error);
      app.exit(1);
    },
  );

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { SideIcon } from "../sidebarIcons";
import { Icon } from "../ui";
import { drivePage, headless } from "./headless-chromium";

it.skipIf(!headless.binary)("chrome gestures play once, only on enabled controls, and respect reduced motion", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-icons-"));
  const file = join(dir, "icons.html");
  const sidebar = renderToStaticMarkup(createElement(SideIcon, { name: "sidebar" }));
  const close = renderToStaticMarkup(createElement(Icon, { name: "close" }));
  const css = await Promise.all(["design", "sidebar"].map((name) => readFile(new URL(`../${name}.css`, import.meta.url), "utf8")));
  let page: Awaited<ReturnType<typeof drivePage>> | undefined;
  try {
    await writeFile(file, `<!doctype html><style>${css.join("\n")}
      body{margin:0;display:flex}body>*{display:block;width:40px;height:40px}
      </style><button>${sidebar}</button><span class="tab-close">${close}</span><button disabled>${close}</button><div>${sidebar}</div>`);
    const browser = await drivePage(file);
    page = browser;
    const evaluate = async (expression: string) => {
      const result = await browser.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
      return result.result.value;
    };
    await browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
    await expect.poll(() => evaluate("!!document.querySelector('.ico-div')")).toBe(true);
    const hover = async (index: number) => {
      await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 20 + 40 * index, y: 12 });
      return evaluate(`document.getAnimations().map(a => a.effect.target.className.baseVal || a.effect.target.closest("svg").dataset.icon)`);
    };
    expect(await hover(0)).toEqual(["ico-div", "ico-pane", "ico-pane"]);
    const peak = await evaluate(`Array.from(document.getAnimations(), a => {
      a.pause();
      a.currentTime = a.effect.getTiming().duration * .46;
      const m = new DOMMatrix(getComputedStyle(a.effect.target).transform);
      return a.effect.target.matches(".ico-div") ? m.e : m.a;
    })`);
    expect(peak).toEqual([0.95, 1.16, 1.16]);
    expect(await hover(1)).toEqual(["close"]);
    expect(await evaluate("Promise.all(document.getAnimations().map(a=>a.finished)).then(()=>document.getAnimations().length)")).toBe(0);
    expect(await hover(2)).toEqual([]);
    expect(await hover(3)).toEqual([]);
    await browser.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    expect(await hover(0)).toEqual([]);
    expect(await hover(1)).toEqual([]);
  } finally {
    await page?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

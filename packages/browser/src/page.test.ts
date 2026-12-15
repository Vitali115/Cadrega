import { expect, it } from "vitest";
import type { WebContents } from "electron";
import { BrowserPage } from "../../../apps/desktop/browser-page";
it("paginates long semantic documents so later content remains observable", async () => {
  const nodes = Array.from({ length: 1600 }, (_, i) => ({
    role: { value: "button" },
    name: { value: `Button ${i}` },
    backendDOMNodeId: i + 1,
  }));
  const contents = {
    getURL: () => "https://example.test/",
    getTitle: () => "Long page",
    debugger: {
      sendCommand: async (method: string) =>
        method === "Accessibility.getFullAXTree"
          ? { nodes }
          : { cssVisualViewport: { clientWidth: 1280, clientHeight: 800 } },
    },
  } as unknown as WebContents;
  const page = new BrowserPage(contents),
    signal = AbortSignal.timeout(1000);
  const first = await page.snapshot(signal);
  expect(first.nextOffset).toBeGreaterThan(0);
  const second = await page.snapshot(signal, { offset: first.nextOffset! });
  expect(second.page).toContain('"Button 1599"');
  expect(second.nextOffset).toBeNull();
  expect(second.observation).not.toBe(first.observation);
});

const image = { isEmpty: () => false, getSize: () => ({ width: 1280, height: 800 }) };
function pageWith(capturePage: () => Promise<unknown>) {
  const contents = {
    getURL: () => "https://example.test/",
    getTitle: () => "Page",
    capturePage,
    debugger: {
      sendCommand: async () => ({
        cssVisualViewport: { clientWidth: 1280, clientHeight: 800 },
      }),
    },
  } as unknown as WebContents;
  return new BrowserPage(contents);
}

it("waits for the surface a parked page only creates once a capture asks for it", async () => {
  let attempts = 0;
  const page = pageWith(async () => {
    if (++attempts === 1) throw new Error("UnknownVizError");
    return image;
  });
  // The frame every click and screenshot waits for.
  await expect(page.frame(AbortSignal.timeout(2000))).resolves.toBe(image);
  expect(attempts).toBe(2);
});

it("gives up on a capture that never settles instead of holding the command", async () => {
  const page = pageWith(() => new Promise(() => {}));
  const started = Date.now();
  await expect(page.frame(AbortSignal.timeout(10000))).rejects.toThrow(
    /could not draw a frame/,
  );
  expect(Date.now() - started).toBeLessThan(6000);
}, 10000);

it("refuses a capture at once when no page can draw", async () => {
  let attempts = 0;
  const page = pageWith(async () => {
    attempts++;
    return image;
  });
  page.unrenderable = () => "Cadrega is hidden (Cmd+H)";
  await expect(page.screenshot(AbortSignal.timeout(1000))).rejects.toThrow(
    /hidden/,
  );
  expect(attempts).toBe(0);
});

function axPage(nodes: object[]) {
  const contents = {
    getURL: () => "https://example.test/",
    getTitle: () => "Form",
    debugger: {
      sendCommand: async (method: string) =>
        method === "Accessibility.getFullAXTree"
          ? { nodes }
          : { cssVisualViewport: { clientWidth: 800, clientHeight: 600 } },
    },
  } as unknown as WebContents;
  return new BrowserPage(contents);
}
const form = [
  { nodeId: "1", role: { value: "RootWebArea" }, name: { value: "Form" }, backendDOMNodeId: 1, childIds: ["2", "4", "5", "6", "7"] },
  { nodeId: "2", parentId: "1", role: { value: "button" }, name: { value: "Save" }, backendDOMNodeId: 2, childIds: ["3"], properties: [{ name: "focusable", value: { value: true } }] },
  { nodeId: "3", parentId: "2", role: { value: "StaticText" }, name: { value: "Save" }, backendDOMNodeId: 3 },
  { nodeId: "4", parentId: "1", role: { value: "textbox" }, name: { value: "User" }, value: { value: "alice" }, backendDOMNodeId: 4, properties: [{ name: "focusable", value: { value: true } }, { name: "required", value: { value: true } }] },
  { nodeId: "5", parentId: "1", role: { value: "textbox" }, name: { value: "Secret" }, value: { value: "•••••••" }, backendDOMNodeId: 5, properties: [{ name: "focusable", value: { value: true } }] },
  { nodeId: "6", parentId: "1", role: { value: "heading" }, name: { value: "Account" }, backendDOMNodeId: 6, properties: [{ name: "level", value: { value: 2 } }] },
  { nodeId: "7", parentId: "1", role: { value: "StaticText" }, name: { value: "Fill in your details" }, backendDOMNodeId: 7 },
];

it("reads values, hides passwords and says repeated text once", async () => {
  const page = axPage(form);
  const { page: text } = (await page.snapshot(AbortSignal.timeout(1000))) as { page: string };
  expect(text).toContain('button "Save"');
  expect(text.match(/"Save"/g)).toHaveLength(1);
  expect(text).toContain('textbox "User" value="alice" required');
  expect(text).toContain('textbox "Secret" value="(hidden)"');
  expect(text).not.toContain("•");
  expect(text).toContain('heading "Account" level=2');
  expect(text).toContain('text "Fill in your details"');
});

it("keeps refs for the whole document and filters by interactive, query and scope", async () => {
  const page = axPage(form);
  const signal = AbortSignal.timeout(1000);
  const all = ((await page.snapshot(signal)) as { page: string }).page;
  const again = ((await page.snapshot(signal)) as { page: string }).page;
  expect(again).toBe(all);
  const interactive = ((await page.snapshot(signal, { interactive: true })) as { page: string }).page;
  expect(interactive).not.toContain("heading");
  expect(interactive).toContain('[e2] button "Save"');
  const found = ((await page.snapshot(signal, { query: "secret" })) as { page: string }).page;
  expect(found.split("\n")).toEqual([all.split("\n").find((l) => l.includes("Secret"))]);
  const ref = all.match(/\[(e\d+)\] button/)![1]!;
  const scoped = ((await page.snapshot(signal, { scope: ref })) as { page: string }).page;
  expect(scoped).toContain(`[${ref}] button "Save"`);
  expect(scoped).not.toContain("User");
  page.reset();
  await expect(page.snapshot(signal, { scope: ref })).rejects.toThrow(/no element/);
});

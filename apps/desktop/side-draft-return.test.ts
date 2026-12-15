// The ordinary Return may still be waiting for its page when the same child
// goes to the side and comes back. Exercise this order on both real helpers.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SurfaceQueue } from "./surface-queue";
import type { ShellHost as Host } from "./shell-host";
vi.mock("electron", () => ({ app: {}, BrowserWindow: class {}, ipcMain: {}, dialog: {}, screen: {}, systemPreferences: {} }));
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function returnAcrossPromotion(Implementation: typeof Host) {
  const host = Object.create(Implementation.prototype);
  const source = "composer#2", destination = "composer:side#1";
  const keys: string[] = [], notices: string[] = [];
  let acknowledge!: () => void;
  const page = (id: string) => ({ id, kind: "page", query: "surface=composer", epoch: 1, seq: 0,
    confirmed: "child", context: {}, contents: {
      isDestroyed: () => false, getZoomFactor: () => 1,
      sendInputEvent: (event: { type: string; keyCode: string }) => keys.push(event.type + " " + event.keyCode),
      send(topic: string, payload: { cancel?: number; ticket: number }) {
        if (topic === "shell.return" && !("cancel" in payload))
          acknowledge = () => host.returnWord(host.surfaces.get(id), { kind: "expecting", ticket: payload.ticket });
      },
    },
  });
  Object.assign(host, {
    surfaces: new Map([source, destination].map(id => [id, page(id)])), assistive() {}, probe() {},
    say(m: {type: string; gesture: string}) { if (m.type === "surface.dropped") notices.push(m.gesture); },
    queue: new SurfaceQueue({ holdMs: 2000, held() {}, log() {} }),
    confirmFront(s: { confirmed: string }) { s.confirmed = "child"; return Promise.resolve(true); },
    devtools: async () => {}, isolated: async () => "child",
  });
  const wire = (id: string, type: string, data: object) => host.receive(JSON.stringify({ id, type, epoch: 1, ...data }));
  const select = (id: string) => wire(id, "surface.context", { context: { composer: { generation: 1, front: "child", chats: [], zoom: 1 } } });
  select(source);
  await vi.advanceTimersByTimeAsync(0);
  wire(source, "surface.input", { chat: "child", event: { type: "rawKeyDown", keyCode: "Enter" } });
  await vi.advanceTimersByTimeAsync(0);
  expect(acknowledge).toBeTypeOf("function");
  select(destination);
  await vi.advanceTimersByTimeAsync(500);
  select(source);
  await vi.advanceTimersByTimeAsync(0);
  acknowledge();
  await vi.advanceTimersByTimeAsync(0);
  return { keys, notices };
}
const reference = import.meta.glob<{ ShellHost: typeof Host }>("./comparison-base-692717a2.ts");
it("disposes of the ordinary column’s delayed Return as the main line does", async () => {
  const { ShellHost } = await import("./shell-host");
  const actual = await returnAcrossPromotion(ShellHost);
  const load = reference["./comparison-base-692717a2.ts"];
  if (load) expect(actual).toEqual(await returnAcrossPromotion((await load()).ShellHost));
  expect(actual).toEqual({ keys: ["rawKeyDown Enter"], notices: [] });
});

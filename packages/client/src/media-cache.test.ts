import { expect, it, vi } from "vitest";
import { Client } from "./index";
import { loadChatMedia } from "../../../apps/renderer/src/media/chatMedia";
const setup = () => {
  const request = vi.fn().mockResolvedValue([]);
  return {
    request,
    client: new Client({ request, subscribe: () => () => {} }),
  };
};
it("retries a failed media read at the same revision and isolates clients", async () => {
  const a = setup(),
    b = setup();
  a.request.mockRejectedValueOnce(new Error("offline"));
  await expect(loadChatMedia(a.client, "chat", 1)).rejects.toThrow("offline");
  await loadChatMedia(a.client, "chat", 1);
  await loadChatMedia(a.client, "chat", 1);
  await loadChatMedia(b.client, "chat", 1);
  expect(a.request).toHaveBeenCalledTimes(2);
  expect(b.request).toHaveBeenCalledOnce();
});
it("retains at most 32 chat lists, evicting the least recently used", async () => {
  const { request, client } = setup();
  for (let i = 0; i < 33; i++) await loadChatMedia(client, String(i), 1);
  await loadChatMedia(client, "32", 1);
  expect(request).toHaveBeenCalledTimes(33);
  await loadChatMedia(client, "0", 1);
  expect(request).toHaveBeenCalledTimes(34);
});

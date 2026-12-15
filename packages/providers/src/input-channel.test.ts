import { expect, it } from "vitest";
import { InputChannel } from "./input-channel";
import { SteerUnavailable } from "./types";
it("acknowledges each input only when consumed and retains order", async () => {
  const channel = new InputChannel<string>();
  let consumed = false;
  const first = channel.send("first").then(() => {
    consumed = true;
  });
  const second = channel.send("second");
  await Promise.resolve();
  expect(consumed).toBe(false);
  expect(await channel.next()).toEqual({ value: "first", done: false });
  await first;
  expect(consumed).toBe(true);
  expect(await channel.next()).toEqual({ value: "second", done: false });
  await second;
  channel.close();
});
it("rejects undelivered input at result but keeps stdin alive for final context control", async () => {
  const channel = new InputChannel<string>();
  const pending = expect(channel.send("not consumed")).rejects.toBeInstanceOf(
    SteerUnavailable,
  );
  channel.stopAccepting();
  await pending;
  await expect(channel.send("too late")).rejects.toBeInstanceOf(
    SteerUnavailable,
  );
  let closed = false;
  const reader = channel.next().then((value) => {
    closed = true;
    return value;
  });
  await Promise.resolve();
  expect(closed).toBe(false);
  channel.close();
  expect(await reader).toEqual({ value: undefined, done: true });
});

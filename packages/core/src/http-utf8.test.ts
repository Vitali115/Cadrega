import { expect, it } from "vitest";
import { request } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { serveBotsMcp } from "./bots-mcp";
it("preserves UTF-8 characters split across HTTP chunks in an MCP call", async () => {
  const server = await serveBotsMcp();
  let received: unknown;
  server.bind(async (_owner, _name, args) => {
    received = args;
    return {};
  });
  const run = server.issue({ conversationId: "chat" });
  const text = "caffè 🪑";
  const body = Buffer.from(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "bots_send", arguments: { to: ["someone"], text } },
    }),
  );
  const split = body.indexOf(Buffer.from("è")) + 1;
  try {
    await new Promise<void>((resolve, reject) => {
      const req = request(
        run.access.url,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${run.access.token}`,
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
        },
        (res) => {
          res.resume();
          res.on("end", () =>
            res.statusCode === 200
              ? resolve()
              : reject(new Error(`HTTP ${res.statusCode}`)),
          );
          res.on("error", reject);
        },
      );
      req.on("error", reject);
      req.write(body.subarray(0, split));
      void delay(20).then(() => req.end(body.subarray(split)));
    });
    expect(received).toEqual({ to: ["someone"], text });
  } finally {
    run.revoke();
    await server.close();
  }
});

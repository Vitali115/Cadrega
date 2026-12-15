import { readFile } from "node:fs/promises";
import { createConnection } from "node:net";

export async function controlCheck(receipt, target, operation, value) {
  const socketPath = (await readFile(receipt, "utf8")).trim();
  const socket = createConnection(socketPath);
  return await new Promise((resolve, reject) => {
    const fail = () => reject(new Error(`check control refused ${target} ${operation}`));
    socket.setTimeout(5000, () => { socket.destroy(); fail(); });
    socket.once("error", reject);
    socket.once("end", fail);
    socket.once("data", (data) => {
      const response = /^(held|ended) (\d+)\n$/.exec(data.toString());
      socket.destroy();
      if (response?.[1] === (operation === "stall" ? "held" : "ended")) resolve(Number(response[2]));
      else fail();
    });
    socket.write(`${target} ${operation} ${value}\n`);
  });
}

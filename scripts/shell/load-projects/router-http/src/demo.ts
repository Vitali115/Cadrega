// node src/demo.ts: una sequenza di richieste all'API, senza rete, con il registro.
import { createApp } from "./app.ts";

const { router, log } = createApp(() => new Date("2026-11-03T09:00:00Z"));
const calls = [
  { method: "POST", url: "/note", body: { title: "Spesa", text: "pane, latte", tags: ["casa"] } },
  { method: "POST", url: "/note", body: { title: "Rilascio", text: "versione 1.2", tags: ["lavoro"] } },
  { method: "POST", url: "/note", body: { text: "senza titolo" } },
  { method: "GET", url: "/note?tag=lavoro" },
  { method: "GET", url: "/note/1" },
  { method: "GET", url: "/note/" },
  { method: "PUT", url: "/note/1" },
  { method: "DELETE", url: "/note/2" },
  { method: "GET", url: "/salute" },
];
for (const call of calls) {
  const res = await router.handle(call);
  console.log(`${call.method.padEnd(6)} ${call.url.padEnd(18)} → ${res.status} ${JSON.stringify(res.body)}`);
}
console.log("\nregistro:\n" + log.join("\n"));

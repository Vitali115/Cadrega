// node src/cli.ts [data/items.csv]: il report del magazzino dopo i movimenti del giorno.
import { readFileSync } from "node:fs";
import { parseItems } from "./csv.ts";
import { Inventory } from "./inventory.ts";
import { stockReport } from "./report.ts";

const inventory = new Inventory();
for (const item of parseItems(readFileSync(process.argv[2] ?? "data/items.csv", "utf8"))) inventory.add(item);
inventory.receive("VIT-M6", 200);
inventory.ship("CAV-USB", 12);
inventory.ship("NAS-4T", 1);
console.log(stockReport(inventory));

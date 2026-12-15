// Il magazzino in una tabella di testo, per il terminale.
import type { Inventory, Item } from "./inventory.ts";

const euro = (n: number) => n.toFixed(2).replace(".", ",") + " €";

export function table(rows: string[][]): string {
  const widths = rows[0]!.map((_, c) => Math.max(...rows.map((r) => (r[c] ?? "").length)));
  return rows.map((r) => r.map((cell, c) => (c >= 3 ? cell.padStart(widths[c]!) : cell.padEnd(widths[c]!))).join("  ")).join("\n");
}

export function stockReport(inventory: Inventory): string {
  const items: Item[] = [...inventory.items.values()].sort((a, b) => a.category.localeCompare(b.category) || a.sku.localeCompare(b.sku));
  const rows = [["SKU", "Articolo", "Categoria", "Scorta", "Minimo", "Valore"]];
  for (const i of items) rows.push([i.sku, i.name, i.category, String(i.stock), String(i.minStock), euro(i.stock * i.price)]);
  const low = inventory.lowStock();
  return [
    table(rows),
    "",
    `Valore totale: ${euro(inventory.value())}`,
    low.length ? `Da riordinare: ${low.map((i) => `${i.sku} (${i.stock}/${i.minStock})`).join(", ")}` : "Nessun articolo da riordinare",
  ].join("\n");
}

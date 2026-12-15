import { test } from "node:test";
import assert from "node:assert/strict";
import { Inventory, type Item } from "../src/inventory.ts";

const item = (sku: string, stock: number, minStock = 5, price = 10): Item => ({ sku, name: sku, category: "test", stock, minStock, price });

test("un carico aumenta la scorta e resta nello storico", () => {
  const inv = new Inventory();
  inv.add(item("A", 3));
  inv.receive("A", 4, "2026-11-01");
  assert.equal(inv.get("A").stock, 7);
  assert.deepEqual(inv.history("A"), [{ sku: "A", delta: 4, reason: "carico", at: "2026-11-01" }]);
});

test("uno scarico oltre la scorta è rifiutato", () => {
  const inv = new Inventory();
  inv.add(item("A", 3));
  assert.throws(() => inv.ship("A", 5), /scorta insufficiente/i);
  assert.equal(inv.get("A").stock, 3);
});

test("gli articoli sotto il minimo, i più scoperti prima", () => {
  const inv = new Inventory();
  inv.add(item("A", 4, 5));
  inv.add(item("B", 0, 10));
  inv.add(item("C", 9, 5));
  assert.deepEqual(inv.lowStock().map((i) => i.sku), ["B", "A"]);
});

test("il valore è arrotondato al centesimo", () => {
  const inv = new Inventory();
  inv.add(item("A", 3, 1, 0.1));
  inv.add(item("B", 1, 1, 0.2));
  assert.equal(inv.value(), 0.5);
});

test("SKU doppi e quantità non valide sono rifiutati", () => {
  const inv = new Inventory();
  inv.add(item("A", 1));
  assert.throws(() => inv.add(item("A", 1)), /già presente/);
  assert.throws(() => inv.receive("A", 0), /intero positivo/);
  assert.throws(() => inv.receive("A", 1.5), /intero positivo/);
  assert.throws(() => inv.get("Z"), /sconosciuto/);
});

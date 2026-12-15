import { test } from "node:test";
import assert from "node:assert/strict";
import { parseItems, splitLine } from "../src/csv.ts";

test("i campi tra virgolette tengono le virgole", () => {
  assert.deepEqual(splitLine('A1,"Viti, M6",ferramenta'), ["A1", "Viti, M6", "ferramenta"]);
  assert.deepEqual(splitLine('"un ""nome""",2'), ['un "nome"', "2"]);
});

test("le colonne si leggono per nome, in qualunque ordine", () => {
  const items = parseItems("price,sku,name,category,minStock,stock\n1.5,A,Alfa,x,2,10\n");
  assert.deepEqual(items, [{ sku: "A", name: "Alfa", category: "x", stock: 10, minStock: 2, price: 1.5 }]);
});

test("una riga senza numeri validi dice quale", () => {
  assert.throws(() => parseItems("sku,name,category,stock,minStock,price\nA,Alfa,x,dieci,2,1"), /Riga 2/);
});

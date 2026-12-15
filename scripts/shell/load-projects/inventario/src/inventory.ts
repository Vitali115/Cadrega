// Il magazzino: articoli, carichi e scarichi, e quello che serve riordinare.
export type Item = {
  sku: string;
  name: string;
  category: string;
  stock: number;
  minStock: number;
  price: number;
};

export type Move = { sku: string; delta: number; reason: string; at: string };

export class Inventory {
  items = new Map<string, Item>();
  moves: Move[] = [];

  add(item: Item): void {
    if (this.items.has(item.sku)) throw new Error(`SKU già presente: ${item.sku}`);
    if (item.stock < 0 || item.minStock < 0) throw new Error(`Scorte negative per ${item.sku}`);
    this.items.set(item.sku, { ...item });
  }

  get(sku: string): Item {
    const item = this.items.get(sku);
    if (!item) throw new Error(`SKU sconosciuto: ${sku}`);
    return item;
  }

  receive(sku: string, qty: number, at = new Date().toISOString()): Item {
    if (!Number.isInteger(qty) || qty <= 0) throw new Error("La quantità deve essere un intero positivo");
    const item = this.get(sku);
    item.stock += qty;
    this.moves.push({ sku, delta: qty, reason: "carico", at });
    return item;
  }

  ship(sku: string, qty: number, at = new Date().toISOString()): Item {
    if (!Number.isInteger(qty) || qty <= 0) throw new Error("La quantità deve essere un intero positivo");
    const item = this.get(sku);
    item.stock -= qty;
    this.moves.push({ sku, delta: -qty, reason: "scarico", at });
    return item;
  }

  /** Gli articoli sotto la scorta minima, i più scoperti per primi. */
  lowStock(): Item[] {
    return [...this.items.values()]
      .filter((i) => i.stock < i.minStock)
      .sort((a, b) => a.stock - a.minStock - (b.stock - b.minStock));
  }

  /** Il valore del magazzino, in euro con due decimali. */
  value(): number {
    let total = 0;
    for (const i of this.items.values()) total += i.stock * i.price;
    return Math.round(total * 100) / 100;
  }

  history(sku: string): Move[] {
    this.get(sku);
    return this.moves.filter((m) => m.sku === sku);
  }
}

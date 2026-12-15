// Gli articoli da un CSV con intestazione: sku,name,category,stock,minStock,price.
import type { Item } from "./inventory.ts";

/** Divide una riga CSV, con i campi tra virgolette che possono contenere virgole. */
export function splitLine(line: string): string[] {
  const out: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      out.push(field);
      field = "";
    } else field += c;
  }
  out.push(field);
  return out.map((f) => f.trim());
}

export function parseItems(text: string): Item[] {
  const [header, ...rows] = text.split(/\r?\n/).filter((l) => l.trim());
  const names = splitLine(header ?? "");
  const at = (name: string) => {
    const i = names.indexOf(name);
    if (i < 0) throw new Error(`Colonna mancante: ${name}`);
    return i;
  };
  const cols = { sku: at("sku"), name: at("name"), category: at("category"), stock: at("stock"), minStock: at("minStock"), price: at("price") };
  return rows.map((row, n) => {
    const f = splitLine(row);
    const item: Item = {
      sku: f[cols.sku] ?? "",
      name: f[cols.name] ?? "",
      category: f[cols.category] ?? "",
      stock: Number(f[cols.stock]),
      minStock: Number(f[cols.minStock]),
      price: Number(f[cols.price]),
    };
    if (!item.sku || Number.isNaN(item.stock) || Number.isNaN(item.price)) throw new Error(`Riga ${n + 2} non valida: ${row}`);
    return item;
  });
}

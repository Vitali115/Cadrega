# Inventario

Un piccolo magazzino in TypeScript: articoli letti da un CSV, carichi e scarichi, gli
articoli sotto la scorta minima e il valore del magazzino, stampati in una tabella.

    node src/cli.ts data/items.csv    # il report
    node --test                       # i test (Node 24 esegue il TypeScript da sé)

Nessuna dipendenza: solo Node.

- `src/inventory.ts`: gli articoli e i movimenti
- `src/csv.ts`: la lettura del CSV
- `src/report.ts`: la tabella per il terminale

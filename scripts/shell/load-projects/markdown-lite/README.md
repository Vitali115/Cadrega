# Markdown lite

Un convertitore da Markdown a HTML in TypeScript, piccolo e senza dipendenze: titoli,
paragrafi, elenchi, citazioni, codice recintato, e nel testo codice, grassetto, corsivo e link.

    node src/cli.ts docs/esempio.md
    node --test

- `src/inline.ts`: la sintassi dentro un blocco, e la protezione dell'HTML
- `src/block.ts`: i blocchi e il loro HTML
- `src/cli.ts`: il documento convertito, con l'indice dei titoli

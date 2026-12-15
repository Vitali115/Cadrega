# Router HTTP

Un router HTTP in TypeScript senza dipendenze, provato senza socket: rotte con parametri,
query, middleware, 404 e 405; sopra, una piccola API di note in memoria.

    node src/demo.ts          # una sequenza di richieste, senza rete
    node src/server.ts 8787   # il server vero
    node --test

- `src/router.ts`: le rotte, i parametri, i middleware
- `src/app.ts`: l'API delle note
- `src/server.ts`: il router dietro `node:http`

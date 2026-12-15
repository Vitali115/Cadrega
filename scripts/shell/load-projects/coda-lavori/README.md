# Coda di lavori

Una coda di lavori in TypeScript, senza dipendenze: priorità, nuovi tentativi con un'attesa
che raddoppia, i lavori morti dopo troppi errori, e un worker con un orologio finto per
provare tutto senza aspettare.

    node src/demo.ts   # una giornata simulata
    node --test

- `src/queue.ts`: la coda, le priorità, i tentativi
- `src/worker.ts`: l'esecuzione, l'orologio finto, il diario
- `src/demo.ts`: la simulazione

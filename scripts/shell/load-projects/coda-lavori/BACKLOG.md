# Backlog

- [ ] Un lavoro con `maxAttempts: 2` si prova due volte, non tre
- [ ] Jitter sull'attesa fra i tentativi, ripetibile con un seme
- [ ] Lavori pianificati (`runAt`) e ricorrenti (ogni N minuti)
- [ ] Più worker in parallelo con un limite di concorrenza per tipo
- [ ] Timeout di un lavoro: oltre il tempo conta come fallito
- [ ] Rimettere in coda i lavori morti a mano, azzerando i tentativi
- [ ] Salvare la coda su un file JSON e riprenderla dopo un riavvio
- [ ] Dipendenze tra lavori: uno parte solo quando gli altri sono fatti
- [ ] Statistiche: tempo medio di attesa e di esecuzione per tipo
- [ ] Una CLI che legge i lavori da un file e stampa il diario

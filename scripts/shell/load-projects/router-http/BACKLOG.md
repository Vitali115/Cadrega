# Backlog

- [ ] `/note/` e `/note` sono la stessa rotta
- [ ] Rotte con il jolly finale (`/file/*percorso`)
- [ ] `PUT /note/:id` per modificare titolo, testo ed etichette, con la validazione
- [ ] Paginazione di `GET /note` con `pagina` e `perPagina`, e i link alla pagina dopo
- [ ] Middleware CORS configurabile per origine
- [ ] Limite di richieste per client (finestra scorrevole) con il 429 e `retry-after`
- [ ] Ricerca nel testo delle note (`?q=`), senza badare alle maiuscole
- [ ] Gruppi di rotte con un prefisso (`router.group("/api", ...)`)
- [ ] Risposte `HEAD` automatiche per ogni `GET`
- [ ] Salvare le note su un file JSON e rileggerle all'avvio

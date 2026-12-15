# Budget

Il budget di casa in Python, senza dipendenze: i movimenti esportati dalla banca (date e
importi all'italiana), le categorie indovinate dalla descrizione, i totali del mese, le
categorie oltre il budget. Gli importi sono `Decimal`, mai `float`.

    python3 -m budget.report data/movimenti.csv
    python3 -m unittest discover -s tests -v

- `budget/ledger.py`: il registro, i totali, i budget, la divisione di una spesa
- `budget/importer.py`: il CSV della banca
- `budget/report.py`: il riepilogo mese per mese

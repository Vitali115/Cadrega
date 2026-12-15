# Prenotazioni

Le sale riunioni in Python, senza dipendenze: le prenotazioni da un CSV, i conflitti, gli
spazi liberi della giornata e quanto ciascuna sala è occupata.

    python3 -m prenotazioni.cli 2026-11-03 data/prenotazioni.csv
    python3 -m unittest discover -s tests -v

- `prenotazioni/model.py`: una prenotazione e i suoi orari
- `prenotazioni/calendar.py`: il calendario, i conflitti, gli spazi liberi
- `prenotazioni/cli.py`: l'agenda della giornata

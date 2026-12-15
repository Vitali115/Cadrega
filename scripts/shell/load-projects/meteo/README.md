# Meteo

Statistiche meteo in Python, senza dipendenze: le misure giornaliere di alcune città da un
CSV, e per ciascuna media, mediana, il novantesimo percentile delle massime, la pioggia, la
serie più lunga di giorni secchi e la media mobile dell'ultima settimana.

    python3 -m meteo.report data/meteo.csv
    python3 -m unittest discover -s tests -v

- `meteo/load.py`: le misure e le righe da scartare
- `meteo/stats.py`: le statistiche
- `meteo/report.py`: il riepilogo per città

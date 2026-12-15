# Rotte

Le strade fra alcune città italiane in Python, senza dipendenze: un grafo non orientato dei
chilometri, il percorso più breve con Dijkstra e la città più lontana. La Sardegna e
Palermo non sono collegate al resto: servono a provare le città irraggiungibili.

    python3 -m rotte.cli Milano Bari data/rotte.csv
    python3 -m unittest discover -s tests -v

- `rotte/graph.py`: il grafo e la lettura del CSV
- `rotte/dijkstra.py`: distanze, percorso più breve, città più lontana
- `rotte/cli.py`: il percorso tappa per tappa

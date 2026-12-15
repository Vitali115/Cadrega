"""python3 -m rotte.cli Milano Bari [data/rotte.csv]: il percorso più breve, tappa per tappa."""
from __future__ import annotations

import sys

from .dijkstra import farthest, shortest_path
from .graph import load


def main(argv) -> int:
    start, end = (argv[1], argv[2]) if len(argv) > 2 else ("Milano", "Bari")
    graph = load(argv[3] if len(argv) > 3 else "data/rotte.csv")
    print(f"{len(graph.cities())} città, {graph.total_km():.0f} km di strade")
    found = shortest_path(graph, start, end)
    if not found:
        print(f"Da {start} non si arriva a {end}")
        return 1
    km, path = found
    print(f"{start} → {end}: {km} km")
    for a, b in zip(path, path[1:]):
        print(f"  {a:<10} → {b:<10} {graph.edges[a][b]:>6.0f} km")
    city, far = farthest(graph, start)
    print(f"La città più lontana da {start}: {city} ({far} km)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

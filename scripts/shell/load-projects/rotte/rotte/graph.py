"""Il grafo non orientato delle strade: città e chilometri fra quelle collegate."""
from __future__ import annotations

import csv
from typing import Dict, Iterator, List, Tuple


class Graph:
    def __init__(self) -> None:
        self.edges: Dict[str, Dict[str, float]] = {}

    def add_city(self, city: str) -> None:
        self.edges.setdefault(city, {})

    def add_road(self, a: str, b: str, km: float) -> None:
        if a == b:
            raise ValueError(f"una strada da {a} a se stessa")
        if km <= 0:
            raise ValueError(f"distanza non valida fra {a} e {b}: {km}")
        self.add_city(a)
        self.add_city(b)
        # Fra due città resta la strada più corta.
        self.edges[a][b] = min(km, self.edges[a].get(b, km))
        self.edges[b][a] = self.edges[a][b]

    def neighbours(self, city: str) -> Iterator[Tuple[str, float]]:
        if city not in self.edges:
            raise KeyError(f"città sconosciuta: {city}")
        return iter(sorted(self.edges[city].items()))

    def cities(self) -> List[str]:
        return sorted(self.edges)

    def total_km(self) -> float:
        return sum(km for a, roads in self.edges.items() for b, km in roads.items() if a < b)


def load(path: str) -> Graph:
    graph = Graph()
    with open(path, newline="", encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            if row.get("km"):
                graph.add_road(row["da"].strip(), row["a"].strip(), float(row["km"]))
            else:
                graph.add_city(row["da"].strip())
    return graph

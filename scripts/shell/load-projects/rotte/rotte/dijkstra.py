"""Il percorso più breve con l'algoritmo di Dijkstra, e qualche domanda in più sul grafo."""
from __future__ import annotations

import heapq
from typing import Dict, List, Optional, Tuple

from .graph import Graph


def distances(graph: Graph, start: str) -> Tuple[Dict[str, float], Dict[str, str]]:
    """Le distanze da `start` a ogni città raggiungibile, e da dove si arriva a ciascuna."""
    if start not in graph.edges:
        raise KeyError(f"città sconosciuta: {start}")
    dist = {start: 0.0}
    previous: Dict[str, str] = {}
    queue = [(0.0, start)]
    while queue:
        d, city = heapq.heappop(queue)
        if d > dist[city]:
            continue
        for other, km in graph.neighbours(city):
            candidate = d + km
            if candidate < dist.get(other, float("inf")):
                dist[other] = candidate
                previous[other] = city
                heapq.heappush(queue, (candidate, other))
    return dist, previous


def shortest_path(graph: Graph, start: str, end: str) -> Optional[Tuple[float, List[str]]]:
    """I chilometri e le città del percorso più breve, o None se `end` non si raggiunge."""
    dist, previous = distances(graph, start)
    path = [end]
    while path[-1] != start:
        path.append(previous[path[-1]])
    return round(dist[end], 1), list(reversed(path))


def farthest(graph: Graph, start: str) -> Tuple[str, float]:
    """La città raggiungibile più lontana da `start`."""
    dist, _ = distances(graph, start)
    city = max(dist, key=lambda c: (dist[c], c))
    return city, round(dist[city], 1)

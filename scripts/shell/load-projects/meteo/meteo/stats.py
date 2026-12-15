"""Statistiche semplici, senza dipendenze: media, mediana, percentili, medie mobili."""
from __future__ import annotations

from typing import List, Sequence


def mean(values: Sequence[float]) -> float:
    if not values:
        raise ValueError("nessun valore")
    return sum(values) / len(values)


def median(values: Sequence[float]) -> float:
    if not values:
        raise ValueError("nessun valore")
    ordered = sorted(values)
    return ordered[len(ordered) // 2]


def percentile(values: Sequence[float], p: float) -> float:
    """Il percentile p (0-100) con interpolazione lineare tra i due valori vicini."""
    if not values:
        raise ValueError("nessun valore")
    if not 0 <= p <= 100:
        raise ValueError(f"percentile fuori scala: {p}")
    ordered = sorted(values)
    rank = (len(ordered) - 1) * p / 100
    low = int(rank)
    high = min(low + 1, len(ordered) - 1)
    return ordered[low] + (ordered[high] - ordered[low]) * (rank - low)


def rolling_mean(values: Sequence[float], window: int) -> List[float]:
    """La media degli ultimi `window` valori, da quando ce ne sono abbastanza."""
    if window < 1:
        raise ValueError("finestra troppo piccola")
    out, total = [], 0.0
    for i, value in enumerate(values):
        total += value
        if i >= window:
            total -= values[i - window]
        if i >= window - 1:
            out.append(round(total / window, 3))
    return out


def longest_streak(values: Sequence[float], predicate) -> int:
    """La serie più lunga di valori consecutivi che soddisfano il predicato."""
    best = current = 0
    for value in values:
        current = current + 1 if predicate(value) else 0
        best = max(best, current)
    return best

"""Le misure dal CSV: data, città, minima, massima e pioggia; le righe sbagliate a parte."""
from __future__ import annotations

import csv
from dataclasses import dataclass
from datetime import date
from typing import List, Tuple


@dataclass(frozen=True)
class Reading:
    day: date
    city: str
    t_min: float
    t_max: float
    rain_mm: float

    @property
    def t_mean(self) -> float:
        return (self.t_min + self.t_max) / 2


def parse_row(row: dict) -> Reading:
    reading = Reading(
        day=date.fromisoformat(row["data"].strip()),
        city=row["citta"].strip(),
        t_min=float(row["t_min"]),
        t_max=float(row["t_max"]),
        rain_mm=float(row["pioggia_mm"] or 0),
    )
    if reading.t_min > reading.t_max:
        raise ValueError(f"minima {reading.t_min} sopra la massima {reading.t_max}")
    if reading.rain_mm < 0:
        raise ValueError(f"pioggia negativa: {reading.rain_mm}")
    return reading


def load(path: str) -> Tuple[List[Reading], List[str]]:
    readings, problems = [], []
    with open(path, newline="", encoding="utf-8") as handle:
        for n, row in enumerate(csv.DictReader(handle), start=2):
            try:
                readings.append(parse_row(row))
            except (KeyError, ValueError) as error:
                problems.append(f"riga {n}: {error}")
    return readings, problems

"""python3 -m meteo.report [data/meteo.csv]: il riepilogo per città."""
from __future__ import annotations

import sys
from collections import defaultdict

from .load import load
from .stats import longest_streak, mean, median, percentile, rolling_mean


def summary(readings) -> list:
    by_city = defaultdict(list)
    for r in sorted(readings, key=lambda r: r.day):
        by_city[r.city].append(r)
    rows = []
    for city, rs in sorted(by_city.items()):
        means = [r.t_mean for r in rs]
        rain = [r.rain_mm for r in rs]
        rows.append({
            "citta": city,
            "giorni": len(rs),
            "media": round(mean(means), 1),
            "mediana": round(median(means), 1),
            "p90_max": round(percentile([r.t_max for r in rs], 90), 1),
            "pioggia": round(sum(rain), 1),
            "secco": longest_streak(rain, lambda mm: mm == 0),
            "ultima_settimana": rolling_mean(means, 7)[-1] if len(means) >= 7 else None,
        })
    return rows


def main(argv) -> int:
    readings, problems = load(argv[1] if len(argv) > 1 else "data/meteo.csv")
    print(f"{'Città':<10} {'Giorni':>6} {'Media':>6} {'Mediana':>8} {'P90 max':>8} {'Pioggia':>8} {'Secco':>6} {'7 gg':>6}")
    for row in summary(readings):
        print(f"{row['citta']:<10} {row['giorni']:>6} {row['media']:>6} {row['mediana']:>8} {row['p90_max']:>8} {row['pioggia']:>8} {row['secco']:>6} {row['ultima_settimana']!s:>6}")
    for problem in problems:
        print(f"! {problem}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

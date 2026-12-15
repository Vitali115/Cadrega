"""python3 -m prenotazioni.cli 2026-11-03 [data/prenotazioni.csv]: l'agenda della giornata per sala."""
from __future__ import annotations

import csv
import sys
from datetime import date

from .calendar import Calendar, Conflict
from .model import Booking


def load(path: str, calendar: Calendar) -> list:
    problems = []
    with open(path, newline="", encoding="utf-8") as handle:
        for n, row in enumerate(csv.DictReader(handle), start=2):
            try:
                calendar.add(Booking.from_row(row))
            except (Conflict, ValueError) as error:
                problems.append(f"riga {n}: {error}")
    return problems


def main(argv: list) -> int:
    day = date.fromisoformat(argv[1] if len(argv) > 1 else "2026-11-03")
    calendar = Calendar()
    problems = load(argv[2] if len(argv) > 2 else "data/prenotazioni.csv", calendar)
    for room in sorted(calendar.bookings):
        print(f"== {room} ({calendar.occupancy(room, day):.0%} occupata)")
        for b in calendar.day(room, day):
            print(f"  {b.start:%H:%M}-{b.end:%H:%M}  {b.who:<10} {b.title}")
        free = ", ".join(f"{s:%H:%M}-{e:%H:%M}" for s, e in calendar.free_slots(room, day))
        print(f"  libera: {free or 'mai'}")
    for problem in problems:
        print(f"! {problem}")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

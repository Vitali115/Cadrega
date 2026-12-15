"""Una prenotazione: la sala, chi la prende, l'inizio e la fine."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

FORMAT = "%Y-%m-%d %H:%M"


def parse_time(text: str) -> datetime:
    try:
        return datetime.strptime(text.strip(), FORMAT)
    except ValueError as error:
        raise ValueError(f"Orario non valido: {text!r} (atteso AAAA-MM-GG HH:MM)") from error


@dataclass(frozen=True)
class Booking:
    room: str
    who: str
    start: datetime
    end: datetime
    title: str = ""

    def __post_init__(self) -> None:
        if self.end <= self.start:
            raise ValueError(f"La prenotazione di {self.who} finisce prima di iniziare")

    @property
    def minutes(self) -> int:
        return int((self.end - self.start).total_seconds() // 60)

    def overlaps(self, other: "Booking") -> bool:
        """Due prenotazioni della stessa sala si sovrappongono."""
        return self.room == other.room and self.start <= other.end and other.start <= self.end

    @classmethod
    def from_row(cls, row: dict) -> "Booking":
        return cls(
            room=row["sala"].strip(),
            who=row["chi"].strip(),
            start=parse_time(row["inizio"]),
            end=parse_time(row["fine"]),
            title=row.get("titolo", "").strip(),
        )

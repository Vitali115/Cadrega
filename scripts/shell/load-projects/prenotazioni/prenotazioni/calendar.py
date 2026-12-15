"""Il calendario delle sale: aggiunge prenotazioni, rifiuta i conflitti, trova gli spazi liberi."""
from __future__ import annotations

from datetime import date, datetime, time, timedelta
from typing import Dict, List, Tuple

from .model import Booking


class Conflict(Exception):
    def __init__(self, booking: Booking, other: Booking) -> None:
        super().__init__(
            f"{booking.room}: {booking.who} ({booking.start:%H:%M}-{booking.end:%H:%M}) "
            f"si sovrappone a {other.who} ({other.start:%H:%M}-{other.end:%H:%M})"
        )
        self.booking = booking
        self.other = other


class Calendar:
    def __init__(self, opening: time = time(8, 0), closing: time = time(19, 0)) -> None:
        self.opening = opening
        self.closing = closing
        self.bookings: Dict[str, List[Booking]] = {}

    def add(self, booking: Booking) -> Booking:
        if booking.start.time() < self.opening or booking.end.time() > self.closing:
            raise ValueError(f"{booking.room} è aperta dalle {self.opening:%H:%M} alle {self.closing:%H:%M}")
        for other in self.bookings.get(booking.room, []):
            if booking.overlaps(other):
                raise Conflict(booking, other)
        self.bookings.setdefault(booking.room, []).append(booking)
        self.bookings[booking.room].sort(key=lambda b: b.start)
        return booking

    def cancel(self, room: str, start: datetime) -> Booking:
        for booking in self.bookings.get(room, []):
            if booking.start == start:
                self.bookings[room].remove(booking)
                return booking
        raise KeyError(f"Nessuna prenotazione di {room} alle {start:%H:%M}")

    def day(self, room: str, day: date) -> List[Booking]:
        return [b for b in self.bookings.get(room, []) if b.start.date() == day]

    def free_slots(self, room: str, day: date, minutes: int = 30) -> List[Tuple[datetime, datetime]]:
        """Gli intervalli liberi di almeno `minutes` minuti nella giornata."""
        cursor = datetime.combine(day, self.opening)
        end_of_day = datetime.combine(day, self.closing)
        free = []
        for booking in self.day(room, day):
            if booking.start - cursor >= timedelta(minutes=minutes):
                free.append((cursor, booking.start))
            cursor = max(cursor, booking.end)
        if end_of_day - cursor >= timedelta(minutes=minutes):
            free.append((cursor, end_of_day))
        return free

    def occupancy(self, room: str, day: date) -> float:
        """La frazione della giornata in cui la sala è occupata."""
        total = (datetime.combine(day, self.closing) - datetime.combine(day, self.opening)).total_seconds() / 60
        used = sum(b.minutes for b in self.day(room, day))
        return round(used / total, 3)

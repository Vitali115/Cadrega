import unittest
from datetime import date, datetime

from prenotazioni.calendar import Calendar, Conflict
from prenotazioni.model import Booking


def booking(room, who, start, end):
    return Booking(room, who, datetime.fromisoformat(f"2026-11-03 {start}"), datetime.fromisoformat(f"2026-11-03 {end}"))


class CalendarTest(unittest.TestCase):
    def test_overlapping_bookings_are_refused(self):
        cal = Calendar()
        cal.add(booking("Blu", "Anna", "09:00", "10:00"))
        with self.assertRaises(Conflict):
            cal.add(booking("Blu", "Marco", "09:30", "10:30"))

    def test_back_to_back_bookings_are_allowed(self):
        cal = Calendar()
        cal.add(booking("Blu", "Anna", "09:00", "10:00"))
        cal.add(booking("Blu", "Marco", "10:00", "11:00"))
        self.assertEqual([b.who for b in cal.day("Blu", date(2026, 11, 3))], ["Anna", "Marco"])

    def test_other_rooms_do_not_conflict(self):
        cal = Calendar()
        cal.add(booking("Blu", "Anna", "09:00", "10:00"))
        cal.add(booking("Verde", "Marco", "09:00", "10:00"))
        self.assertEqual(len(cal.bookings), 2)

    def test_free_slots(self):
        cal = Calendar()
        cal.add(booking("Blu", "Anna", "09:00", "10:00"))
        cal.add(booking("Blu", "Marco", "10:15", "18:45"))
        slots = [(s.strftime("%H:%M"), e.strftime("%H:%M")) for s, e in cal.free_slots("Blu", date(2026, 11, 3))]
        self.assertEqual(slots, [("08:00", "09:00")])

    def test_outside_opening_hours(self):
        with self.assertRaises(ValueError):
            Calendar().add(booking("Blu", "Anna", "07:00", "08:30"))

    def test_occupancy(self):
        cal = Calendar()
        cal.add(booking("Blu", "Anna", "08:00", "13:30"))
        self.assertEqual(cal.occupancy("Blu", date(2026, 11, 3)), 0.5)


if __name__ == "__main__":
    unittest.main()

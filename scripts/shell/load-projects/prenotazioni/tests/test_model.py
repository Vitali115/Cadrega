import unittest

from prenotazioni.model import Booking, parse_time


class ModelTest(unittest.TestCase):
    def test_parse_time(self):
        self.assertEqual(parse_time(" 2026-11-03 09:30 ").hour, 9)
        with self.assertRaises(ValueError):
            parse_time("3/11/2026 9:30")

    def test_end_before_start(self):
        with self.assertRaises(ValueError):
            Booking("Blu", "Anna", parse_time("2026-11-03 10:00"), parse_time("2026-11-03 09:00"))

    def test_from_row(self):
        b = Booking.from_row({"sala": "Blu ", "chi": "Anna", "inizio": "2026-11-03 09:00", "fine": "2026-11-03 09:45", "titolo": "Stand-up"})
        self.assertEqual((b.room, b.minutes, b.title), ("Blu", 45, "Stand-up"))


if __name__ == "__main__":
    unittest.main()

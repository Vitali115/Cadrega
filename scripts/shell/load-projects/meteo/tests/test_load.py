import unittest

from meteo.load import parse_row


class LoadTest(unittest.TestCase):
    def test_parse_row(self):
        r = parse_row({"data": "2026-10-01", "citta": " Torino ", "t_min": "8.5", "t_max": "17.5", "pioggia_mm": ""})
        self.assertEqual((r.city, r.t_mean, r.rain_mm), ("Torino", 13.0, 0.0))

    def test_min_above_max(self):
        with self.assertRaises(ValueError):
            parse_row({"data": "2026-10-01", "citta": "Torino", "t_min": "20", "t_max": "10", "pioggia_mm": "0"})


if __name__ == "__main__":
    unittest.main()

import unittest

from meteo.stats import longest_streak, mean, median, percentile, rolling_mean


class StatsTest(unittest.TestCase):
    def test_mean(self):
        self.assertEqual(mean([1, 2, 3, 4]), 2.5)
        with self.assertRaises(ValueError):
            mean([])

    def test_median_odd(self):
        self.assertEqual(median([5, 1, 3]), 3)

    def test_median_even_is_the_average_of_the_middle_two(self):
        self.assertEqual(median([4, 1, 3, 2]), 2.5)

    def test_percentile(self):
        self.assertEqual(percentile([10, 20, 30, 40, 50], 50), 30)
        self.assertAlmostEqual(percentile([10, 20, 30, 40], 90), 37.0)
        self.assertEqual(percentile([7], 99), 7)

    def test_rolling_mean(self):
        self.assertEqual(rolling_mean([1, 2, 3, 4, 5], 3), [2.0, 3.0, 4.0])
        self.assertEqual(rolling_mean([1, 2], 3), [])

    def test_longest_streak(self):
        self.assertEqual(longest_streak([0, 0, 1, 0, 0, 0, 2], lambda v: v == 0), 3)


if __name__ == "__main__":
    unittest.main()

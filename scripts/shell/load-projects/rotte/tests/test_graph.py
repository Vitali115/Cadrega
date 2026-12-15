import unittest

from rotte.graph import Graph


class GraphTest(unittest.TestCase):
    def test_keeps_the_shorter_road(self):
        g = Graph()
        g.add_road("A", "B", 30)
        g.add_road("B", "A", 20)
        self.assertEqual(list(g.neighbours("A")), [("B", 20)])
        self.assertEqual(g.total_km(), 20)

    def test_invalid_roads(self):
        g = Graph()
        with self.assertRaises(ValueError):
            g.add_road("A", "A", 3)
        with self.assertRaises(ValueError):
            g.add_road("A", "B", 0)
        with self.assertRaises(KeyError):
            list(g.neighbours("Z"))


if __name__ == "__main__":
    unittest.main()

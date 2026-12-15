import unittest

from rotte.dijkstra import farthest, shortest_path
from rotte.graph import Graph


def sample():
    g = Graph()
    g.add_road("A", "B", 10)
    g.add_road("B", "C", 10)
    g.add_road("A", "C", 25)
    g.add_road("C", "D", 5)
    g.add_city("Isola")
    return g


class DijkstraTest(unittest.TestCase):
    def test_shortest_path(self):
        self.assertEqual(shortest_path(sample(), "A", "D"), (25.0, ["A", "B", "C", "D"]))

    def test_same_city(self):
        self.assertEqual(shortest_path(sample(), "B", "B"), (0.0, ["B"]))

    def test_unreachable_city_gives_none(self):
        self.assertIsNone(shortest_path(sample(), "A", "Isola"))

    def test_farthest(self):
        self.assertEqual(farthest(sample(), "A"), ("D", 25.0))


if __name__ == "__main__":
    unittest.main()

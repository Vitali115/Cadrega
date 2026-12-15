import unittest
from datetime import date
from decimal import Decimal

from budget.ledger import Ledger, money, split_equally


class LedgerTest(unittest.TestCase):
    def test_money_rounds_half_up(self):
        self.assertEqual(money("2.675"), Decimal("2.68"))
        self.assertEqual(money(0.1 + 0.2), Decimal("0.30"))

    def test_monthly_totals(self):
        ledger = Ledger()
        ledger.add(date(2026, 10, 1), "1500", "stipendio")
        ledger.add(date(2026, 10, 3), "-45.20", "Spesa")
        ledger.add(date(2026, 11, 2), "-10", "")
        totals = ledger.monthly_totals()
        self.assertEqual(totals["2026-10"], {"entrate": Decimal("1500.00"), "uscite": Decimal("-45.20")})
        self.assertEqual(ledger.entries[2].category, "altro")

    def test_over_budget(self):
        ledger = Ledger()
        ledger.set_budget("svago", 100)
        ledger.add(date(2026, 10, 5), "-80", "svago")
        ledger.add(date(2026, 10, 9), "-35.50", "svago")
        self.assertEqual(ledger.over_budget("2026-10"), {"svago": Decimal("15.50")})

    def test_split_sums_to_the_amount(self):
        parts = split_equally("100.00", 3)
        self.assertEqual(sum(parts), Decimal("100.00"))
        self.assertEqual(sorted(parts), [Decimal("33.33"), Decimal("33.33"), Decimal("33.34")])


if __name__ == "__main__":
    unittest.main()

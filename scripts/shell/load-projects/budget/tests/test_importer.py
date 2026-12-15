import unittest
from decimal import Decimal

from budget.importer import RULES, guess_category, italian_amount


class ImporterTest(unittest.TestCase):
    def test_italian_amount(self):
        self.assertEqual(italian_amount("-1.234,56"), Decimal("-1234.56"))
        self.assertEqual(italian_amount(" 12,00 € "), Decimal("12.00"))
        with self.assertRaises(ValueError):
            italian_amount("dodici")

    def test_guess_category(self):
        self.assertEqual(guess_category("PAGAMENTO POS ESSELUNGA MILANO", RULES), "spesa")
        self.assertEqual(guess_category("bonifico a Mario", RULES), "altro")


if __name__ == "__main__":
    unittest.main()

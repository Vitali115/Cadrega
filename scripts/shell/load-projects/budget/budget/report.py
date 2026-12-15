"""python3 -m budget.report [data/movimenti.csv]: entrate, uscite e categorie per mese."""
from __future__ import annotations

import sys

from .importer import import_csv
from .ledger import Ledger


def euro(value) -> str:
    text = f"{abs(value):,.2f}".replace(",", "X").replace(".", ",").replace("X", ".")
    return f"{'-' if value < 0 else ''}{text} €"


def main(argv) -> int:
    ledger = Ledger()
    problems = import_csv(argv[1] if len(argv) > 1 else "data/movimenti.csv", ledger)
    for category, limit in {"spesa": 450, "svago": 120, "auto": 150}.items():
        ledger.set_budget(category, limit)
    for month, totals in ledger.monthly_totals().items():
        balance = totals["entrate"] + totals["uscite"]
        print(f"== {month}: entrate {euro(totals['entrate'])}, uscite {euro(totals['uscite'])}, saldo {euro(balance)}")
        for category, spent in ledger.by_category(month).items():
            print(f"   {category:<10} {euro(spent):>12}")
        for category, over in ledger.over_budget(month).items():
            print(f"   ! {category} oltre il budget di {euro(over)}")
    for problem in problems:
        print(f"! {problem}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

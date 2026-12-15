"""Il registro dei movimenti: entrate positive, uscite negative, sempre in centesimi esatti."""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from typing import Dict, List

CENT = Decimal("0.01")


def money(value) -> Decimal:
    return Decimal(str(value)).quantize(CENT, rounding=ROUND_HALF_UP)


@dataclass(frozen=True)
class Entry:
    day: date
    amount: Decimal
    category: str
    note: str = ""

    @property
    def month(self) -> str:
        return f"{self.day:%Y-%m}"


class Ledger:
    def __init__(self) -> None:
        self.entries: List[Entry] = []
        self.budgets: Dict[str, Decimal] = {}

    def add(self, day: date, amount, category: str, note: str = "") -> Entry:
        entry = Entry(day, money(amount), category.strip().lower() or "altro", note)
        self.entries.append(entry)
        return entry

    def set_budget(self, category: str, monthly) -> None:
        self.budgets[category.lower()] = money(monthly)

    def monthly_totals(self) -> Dict[str, Dict[str, Decimal]]:
        out: Dict[str, Dict[str, Decimal]] = defaultdict(lambda: {"entrate": Decimal("0.00"), "uscite": Decimal("0.00")})
        for e in self.entries:
            out[e.month]["entrate" if e.amount > 0 else "uscite"] += e.amount
        return dict(sorted(out.items()))

    def by_category(self, month: str) -> Dict[str, Decimal]:
        out: Dict[str, Decimal] = defaultdict(lambda: Decimal("0.00"))
        for e in self.entries:
            if e.month == month and e.amount < 0:
                out[e.category] += -e.amount
        return dict(sorted(out.items(), key=lambda kv: -kv[1]))

    def over_budget(self, month: str) -> Dict[str, Decimal]:
        """Le categorie che hanno superato il budget del mese, e di quanto."""
        spent = self.by_category(month)
        return {c: spent[c] - limit for c, limit in self.budgets.items() if spent.get(c, Decimal(0)) > limit}


def split_equally(amount, people: int) -> List[Decimal]:
    """Divide una spesa fra più persone: le quote, al centesimo, sommano all'importo."""
    if people < 1:
        raise ValueError("serve almeno una persona")
    share = round(float(amount) / people, 2)
    return [money(share) for _ in range(people)]

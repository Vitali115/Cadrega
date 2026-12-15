"""I movimenti esportati dalla banca: date italiane, importi con la virgola e il punto delle migliaia."""
from __future__ import annotations

import csv
from datetime import datetime
from decimal import Decimal, InvalidOperation
from typing import List, Tuple

from .ledger import Ledger


def italian_amount(text: str) -> Decimal:
    """'-1.234,56' → Decimal('-1234.56')."""
    clean = text.strip().replace("€", "").replace(" ", "").replace(".", "").replace(",", ".")
    try:
        return Decimal(clean)
    except InvalidOperation as error:
        raise ValueError(f"importo non valido: {text!r}") from error


def guess_category(description: str, rules: List[Tuple[str, str]]) -> str:
    lower = description.lower()
    for word, category in rules:
        if word in lower:
            return category
    return "altro"


RULES = [("supermercato", "spesa"), ("esselunga", "spesa"), ("coop", "spesa"), ("affitto", "casa"), ("enel", "bollette"),
         ("acqua", "bollette"), ("stipendio", "stipendio"), ("benzina", "auto"), ("autostrade", "auto"), ("farmacia", "salute"),
         ("ristorante", "svago"), ("cinema", "svago")]


def import_csv(path: str, ledger: Ledger) -> List[str]:
    problems = []
    with open(path, newline="", encoding="utf-8") as handle:
        for n, row in enumerate(csv.DictReader(handle, delimiter=";"), start=2):
            try:
                day = datetime.strptime(row["Data"].strip(), "%d/%m/%Y").date()
                amount = italian_amount(row["Importo"])
                ledger.add(day, amount, guess_category(row["Descrizione"], RULES), row["Descrizione"].strip())
            except (KeyError, ValueError) as error:
                problems.append(f"riga {n}: {error}")
    return problems

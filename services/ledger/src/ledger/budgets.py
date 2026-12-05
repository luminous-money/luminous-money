"""Budgets (Budgets and goals): a budget is a fund that refills, for spending.

- **A budget's amount** is a dated version (`custom "fund-budget"`, see `funds.put_budget`): what
  it takes from Unallocated on each period's first day, its periods counted from the version's
  date, every N days, weeks, months or years (months on the start's day, clamped to short ones).
- **What it pays for** is worked out by `fundbook`: the expense accounts it owns, and splits
  naming it. Unconfirmed transactions count, shown apart. Read through the outflows lens when any
  account counts as spending (a loan's principal, escrow), through expenses otherwise.
- **The monthly total** is Expenses' own budget, Fava's `custom "budget" "Expenses" "monthly"
  10500 USD`, versioned by date: about what the household spends a month. **Other** is it less
  the budgets per month, against what Unallocated paid for. What goals pay for isn't counted.
- **Status** measures every budget with an amount in force on a day, over its current period (or
  per month, `basis="month"`), and this calendar month's total, budgets and Other.
"""

from __future__ import annotations

import datetime
from decimal import Decimal
from typing import Literal

from . import engine, fundbook, funds, models
from .fundbook import UNALLOCATED, FundRefused
from .service import Ledger

TYPE = "budget"
CENT = Decimal("0.01")


def totals(ledger: Ledger, book_id: str) -> list[models.SpendingTotal]:
    """The monthly total's versions, oldest first."""
    book = fundbook.Book.load(ledger, book_id)
    return [
        models.SpendingTotal(
            id=i, start=start, amount=models.Amount(number=engine.decimal_text(n), currency=c), updated_at=book.versions[i]
        )
        for i, start, n, c in book.total
    ]


def put_total(ledger: Ledger, book_id: str, t: models.SpendingTotalIn) -> models.SpendingTotal | None:
    """Write the monthly total's version starting `t.start` (new, or replacing the one there).
    Ending it with nothing before removes that version instead; returns None then."""
    book = fundbook.Book.load(ledger, book_id)
    amount = Decimal(t.amount).quantize(CENT)
    if amount < 0:
        raise FundRefused("the monthly total is 0 or more")
    there = next(((i, start) for i, start, _, _ in book.total if start == t.start), None)
    if there is not None:
        ledger.store.check_version(book_id, there[0], t.updated_at or "")
    if amount == 0 and not any(start < t.start and n > 0 for _, start, n, _ in book.total):
        if there is not None:
            ledger.delete(book_id, there[0], expected=book.versions[there[0]])
        return None
    text = f'{t.start.isoformat()} custom "{TYPE}" "Expenses" "monthly" {engine.decimal_text(amount)} {book.operating}\n'
    directive = engine.parse_one(text, there[0] if there else None)
    ledger._put(book_id, directive, book.versions.get(there[0]) if there else None)
    return next(v for v in totals(ledger, book_id) if v.id == directive.id)


def status(ledger: Ledger, book_id: str, on: datetime.date, basis: Literal["period", "month"]) -> models.BudgetStatus:
    """Every budget with an amount in force on `on` (not archived by then), measured over its
    current period (or, by `basis="month"`, restated per month and measured over `on`'s month),
    and this calendar month's total, budgets and Other."""
    book, _ = fundbook.loaded(ledger, book_id)
    found = funds.timeline(ledger, book_id, on, later=False)
    lens = fundbook.lens_of(book)
    currency = book.operating
    linked = book.owners.linked(on)
    month = fundbook.month_of(on)
    end_of = on + fundbook.DAY

    def money(number: Decimal) -> models.Amount:
        return models.Amount(number=engine.decimal_text(number.quantize(CENT)), currency=currency)

    lines = []
    budgets_per_month = Decimal(0)
    budgets_spent = Decimal(0)
    for key, (_, decl) in sorted(book.declared.items()):
        if decl.kind != engine.KIND_BUDGET or (decl.archived and decl.archived <= on):
            continue
        current = book.budget_in_force(decl.name, on)
        if current is None or current[1].number <= 0:
            continue
        version_id, v = current
        monthly = fundbook.per_year(v) / 12
        budgets_per_month += monthly
        budgets_spent += found.spent(decl.name, month[0], min(month[1], end_of), lens)
        start, end = fundbook.period_on(v.date, v.unit, v.every, on) if basis == "period" else month
        budget = v.number if basis == "period" else monthly
        # What it carried in: its balance as the period began, before its refill (a budget that
        # rolls over; topping up, there may be no refill at all).
        before = [e for e in found.of(decl.name) if e.date < start and e.currency == currency]
        carried = before[-1].balance if before and v.rollover else Decimal(0)
        lines.append(
            models.BudgetLine(
                fund=decl.name,
                muted=decl.muted,
                accounts=sorted(a for a, f in linked.items() if f.casefold() == key),
                version=funds.budget_model(version_id, v, book.versions.get(version_id, "")),
                period_start=start,
                period_end=end,
                budget=money(budget),
                target=money(v.target * budget / v.number) if v.target is not None else None,
                carried=money(carried),
                spent=money(found.spent(decl.name, start, min(end, end_of), lens)),
                unconfirmed=money(found.spent(decl.name, start, min(end, end_of), lens, unconfirmed=True)),
                covered=money(
                    sum(
                        (e.number for e in found.of(decl.name) if e.kind == "cover" and start <= e.date < end),
                        Decimal(0),
                    )
                ),
                left=money(found.held(decl.name).get(currency, Decimal(0))),
            )
        )
    total = book.total_on(on)
    other_spent = found.spent(UNALLOCATED, month[0], min(month[1], end_of), lens)
    return models.BudgetStatus(
        on=on,
        basis=basis,
        lens=lens,
        lines=lines,
        summary=models.BudgetSummary(
            month_start=month[0],
            total=money(total) if total is not None else None,
            budgets=money(budgets_per_month),
            spent=money(budgets_spent + other_spent),
            other=models.BudgetOther(
                budget=money(total - budgets_per_month) if total is not None else None, spent=money(other_spent)
            ),
        ),
    )

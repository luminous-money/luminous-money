"""Budgets (Budgets and goals): a budget is a fund that refills. Its versions, refills, what's left at
a period's end, covers, status, and the monthly total with Other."""

import datetime
from decimal import Decimal

import pytest
from conftest import USER, http

from ledger import budgets, funds, models
from ledger.fundbook import FundRefused
from ledger.store import StaleVersion

BOOK = "book"
D = datetime.date
TEXT = """option "operating_currency" "USD"
2026-01-01 open Assets:Bank:Checking USD
2026-01-01 open Assets:Bank:Savings USD
2026-01-01 open Liabilities:Card USD
2026-01-01 open Expenses:Groceries
2026-01-01 open Expenses:Baby:Toys
2026-01-01 open Expenses:Fun
2026-01-01 open Expenses:Repairs
2026-01-01 open Income:Salary
2026-01-01 open Equity:Opening-Balances
2026-01-01 custom "fund" "Groceries"
  kind: "budget"
2026-01-01 custom "fund" "Baby"
  kind: "budget"
2026-01-01 custom "fund" "Emergency"
2026-01-01 custom "fund-account" Expenses:Groceries "Groceries"
2026-01-01 custom "fund-account" Expenses:Baby "Baby"
2026-01-01 * "Opening balance"
  Assets:Bank:Checking  5000.00 USD
  Equity:Opening-Balances
"""
OCT = D(2026, 10, 1)
ON = D(2026, 10, 15)


@pytest.fixture
def book(ledger):
    ledger.apply_text(BOOK, TEXT, owner_id=USER)
    return ledger


def budget(ledger, fund, amount, unit="month", every=1, start=OCT, **rest):
    return funds.put_budget(ledger, BOOK, fund, models.FundBudgetIn(start=start, amount=amount, unit=unit, every=every, **rest))


def spend(ledger, day, amount, account="Expenses:Groceries", flag="*", fund=None, paid_from="Liabilities:Card"):
    ledger.create_transaction(
        BOOK,
        models.TransactionIn(
            date=day,
            flag=flag,
            narration="Spent",
            postings=[
                models.Posting(account=paid_from, units=models.Amount(number=str(-Decimal(amount)), currency="USD")),
                models.Posting(account=account, fund=fund),
            ],
        ),
    )


def lines(ledger, on=ON, basis="period"):
    return {line.fund: line for line in budgets.status(ledger, BOOK, on, basis).lines}


def held(ledger, fund, on):
    return funds.timeline(ledger, BOOK, on, later=False).held(fund).get("USD")


def test_a_version_is_a_fund_budget_directive_and_the_same_start_replaces_it(book):
    made = budget(book, "groceries", "850", target="600", rollover=True)
    text = book.export(BOOK)
    assert '2026-10-01 custom "fund-budget" "Groceries" "monthly" 850.00 USD' in text
    assert "target: 600.00 USD" in text and "rollover: TRUE" in text
    assert (made.fund, made.amount.number, made.target.number, made.rollover) == ("Groceries", "850.00", "600.00", True)
    with pytest.raises(StaleVersion):
        budget(book, "Groceries", "900", updated_at="stale")
    changed = budget(book, "Groceries", "900", updated_at=made.updated_at, leftover="Emergency")
    assert changed.id == made.id and (changed.rollover, changed.leftover) == (False, "Emergency")
    budget(book, "Groceries", "100", unit="week", every=2, start=D(2026, 11, 1))
    assert [(v.start, v.amount.number, v.unit, v.every) for v in funds.listing(book, BOOK).budgets] == [
        (OCT, "900.00", "month", 1),
        (D(2026, 11, 1), "100.00", "week", 2),
    ]



def test_a_budgets_amount_is_checked(book):
    for fund, amount, rest, problem in [
        ("Emergency", "100", {}, "Emergency is a goal: only a budget has an amount per period"),
        ("Groceries", "-1", {}, "a budget is 0 or more"),
        ("Groceries", "100", {"target": "150"}, "a target is more than 0 and no more than the budget"),
        ("Groceries", "100", {"target": "0"}, "a target is more than 0 and no more than the budget"),
        ("Groceries", "100", {"leftover": "groceries"}, "what's left goes to another fund; to keep it, it rolls over"),
        ("Groceries", "100", {"leftover": "Nope"}, "there's no fund called Nope"),
    ]:
        with pytest.raises(FundRefused) as refused:
            budget(book, fund, amount, **rest)
        assert str(refused.value) == problem


def test_ending_a_budget_keeps_earlier_periods_or_removes_it_when_nothing_was_before(book):
    budget(book, "Groceries", "850")
    ended = budget(book, "Groceries", "0", start=D(2026, 12, 1))
    assert ended.amount.number == "0.00"
    assert "Groceries" not in lines(book, D(2026, 12, 15))
    assert budget(book, "Baby", "0") is None
    assert [v.fund for v in funds.listing(book, BOOK).budgets] == ["Groceries", "Groceries"]


def test_a_budget_refills_on_each_periods_first_day_and_what_is_left_goes_to_unallocated(book):
    budget(book, "Groceries", "850", start=D(2026, 9, 1))
    spend(book, D(2026, 9, 10), "600.00")
    assert held(book, "Groceries", D(2026, 9, 30)) == 250
    assert held(book, "Groceries", D(2026, 10, 1)) == 850  # 250 went back; 850 came in
    history = funds.history(book, BOOK, "Groceries").entries
    # Both on the new period's first day: no day ends with it emptied and not yet refilled.
    assert [(e.kind, e.date, e.amount.number, e.other) for e in history if e.date <= OCT][:3] == [
        ("refill", OCT, "850.00", "Unallocated"),
        ("leftover", OCT, "-250.00", "Unallocated"),
        ("transaction", D(2026, 9, 10), "-600.00", None),
    ]


def test_rolling_over_it_can_top_up_to_its_amount_or_add_it_all(book):
    budget(book, "Groceries", "850", start=D(2026, 9, 1), rollover=True, top_up=True)
    budget(book, "Baby", "100", start=D(2026, 9, 1), rollover=True)
    spend(book, D(2026, 9, 10), "600.00")
    assert held(book, "Groceries", OCT) == 850  # 250 stayed; 600 tops it up
    assert held(book, "Baby", OCT) == 200  # 100 stayed; 100 more
    refills = [(e.date, e.amount.number) for e in funds.history(book, BOOK, "Groceries").entries if e.kind == "refill"]
    assert refills[0] == (OCT, "600.00")
    found = lines(book)
    assert (found["Groceries"].carried.number, found["Groceries"].left.number) == ("250.00", "850.00")


def test_topped_up_with_its_amount_left_it_takes_nothing(book):
    budget(book, "Baby", "100", start=D(2026, 9, 1), rollover=True, top_up=True)
    assert held(book, "Baby", OCT) == 100
    assert [e.date for e in funds.history(book, BOOK, "Baby").entries if e.kind == "refill"] == [D(2026, 9, 1)]
    assert lines(book)["Baby"].carried.number == "100.00"


def test_topping_up_is_kept_only_rolling_over(book):
    made = budget(book, "Groceries", "850", rollover=True, top_up=True)
    assert (made.rollover, made.top_up) == (True, True)
    assert 'refill: "top-up"' in book.export(BOOK)
    plain = budget(book, "Groceries", "850", top_up=True, updated_at=made.updated_at)
    assert (plain.rollover, plain.top_up) == (False, False)
    assert 'refill: "top-up"' not in book.export(BOOK)


def test_what_is_left_can_stay_or_go_to_a_fund(book):
    budget(book, "Groceries", "850", start=D(2026, 9, 1), rollover=True)
    budget(book, "Baby", "100", start=D(2026, 9, 1), leftover="Emergency")
    spend(book, D(2026, 9, 10), "600.00")
    found = lines(book, ON)
    assert (found["Groceries"].carried.number, found["Groceries"].left.number) == ("250.00", "1100.00")
    assert (found["Baby"].carried.number, held(book, "Emergency", ON)) == ("0.00", 100)


def test_overspending_is_covered_by_unallocated_that_day_and_a_move_can_take_its_place(book):
    budget(book, "Groceries", "100")
    spend(book, D(2026, 10, 5), "130.00")
    [cover] = funds.covers(book, BOOK)
    assert (cover.fund, cover.date, cover.unallocated.number) == ("Groceries", D(2026, 10, 5), "30.00")
    assert (cover.short.number, cover.moves) == ("30.00", [])
    assert lines(book)["Groceries"].covered.number == "30.00"
    assert lines(book)["Groceries"].left.number == "0.00"
    assert funds.covers(book, BOOK, since=D(2026, 10, 6)) == []
    # A move from another fund the same day replaces it.
    funds.create_move(
        book,
        BOOK,
        models.FundMoveIn(
            date=D(2026, 10, 1), from_fund="Unallocated", to_fund="Emergency", amount=models.Amount(number="500.00", currency="USD")
        ),
    )
    move = funds.create_move(
        book,
        BOOK,
        models.FundMoveIn(
            date=D(2026, 10, 5), from_fund="Emergency", to_fund="Groceries", amount=models.Amount(number="10.00", currency="USD")
        ),
    )
    # Some of it, and Unallocated covers the rest; then all of it. The cover's still there to see.
    [cover] = funds.covers(book, BOOK)
    assert (cover.short.number, cover.unallocated.number, [m.id for m in cover.moves]) == ("30.00", "20.00", [move.id])
    move = funds.patch_move(
        book,
        BOOK,
        move.id,
        models.FundMovePatch(amount=models.Amount(number="30.00", currency="USD"), updated_at=move.updated_at),
    )
    [cover] = funds.covers(book, BOOK)
    assert (cover.short.number, Decimal(cover.unallocated.number), cover.moves) == ("30.00", 0, [move])
    assert lines(book)["Groceries"].covered.number == "0.00"
    # The move deleted, Unallocated's cover is back.
    funds.delete_move(book, BOOK, move.id, move.updated_at)
    [cover] = funds.covers(book, BOOK)
    assert (cover.unallocated.number, cover.moves) == ("30.00", [])
    # A goal owning an account isn't covered: it's what its accounts are worth (and now it's the
    # card's owner that the groceries were paid from).
    funds.create_link(book, BOOK, models.FundAccountIn(account="Liabilities:Card", fund="Emergency", date=D(2026, 10, 1)))
    assert funds.covers(book, BOOK) == []


def test_moves_are_covers_only_where_it_would_have_been_short(book):
    def move(day, from_fund, to_fund, number):
        amount = models.Amount(number=number, currency="USD")
        funds.create_move(book, BOOK, models.FundMoveIn(date=day, from_fund=from_fund, to_fund=to_fund, amount=amount))

    budget(book, "Groceries", "100")
    move(D(2026, 10, 2), "Unallocated", "Emergency", "500.00")
    # Topped up with money left, and money passing through: nothing was short.
    move(D(2026, 10, 3), "Emergency", "Groceries", "20.00")
    spend(book, D(2026, 10, 4), "120.00")
    move(D(2026, 10, 5), "Emergency", "Groceries", "50.00")
    move(D(2026, 10, 5), "Groceries", "Emergency", "50.00")
    assert funds.covers(book, BOOK) == []
    # A move out that leaves it short is Unallocated's to cover.
    move(D(2026, 10, 6), "Groceries", "Emergency", "15.00")
    [cover] = funds.covers(book, BOOK)
    assert (cover.date, cover.short.number, cover.unallocated.number, cover.moves) == (D(2026, 10, 6), "15.00", "15.00", [])


def test_status_measures_each_period_with_refunds_unconfirmed_and_named_splits(book):
    budget(book, "Groceries", "850", target="600")
    budget(book, "Baby", "200")
    spend(book, D(2026, 10, 3), "120.00")
    spend(book, D(2026, 10, 4), "-20.00")  # a refund
    spend(book, D(2026, 10, 5), "4.50", flag="!")
    spend(book, D(2026, 10, 6), "50.00", account="Expenses:Fun", fund="Baby")
    spend(book, D(2026, 9, 20), "99.00")  # before the budget: Unallocated's
    found = lines(book)
    groceries = found["Groceries"]
    assert (groceries.period_start, groceries.period_end) == (OCT, D(2026, 11, 1))
    assert (groceries.budget.number, groceries.target.number, groceries.spent.number) == ("850.00", "600.00", "104.50")
    assert (groceries.unconfirmed.number, groceries.left.number) == ("4.50", "745.50")
    assert groceries.accounts == ["Expenses:Groceries"]
    assert (found["Baby"].spent.number, found["Baby"].left.number) == ("50.00", "150.00")


def test_periods_count_from_the_start_and_per_month_restates_them(book):
    budget(book, "Groceries", "300", unit="week", every=2, start=D(2026, 9, 28))
    spend(book, D(2026, 10, 13), "40.00")
    line = lines(book)["Groceries"]
    assert (line.period_start, line.period_end, line.spent.number) == (D(2026, 10, 12), D(2026, 10, 26), "40.00")
    monthly = lines(book, basis="month")["Groceries"]
    assert (monthly.period_start, monthly.budget.number) == (OCT, "652.23")  # 300 × 26.09 periods a year ÷ 12


def test_the_monthly_total_and_other(book):
    made = budgets.put_total(book, BOOK, models.SpendingTotalIn(start=D(2026, 9, 1), amount="3000"))
    assert '2026-09-01 custom "budget" "Expenses" "monthly" 3000.00 USD' in book.export(BOOK)
    with pytest.raises(StaleVersion):
        budgets.put_total(book, BOOK, models.SpendingTotalIn(start=D(2026, 9, 1), amount="3100", updated_at="stale"))
    budgets.put_total(book, BOOK, models.SpendingTotalIn(start=D(2026, 9, 1), amount="3100", updated_at=made.updated_at))
    budget(book, "Groceries", "850")
    budget(book, "Baby", "250")
    spend(book, D(2026, 10, 3), "100.00")
    spend(book, D(2026, 10, 4), "300.00", account="Expenses:Fun")  # Unallocated's: Other
    spend(book, D(2026, 10, 5), "1000.00", account="Expenses:Repairs", fund="Emergency")  # a goal's: not on the bar
    summary = budgets.status(book, BOOK, ON, "period").summary
    assert (summary.month_start, summary.total.number, summary.budgets.number) == (OCT, "3100.00", "1100.00")
    assert (summary.other.budget.number, summary.other.spent.number, summary.spent.number) == ("2000.00", "300.00", "400.00")
    assert [(t.start, t.amount.number) for t in budgets.totals(book, BOOK)] == [(D(2026, 9, 1), "3100.00")]
    budgets.put_total(book, BOOK, models.SpendingTotalIn(start=D(2026, 9, 1), amount="0", updated_at=budgets.totals(book, BOOK)[0].updated_at))
    assert budgets.totals(book, BOOK) == []
    assert budgets.status(book, BOOK, ON, "period").summary.other.budget is None


def test_archiving_a_budget_ends_its_refills(book):
    budget(book, "Baby", "100", start=D(2026, 9, 1))
    baby = funds.get(book, BOOK, "Baby")
    funds.create_link(book, BOOK, models.FundAccountIn(account="Expenses:Baby", fund=None, date=D(2026, 9, 15)))
    funds.archive(book, BOOK, "Baby", models.FundArchive(updated_at=baby.updated_at, date=D(2026, 9, 20)))
    assert "Baby" not in lines(book)
    assert held(book, "Baby", ON) is None
    with pytest.raises(FundRefused, match="Baby is archived"):
        budget(book, "Baby", "100", start=D(2026, 11, 1))


def test_over_http(book):
    owner = http(book, USER)
    owner.put(f"/api/ledger/v1/books/{BOOK}/members/writer", json={"role": "write"})
    writer = http(book, "writer")
    base = f"/api/ledger/v1/books/{BOOK}"
    version = {"start": "2026-10-01", "amount": "850", "unit": "month"}
    assert writer.put(f"{base}/funds/Groceries/budget", json=version).status_code == 403
    made = owner.put(f"{base}/funds/Groceries/budget", json=version)
    assert made.status_code == 200 and made.json()["amount"]["number"] == "850.00"
    refused = owner.put(f"{base}/funds/Emergency/budget", json=version)
    assert refused.status_code == 422
    assert writer.put(f"{base}/spending-total", json={"start": "2026-10-01", "amount": "3000"}).status_code == 403
    assert owner.put(f"{base}/spending-total", json={"start": "2026-10-01", "amount": "3000"}).status_code == 200
    assert [t["amount"]["number"] for t in writer.get(f"{base}/spending-total").json()] == ["3000.00"]
    status = writer.get(f"{base}/budgets/status", params={"on": "2026-10-15"}).json()
    assert [line["fund"] for line in status["lines"]] == ["Groceries"]
    assert (status["lens"], status["summary"]["other"]["budget"]["number"]) == ("expenses", "2150.00")
    assert writer.get(f"{base}/budgets").status_code in (404, 405)

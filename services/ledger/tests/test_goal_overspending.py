"""A goal spending more than it holds (Kael, 2026-12-14): Unallocated covers budgets, not goals. A
goal's dollars go below zero while what else it holds is worth more, and that's quiet; a day it
ends worth less than nothing (at that day's prices), what took from it then overspent it. What a
goal spent before it was created is still covered: it was saved for first."""

import datetime

import pytest

from conftest import USER, http
from ledger import funds, models

D = datetime.date
REPAIRS = "Special Home Maintenance and Repair"
TEXT = f"""option "operating_currency" "USD"
2026-01-01 open Assets:Bank:Checking USD
2026-01-01 open Assets:Brokerage:FSELX
2026-01-01 open Expenses:Housing:Repair
2026-01-01 open Expenses:Food
2026-01-01 open Equity:Opening-Balances
2026-01-01 * "Opening balance"
  Assets:Bank:Checking  20000.00 USD
  Assets:Brokerage:FSELX  200 FSELX {{40.00 USD}}
  Equity:Opening-Balances
2026-11-01 price FSELX 45.00 USD
2026-11-25 price FSELX 10.00 USD
2026-11-03 custom "fund" "{REPAIRS}"
2026-11-03 custom "fund" "Emergency"
2026-01-01 custom "fund" "Groceries"
  kind: "budget"
"""


def usd(number: str) -> models.Amount:
    return models.Amount(number=number, currency="USD")


def spend(day, number, fund=REPAIRS, account="Expenses:Housing:Repair", payee="Contractor"):
    return models.TransactionIn(
        date=day,
        flag="*",
        payee=payee,
        narration="Work",
        postings=[
            models.Posting(account="Assets:Bank:Checking", units=usd(f"-{number}")),
            models.Posting(account=account, fund=fund),
        ],
    )


def move(day, frm, to, number, currency="USD"):
    return models.FundMoveIn(date=day, from_fund=frm, to_fund=to, amount=models.Amount(number=number, currency=currency))


@pytest.fixture
def book(ledger):
    book = ledger.create_book(name="Ours", owner_id=USER, text=TEXT).id
    # The goal is saved in shares: 200 FSELX, $9,000 at November's first price.
    funds.create_move(ledger, book, move(D(2026, 11, 3), "Unallocated", REPAIRS, "200", "FSELX"))
    return book


def fund(ledger, book, on):
    return next(f for f in funds.listing(ledger, book, on).funds if f.name == REPAIRS)


def test_a_goal_spending_dollars_it_holds_as_shares_spends_itself_not_unallocated(ledger, book):
    before = funds.listing(ledger, book, D(2026, 11, 20)).unallocated.number
    [t] = ledger.create_transactions(book, [spend(D(2026, 11, 19), "1434.00")])
    found = fund(ledger, book, D(2026, 11, 20))
    assert {h.amount.currency: h.amount.number for h in found.holdings} == {"USD": "-1434.00", "FSELX": "200"}
    assert found.value.number == "7566.00"
    # Unallocated didn't pay for it: no cover, and it's where it was.
    assert funds.covers(ledger, book) == []
    assert funds.listing(ledger, book, D(2026, 11, 20)).unallocated.number == before
    assert [(e.kind, e.amount.number) for e in funds.history(ledger, book, REPAIRS).entries] == [
        ("transaction", "-1434.00"),
        ("move", "200"),
    ]
    # Its dollars below zero while it's worth more isn't overspending.
    assert funds.overspent(ledger, book) == []
    assert ledger.transaction(book, t.id).postings[1].fund == REPAIRS


def test_what_a_goal_spent_before_it_was_created_was_saved_for_first(ledger, book):
    ledger.create_transactions(book, [spend(D(2026, 10, 13), "14077.60")])
    [cover] = funds.covers(ledger, book)
    assert (cover.fund, cover.date, cover.unallocated.number) == (REPAIRS, D(2026, 10, 13), "14077.60")
    assert fund(ledger, book, D(2026, 11, 20)).value.number == "9000.00"
    assert funds.overspent(ledger, book) == []


def test_budgets_are_still_covered(ledger, book):
    ledger.create_transactions(book, [spend(D(2026, 11, 19), "30.00", fund="Groceries", account="Expenses:Food")])
    [cover] = funds.covers(ledger, book)
    assert (cover.fund, cover.unallocated.number) == ("Groceries", "30.00")


def test_every_spend_leaving_a_goal_worth_less_than_nothing_that_day_overspent_it(ledger, book):
    ids = [
        t.id
        for t in ledger.create_transactions(
            book,
            [
                spend(D(2026, 11, 19), "1434.00"),  # worth $7,566 after: quiet
                spend(D(2026, 11, 20), "8000.00", payee="Roofer"),  # -$434 after
                spend(D(2026, 11, 21), "100.00", payee="Plumber"),  # below zero already: still said
            ],
        )
    ]
    found = funds.overspent(ledger, book)
    assert [(o.transaction_id, o.date, o.payee, [t.number for t in o.takes], o.value.number) for o in found] == [
        (ids[1], D(2026, 11, 20), "Roofer", ["8000.00"], "-434.00"),
        (ids[2], D(2026, 11, 21), "Plumber", ["100.00"], "-534.00"),
    ]
    assert funds.overspent(ledger, book, since=D(2026, 11, 21))[0].transaction_id == ids[2]
    assert fund(ledger, book, D(2026, 11, 22)).value.number == "-534.00"
    # Prices falling later (FSELX at $10 from Nov 25) make the goal worth less, never a new one.
    assert fund(ledger, book, D(2026, 11, 26)).value.number == "-7534.00"
    assert len(funds.overspent(ledger, book)) == 2


def test_prices_alone_never_overspend(ledger, book):
    # Worth $1,000 after it on Nov 24; FSELX falling to $10 the next day puts it at -$6,000.
    ledger.create_transactions(book, [spend(D(2026, 11, 24), "8000.00")])
    assert funds.overspent(ledger, book) == []
    assert fund(ledger, book, D(2026, 11, 26)).value.number == "-6000.00"


def test_a_spend_earlier_that_day_that_left_it_above_zero_didnt_overspend_it(ledger, book):
    ledger.create_transactions(
        book, [spend(D(2026, 11, 20), "1000.00", payee="Plumber"), spend(D(2026, 11, 20), "8500.00", payee="Roofer")]
    )
    [o] = funds.overspent(ledger, book)
    assert (o.payee, o.value.number) == ("Roofer", "-500.00")


def test_a_move_in_the_same_day_takes_it_back(ledger, book):
    ledger.create_transactions(book, [spend(D(2026, 11, 20), "9500.00")])
    [o] = funds.overspent(ledger, book)
    assert (o.date, o.value.number) == (D(2026, 11, 20), "-500.00")
    funds.create_move(ledger, book, move(D(2026, 11, 20), "Unallocated", REPAIRS, "500.00"))
    assert funds.overspent(ledger, book) == []


def test_a_move_out_leaving_a_goal_worth_less_than_nothing_overspent_it(ledger, book):
    made = funds.create_move(ledger, book, move(D(2026, 11, 20), REPAIRS, "Emergency", "9500.00"))
    [o] = funds.overspent(ledger, book)
    assert (o.move_id, o.transaction_id, o.to_fund, o.takes[0].number, o.value.number) == (
        made.id,
        None,
        "Emergency",
        "9500.00",
        "-500.00",
    )


def test_overspent_over_http(ledger, book):
    client = http(ledger)
    base = f"/api/ledger/v1/books/{book}"
    ledger.create_transactions(book, [spend(D(2026, 11, 20), "9500.00")])
    [o] = client.get(f"{base}/funds/overspent").json()
    assert (o["fund"], o["value"], o["takes"]) == (
        REPAIRS,
        {"number": "-500.00", "currency": "USD"},
        [{"number": "9500.00", "currency": "USD"}],
    )
    assert client.get(f"{base}/funds/overspent", params={"since": "2026-11-21"}).json() == []

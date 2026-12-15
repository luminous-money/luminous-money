"""What reports read, kept per book version (2026-12-15): compact transactions and the account
tree are reused until the book changes, and every commodity's prices come in one read. Each
gives exactly what a fresh read does."""

import datetime
from decimal import Decimal

import pytest
from conftest import USER, http

from ledger import chart, fundbook, investments, models, service

BOOK = "book"
TEXT = """option "operating_currency" "USD"
2026-01-01 open Assets:Bank:Checking USD
2026-01-01 open Assets:Escrow:Mortgage USD
2026-01-01 open Assets:Brokerage:VTI VTI
2026-01-01 open Liabilities:Loans:Mortgage USD
2026-01-01 open Expenses:Housing:Mortgage-Principal
2026-01-01 open Expenses:Housing:Property-Tax
2026-01-01 open Expenses:Food:Groceries
2026-01-01 open Expenses:Travel
2026-01-01 open Income:Salary
2026-01-01 open Equity:Opening-Balances
2026-01-01 custom "fund" "Food"
  kind: "budget"
2026-01-01 custom "fund-account" Expenses:Food "Food"
2026-01-01 custom "fund-budget" "Food" "monthly" 500.00 USD
2026-01-01 custom "fund" "Trips"
2026-01-01 custom "fund-move" "Unallocated" "Trips" 900.00 USD

2026-01-01 * "Opening balance"
  Assets:Bank:Checking  10000.00 USD
  Equity:Opening-Balances
2026-02-01 * "Paycheck"
  Income:Salary  -4000.00 USD
  Assets:Bank:Checking
2026-02-03 * "Bought VTI"
  Assets:Brokerage:VTI  4 VTI {200.00 USD}
  Assets:Bank:Checking  -800.00 USD
2026-02-04 price VTI 210.00 USD
2026-03-04 price VTI 220.00 USD
2026-02-10 * "Groceries"
  Assets:Bank:Checking  -120.00 USD
  Expenses:Food:Groceries
2026-03-01 * "Mortgage payment"
  Assets:Bank:Checking  -900.00 USD
  Liabilities:Loans:Mortgage  600.00 USD
  Assets:Escrow:Mortgage  300.00 USD
2026-03-05 * "Delta" "Flight"
  Assets:Bank:Checking  -600.00 USD
  Expenses:Travel
    tags: "#italy-2026"
    fund: "Trips"
2026-04-10 * "County tax bill, from escrow"
  Assets:Escrow:Mortgage  -250.00 USD
  Expenses:Housing:Property-Tax
"""


@pytest.fixture
def book(ledger):
    ledger.apply_text(BOOK, TEXT, owner_id=USER)
    found = {a.name: a for a in ledger.accounts(BOOK)}["Liabilities:Loans:Mortgage"]
    ledger.set_account(
        BOOK,
        "Liabilities:Loans:Mortgage",
        models.AccountPatch(updated_at=found.updated_at, outflow="Expenses:Housing:Mortgage-Principal"),
    )
    return ledger


def fresh(ledger, *args):
    """What `compact` reads with nothing kept."""
    service._COMPACT.clear()
    fundbook._LOADED.clear()
    fundbook._TIMELINES.clear()
    return ledger.compact(BOOK, *args)


WINDOWS = [
    (None, None, None),
    (datetime.date(2026, 3, 1), None, None),
    (None, None, "outflows"),
    (datetime.date(2026, 3, 1), None, "outflows"),
    (None, ["italy-2026"], None),
    (datetime.date(2026, 2, 5), ["italy-2026"], "outflows"),
]


def test_compact_kept_is_what_a_fresh_read_gives_in_any_window(book):
    expected = [fresh(book, *w) for w in WINDOWS]
    # Read again, each window after the others filled what's kept: the same.
    for _ in range(2):
        assert [book.compact(BOOK, *w) for w in WINDOWS] == expected
    # The wider window first, then the narrower: still the same.
    service._COMPACT.clear()
    assert book.compact(BOOK, None, None, "outflows") == expected[2]
    assert book.compact(BOOK, datetime.date(2026, 3, 1), None, "outflows") == expected[3]
    assert book.compact(BOOK, None) == expected[0]


def test_compact_reads_the_book_anew_once_it_changes(book):
    before = book.compact(BOOK, None)
    book.create_transaction(
        BOOK,
        models.TransactionIn(
            date=datetime.date(2026, 4, 2),
            narration="More groceries",
            postings=[
                models.Posting(account="Assets:Bank:Checking", units=models.Amount(number="-80.00", currency="USD")),
                models.Posting(account="Expenses:Food:Groceries"),
            ],
        ),
    )
    after = book.compact(BOOK, None)
    assert len(after) == len(before) + 1
    assert after == fresh(book, None)
    # A fund move changes what funds make of what's there, not the transactions.
    book.apply_text(BOOK, '2026-04-03 custom "fund-move" "Trips" "Unallocated" 900.00 USD\n')
    assert book.compact(BOOK, None) == fresh(book, None)


def test_the_tree_kept_is_what_a_fresh_read_gives_and_changes_with_the_book(book):
    on = datetime.date(2026, 4, 30)
    first = chart.tree(book, BOOK, on)
    chart._TREES.clear()
    assert chart.tree(book, BOOK, on) == first
    assert chart.tree(book, BOOK, on) == first
    # Another day can value it differently.
    assert chart.tree(book, BOOK, datetime.date(2026, 2, 28)) == chart._tree(book, BOOK, datetime.date(2026, 2, 28))
    # A new price is the book's: the tree reads it.
    book.apply_text(BOOK, "2026-04-20 price VTI 300.00 USD\n")
    vti = {a.name: a for a in chart.tree(book, BOOK, on)}["Assets:Brokerage"]
    assert Decimal(vti.value.number) == Decimal("1200.00")
    assert chart.tree(book, BOOK, on) == chart._tree(book, BOOK, on)


def test_every_commoditys_prices_in_one_read_are_each_ones_own(book):
    book.apply_text(BOOK, "2026-01-01 commodity EUR\n2026-03-01 price EUR 1.08 USD\n")
    every = investments.price_list(book, BOOK, None)
    one_by_one = [p for c in ["EUR", "VTI"] for p in investments.price_list(book, BOOK, c)]
    assert every == one_by_one
    assert [p.commodity for p in every] == ["EUR", "VTI", "VTI"]
    # Over HTTP, without `commodity`.
    response = http(book).get(f"/api/ledger/v1/books/{BOOK}/prices")
    assert response.status_code == 200
    assert [p["date"] for p in response.json()] == ["2026-03-01", "2026-03-04", "2026-02-04"]

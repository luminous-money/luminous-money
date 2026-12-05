"""Cash flow's part in the ledger (Kael, 2026-12-05): an account set as a cashflow account or not,
and what a posting in another commodity weighs in the posting stream, so a purchase of shares nets
against the cash that paid for it. The report itself is the app's (reports.ts)."""

import datetime

import pytest
from conftest import USER

from ledger import engine, models

BOOK = "book"
TEXT = """option "operating_currency" "USD"
2026-01-01 open Assets:Bank:Checking USD
2026-01-01 open Assets:Brokerage
2026-01-01 open Assets:Escrow USD
2026-01-01 open Income:Gains
2026-01-01 open Expenses:Food

2026-10-01 * "Bought shares"
  Assets:Brokerage  10 VTI {100.00 USD}
  Assets:Bank:Checking  -1000.00 USD
2026-10-02 * "Dinner"
  Assets:Bank:Checking  -40.00 USD
  Expenses:Food
"""


@pytest.fixture
def book(ledger):
    ledger.apply_text(BOOK, TEXT, owner_id=USER)
    return ledger


def setting(ledger, account, cashflow):
    found = {a.name: a for a in ledger.accounts(BOOK)}[account]
    return ledger.set_account(BOOK, account, models.AccountPatch(updated_at=found.updated_at, cashflow=cashflow))


def test_an_account_is_set_as_a_cashflow_account_or_not_or_left_to_its_parent(book):
    assert {a.name: a.cashflow for a in book.accounts(BOOK)}["Assets:Brokerage"] is None
    on = setting(book, "Assets:Brokerage", True)
    assert on.cashflow is True and "cashflow: TRUE" in book.export(BOOK)
    off = setting(book, "Assets:Brokerage", False)
    assert off.cashflow is False and "cashflow: FALSE" in book.export(BOOK)
    cleared = setting(book, "Assets:Brokerage", None)
    assert cleared.cashflow is None and "cashflow:" not in book.export(BOOK)


def test_only_an_asset_or_liability_is_one(book):
    with pytest.raises(engine.ParseFailure, match="only an asset or liability"):
        setting(book, "Expenses:Food", True)


def test_a_posting_in_shares_says_what_it_weighs_in_the_books_currency(book):
    bought, dinner = book.compact(BOOK, datetime.date(2026, 10, 1))
    shares, cash = bought.postings
    assert (shares.amount.number, shares.amount.currency) == ("10", "VTI")
    assert (shares.weight.number, shares.weight.currency) == ("1000.00", "USD")
    assert cash.weight is None  # the book's currency: its amount is its weight
    assert all(p.weight is None for p in dinner.postings)

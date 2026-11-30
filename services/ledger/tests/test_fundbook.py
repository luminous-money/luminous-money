"""What a transaction does to funds (Budgets and goals): money flows from what gives to what
takes, each flow some fund's, worked through the plan's table and Kael's cases."""

import datetime
from decimal import Decimal

import pytest

from conftest import USER
from ledger import engine, fundbook, models

BOOK = "book"
TEXT = """option "operating_currency" "USD"
2026-01-01 open Assets:Bank:Checking USD
2026-01-01 open Assets:Bank:Savings USD
2026-01-01 open Assets:Brokerage:Cash USD
2026-01-01 open Assets:Brokerage:FSELX
2026-01-01 open Assets:IRA USD
2026-01-01 open Assets:HSA USD
2026-01-01 open Assets:Home USD
2026-01-01 open Assets:Escrow USD
  outflow: "Expenses:Housing:Escrow"
2026-01-01 open Assets:Retirement-401k USD
2026-01-01 open Liabilities:Card USD
2026-01-01 open Liabilities:Mortgage USD
  outflow: "Expenses:Housing:Principal"
2026-01-01 open Income:Salary
2026-01-01 open Income:Dividends:Brokerage
2026-01-01 open Equity:Opening-Balances
2026-01-01 open Expenses:Groceries
2026-01-01 open Expenses:Baby:Toys
2026-01-01 open Expenses:Healthcare:Pharmacy
2026-01-01 open Expenses:Healthcare:Pediatrician
2026-01-01 open Expenses:Healthcare:Insurance
2026-01-01 open Expenses:Housing:Interest
2026-01-01 open Expenses:Housing:Principal
2026-01-01 open Expenses:Housing:Escrow
2026-01-01 open Expenses:Housing:Property-Tax
2026-01-01 open Expenses:Haircuts
2026-01-01 custom "fund" "Groceries"
  kind: "budget"
2026-01-01 custom "fund" "Baby"
  kind: "budget"
2026-01-01 custom "fund" "Healthcare"
  kind: "budget"
2026-01-01 custom "fund" "Housing"
  kind: "budget"
2026-01-01 custom "fund" "Emergency"
2026-01-01 custom "fund" "Wedding"
2026-01-01 custom "fund" "Special Home Improvement"
2026-01-01 custom "fund" "Retirement"
2026-01-01 custom "fund" "Home"
2026-01-01 custom "fund" "Escrow"
2026-01-01 custom "fund-account" Expenses:Groceries "Groceries"
2026-01-01 custom "fund-account" Expenses:Baby "Baby"
2026-01-01 custom "fund-account" Expenses:Healthcare "Healthcare"
2026-01-01 custom "fund-account" Expenses:Healthcare:Pediatrician "Baby"
2026-01-01 custom "fund-account" Expenses:Housing "Housing"
2026-01-01 custom "fund-account" Income:Dividends:Brokerage "Emergency"
2026-01-01 custom "fund-account" Assets:IRA "Retirement"
2026-01-01 custom "fund-account" Assets:Retirement-401k "Retirement"
2026-01-01 custom "fund-account" Assets:HSA "Retirement"
2026-01-01 custom "fund-account" Assets:Home "Home"
2026-01-01 custom "fund-account" Liabilities:Mortgage "Home"
2026-01-01 custom "fund-account" Assets:Escrow "Escrow"
"""
ON = datetime.date(2026, 3, 1)


@pytest.fixture
def book(ledger):
    ledger.apply_text(BOOK, TEXT, owner_id=USER)
    return ledger


def effects(ledger, text: str) -> dict[str, str]:
    """What a transaction does to each fund (Unallocated included), netted: fund → "USD amount"
    (or "amount commodity" for anything else)."""
    book = fundbook.Book.load(ledger, BOOK)
    found = fundbook.net(fundbook.flows(book.txn_of(engine.parse_one(text)), book)[0])
    return {
        (fund if currency == "USD" else f"{fund} {currency}"): engine.decimal_text(n) for (fund, currency), n in sorted(found.items())
    }


def reads(ledger, text: str) -> dict[tuple[str, str], Decimal]:
    book = fundbook.Book.load(ledger, BOOK)
    out: dict[tuple[str, str], Decimal] = {}
    for e in fundbook.flows(book.txn_of(engine.parse_one(text)), book)[0]:
        out[(e.fund, e.reads)] = out.get((e.fund, e.reads), Decimal(0)) + e.number
    return out


def test_groceries_on_a_card_are_the_groceries_budgets(book):
    assert effects(book, """2026-02-01 * "Store"
  Liabilities:Card  -100.00 USD
  Expenses:Groceries
""") == {"Groceries": "-100.00"}


def test_a_refund_goes_back_to_the_budget_that_paid(book):
    assert effects(book, """2026-02-02 * "Store" "Refund"
  Liabilities:Card  30.00 USD
  Expenses:Groceries
""") == {"Groceries": "30.00"}


def test_a_receipt_pays_each_item_from_its_own_fund(book):
    assert effects(book, """2026-02-03 * "Target"
  Liabilities:Card  -100.00 USD
  Expenses:Groceries  60.00 USD
  Expenses:Baby:Toys  40.00 USD
""") == {"Baby": "-40.00", "Groceries": "-60.00"}


def test_an_unbudgeted_expense_is_unallocateds(book):
    assert effects(book, """2026-02-03 * "Barber"
  Assets:Bank:Checking  -25.00 USD
  Expenses:Haircuts
""") == {"Unallocated": "-25.00"}


def test_the_sweep_sets_money_aside_by_split(book):
    assert effects(book, """2026-02-04 * "Savings"
  Assets:Bank:Checking  -2200.00 USD
  Assets:Bank:Savings  1000.00 USD
    fund: "Emergency"
  Assets:Bank:Savings  1000.00 USD
    fund: "Wedding"
  Assets:Bank:Savings  200.00 USD
    fund: "Special Home Improvement"
""") == {"Emergency": "1000.00", "Special Home Improvement": "200.00", "Unallocated": "-2200.00", "Wedding": "1000.00"}


def test_a_paycheck_lands_in_unallocated_and_its_401k_deduction_in_retirement(book):
    assert effects(book, """2026-02-05 * "Acme"
  Income:Salary  -1200.00 USD
  Assets:Bank:Checking  1000.00 USD
  Assets:Retirement-401k  200.00 USD
""") == {"Retirement": "200.00", "Unallocated": "1000.00"}


def test_a_paychecks_insurance_deduction_is_paid_from_its_budget(book):
    assert effects(book, """2026-02-05 * "Acme"
  Income:Salary  -1200.00 USD
  Assets:Bank:Checking  1100.00 USD
  Expenses:Healthcare:Insurance  100.00 USD
""") == {"Healthcare": "-100.00", "Unallocated": "1200.00"}


def test_income_belonging_to_a_goal_goes_there(book):
    """Joint-WROS's dividends reach Emergency through the income account they're booked to."""
    assert effects(book, """2026-02-06 * "Dividend"
  Income:Dividends:Brokerage  -91.54 USD
  Assets:Brokerage:Cash
""") == {"Emergency": "91.54"}


def test_money_into_an_account_a_goal_owns_comes_from_unallocated(book):
    assert effects(book, """2026-02-07 * "Contribution"
  Assets:Bank:Checking  -500.00 USD
  Assets:IRA  500.00 USD
""") == {"Retirement": "500.00", "Unallocated": "-500.00"}
    assert effects(book, """2026-02-08 * "Withdrawal"
  Assets:IRA  -300.00 USD
  Assets:Bank:Checking  300.00 USD
""") == {"Retirement": "-300.00", "Unallocated": "300.00"}


def test_a_named_split_on_the_paying_side_takes_it_from_that_goal(book):
    assert effects(book, """2026-02-08 * "Mechanic"
  Assets:Bank:Checking  -400.00 USD
    fund: "Emergency"
  Expenses:Groceries
""") == {"Emergency": "-400.00"}


def test_the_mortgage_is_housings_spending_and_homes_and_escrows_money(book):
    text = """2026-02-09 * "Mortgage"
  Assets:Bank:Checking  -2800.00 USD
  Expenses:Housing:Interest  1000.00 USD
  Liabilities:Mortgage  1200.00 USD
  Assets:Escrow  600.00 USD
"""
    assert effects(book, text) == {"Escrow": "600.00", "Home": "1200.00", "Housing": "-2800.00"}
    found = reads(book, text)
    assert found[("Housing", "spent")] == Decimal("-1000.00")
    assert found[("Housing", "outflow")] == Decimal("-1800.00")  # the mortgage and escrow count as spending


def test_without_counting_as_spending_money_into_escrow_comes_from_unallocated(book):
    found = {a.name: a for a in book.accounts(BOOK)}["Assets:Escrow"]
    book.set_account(BOOK, "Assets:Escrow", models.AccountPatch(updated_at=found.updated_at, outflow=None))
    assert effects(book, """2026-02-09 * "Mortgage"
  Assets:Bank:Checking  -1600.00 USD
  Expenses:Housing:Interest  1000.00 USD
  Assets:Escrow  600.00 USD
""") == {"Escrow": "600.00", "Housing": "-1000.00", "Unallocated": "-600.00"}


def test_escrow_pays_the_property_tax(book):
    text = """2026-02-10 * "County"
  Assets:Escrow  -6000.00 USD
  Expenses:Housing:Property-Tax
"""
    assert effects(book, text) == {"Escrow": "-6000.00"}
    assert reads(book, text) == {("Escrow", "masked"): Decimal("-6000.00")}  # spent as it went in


def test_an_hsa_charge_is_its_owners_unless_the_expense_names_another_fund(book):
    plain = """2026-02-11 * "Pharmacy"
  Assets:HSA  -50.00 USD
  Expenses:Healthcare:Pharmacy
"""
    assert effects(book, plain) == {"Retirement": "-50.00"}
    named = plain.replace("Expenses:Healthcare:Pharmacy", 'Expenses:Healthcare:Pharmacy\n    fund: "Healthcare"')
    assert effects(book, named) == {"Healthcare": "-50.00"}


def test_the_nearest_account_up_the_tree_wins(book):
    assert effects(book, """2026-02-12 * "Clinic"
  Liabilities:Card  -80.00 USD
  Expenses:Healthcare:Pediatrician  40.00 USD
  Expenses:Healthcare:Pharmacy  40.00 USD
""") == {"Baby": "-40.00", "Healthcare": "-40.00"}


def test_a_split_can_name_unallocated(book):
    assert effects(book, """2026-02-12 * "Store"
  Liabilities:Card  -10.00 USD
  Expenses:Groceries
    fund: "Unallocated"
""") == {"Unallocated": "-10.00"}


def test_a_buy_named_on_both_sides_is_one_goals(book):
    assert effects(book, """2026-02-13 * "Buy"
  Assets:Brokerage:Cash  -3000.00 USD
    fund: "Emergency"
  Assets:Brokerage:FSELX  10 FSELX {300.00 USD}
    fund: "Emergency"
""") == {"Emergency": "-3000.00", "Emergency FSELX": "10"}


def test_a_trade_inside_an_owned_account_stays_its_owners(book):
    found = effects(book, """2026-02-13 * "Rebalance"
  Assets:IRA  -1000.00 USD
  Assets:IRA  2 FSELX {500.00 USD}
""")
    assert found == {"Retirement": "-1000.00", "Retirement FSELX": "2"}


def test_a_card_payment_moves_no_fund(book):
    assert effects(book, """2026-02-14 * "Card"
  Assets:Bank:Checking  -500.00 USD
  Liabilities:Card  500.00 USD
""") == {}


def test_an_opening_balance_is_unallocated_or_its_owners(book):
    assert effects(book, """2026-01-01 * "Opening"
  Assets:Bank:Checking  5000.00 USD
  Assets:IRA  20000.00 USD
  Equity:Opening-Balances
""") == {"Retirement": "20000.00", "Unallocated": "5000.00"}


def test_shares_split_by_proportion_and_round_to_cents(book):
    assert effects(book, """2026-02-15 * "Store"
  Liabilities:Card  -100.00 USD
  Expenses:Groceries  33.33 USD
  Expenses:Baby:Toys  33.33 USD
  Expenses:Haircuts  33.34 USD
""") == {"Baby": "-33.33", "Groceries": "-33.33", "Unallocated": "-33.34"}

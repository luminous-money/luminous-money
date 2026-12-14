"""Funds (Budgets and goals): budgets and goals in the books, a split's fund, accounts belonging to
funds, where Unallocated sits, renaming, archiving, deleting, history and moves."""

import datetime
import re
import sqlite3

import pytest

from conftest import USER, http
from ledger import fundbook, funds, migrations, models, reconcile
from ledger.fundbook import FundRefused
from ledger.service import NotFound
from ledger.store import StaleVersion

D = datetime.date
TEXT = """option "operating_currency" "USD"
2026-01-01 open Assets:Bank:Checking USD
2026-01-01 open Assets:Bank:Savings USD
2026-01-01 open Assets:IRA USD
2026-01-01 open Assets:Brokerage:VTI
2026-01-01 open Liabilities:Card USD
2026-01-01 open Income:Salary
2026-01-01 open Income:Dividends
2026-01-01 open Expenses:Groceries
2026-01-01 open Expenses:Baby:Toys
2026-01-01 open Expenses:Haircuts
2026-01-01 open Equity:Opening-Balances
2026-01-01 * "Opening balance"
  Assets:Bank:Checking  10000.00 USD
  Assets:IRA  5000.00 USD
  Equity:Opening-Balances
"""


def usd(number: str) -> models.Amount:
    return models.Amount(number=number, currency="USD")


def posting(account, number=None, fund=None, currency="USD"):
    return models.Posting(account=account, units=models.Amount(number=number, currency=currency) if number else None, fund=fund)


def txn(day, postings, narration="", payee=None, flag="*"):
    return models.TransactionIn(date=day, flag=flag, payee=payee, narration=narration, postings=postings)


def spend(amount, fund=None, account="Expenses:Haircuts", day=D(2026, 2, 2), paid_from="Assets:Bank:Checking"):
    return txn(day, [posting(paid_from, f"-{amount}"), posting(account, fund=fund)], "Spent")


def sweep(*splits, day=D(2026, 2, 3)):
    """Checking to savings, a split per fund."""
    total = sum(float(n) for _, n in splits)
    return txn(
        day,
        [posting("Assets:Bank:Checking", f"-{total:.2f}"), *(posting("Assets:Bank:Savings", n, fund) for fund, n in splits)],
        "Savings",
    )


@pytest.fixture
def book(ledger):
    book = ledger.create_book(name="Ours", owner_id=USER, text=TEXT).id
    for name in ("Emergency", "Wedding", "Retirement"):
        funds.create(ledger, book, models.FundIn(name=name))
    funds.create(ledger, book, models.FundIn(name="Groceries", kind="budget"))
    funds.create(ledger, book, models.FundIn(name="Baby", kind="budget"))
    return book


def add(ledger, book, *transactions):
    return [d.id for d in ledger.create_transactions(book, list(transactions))]


def link(ledger, book, account, fund, day=D(2026, 1, 1)):
    return funds.create_link(ledger, book, models.FundAccountIn(account=account, fund=fund, date=day))


def balances(ledger, book):
    listing = funds.listing(ledger, book, D(2026, 3, 1))
    return {f.name: f.value.number for f in listing.funds if f.value.number != "0.00"} | {
        "Unallocated": listing.unallocated.number
    }


def test_budgets_and_goals_live_in_the_books(ledger, book):
    funds.create(
        ledger,
        book,
        models.FundIn(name="Escrow", description="The county's", muted=True, target=usd("6000.00")),
    )
    text = ledger.export(book)
    assert re.search(r'custom "fund" "Groceries"\n  id: "\w+"\n  kind: "budget"', text)
    assert 'custom "fund" "Escrow"' in text and "muted: TRUE" in text and 'description: "The county\'s"' in text
    listing = {f.name: f for f in funds.listing(ledger, book).funds}
    assert (listing["Groceries"].kind, listing["Emergency"].kind) == ("budget", "goal")
    assert (listing["Escrow"].muted, listing["Escrow"].target.number) == (True, "6000.00")
    with pytest.raises(FundRefused, match="a budget's target is on its amount"):
        funds.create(ledger, book, models.FundIn(name="Fun", kind="budget", target=usd("100.00")))
    unmuted = funds.patch(ledger, book, "escrow", models.FundPatch(updated_at=listing["Escrow"].updated_at, muted=False))
    assert unmuted.muted is False and unmuted.target.number == "6000.00"
    copy = ledger.create_book(name="Copy", owner_id=USER, text=text).id
    assert {f.name: f.kind for f in funds.listing(ledger, copy).funds} == {f.name: f.kind for f in listing.values()}


def test_names_are_checked(ledger, book):
    for bad, problem in [
        ("  ", "a fund needs a name"),
        ("Unallocated", "Unallocated is what isn't in a fund: it can't be a fund's name"),
        ("A; B", 'a fund\'s name can\'t hold ; " \\ or /'),
        ("emergency", "there's a fund called Emergency already"),
    ]:
        with pytest.raises(FundRefused) as refused:
            funds.create(ledger, book, models.FundIn(name=bad))
        assert str(refused.value) == problem
    with pytest.raises(FundRefused, match="at most 60 characters"):
        fundbook.valid_name("x" * 61)
    made = funds.create(ledger, book, models.FundIn(name="  Special  Home Improvement ", target=usd("20000.00")))
    assert (made.name, made.kind, made.target.number) == ("Special Home Improvement", "goal", "20000.00")


def test_a_splits_fund_says_who_pays_and_lives_in_the_books(ledger, book):
    [t] = add(ledger, book, spend("40.00", "  emergency "))
    assert [p.fund for p in ledger.transaction(book, t).postings] == [None, "Emergency"]
    assert '    fund: "Emergency"' in ledger.export(book)
    # Emergency paid it, and Unallocated covered it that day: the goal was created after (today),
    # so it was saved for first.
    assert balances(ledger, book) == {"Unallocated": "14960.00"}
    assert [(e.kind, e.amount.number) for e in funds.history(ledger, book, "Emergency").entries] == [
        ("cover", "40.00"),
        ("transaction", "-40.00"),
    ]
    add(ledger, book, sweep(("Emergency", "1000.00"), ("Wedding", "500.00")))
    add(ledger, book, spend("60.00", "Emergency", day=D(2026, 2, 4)))
    assert balances(ledger, book) == {"Emergency": "940.00", "Wedding": "500.00", "Unallocated": "13460.00"}


@pytest.mark.parametrize(
    "transaction, problem",
    [
        (spend("10.00", "Nowhere"), "there's no fund called Nowhere"),
        (
            txn(D(2026, 2, 2), [posting("Assets:IRA", "-10.00", "Wedding"), posting("Expenses:Haircuts")]),
            "Assets:IRA belongs to Retirement, so its splits are Retirement's: name a fund on what it pays for instead",
        ),
        (
            txn(
                D(2026, 2, 2),
                [posting("Assets:Bank:Checking", "-300.00"), posting("Assets:Brokerage:VTI", "1", "Groceries", "VTI")],
            ),
            "Groceries is a budget: it holds USD only",
        ),
    ],
)
def test_a_splits_fund_is_checked(ledger, book, transaction, problem):
    link(ledger, book, "Assets:IRA", "Retirement")
    with pytest.raises(FundRefused) as refused:
        add(ledger, book, transaction)
    assert str(refused.value) == problem


def test_only_a_changed_splits_fund_is_checked(ledger, book):
    [t] = add(ledger, book, spend("40.00", "Wedding"))
    wedding = funds.get(ledger, book, "Wedding")
    funds.archive(ledger, book, "Wedding", models.FundArchive(updated_at=wedding.updated_at, date=D(2026, 3, 1)))
    with pytest.raises(FundRefused, match="Wedding is archived"):
        add(ledger, book, spend("10.00", "Wedding"))
    current = ledger.transaction(book, t)
    ledger.patch_transaction(book, t, models.TransactionPatch(updated_at=current.updated_at, narration="Haircut"))
    # Naming Unallocated is allowed, and an owned account's split may name its own owner.
    link(ledger, book, "Assets:IRA", "Retirement")
    add(ledger, book, spend("5.00", "unallocated"))
    add(ledger, book, txn(D(2026, 2, 2), [posting("Assets:IRA", "-1.00", "Retirement"), posting("Expenses:Haircuts")]))
    assert ledger.transactions(book)[-1].postings[1].fund is None


def test_belonging_follows_the_kind(ledger, book):
    for account, fund, problem in [
        ("Expenses:Groceries", "Emergency", "Emergency is a goal: an expense account belongs to a budget"),
        ("Assets:Bank:Savings", "Groceries", "Groceries is a budget: only an expense account belongs to one"),
        ("Income:Salary", "Baby", "Baby is a budget: only an expense account belongs to one"),
        ("Equity:Opening-Balances", "Emergency", "an equity account doesn't belong to a fund"),
        ("Assets:Nowhere", "Emergency", "there's no account called Assets:Nowhere"),
        ("Assets:Bank:Savings", "Nope", "there's no fund called Nope"),
    ]:
        with pytest.raises(FundRefused) as refused:
            link(ledger, book, account, fund)
        assert str(refused.value) == problem
    made = link(ledger, book, "Expenses:Groceries", "groceries")
    assert (made.account, made.fund) == ("Expenses:Groceries", "Groceries")
    assert link(ledger, book, "Income:Dividends", "unallocated").fund == "Unallocated"
    assert 'custom "fund-account" Expenses:Groceries "Groceries"' in ledger.export(book)


def test_an_account_joining_a_fund_brings_its_balance_and_says_so_first(ledger, book):
    preview = funds.preview_link(
        ledger, book, models.FundAccountPreview(account="Assets:IRA", fund="Retirement", date=D(2026, 2, 1))
    )
    assert [(c.fund, c.value.number) for c in preview.changes] == [("Retirement", "5000.00"), ("Unallocated", "-5000.00")]
    assert preview.problem is None
    made = link(ledger, book, "Assets:IRA", "Retirement", D(2026, 2, 1))
    add(ledger, book, txn(D(2026, 2, 5), [posting("Assets:Bank:Checking", "-500.00"), posting("Assets:IRA", "500.00")]))
    assert balances(ledger, book) == {"Retirement": "5500.00", "Unallocated": "9500.00"}
    retirement = funds.get(ledger, book, "Retirement")
    assert retirement.accounts == ["Assets:IRA"]
    history = funds.history(ledger, book, "Retirement").entries
    assert [(e.kind, e.amount.number, e.other) for e in history] == [
        ("transaction", "500.00", None),
        ("joined", "5000.00", "Assets:IRA"),
    ]
    # Leaving gives it back, from the day it left.
    funds.create_link(ledger, book, models.FundAccountIn(account="Assets:IRA", fund=None, date=D(2026, 2, 20)))
    assert balances(ledger, book) == {"Unallocated": "15000.00"}
    funds.delete_link(ledger, book, made.id, funds.listing(ledger, book).owners[0].updated_at)
    assert [o.date for o in funds.listing(ledger, book).owners] == [D(2026, 2, 20)]


def test_the_nearest_link_up_the_tree_wins_and_unallocated_keeps_a_subtree_out(ledger, book):
    link(ledger, book, "Expenses:Baby", "Baby")
    link(ledger, book, "Expenses:Groceries", "Groceries")
    funds.create(ledger, book, models.FundIn(name="Toys", kind="budget"))
    link(ledger, book, "Expenses:Baby:Toys", "Toys")
    for fund in ("Toys", "Groceries"):
        funds.create_move(ledger, book, models.FundMoveIn(date=D(2026, 2, 1), from_fund="Unallocated", to_fund=fund, amount=usd("100.00")))
    add(ledger, book, spend("30.00", account="Expenses:Baby:Toys"), spend("20.00", account="Expenses:Groceries"))
    assert balances(ledger, book) == {"Groceries": "80.00", "Toys": "70.00", "Unallocated": "14800.00"}
    funds.patch_link(
        ledger,
        book,
        next(o for o in funds.listing(ledger, book).owners if o.account == "Expenses:Baby:Toys").id,
        models.FundAccountPatch(
            updated_at=next(o for o in funds.listing(ledger, book).owners if o.account == "Expenses:Baby:Toys").updated_at,
            fund="Unallocated",
        ),
    )
    assert balances(ledger, book) == {"Groceries": "80.00", "Toys": "100.00", "Unallocated": "14770.00"}


def test_where_unallocated_sits(ledger, book):
    link(ledger, book, "Assets:IRA", "Retirement")
    add(ledger, book, sweep(("Emergency", "2000.00")))
    add(ledger, book, txn(D(2026, 2, 4), [posting("Liabilities:Card", "-300.00"), posting("Expenses:Haircuts")]))
    listing = funds.listing(ledger, book, D(2026, 3, 1))
    assert {p.account: p.value.number for p in listing.pooled} == {
        "Assets:Bank": "10000.00",
        "Liabilities:Card": "-300.00",
    }
    assert (listing.set_aside.number, listing.unallocated.number) == ("2000.00", "7700.00")
    assert listing.net_worth.number == "14700.00"


def test_renaming_rewrites_splits_moves_links_and_budget_versions(ledger, book):
    [t] = add(ledger, book, spend("10.00", "Baby"))
    link(ledger, book, "Expenses:Baby", "Baby")
    funds.put_budget(ledger, book, "Baby", models.FundBudgetIn(start=D(2026, 1, 1), amount="100", unit="month"))
    funds.put_budget(
        ledger, book, "Groceries", models.FundBudgetIn(start=D(2026, 1, 1), amount="100", unit="month", leftover="Baby")
    )
    funds.create_move(ledger, book, models.FundMoveIn(date=D(2026, 2, 5), from_fund="Baby", to_fund="Emergency", amount=usd("5.00")))
    baby = funds.get(ledger, book, "Baby")
    with pytest.raises(FundRefused, match="there's a fund called Emergency already"):
        funds.rename(ledger, book, "Baby", models.FundRename(to="EMERGENCY", updated_at=baby.updated_at))
    funds.rename(ledger, book, "Baby", models.FundRename(to="Little One", updated_at=baby.updated_at))
    assert ledger.transaction(book, t).postings[1].fund == "Little One"
    listing = funds.listing(ledger, book, D(2026, 3, 1))
    assert [o.fund for o in listing.owners] == ["Little One"]
    assert {(b.fund, b.leftover) for b in listing.budgets} == {("Little One", None), ("Groceries", "Little One")}
    assert funds.history(ledger, book, "Emergency").entries[0].other == "Little One"
    assert "Baby" not in {f.name for f in listing.funds}


def test_archiving_moves_whats_left_and_waits_for_its_accounts(ledger, book):
    add(ledger, book, sweep(("Wedding", "700.00")))
    wedding = funds.get(ledger, book, "Wedding")
    with pytest.raises(FundRefused, match="has entries up to 2026-02-03"):
        funds.archive(ledger, book, "Wedding", models.FundArchive(updated_at=wedding.updated_at, date=D(2026, 2, 1)))
    funds.create(ledger, book, models.FundIn(name="Car"))
    made = link(ledger, book, "Assets:Bank:Savings", "Car", D(2026, 2, 10))
    car = funds.get(ledger, book, "Car")
    with pytest.raises(FundRefused, match="Assets:Bank:Savings belongs to Car: give them another fund, or none, first"):
        funds.archive(ledger, book, "Car", models.FundArchive(updated_at=car.updated_at))
    funds.delete_link(ledger, book, made.id, made.updated_at)
    archived = funds.archive(
        ledger, book, "Wedding", models.FundArchive(updated_at=wedding.updated_at, date=D(2026, 3, 1), to="emergency")
    )
    assert archived.archived == D(2026, 3, 1) and archived.value.number == "0.00"
    assert balances(ledger, book)["Emergency"] == "700.00"
    assert [f.name for f in funds.listing(ledger, book).funds][-1] == "Wedding"  # archived ones last
    entry = funds.history(ledger, book, "Wedding").entries[0]
    assert (entry.kind, entry.other, entry.note, entry.amount.number) == ("move", "Emergency", "Archived", "-700.00")
    back = funds.unarchive(ledger, book, "Wedding", models.FundVersion(updated_at=archived.updated_at))
    assert back.archived is None


def test_deleting_a_fund_takes_every_mention_of_it_and_leaves_its_money_unallocated(ledger, book):
    (sweep_id,) = add(ledger, book, sweep(("Wedding", "500.00"), ("Emergency", "200.00")))
    reconcile.reconcile(
        ledger, book, "Assets:Bank:Savings", models.ReconcileIn(statement_date=D(2026, 2, 28), balance="700.00", transactions=[sweep_id])
    )
    for from_fund, to_fund, amount in (("Unallocated", "Wedding", "100.00"), ("Wedding", "Emergency", "50.00")):
        funds.create_move(ledger, book, models.FundMoveIn(date=D(2026, 2, 5), from_fund=from_fund, to_fund=to_fund, amount=usd(amount)))
    link(ledger, book, "Assets:IRA", "Wedding")
    funds.put_budget(
        ledger, book, "Groceries", models.FundBudgetIn(start=D(2026, 1, 1), amount="100", unit="month", leftover="Wedding")
    )
    before = balances(ledger, book)

    funds.delete(ledger, book, "wedding", funds.get(ledger, book, "Wedding").updated_at)
    after = balances(ledger, book)
    # What it held is Unallocated's; Emergency keeps what Wedding moved to it.
    assert before == {"Emergency": "250.00", "Groceries": "100.00", "Wedding": "5750.00", "Unallocated": "8900.00"}
    assert after == {"Emergency": "250.00", "Groceries": "100.00", "Unallocated": "14650.00"}
    text = ledger.export(book)
    assert "Wedding" not in text
    assert [line for line in text.splitlines() if "fund-move" in line] == [
        '2026-02-05 custom "fund-move" "Unallocated" "Emergency" 50.00 USD'
    ]
    assert not [d for d in funds.listing(ledger, book).owners if d.fund == "Wedding"]
    assert [v.leftover for v in funds.listing(ledger, book).budgets] == [None]
    # The sweep keeps its amounts, its other split's fund and its reconciliation.
    stored = ledger.get(book, sweep_id).text
    assert stored.count('fund: "Emergency"') == 1 and "fund:" not in stored.replace('fund: "Emergency"', "")
    assert stored.count("reconciled: 2026-02-28") == 2 and "500.00 USD" in stored
    with pytest.raises(NotFound):
        funds.get(ledger, book, "Wedding")


def test_a_funds_history_runs_newest_first(ledger, book):
    add(ledger, book, sweep(("Emergency", "1000.00")), spend("150.00", "Emergency"))
    funds.create_move(
        ledger,
        book,
        models.FundMoveIn(date=D(2026, 3, 1), from_fund="Emergency", to_fund="Unallocated", amount=usd("50.00"), note="Too much"),
    )
    history = funds.history(ledger, book, "emergency")
    assert history.fund.name == "Emergency"
    # The repair (Feb 2) came before the goal was created (today): Unallocated covered it that day.
    assert [(e.kind, e.reads, e.amount.number, e.balance.number) for e in history.entries] == [
        ("move", None, "-50.00", "950.00"),
        ("transaction", "moved", "1000.00", "1000.00"),
        ("cover", None, "150.00", "0.00"),
        ("transaction", "spent", "-150.00", "-150.00"),
    ]
    assert (history.entries[0].other, history.entries[0].note) == ("Unallocated", "Too much")


def test_moves_are_checked_and_edited_by_version(ledger, book):
    def move(frm, to, number="10.00", currency="USD"):
        return models.FundMoveIn(
            date=D(2026, 3, 1), from_fund=frm, to_fund=to, amount=models.Amount(number=number, currency=currency)
        )

    with pytest.raises(FundRefused, match="a move goes from one fund to another"):
        funds.create_move(ledger, book, move("Emergency", "emergency"))
    with pytest.raises(FundRefused, match="a move's amount is more than 0"):
        funds.create_move(ledger, book, move("Emergency", "Wedding", "-5.00"))
    with pytest.raises(FundRefused, match="there's no fund called Nope"):
        funds.create_move(ledger, book, move("Nope", "Wedding"))
    add(ledger, book, txn(D(2026, 2, 1), [posting("Assets:Bank:Checking", "-300.00"), posting("Assets:Brokerage:VTI", "1", currency="VTI")]))
    with pytest.raises(FundRefused, match="Groceries is a budget: it holds USD only"):
        funds.create_move(ledger, book, move("Unallocated", "Groceries", "1", "VTI"))

    made = funds.create_move(ledger, book, move("unallocated", "wedding"))
    assert (made.from_fund, made.to_fund) == ("Unallocated", "Wedding")
    with pytest.raises(StaleVersion):
        funds.patch_move(ledger, book, made.id, models.FundMovePatch(updated_at="stale", amount=usd("25.00")))
    changed = funds.patch_move(ledger, book, made.id, models.FundMovePatch(updated_at=made.updated_at, amount=usd("25.00")))
    assert balances(ledger, book)["Wedding"] == "25.00"
    funds.delete_move(ledger, book, made.id, changed.updated_at)
    assert "Wedding" not in balances(ledger, book)


def test_rows_and_the_stream_say_what_each_transaction_does_to_funds(ledger, book):
    link(ledger, book, "Expenses:Groceries", "Groceries")
    [swept] = add(ledger, book, sweep(("Emergency", "1000.00"), ("Wedding", "200.00")))
    [receipt] = add(
        ledger,
        book,
        txn(
            D(2026, 2, 4),
            [posting("Liabilities:Card", "-100.00"), posting("Expenses:Groceries", "60.00"), posting("Expenses:Haircuts", "40.00")],
        ),
    )
    rows = {r.id: r for r in ledger.account_ledger(book, "Assets:Bank:Checking").rows}
    assert [(f.fund, f.amount.number) for f in rows[swept].funds] == [("Emergency", "1000.00"), ("Wedding", "200.00")]
    assert [(f.fund, f.amount.number) for f in ledger.journal(book).rows[0].funds] == [("Groceries", "-60.00")]
    [compact] = [t for t in ledger.compact(book, None) if t.id == receipt]
    assert [[(s.fund, s.amount.number) for s in p.funds] for p in compact.postings] == [
        [],
        [("Groceries", "60.00")],
        [("Unallocated", "40.00")],
    ]


def test_funds_over_http_by_role(ledger):
    book = ledger.create_book(name="Ours", owner_id=USER, text=TEXT).id
    owner = http(ledger, USER)
    for user, role in (("writer", "write"), ("manager", "manage")):
        owner.put(f"/api/ledger/v1/books/{book}/members/{user}", json={"role": role})
    base = f"/api/ledger/v1/books/{book}"
    writer, manager = http(ledger, "writer"), http(ledger, "manager")

    assert writer.post(f"{base}/funds", json={"name": "Emergency"}).status_code == 403
    made = manager.post(f"{base}/funds", json={"name": "Emergency", "target": {"number": "5000.00", "currency": "USD"}})
    assert made.status_code == 201 and made.json()["kind"] == "goal"
    assert manager.post(f"{base}/funds", json={"name": "Groceries", "kind": "budget"}).status_code == 201
    a_link = {"account": "Expenses:Groceries", "fund": "Groceries", "date": "2026-01-01"}
    assert writer.post(f"{base}/fund-accounts", json=a_link).status_code == 403
    assert writer.post(f"{base}/fund-accounts/preview", json=a_link).status_code == 200
    assert manager.post(f"{base}/fund-accounts", json=a_link).status_code == 201
    swept = {
        "date": "2026-02-03",
        "flag": "*",
        "narration": "Savings",
        "postings": [
            {"account": "Assets:Bank:Checking", "units": {"number": "-600.00", "currency": "USD"}},
            {"account": "Assets:Bank:Savings", "units": {"number": "600.00", "currency": "USD"}, "fund": "Emergency"},
        ],
    }
    assert writer.post(f"{base}/transactions", json=swept).status_code == 201
    nowhere = {**swept, "postings": [swept["postings"][0], {**swept["postings"][1], "fund": "Nowhere"}]}
    refused = writer.post(f"{base}/transactions", json=nowhere)
    assert refused.status_code == 422 and refused.json()["detail"] == "there's no fund called Nowhere"
    moved = writer.post(
        f"{base}/fund-moves",
        json={"date": "2026-02-04", "from_fund": "Emergency", "to_fund": "Unallocated", "amount": {"number": "100.00", "currency": "USD"}},
    )
    assert moved.status_code == 201

    listing = writer.get(f"{base}/funds", params={"on": "2026-03-01"}).json()
    assert [(f["name"], f["value"]["number"]) for f in listing["funds"]] == [("Emergency", "500.00"), ("Groceries", "0.00")]
    assert (listing["net_worth"]["number"], listing["unallocated"]["number"]) == ("15000.00", "14500.00")
    assert listing["owners"][0]["account"] == "Expenses:Groceries"
    assert writer.get(f"{base}/funds/covers").json() == []
    history = writer.get(f"{base}/funds/Emergency/entries").json()
    assert [e["kind"] for e in history["entries"]] == ["move", "transaction"]
    version = made.json()["updated_at"]
    assert writer.patch(f"{base}/funds/Emergency", json={"muted": True, "updated_at": version}).status_code == 403
    assert writer.post(f"{base}/funds/Emergency/rename", json={"to": "Rainy", "updated_at": version}).status_code == 403
    assert manager.post(f"{base}/funds/Emergency/rename", json={"to": "Rainy", "updated_at": version}).status_code == 200
    assert writer.get(f"{base}/funds/Nothing/entries").status_code == 404


def test_old_fund_lines_default_funds_and_budget_false_are_not_read(ledger):
    text = TEXT + """2026-01-01 custom "fund" "Rainy Day"
2026-01-01 custom "fund-default" Assets:IRA "Rainy Day"
2026-02-01 * "Gift"
  funds: "Rainy Day +100.00 USD"
  budget: FALSE
  Assets:Bank:Checking  100.00 USD
  Income:Salary
"""
    book = ledger.create_book(name="Imported", owner_id=USER, text=text).id
    listing = funds.listing(ledger, book, D(2026, 3, 1))
    assert [(f.name, f.value.number) for f in listing.funds] == [("Rainy Day", "0.00")]
    [gift] = [t for t in ledger.transactions(book) if t.narration == "Gift"]
    assert "funds" not in gift.meta and "budget" not in gift.meta
    # Left in the text unseen, and dropped when it's next saved.
    ledger.patch_transaction(book, gift.id, models.TransactionPatch(updated_at=gift.updated_at, narration="A gift"))
    assert "funds:" not in ledger.export(book) and "budget: FALSE" not in ledger.export(book)


def test_migration_16_fills_in_each_postings_fund_and_weight(ledger, tmp_path):
    book = ledger.create_book(name="Ours", owner_id=USER, text=TEXT).id
    funds.create(ledger, book, models.FundIn(name="Emergency"))
    [t] = add(ledger, book, spend("12.50", "Emergency"))
    conn = sqlite3.connect(ledger.store._path)
    conn.execute("UPDATE posting SET fund = NULL, weight = NULL, weight_currency = NULL")
    migrations._backfill_posting_funds(conn)
    conn.commit()
    rows = conn.execute("SELECT fund, weight, weight_currency FROM posting WHERE directive_id = ? ORDER BY idx", (t,)).fetchall()
    conn.close()
    assert rows == [(None, "-12.50", "USD"), ("Emergency", "12.50", "USD")]

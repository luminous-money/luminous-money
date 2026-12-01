"""Attribution (Lu's milestone): every change says who it was for and what it came through."""

from conftest import http

LEDGER = """\
option "operating_currency" "USD"
2024-01-01 open Assets:Bank:Checking USD
2024-01-01 open Expenses:Food
2024-01-01 open Expenses:Groceries
"""

COFFEE = {
    "date": "2024-03-01",
    "flag": "!",
    "payee": "Corner Cafe",
    "postings": [
        {"account": "Expenses:Food", "units": {"number": "4.50", "currency": "USD"}},
        {"account": "Assets:Bank:Checking"},
    ],
}
TEXT = {"content-type": "text/plain"}
BOOK = "/api/ledger/v1/books/kael"


def test_a_transactions_history_says_who_and_through_what(ledger):
    client = http(ledger)
    client.post(f"{BOOK}/import", content=LEDGER, headers=TEXT)

    added = client.post(f"{BOOK}/transactions", json=COFFEE, headers={"X-Acting-Via": "app"}).json()
    changed = client.patch(
        f"{BOOK}/transactions/{added['id']}",
        json={
            "updated_at": added["updated_at"],
            "postings": [
                {"account": "Expenses:Groceries", "units": {"number": "4.50", "currency": "USD"}},
                {"account": "Assets:Bank:Checking"},
            ],
        },
        headers={"X-Acting-Via": "lu;chat=c1"},
    )
    assert changed.status_code == 200

    history = client.get(f"{BOOK}/directives/{added['id']}/history").json()
    assert [(h["op"], h["user_id"], h["via"]) for h in history] == [
        ("put", "user-1", "app"),
        ("put", "user-1", "lu;chat=c1"),
    ]
    assert history[0]["seq"] < history[1]["seq"]


def test_a_write_without_a_via_says_nothing_of_it(ledger):
    client = http(ledger)
    client.post(f"{BOOK}/import", content=LEDGER, headers=TEXT)
    added = client.post(f"{BOOK}/transactions", json=COFFEE).json()

    [only] = client.get(f"{BOOK}/directives/{added['id']}/history").json()
    assert (only["user_id"], only["via"]) == ("user-1", None)


def test_another_books_directive_has_no_history_here(ledger):
    client = http(ledger)
    client.post(f"{BOOK}/import", content=LEDGER, headers=TEXT)
    client.post("/api/ledger/v1/books/other/import", content=LEDGER, headers=TEXT)
    added = client.post(f"{BOOK}/transactions", json=COFFEE).json()

    assert client.get(f"/api/ledger/v1/books/other/directives/{added['id']}/history").json() == []

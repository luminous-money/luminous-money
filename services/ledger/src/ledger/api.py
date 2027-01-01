"""HTTP API, mounted at /api/ledger/v1. Traefik routes the prefix here without stripping it.

Two ways to write:

- **Transactions as JSON** (`/transactions`): what the app uses when composing or editing a
  transaction from form fields. The ledger renders the canonical Beancount text, so Beancount
  syntax never leaves this service.
- **Any directive as Beancount text** (`/directives`, `/import`): raw editing, any directive type,
  bulk import and restore.

Both write the same rows, and both read back either way.

Edits are versioned. Every directive carries `updated_at`, which changes on every write; an edit
sends back the `updated_at` it read (in the body for JSON, as a query parameter for text and
deletes), and if the stored one has moved on, the edit is refused with 409 Conflict.
"""

from __future__ import annotations

import datetime
import os
import re
from typing import Annotated, Literal

from fastapi import APIRouter, Body, Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.responses import JSONResponse, PlainTextResponse, Response

from . import actor, bodies, budgets, chart, engine, fundbook, funds, investments, models, reconcile
from .service import Ledger, NameTaken, NotFound, TooLarge
from .store import Row, StaleVersion, Store

BeancountText = Annotated[str, Body(media_type="text/plain")]
VersionParam = Annotated[str, Query(description="The `updated_at` this edit was based on.")]
ReconciledParam = Annotated[
    bool | None, Query(description="Only reconciled transactions (true), or only those not (false).")
]
TagParam = Annotated[
    list[str] | None,
    Query(description="Only transactions with a split that has every tag given (M17); repeat it for several."),
]
StagingParam = Annotated[
    bool,
    Query(
        description="Written by itself (an import, a bank feed, a receipt, a schedule), not by hand: a "
        "transaction that takes a share a fund doesn't have is kept, and listed as short (Funds B), "
        "rather than refused."
    ),
]

class Filters:
    """Query parameters shared by the list endpoints."""

    def __init__(
        self,
        account: Annotated[str | None, Query(description="An account and its subaccounts.")] = None,
        flag: str | None = None,
        date_from: Annotated[datetime.date | None, Query(alias="from")] = None,
        date_to: Annotated[datetime.date | None, Query(alias="to")] = None,
        ids: Annotated[
            list[str] | None,
            Query(alias="id", description="Only these, by ID (repeat it: `id=a&id=b`); one missing is left out."),
        ] = None,
        limit: int = 500,
    ):
        self.values = dict(account=account, flag=flag, date_from=date_from, date_to=date_to, ids=ids, limit=limit)


def current_user(x_user_id: Annotated[str | None, Header(include_in_schema=False)] = None) -> str:
    """The caller, from X-User-Id. Traefik sets it after checking the session with the auth
    service, and this service is only reachable through Traefik. (Kept out of the published
    schema: clients never send it themselves.)"""
    if not x_user_id:
        raise HTTPException(401, "not logged in")
    return x_user_id


User = Annotated[str, Depends(current_user)]


def member_book(book_id: str, user: User, request: Request) -> str:
    """The book in the path, if the caller may do what the request does: reading (GET) needs a
    member's read; anything else, write (M13). Anyone not in the book gets 404, as if it didn't
    exist; a member without the role, 403."""
    ledger: Ledger = request.app.state.ledger
    if ledger.role(book_id, user) is None:
        raise NotFound(book_id)
    need = "read" if request.method in ("GET", "HEAD") else "write"
    if not ledger.can(book_id, user, need):
        raise HTTPException(403, "you can see this book, but not change it")
    return book_id


MemberBook = Annotated[str, Depends(member_book)]


def require(ledger: Ledger, book_id: str, user: str, need: str) -> None:
    """Refuse (403) unless the caller has `need` in the book: manage, or owner."""
    if not ledger.can(book_id, user, need):
        what = "the owner" if need == "owner" else "a manager of the book"
        raise HTTPException(403, f"only {what} can do that")


def create_app(ledger: Ledger) -> FastAPI:
    """Every route needs the caller's user ID (see `current_user`); book routes answer only for
    books the caller owns (see `owned_book`)."""

    app = FastAPI(
        title="luminous-money ledger",
        docs_url="/api/ledger/v1/docs",
        openapi_url="/api/ledger/v1/openapi.json",
    )
    app.state.ledger = ledger
    app.add_middleware(bodies.BodyLimit, limit_for=body_limit)
    app.add_middleware(actor.Actor)
    api = APIRouter(prefix="/api/ledger/v1")

    @app.get("/health", include_in_schema=False)
    def health():
        """Up, which version, and its database's schema: for the stack's healthchecks and `app`'s
        public summary. Not routed outside, so it needs no session."""
        return {
            "status": "ok",
            "service": "ledger",
            "version": os.environ.get("LUMINOUS_MONEY_VERSION", "dev"),
            "schema": ledger.store.schema_version(),
        }

    @app.exception_handler(NotFound)
    async def not_found(_, exc: NotFound):
        return JSONResponse({"detail": f"not found: {exc.args[0]}"}, status_code=404)

    @app.exception_handler(engine.ParseFailure)
    async def unparseable(_, exc: engine.ParseFailure):
        return JSONResponse({"detail": exc.errors}, status_code=422)

    @app.exception_handler(StaleVersion)
    async def stale(_, exc: StaleVersion):
        # `code` tells a stale version from the other conflicts (a name taken, say), so a client
        # can say "it changed since you read it" for this one and the detail for the rest.
        return JSONResponse({"detail": str(exc), "code": "stale", "updated_at": exc.current}, status_code=409)

    @app.exception_handler(chart.AccountRefused)
    async def account_refused(_, exc: chart.AccountRefused):
        return JSONResponse({"detail": str(exc)}, status_code=422)

    @app.exception_handler(fundbook.FundRefused)
    async def fund_refused(_, exc: fundbook.FundRefused):
        return JSONResponse(status_code=422, content={"detail": str(exc)})

    @app.exception_handler(reconcile.ReconcileRefused)
    async def reconcile_refused(_, exc: reconcile.ReconcileRefused):
        return JSONResponse({"detail": str(exc)}, status_code=422)

    @app.exception_handler(TooLarge)
    async def too_large(_, exc: TooLarge):
        return JSONResponse({"detail": str(exc)}, status_code=413)

    @app.exception_handler(NameTaken)
    async def name_taken(_, exc: NameTaken):
        return JSONResponse({"detail": str(exc)}, status_code=422)

    @app.exception_handler(ValueError)
    async def invalid(_, exc: ValueError):
        return JSONResponse({"detail": str(exc)}, status_code=409)

    # Books

    @api.get("/books")
    def books(user: User) -> list[models.Book]:
        return ledger.books(user)

    @api.post("/books", status_code=201, responses={422: {"description": "Name taken, or text that doesn't parse"}})
    def create_named_book(book: models.BookIn, user: User) -> models.Book:
        created = ledger.create_book(name=book.name, owner_id=user, text=book.text)
        return ledger.book(created.id, user)

    @api.put("/books/{book_id}", status_code=201)
    def create_book(book_id: str, user: User) -> models.Book:
        return ledger.book(ledger.create_book(book_id, owner_id=user).id, user)

    @api.get("/books/{book_id}")
    def get_book(book_id: MemberBook, user: User) -> models.Book:
        return ledger.book(book_id, user)

    @api.patch("/books/{book_id}", responses={409: {"description": "Stale version"}, 422: {"description": "Name taken"}})
    def rename_book(book_id: MemberBook, patch: models.BookPatch, user: User) -> models.Book:
        """Rename the book (a manager)."""
        require(ledger, book_id, user, "manage")
        ledger.rename_book(book_id, patch.name, expected=patch.updated_at)
        return ledger.book(book_id, user)

    @api.delete("/books/{book_id}", status_code=204, responses={409: {"description": "Stale version"}})
    def delete_book(book_id: MemberBook, updated_at: VersionParam, user: User) -> None:
        """Delete the book and everything in it (its owner). Backups carry the deletion as
        tombstones."""
        require(ledger, book_id, user, "owner")
        ledger.delete_book(book_id, expected=updated_at)

    # Members (M13)

    @api.get("/books/{book_id}/members")
    def members(book_id: MemberBook) -> list[models.Member]:
        """Who has the book: its owner, then its members, each with their role."""
        return ledger.members(book_id)

    @api.put("/books/{book_id}/members/{user_id}", responses={409: {"description": "Stale version"}})
    def put_member(book_id: MemberBook, user_id: str, m: models.MemberIn, user: User) -> models.Member:
        """Add a member, or change their role (a manager)."""
        require(ledger, book_id, user, "manage")
        return ledger.set_member(book_id, user_id, m)

    @api.delete("/books/{book_id}/members/{user_id}", status_code=204)
    def remove_member(book_id: str, user_id: str, user: User) -> None:
        """Take a member out (a manager), or leave (yourself)."""
        if ledger.role(book_id, user) is None:
            raise NotFound(book_id)
        if user_id != user:
            require(ledger, book_id, user, "manage")
        ledger.remove_member(book_id, user_id)

    @api.post("/books/{book_id}/import")
    def import_text(book_id: str, text: BeancountText, user: User) -> models.Applied:
        """Apply Beancount text. Creates the book, owned by the caller, if it doesn't exist."""
        if ledger.store.book(book_id) is not None:  # or deleted
            if ledger.role(book_id, user) is None:
                raise NotFound(book_id)
            if not ledger.can(book_id, user, "write"):
                raise HTTPException(403, "you can see this book, but not change it")
        applied = ledger.apply_text(book_id, text, owner_id=user)
        return models.Applied(put=applied.put, deleted=applied.deleted)

    @api.get("/books/{book_id}/export", response_class=PlainTextResponse)
    def export(book_id: MemberBook) -> PlainTextResponse:
        """The whole book as one Beancount file, named for downloading: the user's own copy of their
        data, which `/import` can restore. (`/backup` gives every book of the caller's, changed
        since a cursor, for scheduled backups.)"""
        filename = re.sub(r"[^A-Za-z0-9_-]+", "-", ledger.book(book_id).name).strip("-") or book_id
        return PlainTextResponse(
            ledger.export(book_id),
            headers={"Content-Disposition": f'attachment; filename="{filename}.beancount"'},
        )

    @api.get("/books/{book_id}/accounts")
    def accounts(book_id: MemberBook) -> list[models.Account]:
        return ledger.accounts(book_id)

    @api.post("/books/{book_id}/accounts", status_code=201)
    def create_account(book_id: MemberBook, account: models.AccountIn) -> models.Account:
        return ledger.create_account(book_id, account)

    @api.post("/books/{book_id}/accounts/batch", status_code=201)
    def create_accounts(book_id: MemberBook, batch: list[models.AccountIn]) -> list[models.Account]:
        """Open many accounts in one atomic write, in order (a chart of accounts): all of them, or
        none. Each is checked against the book and those before it, as one `POST /accounts` would
        be; a refusal names its account."""
        return ledger.create_accounts(book_id, batch)

    # Account summaries and ledgers

    @api.get("/books/{book_id}/accounts/summary")
    def account_summary(
        book_id: MemberBook,
        account: Annotated[list[str], Query(description="The accounts to summarize; repeat for more.")],
    ) -> list[models.AccountSummary]:
        """Accounts with their balances and opening-balance dates: what the home page's cards and a
        ledger's header show."""
        return ledger.summary(book_id, account)

    # Investments (M5)

    # The chart of accounts (M10)

    @api.get("/books/{book_id}/accounts/tree")
    def account_tree(book_id: MemberBook) -> list[models.TreeAccount]:
        """Every account, with its own balance, its subtree's, and the subtree's value."""
        return chart.tree(ledger, book_id)

    # Budgets (Budgets and goals): funds that refill, and the monthly total

    @api.get("/books/{book_id}/budgets/status")
    def budget_status(
        book_id: MemberBook,
        on: Annotated[datetime.date | None, Query(description="The day to measure on (the caller's today).")] = None,
        basis: Annotated[Literal["period", "month"], Query(description="Each its own period, or all per month.")] = "period",
    ) -> models.BudgetStatus:
        """Every budget with an amount in force, measured over its current period (spent, carried
        in, covered, left), and this calendar month's total, budgets and Other."""
        return budgets.status(ledger, book_id, on or datetime.date.today(), basis)

    @api.get("/books/{book_id}/spending-total")
    def spending_totals(book_id: MemberBook) -> list[models.SpendingTotal]:
        """The monthly total's versions (about what the household spends a month), oldest first."""
        return budgets.totals(ledger, book_id)

    @api.put(
        "/books/{book_id}/spending-total",
        responses={409: {"description": "Stale version"}, 422: {"description": "Not allowed"}},
    )
    def put_spending_total(book_id: MemberBook, t: models.SpendingTotalIn, user: User) -> models.SpendingTotal | None:
        """Set the monthly total from `start` on (0 ends it; a manager). None when ending it left
        nothing."""
        require(ledger, book_id, user, "manage")
        return budgets.put_total(ledger, book_id, t)

    @api.post(
        "/books/{book_id}/accounts/{account}/rename",
        responses={409: {"description": "Stale version"}, 422: {"description": "Not allowed"}},
    )
    def rename_account(book_id: MemberBook, account: str, r: models.AccountRename) -> models.Account:
        """Rename or move an account and everything under it: every directive naming them is
        rewritten, history included, in one write."""
        return chart.rename(ledger, book_id, account, r.to, expected=r.updated_at)

    @api.post("/books/{book_id}/accounts/{account}/archive", responses={422: {"description": "Not allowed"}})
    def archive_account(book_id: MemberBook, account: str, a: models.AccountArchive) -> list[str]:
        """Close the account and every opened account under it (after an optional closing
        transfer). Returns the accounts closed."""
        return chart.archive(ledger, book_id, account, date=a.date, transfer_to=a.transfer_to, expected=a.updated_at)

    @api.post("/books/{book_id}/accounts/{account}/unarchive")
    def unarchive_account(book_id: MemberBook, account: str) -> list[str]:
        """Reopen an archived account and everything under it. Returns the accounts reopened."""
        return chart.unarchive(ledger, book_id, account)

    @api.delete(
        "/books/{book_id}/accounts/{account}",
        responses={409: {"description": "Stale version"}, 422: {"description": "Not allowed"}},
    )
    def delete_account(
        book_id: MemberBook, account: str, substitute: str | None = None, updated_at: str | None = None
    ) -> list[str]:
        """Delete the account and its subtree, moving every posting to `substitute` (needed if
        there are any). Merging is this. Returns the accounts deleted."""
        return chart.delete(ledger, book_id, account, substitute=substitute, expected=updated_at)

    @api.get("/books/{book_id}/accounts/{account}/purge")
    def purge_preview(book_id: MemberBook, account: str) -> models.PurgePreview:
        """What deleting the account with its transactions would do: what goes, and every other
        account those transactions touch."""
        return chart.purge_preview(ledger, book_id, account)

    @api.post(
        "/books/{book_id}/accounts/{account}/purge",
        responses={409: {"description": "Stale version"}, 422: {"description": "Not allowed"}},
    )
    def purge(book_id: MemberBook, account: str, body: models.PurgeIn) -> models.Purged:
        """Delete the account and its subtree with every transaction that posts to them (from
        every account they touch). Returns what was deleted."""
        return chart.purge(ledger, book_id, account, expected=body.updated_at)

    @api.get("/books/{book_id}/accounts/{account}/holdings")
    def holdings(book_id: MemberBook, account: str, on: datetime.date | None = None) -> models.Holdings:
        """What an account and everything under it holds: units, prices, value, cost basis, gains
        and lots per commodity."""
        return investments.holdings(ledger, book_id, account, on)

    @api.post("/books/{book_id}/accounts/{account}/revalue", status_code=201)
    def revalue(book_id: MemberBook, account: str, r: models.RevalueIn) -> models.Transaction:
        """Record a revalued asset's value on a date (against Income:Unrealized-Gains)."""
        directive = investments.revalue(ledger, book_id, account, r)
        return ledger.transaction(book_id, directive.id)

    @api.patch("/books/{book_id}/accounts/{account}", responses={409: {"description": "Stale version"}})
    def set_account(book_id: MemberBook, account: str, patch: models.AccountPatch) -> models.Account:
        """Change an account's settings: how its sales pick lots; whether it's a revalued asset."""
        return ledger.set_account(book_id, account, patch)

    @api.post("/books/{book_id}/accounts/{account}/trades/preview")
    def preview_trade(book_id: MemberBook, account: str, t: models.TradeIn) -> models.TradePreview:
        """What a trade would write: the transaction, and the lots a sale draws on."""
        return investments.plan_trade(ledger, book_id, account, t)

    @api.post("/books/{book_id}/accounts/{account}/trades", status_code=201)
    def trade(book_id: MemberBook, account: str, t: models.TradeIn) -> models.Transaction:
        """Write a buy, sale or dividend, checked by booking first."""
        directive = investments.trade(ledger, book_id, account, t)
        return ledger.transaction(book_id, directive.id)

    @api.get("/books/{book_id}/prices")
    def price_list(
        book_id: MemberBook,
        commodity: Annotated[
            str | None, Query(description="The commodity; without it, every one's (its latest 400 each).")
        ] = None,
    ) -> list[models.PriceOut]:
        """A commodity's prices, newest first (its latest 400); without one, every commodity's,
        each so, by commodity: one call for what would be one per commodity."""
        return investments.price_list(ledger, book_id, commodity)

    @api.post("/books/{book_id}/prices", status_code=201)
    def add_price(book_id: MemberBook, price: models.PriceIn) -> models.PriceOut:
        """Record a price (replacing one for the same commodity, currency and date)."""
        return investments.add_price(ledger, book_id, price)

    @api.post("/books/{book_id}/prices/fetch")
    def fetch_prices(book_id: MemberBook) -> models.FetchResult:
        """Fetch the latest prices of the commodities still held that name a source (beanprice)."""
        return investments.fetch_prices(ledger, book_id)

    @api.post("/books/{book_id}/prices/on")
    def prices_on(book_id: MemberBook, q: models.PricesOnIn) -> list[models.PriceOn]:
        """A commodity's price on each of some days: the book's, else fetched (beanprice) and
        recorded; none for a day nothing answers for."""
        return investments.prices_on(ledger, book_id, q)

    @api.get("/books/{book_id}/commodities")
    def commodity_list(book_id: MemberBook) -> list[models.CommodityOut]:
        """Every commodity declared, held or priced, with its latest price."""
        return investments.commodity_list(ledger, book_id)

    @api.put("/books/{book_id}/commodities/{currency}", responses={409: {"description": "Stale version"}})
    def set_commodity(book_id: MemberBook, currency: str, c: models.CommodityIn) -> models.CommodityOut:
        """Declare a commodity, or change its name, price source or staleness."""
        return investments.set_commodity(ledger, book_id, currency, c)

    @api.get("/books/{book_id}/accounts/{account}/ledger")
    def account_ledger(
        book_id: MemberBook,
        account: str,
        cursor: Annotated[str | None, Query(description="The page just older than this row.")] = None,
        after: Annotated[str | None, Query(description="The page just newer than this row.")] = None,
        date: Annotated[datetime.date | None, Query(description="The page starting on or before this date.")] = None,
        limit: Annotated[int, Query(ge=1, le=1000)] = 200,
        reconciled: ReconciledParam = None,
        tag: TagParam = None,
        q: Annotated[
            str | None,
            Query(description="Only transactions whose payee, narration or a split's memo has every word of it."),
        ] = None,
        attached: Annotated[
            bool | None,
            Query(description="Only those holding a file, a receipt say (true), or only those holding none (false)."),
        ] = None,
    ) -> models.LedgerPage:
        if sum(x is not None for x in (cursor, after, date)) > 1:
            raise HTTPException(422, "pass one of cursor, after and date")
        return ledger.account_ledger(
            book_id,
            account,
            cursor=cursor,
            after=after,
            date=date,
            limit=limit,
            reconciled=reconciled,
            tags=tag,
            search=q,
            attached=attached,
        )

    @api.get("/books/{book_id}/journal")
    def journal(
        book_id: MemberBook,
        cursor: Annotated[str | None, Query(description="The page just older than this row.")] = None,
        after: Annotated[str | None, Query(description="The page just newer than this row.")] = None,
        date: Annotated[datetime.date | None, Query(description="The page starting on or before this date.")] = None,
        limit: Annotated[int, Query(ge=1, le=1000)] = 200,
        reconciled: ReconciledParam = None,
        tag: TagParam = None,
        q: Annotated[
            str | None,
            Query(description="Only transactions whose payee, narration or a split's memo has every word of it."),
        ] = None,
        account: Annotated[
            list[str] | None,
            Query(description="Only transactions with a split in any account given, or under one; repeat it for several."),
        ] = None,
        attached: Annotated[
            bool | None,
            Query(description="Only those holding a file, a receipt say (true), or only those holding none (false)."),
        ] = None,
        lens: Annotated[
            Literal["outflows"] | None,
            Query(
                description="`outflows`: each one's splits as outflows read them, as reports do (Loans): what's paid "
                "into an account that counts as spending is added as spending (`outflow_of`), and the expenses paid "
                "out of one are masked. What filters them is as booked."
            ),
        ] = None,
    ) -> models.JournalPage:
        """Every transaction in the book (every account's), newest first, paged as an account's
        ledger is."""
        if sum(x is not None for x in (cursor, after, date)) > 1:
            raise HTTPException(422, "pass one of cursor, after and date")
        return ledger.journal(
            book_id,
            cursor=cursor,
            after=after,
            date=date,
            limit=limit,
            reconciled=reconciled,
            tags=tag,
            search=q,
            accounts=account,
            attached=attached,
            lens=lens,
        )

    @api.get("/books/{book_id}/tags")
    def tags(book_id: MemberBook) -> list[models.TagUse]:
        """The book's tags (M17), alphabetically: each with how many transactions have a split with
        it, and the first and last of their dates. A tag exists while a split has it."""
        return ledger.tags(book_id)

    # Funds (Budgets and goals)

    FUND_ERRORS = {409: {"description": "Stale version"}, 422: {"description": "Not allowed"}}

    @api.get("/books/{book_id}/funds")
    def list_funds(
        book_id: MemberBook,
        on: Annotated[datetime.date | None, Query(description="Value at this day's prices (default today).")] = None,
    ) -> models.Funds:
        """Every budget and goal with what it holds, net worth, Unallocated (net worth less every
        fund) and where it sits, every account's belongs-to and every budget's versions."""
        return funds.listing(ledger, book_id, on)

    @api.post("/books/{book_id}/funds", status_code=201, responses=FUND_ERRORS)
    def create_fund(book_id: MemberBook, f: models.FundIn, user: User) -> models.Fund:
        """Make a fund (a manager)."""
        require(ledger, book_id, user, "manage")
        return funds.create(ledger, book_id, f)

    @api.patch("/books/{book_id}/funds/{name}", responses=FUND_ERRORS)
    def patch_fund(book_id: MemberBook, name: str, p: models.FundPatch, user: User) -> models.Fund:
        """Change a fund's description, target or muting (a manager)."""
        require(ledger, book_id, user, "manage")
        return funds.patch(ledger, book_id, name, p)

    @api.post("/books/{book_id}/funds/{name}/rename", responses=FUND_ERRORS)
    def rename_fund(book_id: MemberBook, name: str, r: models.FundRename, user: User) -> models.Fund:
        """Rename a fund everywhere it's named, history included (a manager). Through `app`, so
        its rules and schedules follow."""
        require(ledger, book_id, user, "manage")
        return funds.rename(ledger, book_id, name, r)

    @api.post("/books/{book_id}/funds/{name}/archive", responses=FUND_ERRORS)
    def archive_fund(book_id: MemberBook, name: str, a: models.FundArchive, user: User) -> models.Fund:
        """Archive a fund (a manager): what's left moves to Unallocated or another fund that day, and
        a budget's refills end. Refused while an account belongs to it."""
        require(ledger, book_id, user, "manage")
        return funds.archive(ledger, book_id, name, a)

    @api.post("/books/{book_id}/funds/{name}/unarchive", responses=FUND_ERRORS)
    def unarchive_fund(book_id: MemberBook, name: str, v: models.FundVersion, user: User) -> models.Fund:
        require(ledger, book_id, user, "manage")
        return funds.unarchive(ledger, book_id, name, v)

    @api.delete("/books/{book_id}/funds/{name}", status_code=204, responses=FUND_ERRORS)
    def delete_fund(book_id: MemberBook, name: str, updated_at: VersionParam, user: User) -> None:
        """Delete a fund and every mention of it (a manager): links, moves, splits' `fund:`, budgets'
        leftovers. What it held is Unallocated's; transactions are otherwise untouched."""
        require(ledger, book_id, user, "manage")
        funds.delete(ledger, book_id, name, updated_at)

    @api.get("/books/{book_id}/funds/{name}/entries")
    def fund_history(book_id: MemberBook, name: str) -> models.FundHistory:
        """A fund and its history (what transactions did, moves, refills, covers, what was left at a
        period's end, accounts joining or leaving), newest first, with a running balance."""
        return funds.history(ledger, book_id, name)

    @api.post("/books/{book_id}/fund-moves", status_code=201, responses=FUND_ERRORS)
    def create_fund_move(book_id: MemberBook, m: models.FundMoveIn) -> models.FundMove:
        """Move money (or shares) from one fund to another (either can be Unallocated): no
        account changes. A move can't leave a fund below zero in a share."""
        return funds.create_move(ledger, book_id, m)

    @api.post("/books/{book_id}/fund-moves/batch", status_code=201, responses=FUND_ERRORS)
    def create_fund_moves(book_id: MemberBook, batch: models.FundMovesIn) -> list[models.FundMove]:
        """Several moves in one write (a move with several amounts): all of them, or none."""
        return funds.create_moves(ledger, book_id, batch)

    @api.patch("/books/{book_id}/fund-moves/{move_id}", responses=FUND_ERRORS)
    def patch_fund_move(book_id: MemberBook, move_id: str, p: models.FundMovePatch) -> models.FundMove:
        return funds.patch_move(ledger, book_id, move_id, p)

    @api.delete("/books/{book_id}/fund-moves/{move_id}", status_code=204, responses=FUND_ERRORS)
    def delete_fund_move(book_id: MemberBook, move_id: str, updated_at: VersionParam) -> None:
        funds.delete_move(ledger, book_id, move_id, updated_at)

    @api.put("/books/{book_id}/funds/{name}/budget", responses=FUND_ERRORS)
    def put_fund_budget(
        book_id: MemberBook, name: str, b: models.FundBudgetIn, user: User
    ) -> models.FundBudgetVersion | None:
        """Set a budget's amount from `start` on (a manager): per period, what's left at a
        period's end staying or going elsewhere. 0 ends its refills; None when that left
        nothing."""
        require(ledger, book_id, user, "manage")
        return funds.put_budget(ledger, book_id, name, b)

    @api.post("/books/{book_id}/fund-accounts", status_code=201, responses=FUND_ERRORS)
    def create_fund_account(book_id: MemberBook, d: models.FundAccountIn, user: User) -> models.FundAccount:
        """From a day, an account (and what's under it) belongs to a fund (a manager): a budget
        for an expense account, a goal for any other, or Unallocated to keep it out. An asset's or
        liability's balance joins the fund that day. Refused if it would leave a fund below zero
        in a share."""
        require(ledger, book_id, user, "manage")
        return funds.create_link(ledger, book_id, d)

    @api.post("/books/{book_id}/fund-accounts/preview", responses=FUND_ERRORS)
    def preview_fund_account(book_id: MemberBook, p: models.FundAccountPreview) -> models.FundAccountEffect:
        """What making, changing or deleting a belongs-to would do to each fund today."""
        return funds.preview_link(ledger, book_id, p)

    @api.patch("/books/{book_id}/fund-accounts/{link_id}", responses=FUND_ERRORS)
    def patch_fund_account(
        book_id: MemberBook, link_id: str, p: models.FundAccountPatch, user: User
    ) -> models.FundAccount:
        require(ledger, book_id, user, "manage")
        return funds.patch_link(ledger, book_id, link_id, p)

    @api.delete("/books/{book_id}/fund-accounts/{link_id}", status_code=204, responses=FUND_ERRORS)
    def delete_fund_account(book_id: MemberBook, link_id: str, updated_at: VersionParam, user: User) -> None:
        require(ledger, book_id, user, "manage")
        funds.delete_link(ledger, book_id, link_id, updated_at)

    @api.get("/books/{book_id}/funds/covers")
    def fund_covers(
        book_id: MemberBook,
        since: Annotated[datetime.date | None, Query(description="Only those on or after this day.")] = None,
    ) -> list[models.Cover]:
        """Each day a budget would have ended below zero (and goals, for what they spent before
        they were created), and what covered it, oldest first: Unallocated, unless moves into it
        that day did. Deleting such a move brings Unallocated's back."""
        return funds.covers(ledger, book_id, since)

    @api.get("/books/{book_id}/funds/overspent")
    def fund_overspent(
        book_id: MemberBook,
        since: Annotated[datetime.date | None, Query(description="Only those on or after this day.")] = None,
    ) -> list[models.Overspent]:
        """What left a goal worth less than nothing, while it still was at that day's end (at
        that day's prices), oldest first: each transaction or move out. What Notifications says."""
        return funds.overspent(ledger, book_id, since)

    @api.get("/books/{book_id}/funds/short")
    def short_transactions(book_id: MemberBook) -> list[models.ShortTransaction]:
        """Transactions that take a share a fund doesn't have (they came in by themselves),
        oldest added first: what Notifications lists until each is given a fund."""
        return funds.short(ledger, book_id)

    # Reconciliation (M14)

    @api.get("/books/{book_id}/accounts/{account}/reconciliation", responses={422: {"description": "Not reconciled itself"}})
    def reconciliation(
        book_id: MemberBook,
        account: str,
        through: Annotated[
            datetime.date | None, Query(description="The statement's date: transactions to 14 days after it.")
        ] = None,
    ) -> models.ReconcileState:
        """What reconciling the account needs: what's reconciled so far, the last statement, and
        the unreconciled transactions, oldest first."""
        return reconcile.state(ledger, book_id, account, through)

    @api.post(
        "/books/{book_id}/accounts/{account}/reconciliations",
        status_code=201,
        responses={422: {"description": "It doesn't balance, or isn't allowed"}},
    )
    def reconcile_account(book_id: MemberBook, account: str, r: models.ReconcileIn) -> models.Reconciled:
        """Reconcile the account with a statement, in one write: the ticked transactions (and
        transfers within it) marked, unconfirmed ones confirmed, dates moved to agree with the
        statement, its balance written. Refused unless it balances."""
        return reconcile.reconcile(ledger, book_id, account, r)

    @api.get("/books/{book_id}/accounts/{account}/reconciliations")
    def reconciliations(book_id: MemberBook, account: str) -> models.Reconciliations:
        """The account's reconciliations (and balance checks from imported books), newest first,
        each against the books."""
        return reconcile.history(ledger, book_id, account)

    @api.delete(
        "/books/{book_id}/accounts/{account}/reconciliations/{statement_date}",
        status_code=204,
        responses={422: {"description": "Not the latest"}},
    )
    def undo_reconciliation(book_id: MemberBook, account: str, statement_date: datetime.date) -> None:
        """Undo the account's latest reconciliation: its marks and balance go."""
        reconcile.undo(ledger, book_id, account, statement_date)

    @api.get("/books/{book_id}/accounts/{account}/balances")
    def day_balances(
        book_id: MemberBook,
        account: str,
        date_from: Annotated[datetime.date, Query(alias="from")],
        date_to: Annotated[datetime.date, Query(alias="to")],
    ) -> models.DayBalances:
        """The account's (and its subtree's) balance at the end of each day it changed, in its
        currency, and at the end of the day before `from`."""
        return reconcile.day_balances(ledger, book_id, account, date_from, date_to)

    # Transactions, as JSON

    @api.post("/books/{book_id}/transactions/batch", status_code=201)
    def create_transactions(
        book_id: MemberBook, batch: list[models.TransactionIn], staging: StagingParam = False
    ) -> list[models.Transaction]:
        """Create many transactions in one atomic write: all of them, or none."""
        created = ledger.create_transactions(book_id, batch, staging=staging)
        return [ledger.transaction(book_id, d.id) for d in created]

    @api.post("/books/{book_id}/transactions/changes", responses={409: {"description": "Stale version"}})
    def apply_changes(
        book_id: MemberBook, changes: models.TransactionChanges, staging: StagingParam = False
    ) -> list[models.Transaction]:
        """Create, change (versioned patches) and delete transactions in one atomic write: all of
        it, or none. Returns the created ones."""
        created = ledger.apply_changes(book_id, changes, staging=staging)
        return [ledger.transaction(book_id, d.id) for d in created]

    @api.get("/books/{book_id}/transactions/compact")
    def compact_transactions(
        book_id: MemberBook,
        date_from: Annotated[
            datetime.date | None, Query(alias="from", description="The first date included; every one without it.")
        ] = None,
        tag: TagParam = None,
        lens: Annotated[
            Literal["outflows"] | None,
            Query(
                description="`outflows`: as outflows read them (Loans): what's paid into an asset or liability that "
                "counts as spending is added as spending (`outflow_of`), and the expenses paid out of one are masked."
            ),
        ] = None,
    ) -> list[models.CompactTransaction]:
        """Every transaction from a date on, oldest first, with only payee, narration, whether it
        counts against budgets, and each posting's account, amount and tags: the context
        categorizers work from, and reports' posting stream. Not paged."""
        return ledger.compact(book_id, date_from, tag, lens)

    @api.get("/books/{book_id}/transactions")
    def list_transactions(book_id: MemberBook, filters: Annotated[Filters, Depends()]) -> list[models.Transaction]:
        return ledger.transactions(book_id, **filters.values)

    @api.post("/books/{book_id}/transactions", status_code=201)
    def create_transaction(
        book_id: MemberBook, transaction: models.TransactionIn, staging: StagingParam = False
    ) -> models.Transaction:
        return ledger.transaction(book_id, ledger.create_transaction(book_id, transaction, staging=staging).id)

    @api.get("/books/{book_id}/transactions/{directive_id}")
    def get_transaction(book_id: MemberBook, directive_id: str) -> models.Transaction:
        return ledger.transaction(book_id, directive_id)

    @api.put("/books/{book_id}/transactions/{directive_id}", responses={409: {"description": "Stale version"}})
    def replace_transaction(
        book_id: MemberBook, directive_id: str, transaction: models.TransactionUpdate, staging: StagingParam = False
    ) -> models.Transaction:
        body = models.TransactionIn.model_validate(transaction.model_dump(exclude={"updated_at"}))
        ledger.update_transaction(book_id, directive_id, body, expected=transaction.updated_at, staging=staging)
        return ledger.transaction(book_id, directive_id)

    @api.patch("/books/{book_id}/transactions/{directive_id}", responses={409: {"description": "Stale version"}})
    def patch_transaction(
        book_id: MemberBook, directive_id: str, patch: models.TransactionPatch, staging: StagingParam = False
    ) -> models.Transaction:
        ledger.patch_transaction(book_id, directive_id, patch, staging=staging)
        return ledger.transaction(book_id, directive_id)

    # Attachments (M16)

    @api.get("/books/{book_id}/transactions/{directive_id}/attachments")
    def attachments(book_id: MemberBook, directive_id: str) -> list[models.Attachment]:
        """The files a transaction holds, oldest first."""
        return ledger.attachments(book_id, directive_id)

    @api.post(
        "/books/{book_id}/transactions/{directive_id}/attachments",
        status_code=201,
        responses={413: {"description": "Over 5 MB"}},
        openapi_extra={
            "requestBody": {
                "required": True,
                "content": {"application/octet-stream": {"schema": {"type": "string", "format": "binary"}}},
            }
        },
    )
    async def attach(
        book_id: MemberBook,
        directive_id: str,
        request: Request,
        filename: Annotated[str, Query(description="The file's name, as it was.")] = "attachment",
    ) -> models.Attachment:
        """Attach a file (at most 5 MB): the body is the file, its `Content-Type` its type."""
        data = await request.body()  # at most 5 MB: `body_limit`
        content_type = request.headers.get("content-type") or "application/octet-stream"
        return ledger.attach(book_id, directive_id, filename, content_type.split(";")[0].strip().lower(), data)

    @api.get(
        "/books/{book_id}/attachments/{attachment_id}",
        response_class=Response,
        responses={200: {"content": {"application/octet-stream": {}}, "description": "The file."}},
    )
    def attachment_file(book_id: MemberBook, attachment_id: str) -> Response:
        """An attachment's file, as it was attached. Images a browser shows safely, and PDFs,
        open in the browser; anything else is downloaded (see `file_headers`)."""
        found, data = ledger.attachment(book_id, attachment_id)
        return Response(
            content=data,
            media_type=found.content_type,
            headers=file_headers(found.filename, found.content_type),
        )

    @api.delete("/books/{book_id}/attachments/{attachment_id}", status_code=204)
    def detach(book_id: MemberBook, attachment_id: str) -> None:
        ledger.detach(book_id, attachment_id)

    # Any directive, as Beancount text

    @api.get("/books/{book_id}/directives")
    def list_directives(book_id: MemberBook, filters: Annotated[Filters, Depends()]) -> list[models.Directive]:
        return [_row(r) for r in ledger.store.find(book_id, **filters.values)]

    @api.post("/books/{book_id}/directives", status_code=201)
    def create_directive(book_id: MemberBook, text: BeancountText) -> models.Directive:
        return _row(ledger.get(book_id, ledger.create(book_id, text).id))

    @api.get("/books/{book_id}/directives/{directive_id}")
    def get_directive(book_id: MemberBook, directive_id: str) -> models.Directive:
        return _row(ledger.get(book_id, directive_id))

    @api.get("/books/{book_id}/directives/{directive_id}/history")
    def directive_history(book_id: MemberBook, directive_id: str) -> list[models.Change]:
        """Who changed a directive (a transaction is one), and through what, oldest first."""
        return [
            models.Change(seq=r["seq"], op=r["op"], at=r["created_at"], user_id=r["actor_id"], via=r["via"])
            for r in ledger.store.history(book_id, directive_id)
            if r["op"] in ("put", "delete")
        ]

    @api.put("/books/{book_id}/directives/{directive_id}", responses={409: {"description": "Stale version"}})
    def update_directive(
        book_id: MemberBook, directive_id: str, text: BeancountText, updated_at: VersionParam
    ) -> models.Directive:
        ledger.update(book_id, directive_id, text, expected=updated_at)
        return _row(ledger.get(book_id, directive_id))

    @api.delete(
        "/books/{book_id}/directives/{directive_id}",
        status_code=204,
        responses={409: {"description": "Stale version"}},
    )
    def delete_directive(
        book_id: MemberBook, directive_id: str, updated_at: VersionParam, staging: StagingParam = False
    ) -> None:
        ledger.delete(book_id, directive_id, expected=updated_at, staging=staging)

    # The engine

    @api.get("/books/{book_id}/problems")
    def problems(book_id: MemberBook) -> list[models.Problem]:
        return [models.Problem(message=p.message, directive_id=p.directive_id) for p in ledger.problems(book_id)]

    @api.post("/books/{book_id}/query")
    def query(book_id: MemberBook, bql: BeancountText) -> models.QueryResult:
        columns, rows = ledger.query(book_id, bql)
        return models.QueryResult(columns=columns, rows=rows)

    # Backups

    @api.get("/backup")
    def backup(user: User, since: int = 0) -> models.Backup:
        """The caller's books, changed since `since`."""
        b = ledger.backup(since, books=ledger.store.books(user, deleted=True))
        return models.Backup(since=b.since, cursor=b.cursor, chunks=b.chunks, deleted_books=b.deleted_books)

    app.include_router(api)
    return app


# Request bodies (scale readiness, S4): an attachment's is the file, at most 5 MB; anything else (a
# whole book's Beancount text, at most) 25 MB, as the proxies in docs/deploying.md are told.
BODY_LIMIT = 25 * bodies.MB
ATTACHING = re.compile(r"^/api/ledger/v1/books/[^/]+/transactions/[^/]+/attachments$")


def body_limit(path: str) -> bodies.Limit:
    if ATTACHING.match(path):
        return Ledger.ATTACHMENT_LIMIT, "an attachment is at most 5 MB"
    return BODY_LIMIT, "a request is at most 25 MB"


# Attachments the browser may show in place: images it draws without running anything (not SVG,
# which can hold scripts), and PDFs.
INLINE_TYPES = {"image/jpeg", "image/png", "image/gif", "image/webp", "image/avif", "application/pdf"}

# What a file may do once open in the browser: nothing (no scripts, no requests, a unique origin),
# but show itself. A PDF goes without it: Chrome won't show a PDF under `sandbox`, and its viewer
# doesn't run a PDF's scripts with the site's origin anyway.
FILE_POLICY = "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'"


def file_headers(filename: str, content_type: str) -> dict[str, str]:
    """An attachment's response headers. Its type is whatever its uploader said, and it's served
    from the app's own origin, so an HTML file shown in place would run as the app (stored XSS):
    only `INLINE_TYPES` are shown in place, the rest downloaded; the browser never guesses a type
    (`nosniff`); and the file is sandboxed."""
    safe = re.sub(r'["\\\r\n]', "", filename) or "attachment"
    disposition = "inline" if content_type in INLINE_TYPES else "attachment"
    headers = {
        "Content-Disposition": f'{disposition}; filename="{safe}"',
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, max-age=3600",
    }
    if content_type != "application/pdf":
        headers["Content-Security-Policy"] = FILE_POLICY
    return headers


def _row(r: Row) -> models.Directive:
    return models.Directive(
        id=r.id,
        date=datetime.date.fromisoformat(r.date),
        kind=r.kind,
        flag=r.flag,
        text=r.text,
        created_at=r.created_at,
        updated_at=r.updated_at,
    )


def from_env() -> FastAPI:
    data_dir = os.environ.get("LEDGER_DATA_DIR", "/data")
    return create_app(Ledger(Store(os.path.join(data_dir, "ledger.sqlite"))))

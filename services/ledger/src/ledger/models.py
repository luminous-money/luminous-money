"""The API's JSON shapes. These become the OpenAPI schema, and from it the TypeScript client.

Numbers are decimal strings, never JSON numbers, so amounts can't pick up floating-point error
anywhere between a form field and the ledger. Metadata values carry their Beancount type (text,
boolean, number, date, amount), so reading a transaction, editing it and writing it back loses
nothing.

JSON field names are snake_case, the same as everywhere else.

Every edit carries the `updated_at` it read: the version. If the stored version has moved on, the
edit is refused with 409 Conflict rather than overwriting someone else's change.
"""

from __future__ import annotations

import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

DecimalStr = Annotated[str, StringConstraints(pattern=r"^-?\d+(\.\d+)?$")]
Flag = Annotated[str, StringConstraints(min_length=1, max_length=1)]


class Api(BaseModel):
    pass


class Strict(Api):
    model_config = ConfigDict(extra="forbid")


Version = Annotated[
    str,
    Field(
        description="The `updated_at` this edit was based on. If the stored one differs, the edit is "
        "refused with 409 Conflict."
    ),
]


class Amount(Strict):
    number: DecimalStr
    currency: str


class Cost(Strict):
    """A cost basis, as written in `{...}`. All fields empty is `{}`: let booking pick the lot."""

    number: DecimalStr | None = Field(None, description="Per-unit cost.")
    total: DecimalStr | None = Field(None, description="Total cost, as in `{{...}}`.")
    currency: str | None = None
    date: datetime.date | None = None
    label: str | None = None


class MetaNumber(Strict):
    number: DecimalStr


class MetaDate(Strict):
    date: datetime.date


MetaValue = str | bool | MetaNumber | MetaDate | Amount
Meta = dict[str, MetaValue]


# A tag, as Beancount allows one, without the `#` (M17)
Tag = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9\-_/.]+$")]


class Posting(Strict):
    account: str
    units: Amount | None = Field(None, description="Omit to let booking fill in the balancing amount.")
    cost: Cost | None = None
    price: Amount | None = Field(None, description="Per-unit price, as in `@`.")
    flag: Flag | None = None
    tags: list[Tag] = Field(
        default_factory=list,
        description="Its tags, sorted: a split's (a transaction's are its splits'). In the books, its `tags:`.",
    )
    fund: str | None = Field(
        None,
        max_length=60,
        description="The fund it's for (a budget, a goal, or Unallocated): on an expense or income, the fund that "
        "pays or gets it; on an account's split, what that money is. Blank: what its account belongs to. Refused "
        "on a split in an account that belongs to a fund (that's the owner's). In the books, its `fund:`; checked "
        "only when it changes.",
    )
    meta: Meta = Field(default_factory=dict)


class FundLine(Api):
    """What a transaction does to one fund, all its splits together: `+` into it, `-` out of it."""

    fund: str
    amount: Amount = Field(description="Signed: positive into the fund, negative out of it.")


class FundShare(Api):
    """Who pays (or gets) part of an expense or income split: a fund, or Unallocated."""

    fund: str
    amount: Amount = Field(description="Signed as the split is: spending positive, income negative.")


class TransactionIn(Strict):
    date: datetime.date
    flag: Flag = Field("!", description="`!` is staged for review; `*` is confirmed.")
    payee: str | None = None
    narration: str = ""
    links: list[str] = Field(default_factory=list)
    meta: Meta = Field(default_factory=dict)
    postings: list[Posting] = Field(min_length=1)


class Transaction(TransactionIn):
    id: str
    created_at: str
    updated_at: str = Field(description="Changes on every write; send it back with edits.")
    attachments: int = Field(0, description="How many files it holds (M16): a receipt, say.")


class Attachment(Api):
    """A file a transaction holds (M16). Its bytes: `GET /books/{b}/attachments/{id}`."""

    id: str
    transaction_id: str
    filename: str
    content_type: str
    size: int
    sha256: str
    created_at: str


class TransactionUpdate(TransactionIn):
    """A full replacement."""

    updated_at: Version


class Deletion(Strict):
    id: str
    updated_at: Version


class TransactionPatch(Strict):
    """Change only the fields given. `postings`, when given, replaces all of them."""

    updated_at: Version
    date: datetime.date | None = None
    flag: Flag | None = None
    payee: str | None = None
    narration: str | None = None
    links: list[str] | None = None
    meta: Meta | None = None
    postings: list[Posting] | None = Field(None, min_length=1)


class TransactionEdit(TransactionPatch):
    """A patch to one transaction, by ID, against the version read."""

    id: str


class TransactionChanges(Strict):
    """Transactions to create, change and delete, in one write: all of it, or none."""

    create: list[TransactionIn] = Field(default_factory=list)
    update: list[TransactionEdit] = Field(default_factory=list, description="Each with the version read.")
    delete: list[Deletion] = Field(default_factory=list, description="Each with the version read.")


AccountType = Literal["asset", "liability", "equity", "income", "expense"]
AccountKind = Literal["leaf", "node"]
CardBrand = Literal["visa", "mastercard", "amex", "discover", "other"]


class Card(Strict):
    """A payment card an account is paid with (M16), so a receipt's card names its account."""

    brand: CardBrand | None = Field(None, description="None: any brand (the last four alone).")
    last_four: str = Field(pattern=r"^\d{4}$")



class Account(Api):
    name: str
    type: AccountType | None = Field(description="From the top-level account; None for an unrecognized root.")
    kind: AccountKind = Field(description="Leaf accounts hold transactions; node accounts hold sub-accounts.")
    implicit: bool = Field(
        False,
        description="Never opened: a top-level account, or a parent that exists because accounts exist under it. Always a node.",
    )
    open: datetime.date | None = None
    close: datetime.date | None = None
    currencies: list[str] = Field(default_factory=list, description="Constraint from the open directive; empty means any.")
    display_name: str | None = Field(None, description="A human name, from `display-name` metadata if set.")
    description: str | None = Field(None, description="What the account is for, in words: `description` metadata.")
    booking: str | None = Field(
        None, description="How sales pick lots (FIFO, LIFO, HIFO, STRICT for specific lots, NONE for average cost); "
        "None: the book's default."
    )
    revalue_every: int | None = Field(
        None, description="A revalued asset (a house, a car): how many days its value stays current."
    )
    cards: list[Card] = Field(
        default_factory=list, description="An asset or liability account's payment cards (M16): a receipt's card names it."
    )
    outflow: str | None = Field(
        None,
        description="An asset or liability that counts as spending (Loans): the expense account what's paid into it "
        "counts as; expenses paid out of it don't count again. Its subtree too.",
    )
    cashflow: bool | None = Field(
        None,
        description="An asset or liability set as a cashflow account (True) or not (False): its money is spendable, "
        "so what enters or leaves the cashflow accounts is Reports' cash flow. Its subtree too, the nearest setting "
        "winning; None: as its parent, or, set nowhere, the default (under Assets:Bank, Assets:Cash and "
        "Liabilities:Credit-Cards, or with a payment card).",
    )
    updated_at: str | None = Field(None, description="Its `open` directive's version; send it back to change settings.")


class TreeAccount(Account):
    """An account in the chart of accounts, with its balances."""

    balance: list[Amount] = Field(description="Its own balance (a node: none), unconfirmed included.")
    total: list[Amount] = Field(description="Its subtree's balance, itself included: one amount per currency.")
    value: Amount = Field(description="The subtree's value in the operating currency: everything that has a price.")
    unpriced: list[str] = Field(default_factory=list, description="Commodities in the subtree with no price, left out of `value`.")
    splits: int = Field(description="How many splits its subtree has: what deleting it would move.")
    protected: bool = Field(
        False, description="A top-level, system or brokerage-part account: it can't be renamed or deleted."
    )


class AccountRename(Strict):
    to: str = Field(description="The new full name (same top-level account).")
    updated_at: Version | None = Field(None, description="The open directive's version read (implicit nodes have none).")


class AccountArchive(Strict):
    date: datetime.date | None = Field(None, description="When it closes; default today. No earlier than its last transaction.")
    transfer_to: str | None = Field(None, description="Move what's left in it here first (a closing transfer).")
    updated_at: Version | None = None


class AccountSummary(Account):
    """An account with what a card or a ledger's header shows."""

    balance: list[Amount] = Field(
        description="The current balance, unconfirmed transactions included: one amount per currency held."
    )
    as_of: datetime.date | None = Field(
        description="The date of its opening balance, which includes everything up to then (imports skip rows up "
        "to it); None without one."
    )
    value: Amount | None = Field(None, description="Market value in the book's operating currency; None if unpriced.")
    gain: Amount | None = Field(None, description="Unrealized gain (or loss) on holdings with a cost basis.")
    value_as_of: datetime.date | None = Field(None, description="The oldest price behind `value`.")
    stale: bool = Field(False, description="A price (or a revalued asset's value) is older than it should be.")
    revalued_on: datetime.date | None = Field(None, description="A revalued asset's last revaluation (or opening).")


class Lot(Api):
    units: str
    cost: Amount
    date: datetime.date | None
    label: str | None = None


class Holding(Api):
    commodity: str
    name: str | None = None
    units: str
    price: Amount | None = Field(description="The latest price, in the operating currency; None for that currency itself.")
    price_date: datetime.date | None
    stale: bool
    value: Amount | None
    cost: Amount | None = Field(description="Total cost basis of its lots; None for cash.")
    gain: Amount | None
    lots: list[Lot]


class Holdings(Api):
    """What an account (and everything under it) holds."""

    account: str
    currency: str = Field(description="The valuation currency: the book's operating currency.")
    holdings: list[Holding]
    value: Amount | None
    gain: Amount | None
    as_of: datetime.date | None = Field(description="The oldest price behind `value`.")
    stale: bool


PriceFrom = Literal["bank", "fetched"]


class PriceIn(Strict):
    date: datetime.date
    commodity: str = Field(pattern=r"^[A-Z][A-Z0-9'._-]{0,22}[A-Z0-9]$")
    price: Amount = Field(description="What one unit was worth, in a currency.")
    source: PriceFrom | None = Field(
        None,
        description='Where it came from: "bank" (a bank feed\'s holdings) or "fetched" (a price source); none when it\'s entered by hand.',
    )


class PriceOut(Api):
    id: str
    date: datetime.date
    commodity: str
    price: Amount


class FetchResult(Api):
    fetched: list[PriceOut] = Field(description="The latest price of each commodity fetched (recorded unless already there).")
    errors: dict[str, str] = Field(description="Commodity to why its price couldn't be fetched.")


class PricesOnIn(Strict):
    """Days a commodity's price is wanted on (a trade's day, in a brokerage's history)."""

    commodity: str = Field(pattern=r"^[A-Z][A-Z0-9'._-]{0,22}[A-Z0-9]$")
    dates: list[datetime.date] = Field(max_length=400)
    symbol: str | None = Field(
        None,
        pattern=r"^[A-Za-z0-9.^=-]{1,24}$",
        description="Its ticker at the default source, for a commodity that names no source of its own.",
    )


class PriceOn(Api):
    date: datetime.date
    price: Amount | None = Field(description="Its price that day (or the last trading day before), if one could be had.")
    source: Literal["book", "fetched"] | None


class CommodityOut(Api):
    currency: str
    declared: bool = Field(description="Has a `commodity` directive (else only held or priced).")
    name: str | None
    price_source: str | None = Field(description='Where prices are fetched from, as beanprice reads it: "USD:yahoo/VTI".')
    stale_after: int = Field(description="Days before its price counts as stale.")
    price: Amount | None = Field(description="The latest price, in the operating currency.")
    price_date: datetime.date | None
    price_from: Literal["bank", "fetched", "hand"] | None = Field(
        description="Where the latest price came from: a bank feed's holdings, a price source, or entered by hand; null without one."
    )
    updated_at: str | None = Field(description="Its `commodity` directive's version; send it back to change it.")


class CommodityIn(Strict):
    name: str | None = None
    price_source: str | None = None
    stale_after: int | None = Field(None, ge=1)
    updated_at: str | None = Field(None, description="Required when it's already declared.")


class LotRef(Strict):
    """A lot to sell from, for an account that sells specific lots."""

    date: datetime.date
    cost: DecimalStr = Field(description="Its per-unit cost.")
    units: DecimalStr


class TradeIn(Strict):
    """A trade, as the forms describe it: the ledger writes the transaction."""

    kind: Literal["buy", "sell", "dividend"]
    date: datetime.date
    commodity: str = Field(pattern=r"^[A-Z][A-Z0-9'._-]{0,22}[A-Z0-9]$")
    units: DecimalStr | None = Field(None, description="Bought or sold; for a dividend, units reinvested (if any).")
    price: DecimalStr | None = Field(None, description="Per unit, in the operating currency.")
    amount: DecimalStr | None = Field(None, description="A dividend's amount.")
    fees: DecimalStr | None = None
    cash_account: str | None = Field(None, description="Default: the account itself (a leaf), or <node>:Cash.")
    holding_account: str | None = Field(None, description="Default: the account itself (a leaf), or <node>:<COMMODITY>.")
    lots: list[LotRef] | None = Field(None, description="For an account that sells specific lots (STRICT).")
    narration: str | None = None
    from_fund: str | None = Field(
        None, description="The fund its side going out is (the cash a buy pays, the shares a sale gives): its split's `fund`."
    )
    to_fund: str | None = Field(
        None, description="The fund its side coming in is (the shares a buy gets, a sale's or dividend's cash)."
    )


class DrawnLot(Api):
    """A lot a sale draws on."""

    units: str
    cost: Amount = Field(description="Per unit.")
    date: datetime.date | None
    label: str | None = None
    term: Literal["short", "long"]
    gain: Amount


class TradePreview(Api):
    transaction: TransactionIn
    lots: list[DrawnLot]
    opens: list[str] = Field(description="Accounts the trade will open.")


class RevalueIn(Strict):
    """A revalued asset's value on a date."""

    date: datetime.date
    value: Amount


Booking = Literal["FIFO", "LIFO", "HIFO", "STRICT", "NONE"]


class AccountPatch(Strict):
    """An account's settings to change; only those sent."""

    updated_at: str
    display_name: str | None = Field(None, max_length=100, description="A human name; None or \"\": the name's last part.")
    description: str | None = Field(
        None, max_length=500, description="What the account is for, one line; None or \"\": none."
    )
    booking: Booking | None = Field(
        None, description="FIFO, LIFO, HIFO, STRICT (choose lots), NONE (average cost, booked by luminous-money); "
        "None: the book's default."
    )
    revalue_every: int | None = Field(None, ge=1, description="A revalued asset: days its value stays current; None: not one.")
    cards: list[Card] | None = Field(
        None,
        max_length=20,
        description="An asset or liability account's payment cards; "
        "each card is one account's.",
    )
    outflow: str | None = Field(
        None,
        description="An asset or liability: count what's paid into it as spending, as this expense account (an open "
        "leaf), and mask the expenses paid out of it (Loans). None or \"\": it doesn't count.",
    )
    cashflow: bool | None = Field(
        None,
        description="An asset or liability: a cashflow account (True: its money is spendable, Reports' cash flow is "
        "what comes into and goes out of these) or not (False), it and those under it unless they say otherwise. "
        "None: as its parent or the default.",
    )


class PurgeAffected(Api):
    """Another account a purge changes: its splits in the transactions that go."""

    account: str
    transactions: int
    change: list[Amount] = Field(description="What its balance changes by when they go.")
    reconciled: int = Field(description="How many of its splits among them are reconciled.")


class PurgePreview(Api):
    """What deleting an account with its transactions does, before it's done."""

    accounts: list[str] = Field(description="The accounts deleted: it and its subtree.")
    transactions: int = Field(description="How many transactions go with them.")
    affected: list[PurgeAffected] = Field(description="The other accounts those transactions touch.")


class PurgeIn(Strict):
    updated_at: str | None = Field(None, description="The account's version, as read.")


class Purged(Api):
    accounts: list[str]
    transactions: list[str] = Field(description="The IDs of the transactions deleted.")


class OpeningHolding(Strict):
    """A holding to open an account with."""

    commodity: str = Field(pattern=r"^[A-Z][A-Z0-9'._-]{0,22}[A-Z0-9]$")
    units: DecimalStr
    cost: DecimalStr | None = Field(
        None, description="Its total cost basis, in the operating currency; None: unknown (the price on the date is used)."
    )


class OpeningBalance(Strict):
    """An account's balance on a date, from a statement: recorded as an opening-balance transaction."""

    amount: DecimalStr = Field(description="The balance at the end of `date`, as stored (negative on a liability).")
    currency: str = "USD"
    date: datetime.date


class CompactPosting(Api):
    account: str
    amount: Amount | None = Field(description="The posting's change to its account; None if only booking could say.")
    reconciled: datetime.date | None = Field(None, description="The statement it was reconciled with (M14).")
    flag: str | None = Field(None, description="`!`: a split still to confirm (M16).")
    memo: str | None = Field(None, description="What the split is, in words (a receipt's line) (M16).")
    tags: list[str] = Field(default_factory=list, description="Its tags, sorted.")
    fund: str | None = Field(None, description="The fund named on it (its `fund:`), if any.")
    funds: list[FundShare] = Field(
        default_factory=list,
        description="On an expense or income split (and one the outflows lens adds): who pays or gets it, a fund or "
        "Unallocated, as the stream's lens reads it.",
    )
    weight: Amount | None = Field(
        None,
        description="For a posting in another commodity than the book's: its units at cost (or price) in the book's "
        "currency, as booking weighs it. None otherwise, or when only full booking could say.",
    )
    outflow_of: str | None = Field(
        None,
        description="In the outflows lens, a split that isn't in the books: spending paid into this account, which "
        "counts as spending (Loans).",
    )


class CompactTransaction(Api):
    """A transaction with only what categorizers use: who, when, and where the money went."""

    id: str
    date: datetime.date
    flag: str
    payee: str | None
    narration: str | None
    opening: bool = Field(
        False,
        description="True with `opening: TRUE`: it states a balance (an opening) rather than recording an event, "
        "so it's never spending.",
    )
    tags: list[str] = Field(default_factory=list, description="Every tag its splits have, sorted.")
    funds: list[FundLine] = Field(default_factory=list, description="What it does to each fund (Unallocated left out), all its splits together.")
    postings: list[CompactPosting]


class LedgerRow(Api):
    """One transaction, as one account's ledger shows it."""

    id: str
    date: datetime.date
    flag: str
    payee: str | None
    narration: str | None
    amount: Amount | None = Field(
        description="The account's change in this transaction, if it's in one currency; None for several, or if only "
        "booking could say."
    )
    balance: Amount | None = Field(description="The account's running balance in `amount`'s currency, unconfirmed included.")
    amounts: list[Amount] = Field(
        default_factory=list,
        description="The account's change in every currency (a buy: cash out, shares in); empty if only booking could say.",
    )
    balances: list[Amount] = Field(
        default_factory=list,
        description="The running balance in every currency held so far; empty once only booking could say.",
    )
    counterpart: str | None = Field(description="The other split's account, for a two-split transaction; None for more.")
    splits: int
    tags: list[str] = Field(default_factory=list, description="Every tag its splits have, sorted.")
    funds: list[FundLine] = Field(default_factory=list, description="What it does to each fund (Unallocated left out), all its splits together.")
    reconciled: datetime.date | None = Field(
        None, description="Once all its postings in the account are reconciled: the (latest) statement's date."
    )
    parts: list[CompactPosting] = Field(
        default_factory=list,
        description="A node's ledger: each of its postings to an account under it (M15).",
    )
    updated_at: str


class LedgerPage(Api):
    rows: list[LedgerRow] = Field(description="Newest first.")
    next_cursor: str | None = Field(description="Pass as `cursor` for the next (older) page; None at the end.")
    prev_cursor: str | None = Field(
        description="Pass as `after` for the page before (newer); None when this page starts at the newest."
    )


# Budgets (Budgets and goals): a budget is a fund that refills

BudgetUnit = Literal["day", "week", "month", "year"]


class FundBudgetIn(Strict):
    """A version of a budget's amount, from `start`, replacing the one that starts then."""

    start: datetime.date = Field(description="Its first period's first day, where its periods count from.")
    amount: DecimalStr = Field(description="Per period, in the operating currency: what it takes from Unallocated. 0 ends its refills.")
    every: int = Field(1, ge=1, le=1000)
    unit: BudgetUnit
    target: DecimalStr | None = Field(
        None,
        description="Optional: a marker on its bar, short of the whole amount (more than 0, no more than `amount`), "
        "where the bar turns amber. Only shown.",
    )
    rollover: bool = Field(False, description="What's left at a period's end stays in it (else it goes to `leftover`).")
    leftover: str | None = Field(
        None, description="Where what's left at a period's end goes: a fund; null for Unallocated. Ignored with `rollover`."
    )
    top_up: bool = Field(
        False,
        description="With `rollover`: each period's refill only tops it up to `amount` (nothing, when what's left is "
        "that much already), rather than adding the whole amount. Ignored without `rollover`.",
    )
    updated_at: str | None = Field(None, description="When a version starts on `start` already: the `updated_at` read.")


class FundBudgetVersion(Api):
    """One version of a budget's amount: from `start` until its next one."""

    id: str
    fund: str
    start: datetime.date
    amount: Amount
    every: int
    unit: BudgetUnit
    target: Amount | None = None
    rollover: bool = False
    leftover: str | None = Field(None, description="Where what's left goes; None: Unallocated (or it stays, with `rollover`).")
    top_up: bool = Field(False, description="Rolling over, its refill tops it up to the amount rather than adding it all.")
    updated_at: str


class SpendingTotalIn(Strict):
    """The monthly total: about how much the household spends a month, from `start`."""

    start: datetime.date
    amount: DecimalStr = Field(description="Per month, in the operating currency. 0 ends it.")
    updated_at: str | None = Field(None, description="When a version starts on `start` already: the `updated_at` read.")


class SpendingTotal(Api):
    """A version of the monthly total (Expenses' own budget): Other is it less the budgets."""

    id: str
    start: datetime.date
    amount: Amount
    updated_at: str


class BudgetLine(Api):
    """A budget this period."""

    fund: str
    muted: bool
    accounts: list[str] = Field(description="The expense accounts it owns today.")
    version: FundBudgetVersion = Field(description="The version in force.")
    period_start: datetime.date
    period_end: datetime.date = Field(description="The day after the period's last.")
    budget: Amount = Field(description="Its amount per period, or per month with `basis=month`.")
    target: Amount | None = Field(None, description="Its target, restated as `budget` is.")
    carried: Amount = Field(description="What it had when the period began, before its refill (what rolled over).")
    spent: Amount = Field(description="What it paid for this period (refunds back), unconfirmed included, read through the lens.")
    unconfirmed: Amount = Field(description="The part of `spent` not yet confirmed.")
    covered: Amount = Field(description="What Unallocated put in this period when it went below zero.")
    left: Amount = Field(description="What it holds on `on`.")


class BudgetOther(Api):
    """What no budget pays for: the monthly total less the budgets, and what Unallocated paid for."""

    budget: Amount | None = Field(description="The monthly total less the budgets per month; None without a total.")
    spent: Amount


class BudgetSummary(Api):
    """This calendar month: the monthly total, the budgets and Other. Goals' spending isn't on it."""

    month_start: datetime.date
    total: Amount | None = Field(description="The monthly total in force; None without one.")
    budgets: Amount = Field(description="Every budget, per month.")
    spent: Amount = Field(description="What budgets and Unallocated paid for this month.")
    other: BudgetOther


class BudgetStatus(Api):
    on: datetime.date
    basis: Literal["period", "month"]
    lens: Literal["outflows", "expenses"] = Field(description="How spending is read: outflows when any account counts as spending.")
    lines: list[BudgetLine] = Field(description="Every budget with an amount in force, by name.")
    summary: BudgetSummary


class JournalRow(Api):
    """One transaction in the book's journal (every account's), compactly."""

    id: str
    date: datetime.date
    flag: str
    payee: str | None
    narration: str | None
    tags: list[str] = Field(default_factory=list, description="Every tag its splits have, sorted.")
    funds: list[FundLine] = Field(default_factory=list, description="What it does to each fund (Unallocated left out), all its splits together.")
    postings: list[CompactPosting]
    reconciled: bool | None = Field(
        None, description="Whether its asset and liability postings are all reconciled; None when it has none."
    )
    updated_at: str


class TagUse(Api):
    """A tag the book's splits have (M17): a tag exists while one does."""

    name: str
    transactions: int = Field(description="How many transactions have a split with it.")
    first: datetime.date = Field(description="The earliest of their dates.")
    last: datetime.date = Field(description="The latest of their dates.")


class JournalPage(Api):
    rows: list[JournalRow] = Field(description="Newest first.")
    next_cursor: str | None = Field(description="Pass as `cursor` for the next (older) page; None at the end.")
    prev_cursor: str | None = Field(
        description="Pass as `after` for the page before (newer); None when this page starts at the newest."
    )


# Reconciliation (M14)


class ReconcileItem(Api):
    """An unreconciled transaction, as reconciling an account lists it."""

    id: str
    date: datetime.date
    flag: str
    payee: str | None
    narration: str | None
    amount: Amount = Field(description="Its unreconciled change to the account (and those under it), as stored.")
    counterpart: str | None = Field(description="The account on its other side, if just one.")
    opening: bool = Field(description="An opening balance: it came from a statement too.")
    updated_at: str


class ReconcileState(Api):
    """What reconciling an account needs."""

    account: str
    currency: str = Field(description="What it's reconciled in: its currency, else the book's.")
    reconciled_balance: Amount = Field(description="What's reconciled so far: the starting balance.")
    last: datetime.date | None = Field(description="The last statement's date; the next must be later.")
    transactions: list[ReconcileItem] = Field(
        description="Unreconciled, oldest first: to `through` and the days after it (all, without it)."
    )
    internal: int = Field(description="Transfers between its sub-accounts, to `through`, that reconcile themselves.")


class ReconcileIn(Strict):
    statement_date: datetime.date
    balance: DecimalStr = Field(description="The statement's ending balance, as stored (negative on a liability).")
    transactions: list[str] = Field(description="The unreconciled transactions on the statement.")
    automatic: bool = Field(
        False,
        description="Reconciled with the bank's balance after a sync. It replaces the latest reconciliation if "
        "that was automatic too and in the same month, so there's one a month.",
    )


class Reconciliation(Api):
    """A statement the account was reconciled with, or a balance assertion on it (from an imported book)."""

    id: str
    account: str
    statement_date: datetime.date = Field(description="The day it holds at the end of.")
    balance: Amount
    statement: bool = Field(description="A reconciliation (else a balance assertion from an imported book).")
    automatic: bool = Field(False, description="Reconciled with the bank's balance after a sync.")
    transactions: int = Field(description="How many transactions it reconciled.")
    off_by: Amount | None = Field(
        description="When they don't agree, the statement less the books: for a statement, what's reconciled with "
        "it and before; for an assertion, everything dated up to it."
    )
    updated_at: str


class Reconciled(Api):
    reconciliation: Reconciliation
    confirmed: list[str] = Field(description="Unconfirmed transactions confirmed with it.")


class Reconciliations(Api):
    account: str
    reconciliations: list[Reconciliation] = Field(description="Newest first.")


class DayBalance(Api):
    date: datetime.date
    balance: DecimalStr


class DayBalances(Api):
    """An account's (and its subtree's) balance at the end of each day it changed."""

    account: str
    currency: str
    before: DecimalStr = Field(description="At the end of the day before `from`.")
    days: list[DayBalance]


class AccountIn(Strict):
    name: str = Field(
        description="The fully qualified name. Its root sets the type. Its nearest existing ancestor must be a "
        "node; missing levels in between become implicit nodes."
    )
    kind: AccountKind = "leaf"
    open: datetime.date | None = Field(
        None,
        description="Defaults to the opening balance's date if there is one, else when the nearest opened "
        "ancestor opened, else the earliest account under it, else the book's first entry.",
    )
    opening_balance: OpeningBalance | None = Field(
        None, description="A leaf's balance on a date, recorded as an opening-balance transaction."
    )
    opening_holdings: list[OpeningHolding] = Field(
        default_factory=list, description="Holdings on the opening balance's date (it's required with these)."
    )
    booking: Booking | None = None
    revalue_every: int | None = Field(None, ge=1, description="A revalued asset (a house, a car): days its value stays current.")
    display_name: str | None = Field(None, max_length=100, description="A human name; None or \"\": the name's last part.")
    description: str | None = Field(None, max_length=500, description="What the account is for, one line.")


class Directive(Api):
    """Any directive, as its canonical Beancount text plus the columns derived from it."""

    id: str
    date: datetime.date
    kind: str
    flag: str | None
    text: str
    created_at: str
    updated_at: str = Field(description="Changes on every write; send it back with edits.")


class Change(Api):
    """One change to a directive (attribution, Lu's milestone): what was done, when, for whom, and
    what it came through."""

    seq: int
    op: Literal["put", "delete"] = Field(description="put: added (the first) or changed; delete: deleted.")
    at: str = Field(description="When, in UTC.")
    user_id: str | None = Field(description="Who it was for; null for changes from before this was kept.")
    via: str | None = Field(
        description=(
            "What it came through: `app`, `lu;chat=<id>`, `mcp;client=<id>;name=<name>`, "
            "`token;name=<name>` (names URI-encoded); null when not said."
        )
    )


Role = Literal["owner", "manage", "write", "read"]


class Book(Api):
    id: str
    name: str = Field(description="The book's `option \"title\"`, or its ID if it has none.")
    currency: str = Field(description="Its operating currency (the first `operating_currency` option), or USD.")
    owner_id: str | None
    role: Role | None = Field(
        description="The caller's: owner; or a member's, manage (who has access, the name), write (its "
        "contents) or read."
    )
    created_at: str
    updated_at: str


class Member(Api):
    user_id: str
    role: Role
    updated_at: str | None = Field(description="Its version; None for the owner, whose role doesn't change.")


class MemberIn(Strict):
    role: Literal["manage", "write", "read"]
    updated_at: str | None = Field(None, description="Changing a member's role: the version read.")


class BookIn(Strict):
    name: str = Field(min_length=1, description="Unique among the caller's books, ignoring case.")
    text: str | None = Field(
        None,
        description="Beancount text to start the book with, such as an export: copied in with new"
        " directive IDs, its title replaced by `name`. Text that doesn't parse creates nothing (422).",
    )


class BookPatch(Strict):
    name: str = Field(min_length=1)
    updated_at: Version


class Applied(Api):
    put: int
    deleted: int


class Problem(Api):
    message: str
    directive_id: str | None


class QueryResult(Api):
    columns: list[str]
    rows: list[list[Any]]


class Backup(Api):
    since: int
    cursor: int
    chunks: dict[str, str] = Field(description="Book ID to a Beancount chunk.")
    deleted_books: list[str] = Field(
        default_factory=list,
        description="Books deleted since the cursor. Their chunks hold every directive's tombstone.",
    )


# Funds (Budgets and goals)

FundName = Annotated[str, StringConstraints(min_length=1, max_length=60)]
FundKind = Literal["budget", "goal"]


class FundHolding(Api):
    """What a fund (or Unallocated) holds of one commodity, and what that's worth."""

    amount: Amount
    value: Amount | None = Field(description="In the operating currency; None when it has no price.")
    price: Amount | None = Field(None, description="Per unit, in the operating currency; None for that currency.")
    price_date: datetime.date | None = None


class Fund(Api):
    """A budget (for spending: it refills) or a goal (for saving). What it holds is what its
    splits, its accounts, its refills and moves give it."""

    name: str
    kind: FundKind
    description: str | None = None
    target: Amount | None = Field(None, description="A goal's: what it's working toward, shown as progress.")
    muted: bool = Field(False, description="Works, but kept out of the way: at the foot of its page, out of Reports.")
    created: datetime.date | None = Field(None, description="When it was made; None for one only used (an imported book).")
    archived: datetime.date | None = Field(None, description="When it was archived: out of the pickers, history kept.")
    holdings: list[FundHolding] = Field(description="What it holds, per commodity: the operating currency first.")
    value: Amount = Field(description="What it holds, in the operating currency (what has no price left out).")
    unpriced: list[str] = Field(default_factory=list, description="Commodities it holds with no price.")
    accounts: list[str] = Field(default_factory=list, description="The accounts that belong to it today.")
    budget: FundBudgetVersion | None = Field(None, description="A budget's version in force today, if it has an amount.")
    entries: int = Field(description="How much history it has: none, and it can be deleted.")
    updated_at: str | None = Field(None, description="Its directive's version; None for one only used.")


class PooledAccount(Api):
    """An account no fund owns: where Unallocated's money sits, with what funds hold that isn't theirs."""

    account: str
    value: Amount


class Funds(Api):
    """Every fund, and what's left: Unallocated is net worth less every fund."""

    on: datetime.date
    currency: str = Field(description="The book's operating currency, what values are in.")
    net_worth: Amount = Field(description="Every asset and liability, valued (what has no price left out).")
    unallocated: Amount = Field(description="Net worth less every fund's value: what isn't in a fund.")
    unpriced: list[str] = Field(default_factory=list, description="Commodities held with no price, left out of net worth.")
    unallocated_holdings: list[FundHolding] = Field(
        default_factory=list,
        description="What Unallocated holds, per commodity: what the accounts hold that no fund does.",
    )
    pooled: list[PooledAccount] = Field(
        default_factory=list, description="The accounts no fund owns (the top-most of each), valued: where Unallocated sits."
    )
    set_aside: Amount = Field(
        description="What funds hold besides their own accounts: Unallocated is the pooled accounts less this."
    )
    funds: list[Fund] = Field(description="Active funds by name, then archived ones.")
    owners: list[FundAccount] = Field(default_factory=list, description="Every account's belongs-to, by account and date.")
    budgets: list[FundBudgetVersion] = Field(default_factory=list, description="Every budget's versions, by fund and start.")


class FundIn(Strict):
    name: FundName
    kind: FundKind = "goal"
    description: str | None = Field(None, max_length=200)
    target: Amount | None = Field(None, description="A goal's.")
    muted: bool = False


class FundPatch(Strict):
    """Change only the fields given; null clears one."""

    updated_at: Version
    description: str | None = Field(None, max_length=200)
    target: Amount | None = None
    muted: bool | None = None


class FundRename(Strict):
    to: FundName
    updated_at: Version


class FundArchive(Strict):
    updated_at: Version
    date: datetime.date | None = Field(None, description="When; default today. What's left moves then, and a budget's refills end.")
    to: str = Field("Unallocated", description="Where what's left goes: Unallocated, or an active fund.")


class FundVersion(Strict):
    updated_at: Version


EffectKind = Literal["spent", "earned", "outflow", "masked", "moved"]


class FundEntry(Api):
    """One change to a fund: a transaction's, a move, or one worked out (a refill, what's left at a
    period's end, a cover, an account joining or leaving it)."""

    id: str | None = Field(description="The transaction's or the move's ID; None for one worked out.")
    kind: Literal["transaction", "move", "refill", "leftover", "cover", "joined"]
    reads: EffectKind | None = Field(
        None,
        description="A transaction's, how it reads: spent (or a refund back), earned, outflow (paid into an account "
        "that counts as spending: spent under outflows, moved under expenses), masked (spent out of one: spent "
        "under expenses only), or moved.",
    )
    date: datetime.date
    flag: str | None = Field(None, description="A transaction's flag: `!` unconfirmed.")
    payee: str | None = None
    narration: str | None = None
    amount: Amount = Field(description="Signed: positive into the fund.")
    balance: Amount = Field(description="The fund's balance after it, in its commodity.")
    other: str | None = Field(None, description="A move's other side, where what's left went, or the account that joined.")
    note: str | None = None
    updated_at: str | None = None


class FundHistory(Api):
    fund: Fund
    entries: list[FundEntry] = Field(description="Newest first.")


class FundMoveIn(Strict):
    date: datetime.date
    from_fund: FundName = Field(description="A fund, or Unallocated.")
    to_fund: FundName = Field(description="A fund, or Unallocated.")
    amount: Amount = Field(description="How much moves: positive.")
    note: str | None = Field(None, max_length=200)


class FundMove(Api):
    id: str
    date: datetime.date
    from_fund: str
    to_fund: str
    amount: Amount
    note: str | None = None
    updated_at: str


class FundMovesIn(Strict):
    """Several moves at once (a move with several amounts): all of them, or none."""

    moves: list[FundMoveIn] = Field(min_length=1)


class FundAccount(Api):
    """From `date`, `account` (and what's under it) belongs to `fund`. `fund` None: none of its own
    from then on; Unallocated: kept out of any."""

    id: str
    account: str
    fund: str | None
    date: datetime.date
    updated_at: str


class FundAccountIn(Strict):
    account: str
    fund: str | None = Field(
        description="A budget (for an expense account), a goal (for any other), Unallocated, or null for none of its own."
    )
    date: datetime.date = Field(description="From when.")


class FundAccountPatch(Strict):
    """Change only the fields given."""

    updated_at: Version
    fund: str | None = None
    date: datetime.date | None = None


class FundAccountPreview(Strict):
    """A belongs-to to be made (no `id`) or changed (`id`), or one to be deleted (`delete`)."""

    id: str | None = None
    account: str
    fund: str | None = None
    date: datetime.date
    delete: bool = False


class FundChange(Api):
    fund: str
    amounts: list[Amount] = Field(description="What it gains (positive) or loses, per commodity.")
    value: Amount = Field(description="Those amounts at today's prices.")


class FundAccountEffect(Api):
    """What a belongs-to would do: each fund's change today, and why it can't be saved, if it can't."""

    changes: list[FundChange]
    problem: str | None = None


class ShortTake(Api):
    fund: str = Field(description="A fund, or Unallocated.")
    amount: Amount = Field(description="What the transaction takes from it.")
    holding: Amount = Field(description="What the fund holds of it now: below zero.")


class ShortTransaction(Api):
    """A transaction that takes a share a fund doesn't have (Funds B): it came in by itself, and
    waits for a fund to be named."""

    id: str
    date: datetime.date
    flag: str | None
    payee: str | None = None
    narration: str | None = None
    added: str = Field(description="When it was written (its created_at).")
    updated_at: str
    takes: list[ShortTake]


class Cover(Api):
    """A day a budget would have ended below zero (or a goal, for what it spent before it was
    created), and what covered it: Unallocated, unless moves into it that day did."""

    fund: str
    date: datetime.date
    short: Amount = Field(description="How far below zero it would have been, covered by nothing.")
    unallocated: Amount = Field(description="What Unallocated put in: 0 when moves covered it all.")
    moves: list[FundMove] = Field(description="The moves into it that day, in Unallocated's place.")


class Overspent(Api):
    """Something that left a goal worth less than nothing, while it still was at that day's end
    (at that day's prices): a transaction, or a move out of it. A goal's dollars going below zero
    while it holds more in shares isn't overspending; nor is its value falling with prices."""

    fund: str
    date: datetime.date
    transaction_id: str | None = Field(None, description="The transaction that took from it.")
    move_id: str | None = Field(None, description="Or the move out of it.")
    payee: str | None = None
    narration: str | None = None
    to_fund: str | None = Field(None, description="Where a move took it.")
    takes: list[Amount] = Field(description="What it took from the goal.")
    value: Amount = Field(description="What it left the goal worth, below zero.")


class FundMovePatch(Strict):
    """Change only the fields given."""

    updated_at: Version
    date: datetime.date | None = None
    from_fund: FundName | None = None
    to_fund: FundName | None = None
    amount: Amount | None = None
    note: str | None = Field(None, max_length=200)


Funds.model_rebuild()

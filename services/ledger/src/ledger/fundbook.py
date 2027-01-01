"""Funds' book (Budgets and goals): what each transaction does to funds, and funds over time.

A fund is a **budget** (for spending: it refills each period) or a **goal** (for saving). Accounts
say where money is; funds say what it's for, and an account can **belong to** a fund (a dated
`fund-account`, the nearest up the tree winning). Everything here is worked out on reading:

- **What a transaction does** (`flows`): each split weighs what booking weighs it, and money flows
  from each split that gives (an account going down, income) to each that takes (an account going
  up, an expense), in proportion. A flow out of an account is the expense's named fund's, else the
  paying account's owner's or named fund's, else the expense's owner's, else (paid into an account
  that counts as spending) the owner of the expense account it counts as, else Unallocated's. A
  flow into an account is its owner's or named fund's, else the income's named fund's or owner's,
  else Unallocated's. Income paying an expense in the same transaction (a paycheck's deduction) is
  produced into the income's fund and spent from the expense's.
- **Over time** (`Timeline`): every transaction's effects and every move; an account joining or
  leaving a fund brings its balance in or takes it out that day; a budget takes its amount from
  Unallocated on each period's first day, and at a period's end what's left stays or goes
  (Unallocated by default); a budget owning no account that's below zero in the operating
  currency at a day's end is covered by Unallocated. A goal isn't (Kael, 2026-12-14): its dollars
  can go below zero while what else it holds is worth more, and what it spent shows on it, not on
  Unallocated; only what it spent before it was created is covered (saved for first). A day a goal
  owning no account ends below zero in what it holds, what took from it that day is a candidate
  for having **overspent** it (`Timeline.overspends`, with what the goal held right after each;
  the reader values both at that day's prices: one that left it worth less than nothing, while it
  still was at the day's end, overspent it).
- **Unallocated** is never a fund: it's what isn't in one.
"""

from __future__ import annotations

import calendar
import datetime
import re
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass, field, replace
from decimal import Decimal
from typing import TYPE_CHECKING

from . import engine, investments, models, outflows

if TYPE_CHECKING:
    from .service import Ledger
    from .store import Store

UNALLOCATED = engine.UNALLOCATED
BALANCE_SHEET = ("asset", "liability")
DAY = datetime.timedelta(days=1)
_NOT_IN_NAMES = re.compile(r'[;"\\/]')
# How each lens reads spending: which effects count as spent.
SPENT = {"outflows": ("spent", "outflow"), "expenses": ("spent", "masked")}


class FundRefused(ValueError):
    """A fund change that isn't allowed: the input's problem (422)."""


def valid_name(name: str) -> str:
    """A fund's name as it's kept: trimmed, inner spaces made one. Refused if it's empty, too long,
    holds `;`, `"`, `\\` or `/`, or is Unallocated."""
    clean = " ".join(name.split())
    if not clean:
        raise FundRefused("a fund needs a name")
    if len(clean) > 60:
        raise FundRefused("a fund's name is at most 60 characters")
    if _NOT_IN_NAMES.search(clean):
        raise FundRefused('a fund\'s name can\'t hold ; " \\ or /')
    if clean.casefold() == UNALLOCATED.casefold():
        raise FundRefused("Unallocated is what isn't in a fund: it can't be a fund's name")
    return clean


def amount_text(number: Decimal, currency: str, operating: str) -> str:
    """Money with its cents ("1,200.00 USD"); anything else as it's written ("12 VTI")."""
    if currency == operating:
        return f"{number:,.2f} {currency}"
    return f"{engine.decimal_text(number)} {currency}"


def parents(account: str) -> list[str]:
    """The account, then each account above it."""
    parts = account.split(":")
    return [":".join(parts[:i]) for i in range(len(parts), 0, -1)]


# Periods (a budget's, as M11's were): every N days, weeks, months or years from a start, months
# on the start's day, clamped to short months.

PER_YEAR = {"day": Decimal("365.25"), "week": Decimal("365.25") / 7, "month": Decimal(12), "year": Decimal(1)}


def add_months(start: datetime.date, months: int) -> datetime.date:
    year, month = divmod(start.month - 1 + months, 12)
    year += start.year
    return datetime.date(year, month + 1, min(start.day, calendar.monthrange(year, month + 1)[1]))


def period_on(start: datetime.date, unit: str, every: int, on: datetime.date) -> tuple[datetime.date, datetime.date]:
    """The period counted from `start` that `on` falls in: [first day, the day after its last)."""
    if unit in ("day", "week"):
        step = every * (7 if unit == "week" else 1)
        k = (on - start).days // step
        first = start + datetime.timedelta(days=k * step)
        return first, first + datetime.timedelta(days=step)
    months = every * (12 if unit == "year" else 1)
    k = ((on.year - start.year) * 12 + on.month - start.month) // months
    if add_months(start, k * months) > on:
        k -= 1
    return add_months(start, k * months), add_months(start, (k + 1) * months)


def month_of(on: datetime.date) -> tuple[datetime.date, datetime.date]:
    first = on.replace(day=1)
    return first, add_months(first, 1)


def per_year(b: engine.FundBudget) -> Decimal:
    return b.number * PER_YEAR[b.unit] / b.every


# What the books say about funds


@dataclass(frozen=True)
class Split:
    idx: int
    account: str
    type: str | None
    units: Decimal | None
    currency: str | None
    weight: Decimal | None
    weight_currency: str | None
    fund: str | None  # named on it

    @property
    def on_balance_sheet(self) -> bool:
        return self.type in BALANCE_SHEET


@dataclass(frozen=True)
class Txn:
    id: str
    date: datetime.date
    ordinal: int
    flag: str
    payee: str | None
    narration: str | None
    opening: bool
    created_at: str
    updated_at: str
    splits: tuple[Split, ...]


class Owners:
    """What accounts belong to: for each account, its dated `fund-account` directives."""

    def __init__(self, entries: Iterable[tuple[str, engine.FundAccount]] = ()):
        self.entries = sorted(entries, key=lambda e: (e[1].account, e[1].date))
        self._by_account: dict[str, list[engine.FundAccount]] = defaultdict(list)
        for _, d in self.entries:
            self._by_account[d.account].append(d)
        self._cache: dict[tuple[str, datetime.date], str | None] = {}

    def at(self, account: str, on: datetime.date) -> str | None:
        """The fund `account` belongs to on `on` (Unallocated: kept out of any): the nearest
        account (itself, then up) whose latest link by then names one. A link to none leaves it to
        the accounts above."""
        key = (account, on)
        if key not in self._cache:
            found = None
            for a in parents(account):
                latest = None
                for d in self._by_account.get(a, ()):
                    if d.date <= on:
                        latest = d
                if latest and latest.fund:
                    found = latest.fund
                    break
            self._cache[key] = found
        return self._cache[key]

    def dates(self) -> set[datetime.date]:
        return {d.date for _, d in self.entries}

    def linked(self, on: datetime.date) -> dict[str, str]:
        """Each account with a link of its own in force on `on` naming a fund: account → fund."""
        out = {}
        for account, history in self._by_account.items():
            latest = None
            for d in history:
                if d.date <= on:
                    latest = d
            if latest and latest.fund:
                out[account] = latest.fund
        return out

    def replaced(self, directive_id: str | None, d: engine.FundAccount | None) -> Owners:
        """These links with one changed (`directive_id`), added (no ID) or removed (no `d`)."""
        kept = [(i, e) for i, e in self.entries if i != directive_id]
        return Owners(kept + ([(directive_id or "new", d)] if d else []))


@dataclass
class Book:
    """Everything funds read from a book, read once."""

    operating: str
    types: dict[str, str]
    declared: dict[str, tuple[str, engine.FundDeclaration]]
    owners: Owners
    budgets: dict[str, list[tuple[str, engine.FundBudget]]]
    moves: list[tuple[str, int, engine.FundMove, str]]
    outflows: dict[str, str]
    total: list[tuple[str, datetime.date, Decimal, str]]  # the monthly total's versions
    versions: dict[str, str] = field(default_factory=dict)

    @classmethod
    def load(cls, ledger: Ledger, book_id: str) -> Book:
        header = ledger._header(book_id)
        declared: dict[str, tuple[str, engine.FundDeclaration]] = {}
        links: list[tuple[str, engine.FundAccount]] = []
        budgets: dict[str, list[tuple[str, engine.FundBudget]]] = defaultdict(list)
        moves: list[tuple[str, int, engine.FundMove, str]] = []
        total: list[tuple[str, datetime.date, Decimal, str]] = []
        versions: dict[str, str] = {}
        for row in ledger.store.find(book_id, kind="custom", limit=None):
            text = row.text or ""
            versions[row.id] = row.updated_at
            if f'custom "{engine.FUND_TYPE}"' in text:
                decl = engine.fund_of(text)
                if decl:
                    declared[decl.name.casefold()] = (row.id, decl)
            elif f'"{engine.FUND_ACCOUNT_TYPE}"' in text:
                link = engine.fund_account_of(text)
                if link:
                    links.append((row.id, link))
            elif f'"{engine.FUND_BUDGET_TYPE}"' in text:
                b = engine.fund_budget_of(text)
                if b:
                    budgets[b.fund.casefold()].append((row.id, b))
            elif f'"{engine.FUND_MOVE_TYPE}"' in text:
                m = engine.move_of(text)
                if m:
                    moves.append((row.id, row.ordinal, m, row.updated_at))
            elif 'custom "budget" "Expenses"' in text:
                found = _total_of(text)
                if found:
                    total.append((row.id, found[0], found[1], found[2]))
        for history in budgets.values():
            history.sort(key=lambda e: e[1].date)
        total.sort(key=lambda e: e[1])
        return cls(
            operating=investments.operating_currency(header),
            types=engine.root_types(header),
            declared=declared,
            owners=Owners(links),
            budgets=dict(budgets),
            moves=moves,
            outflows=outflows.targets(ledger.accounts(book_id)),
            total=total,
            versions=versions,
        )

    def type_of(self, account: str) -> str | None:
        return self.types.get(account.split(":", 1)[0])

    def name(self, fund: str) -> str:
        """A fund's name as declared (Unallocated as it's written), or as given if it isn't."""
        clean = " ".join(fund.split())
        if clean.casefold() == UNALLOCATED.casefold():
            return UNALLOCATED
        found = self.declared.get(clean.casefold())
        return found[1].name if found else clean

    def decl(self, fund: str) -> engine.FundDeclaration | None:
        found = self.declared.get(fund.casefold())
        return found[1] if found else None

    def owner(self, account: str, on: datetime.date) -> str | None:
        found = self.owners.at(account, on)
        return self.name(found) if found else None

    def counts_as(self, account: str) -> str | None:
        """The expense account an asset or liability counts as, if it counts as spending."""
        hit = outflows.target_of(account, self.outflows)
        return hit[1] if hit else None

    def owns_accounts(self, fund: str, on: datetime.date) -> bool:
        """Whether an asset or liability account belongs to `fund` on `on`."""
        key = fund.casefold()
        return any(
            self.type_of(account) in BALANCE_SHEET and owner.casefold() == key
            for account, owner in self.owners.linked(on).items()
        )

    def budget_in_force(self, fund: str, on: datetime.date) -> tuple[str, engine.FundBudget] | None:
        current = None
        for entry in self.budgets.get(fund.casefold(), ()):
            if entry[1].date <= on:
                current = entry
        return current

    def total_on(self, on: datetime.date) -> Decimal | None:
        current = None
        for _, start, number, _ in self.total:
            if start <= on:
                current = number
        return current if current else None

    def transactions(self, store: Store, book_id: str, ids: list[str] | None = None) -> list[Txn]:
        out: list[Txn] = []
        current = None
        splits: list[Split] = []
        for r in store.fund_postings(book_id, ids):
            if current is None or current["id"] != r["id"]:
                if current is not None:
                    out.append(self._txn(current, splits))
                current, splits = r, []
            splits.append(
                Split(
                    idx=r["idx"],
                    account=r["account"],
                    type=self.type_of(r["account"]),
                    units=Decimal(r["amount"]) if r["amount"] is not None else None,
                    currency=r["amount_currency"],
                    weight=Decimal(r["weight"]) if r["weight"] is not None else None,
                    weight_currency=r["weight_currency"],
                    fund=r["fund"],
                )
            )
        if current is not None:
            out.append(self._txn(current, splits))
        return out

    @staticmethod
    def _txn(r, splits: list[Split]) -> Txn:
        return Txn(
            id=r["id"],
            date=datetime.date.fromisoformat(r["date"]),
            ordinal=r["ordinal"],
            flag=r["flag"],
            payee=r["payee"],
            narration=r["narration"],
            opening=bool(r["opening"]),
            created_at=r["created_at"],
            updated_at=r["updated_at"],
            splits=tuple(splits),
        )

    def txn_of(self, d: engine.Directive, *, ordinal: int = 0, created_at: str = "", updated_at: str = "") -> Txn:
        """A directive as funds read it (a write not yet made)."""
        return Txn(
            id=d.id,
            date=d.date,
            ordinal=ordinal,
            flag=d.flag or "*",
            payee=d.payee,
            narration=d.narration,
            opening=d.opening,
            created_at=created_at,
            updated_at=updated_at,
            splits=tuple(
                Split(
                    idx=i,
                    account=p.account,
                    type=self.type_of(p.account),
                    units=p.amount,
                    currency=p.amount_currency,
                    weight=p.weight,
                    weight_currency=p.weight_currency,
                    fund=p.fund,
                )
                for i, p in enumerate(d.postings)
            ),
        )


def _total_of(text: str) -> tuple[datetime.date, Decimal, str] | None:
    """The monthly total's version: `custom "budget" "Expenses" "monthly" 10500 USD`."""
    from beancount.core import amount as bc_amount
    from beancount.core import data
    from beancount.parser import parser

    entries, errors, _ = parser.parse_string(text)
    if errors or len(entries) != 1 or not isinstance(entries[0], data.Custom) or entries[0].type != "budget":
        return None
    values = [v.value for v in entries[0].values]
    if len(values) < 3 or values[0] != "Expenses" or values[1] != "monthly" or not isinstance(values[2], bc_amount.Amount):
        return None
    if entries[0].meta.get(engine.EVERY_KEY, 1) != 1:
        return None
    return entries[0].date, values[2].number, values[2].currency


# What a transaction does


@dataclass(frozen=True)
class Effect:
    """A transaction's change to a fund (or Unallocated), in one commodity, and how it reads."""

    fund: str
    currency: str
    number: Decimal
    reads: str  # spent, earned, outflow, masked, moved
    split: int | None = None  # the expense or income split (or the account that counts as spending) it's for


@dataclass(frozen=True)
class Share:
    """Who pays (or gets) part of an expense or income split, signed as the split is."""

    split: int
    fund: str
    number: Decimal
    currency: str
    reads: str


def _shared(units: Decimal, parts: list[Decimal]) -> list[Decimal]:
    """`units` shared out in proportion to `parts` (which make up the whole of it), in the units'
    places, the largest part taking what rounding leaves."""
    whole = sum(parts, Decimal(0))
    if not parts or whole == 0:
        return [Decimal(0)] * len(parts)
    exponent = units.as_tuple().exponent
    quantum = Decimal(1).scaleb(exponent if isinstance(exponent, int) and exponent < 0 else 0)
    out = [(units * p / whole).quantize(quantum) for p in parts]
    largest = max(range(len(parts)), key=lambda i: abs(parts[i]))
    out[largest] += units - sum(out, Decimal(0))
    return out


def _reads_of(s: Split, paid_from: Split | None, book: Book) -> str:
    """How an expense or income split's flow reads."""
    if s.type == "expense":
        if paid_from is not None and paid_from.on_balance_sheet and book.counts_as(paid_from.account):
            return "masked"
        return "spent"
    if s.type == "income":
        return "earned"
    return "moved"


def flows(t: Txn, book: Book) -> tuple[list[Effect], list[Share]]:
    """What a transaction does to each fund (Unallocated included), and who pays or gets each of
    its expense and income splits."""

    def own(s: Split) -> str | None:
        return book.owner(s.account, t.date) or (book.name(s.fund) if s.fund else None)

    def label(s: Split) -> str | None:
        return book.name(s.fund) if s.fund else book.owner(s.account, t.date)

    def claim(s: Split) -> str | None:
        target = book.counts_as(s.account)
        return book.owner(target, t.date) if target else None

    def payer(i: Split, j: Split) -> str:
        if not j.on_balance_sheet and j.fund:
            return book.name(j.fund)
        if own(i):
            return own(i)
        if book.counts_as(i.account):
            # What's in an account that counts as spending was spent as it went in: what it pays
            # out is its owner's, else Unallocated's, never a budget's again.
            return UNALLOCATED
        if not j.on_balance_sheet:
            return label(j) or UNALLOCATED
        # Paid into an account that counts as spending, from one that doesn't (escrow's surplus
        # applied to principal was spent as escrow filled).
        return (claim(j) if not book.counts_as(i.account) else None) or UNALLOCATED

    def receiver(i: Split, j: Split) -> str:
        return own(j) or (label(i) if not i.on_balance_sheet else None) or UNALLOCATED

    effects: dict[tuple[str, str, str, int | None], Decimal] = defaultdict(Decimal)
    shares: dict[tuple[int, str, str, str], Decimal] = defaultdict(Decimal)
    groups: dict[str, list[tuple[Split, Decimal]]] = defaultdict(list)
    for s in t.splits:
        if s.units is None or s.currency is None:
            continue
        if s.weight is not None and s.weight_currency is not None:
            groups[s.weight_currency].append((s, s.weight))
        else:
            groups[s.currency].append((s, s.units))

    for group in groups.values():
        sources = [(s, -w) for s, w in group if w < 0]
        uses = [(s, w) for s, w in group if w > 0]
        given = sum((w for _, w in sources), Decimal(0))
        taken = sum((w for _, w in uses), Decimal(0))
        whole = max(given, taken)
        if whole == 0:
            continue
        # Each split's units, shared over its flows and what's left unpaired.
        flow = {(i.idx, j.idx): wi * wj / whole for i, wi in sources for j, wj in uses}
        portions: dict[tuple[int, int | None], Decimal] = {}
        for side, others, giving in ((sources, uses, True), (uses, sources, False)):
            for s, w in side:
                mine = [(o.idx, flow[(s.idx, o.idx)] if giving else flow[(o.idx, s.idx)]) for o, _ in others]
                left = w - sum((f for _, f in mine), Decimal(0))
                cut = _shared(s.units, [f for _, f in mine] + ([left] if left > 0 else []))
                for (other, _), units in zip(mine, cut):
                    portions[(s.idx, other)] = units
                if left > 0:
                    portions[(s.idx, None)] = cut[-1]
        by_idx = {s.idx: s for s, _ in group}
        for i, _ in sources:
            for j, _ in uses:
                ui, uj = portions.get((i.idx, j.idx), Decimal(0)), portions.get((j.idx, i.idx), Decimal(0))
                if ui == 0 and uj == 0:
                    continue
                if i.on_balance_sheet and j.on_balance_sheet:
                    out_fund = payer(i, j)
                    reads = (
                        "outflow"
                        if book.counts_as(j.account) and not own(i) and not book.counts_as(i.account)
                        else "moved"
                    )
                    effects[(out_fund, i.currency, reads, j.idx if reads == "outflow" else None)] += ui
                    effects[(receiver(i, j), j.currency, "moved", None)] += uj
                    if reads == "outflow":
                        shares[(j.idx, out_fund, j.currency, "outflow")] += uj
                elif i.on_balance_sheet:
                    out_fund = payer(i, j)
                    reads = _reads_of(j, i, book)
                    effects[(out_fund, i.currency, reads, j.idx)] += ui
                    shares[(j.idx, out_fund, j.currency, reads)] += uj
                elif j.on_balance_sheet:
                    in_fund = receiver(i, j)
                    reads = _reads_of(i, None, book)
                    effects[(in_fund, j.currency, reads, i.idx)] += uj
                    shares[(i.idx, in_fund, i.currency, reads)] += ui
                else:
                    out_fund = label(j) or UNALLOCATED
                    in_fund = label(i) or UNALLOCATED
                    shares[(j.idx, out_fund, j.currency, _reads_of(j, None, book))] += uj
                    shares[(i.idx, in_fund, i.currency, _reads_of(i, None, book))] += ui
                    if out_fund != in_fund:
                        effects[(out_fund, j.currency, _reads_of(j, None, book), j.idx)] -= uj
                        effects[(in_fund, i.currency, _reads_of(i, None, book), i.idx)] -= ui
        for (idx, other), units in portions.items():
            s = by_idx[idx]
            if other is None and s.on_balance_sheet and units:
                effects[(own(s) or UNALLOCATED, s.currency, "moved", None)] += units

    return (
        [Effect(f, c, n, r, i) for (f, c, r, i), n in effects.items() if n != 0],
        [Share(i, f, n, c, r) for (i, f, c, r), n in shares.items() if n != 0],
    )


def net(effects: Iterable[Effect]) -> dict[tuple[str, str], Decimal]:
    """Effects summed per fund and commodity, what nets to nothing left out."""
    out: dict[tuple[str, str], Decimal] = defaultdict(Decimal)
    for e in effects:
        out[(e.fund, e.currency)] += e.number
    return {k: v for k, v in out.items() if v != 0}


# Over time


@dataclass
class Entry:
    """A change to a fund (or Unallocated), in order."""

    date: datetime.date
    fund: str
    currency: str
    number: Decimal
    kind: str  # transaction, move, refill, leftover, cover, joined
    reads: str | None = None
    txn: Txn | None = None
    move: tuple[str, engine.FundMove, str] | None = None  # id, move, updated_at
    other: str | None = None
    balance: Decimal = Decimal(0)


@dataclass
class Overspend:
    """A day a goal (owning no account) ended below zero in something it holds, after something
    took from it: what it held at the day's end, and each transaction or move that only took from
    it that day, with what it held right after that."""

    date: datetime.date
    fund: str
    held: dict[str, Decimal]
    by: list[tuple[Txn | tuple[str, engine.FundMove, str], dict[str, Decimal]]]


@dataclass
class Covering:
    """A day a budget (or a goal, before it was created) went below zero in money but for what
    covered it: how far, what Unallocated put in, and the moves into it that day, which covered
    the rest."""

    date: datetime.date
    fund: str
    short: Decimal
    unallocated: Decimal
    moves: list[tuple[str, engine.FundMove, str]]  # id, move, updated_at


def covered(book: Book, fund: str, day: datetime.date) -> bool:
    """Whether Unallocated covers `fund` going below zero on `day`: a budget, or a goal before it
    was created (what it spent before it was tracked was saved for first)."""
    decl = book.decl(fund)
    return decl is not None and (decl.kind == engine.KIND_BUDGET or day < decl.date)


class Timeline:
    """Every fund over time, up to `until`: the entries in order, each fund's balance, covers,
    overspends. With `later`, transactions, moves and links dated after `until` count too, as
    balances count them, though nothing is worked out (refills, leftovers, covers, overspends) past
    it."""

    def __init__(self, book: Book, txns: list[Txn], until: datetime.date, *, later: bool = False):
        self.book = book
        self.until = until
        self.entries: list[Entry] = []
        self.balances: dict[tuple[str, str], Decimal] = defaultdict(Decimal)
        self.effects: dict[str, list[Effect]] = {}
        self.shares: dict[str, list[Share]] = {}
        self.names: dict[str, str] = {}
        self.overspends: list[Overspend] = []
        self.coverings: list[Covering] = []
        op = book.operating
        account_held: dict[tuple[str, str], Decimal] = defaultdict(Decimal)

        by_date: dict[datetime.date, list[tuple[int, Txn | tuple]]] = defaultdict(list)
        for t in txns:
            if later or t.date <= until:
                by_date[t.date].append((t.ordinal, t))
        for move_id, ordinal, m, updated_at in book.moves:
            if later or m.date <= until:
                by_date[m.date].append((ordinal, (move_id, m, updated_at)))
        link_days: dict[datetime.date, list[engine.FundAccount]] = defaultdict(list)
        for _, d in book.owners.entries:
            if later or d.date <= until:
                link_days[d.date].append(d)
        boundaries = self._boundaries()
        days = sorted({*by_date, *link_days, *boundaries})

        def add(fund: str, currency: str, number: Decimal, kind: str, day: datetime.date, **rest) -> None:
            if number == 0:
                return
            key = (fund.casefold(), currency)
            self.names.setdefault(fund.casefold(), fund)
            if fund != UNALLOCATED:
                self.balances[key] += number
            self.entries.append(
                Entry(day, fund, currency, number, kind, balance=self.balances[key] if fund != UNALLOCATED else Decimal(0), **rest)
            )

        for day in days:
            for link in link_days.get(day, ()):
                for (account, currency), held in list(account_held.items()):
                    if held == 0 or not (account == link.account or account.startswith(link.account + ":")):
                        continue
                    before, after = book.owner(account, day - DAY), book.owner(account, day)
                    if before == after:
                        continue
                    add(before or UNALLOCATED, currency, -held, "joined", day, other=account)
                    add(after or UNALLOCATED, currency, held, "joined", day, other=account)
            for fund, version, previous in boundaries.get(day, ()):
                # A new period, all on its first day, so no day ends with the budget emptied and
                # its refill still to come (Kael, 2026-12-05; what's left went the day before,
                # until then): what's left goes or stays, then the budget refills: its amount, or
                # rolling over and topping up, what brings it to its amount.
                if previous is not None and not previous.rollover:
                    left = self.balances[(fund.casefold(), op)]
                    if left > 0:
                        to = book.name(previous.leftover) if previous.leftover else UNALLOCATED
                        target = book.decl(to)
                        if to != UNALLOCATED and (target is None or (target.archived and target.archived <= day)):
                            to = UNALLOCATED
                        add(fund, op, -left, "leftover", day, other=to)
                        add(to, op, left, "leftover", day, other=fund)
                decl = book.decl(fund)
                if version.number > 0 and decl and not (decl.archived and decl.archived <= day):
                    refill = version.number
                    if version.rollover and version.top_up:
                        refill = max(version.number - self.balances[(fund.casefold(), op)], Decimal(0))
                    add(fund, op, refill, "refill", day, other=UNALLOCATED)
                    add(UNALLOCATED, op, -refill, "refill", day, other=fund)
            touched: set[str] = set()
            # What moves did to each fund's money today, and those into it: what it would have been
            # short without them is what they covered.
            moved: dict[str, Decimal] = defaultdict(Decimal)
            moved_in: dict[str, list[tuple[str, engine.FundMove, str]]] = defaultdict(list)
            # What only took from a goal today (spending, a move out; not a sale within it), by goal,
            # with what the goal held right after it.
            took: dict[str, list[tuple[Txn | tuple, dict[str, Decimal]]]] = defaultdict(list)

            def taken(fund: str, item: Txn | tuple) -> None:
                decl = book.decl(fund)
                if fund != UNALLOCATED and not (decl and decl.kind == engine.KIND_BUDGET):
                    took[fund].append((item, self.held(fund)))

            for _, item in sorted(by_date.get(day, ()), key=lambda e: e[0]):
                if isinstance(item, Txn):
                    found, shares = flows(item, book)
                    self.effects[item.id] = found
                    self.shares[item.id] = shares
                    for e in found:
                        add(e.fund, e.currency, e.number, "transaction", day, reads=e.reads, txn=item)
                        touched.add(e.fund)
                    mine: dict[str, list[Decimal]] = defaultdict(list)
                    for (fund, _), n in net(found).items():
                        mine[fund].append(n)
                    for fund, numbers in mine.items():
                        if all(n < 0 for n in numbers):
                            taken(fund, item)
                    for s in item.splits:
                        if s.on_balance_sheet and s.units is not None and s.currency:
                            account_held[(s.account, s.currency)] += s.units
                else:
                    move_id, m, updated_at = item
                    add(book.name(m.from_fund), m.currency, -m.number, "move", day, move=item, other=book.name(m.to_fund))
                    add(book.name(m.to_fund), m.currency, m.number, "move", day, move=item, other=book.name(m.from_fund))
                    touched.update({book.name(m.from_fund), book.name(m.to_fund)})
                    if m.currency == op:
                        moved[book.name(m.from_fund)] -= m.number
                        moved[book.name(m.to_fund)] += m.number
                        moved_in[book.name(m.to_fund)].append(item)
                    taken(book.name(m.from_fund), item)
            for fund in sorted(touched | set(took)) if day <= until else ():
                if fund == UNALLOCATED:
                    continue
                decl = book.decl(fund)
                if decl and decl.archived and decl.archived <= day:
                    continue
                if book.owns_accounts(fund, day):
                    continue
                if covered(book, fund, day):
                    left = self.balances[(fund.casefold(), op)]
                    short = max(-left, moved[fund] - left)
                    if short > 0:
                        self.coverings.append(Covering(day, fund, short, max(-left, Decimal(0)), moved_in[fund]))
                    if left < 0:
                        add(fund, op, -left, "cover", day, other=UNALLOCATED)
                        add(UNALLOCATED, op, left, "cover", day, other=fund)
                elif took.get(fund):
                    held = self.held(fund)
                    if any(n < 0 for n in held.values()):
                        self.overspends.append(Overspend(day, fund, held, took[fund]))

    def _boundaries(self) -> dict[datetime.date, list[tuple[str, engine.FundBudget, engine.FundBudget | None]]]:
        """For each budget, each period's first day up to `until`: (fund, the version in force,
        the version the period before it was in, if there was one)."""
        out: dict[datetime.date, list] = defaultdict(list)
        for key, history in self.book.budgets.items():
            decl = self.book.decl(key)
            if decl is None or decl.kind != engine.KIND_BUDGET:
                continue
            previous: engine.FundBudget | None = None
            for n, (_, v) in enumerate(history):
                stop = history[n + 1][1].date if n + 1 < len(history) else self.until + DAY
                day = v.date
                while day < stop and day <= self.until:
                    out[day].append((decl.name, v, previous))
                    if v.number <= 0:
                        previous = None
                        break
                    previous = v
                    day = period_on(v.date, v.unit, v.every, day)[1]
        return out

    def held(self, fund: str) -> dict[str, Decimal]:
        """What a fund holds, per commodity."""
        key = fund.casefold()
        return {c: n for (f, c), n in self.balances.items() if f == key and n != 0}

    def of(self, fund: str) -> list[Entry]:
        key = fund.casefold()
        return [e for e in self.entries if e.fund.casefold() == key]

    def spent(
        self, fund: str, start: datetime.date, end: datetime.date, lens: str, *, unconfirmed: bool = False
    ) -> Decimal:
        """What a fund paid for in [start, end), read through the lens (refunds back); with
        `unconfirmed`, only what's not confirmed yet."""
        key, counted = fund.casefold(), SPENT[lens]
        total = Decimal(0)
        for e in self.entries:
            if (
                e.kind == "transaction"
                and e.fund.casefold() == key
                and e.currency == self.book.operating
                and e.reads in counted
                and start <= e.date < end
                and (not unconfirmed or (e.txn is not None and e.txn.flag == "!"))
            ):
                total -= e.number
        return total


# Every read of funds (the listing, budget status, covers, rows) works the whole book out, so an
# unchanged book's (the same store and the same latest change) is kept and reused: the book as
# funds read it, its transactions, and its timelines (a few, by day). Kept per process.
_LOADED: dict[tuple[str, str], tuple[int, Book, list[Txn]]] = {}
_TIMELINES: dict[tuple[str, str, int, datetime.date, bool], Timeline] = {}


def loaded(ledger: Ledger, book_id: str) -> tuple[Book, list[Txn]]:
    """The book as funds read it, and its transactions: reused while the book doesn't change."""
    key = (str(ledger.store._path), book_id)
    seq = ledger.store.book_seq(book_id)
    hit = _LOADED.get(key)
    if hit is not None and hit[0] == seq:
        return hit[1], hit[2]
    book = Book.load(ledger, book_id)
    txns = book.transactions(ledger.store, book_id)
    _LOADED[key] = (seq, book, txns)
    return book, txns


def timeline_of(ledger: Ledger, book_id: str, until: datetime.date, *, later: bool) -> Timeline:
    """The book's timeline up to `until` (see `Timeline`): reused while the book doesn't change."""
    book, txns = loaded(ledger, book_id)
    key = (str(ledger.store._path), book_id, _LOADED[(str(ledger.store._path), book_id)][0], until, later)
    found = _TIMELINES.get(key)
    if found is None or found.book is not book:
        if len(_TIMELINES) > 32:
            _TIMELINES.clear()
        found = Timeline(book, txns, until, later=later)
        _TIMELINES[key] = found
    return found


def lens_of(book: Book) -> str:
    """Outflows when any account counts as spending, as budgets read since Loans step 2."""
    return "outflows" if book.outflows else "expenses"


def whole(ledger: Ledger, book_id: str) -> tuple[Book, Timeline]:
    """The book's funds today: every transaction and move whatever its date, as balances count
    them, and what's worked out up to today."""
    found = timeline_of(ledger, book_id, datetime.date.today(), later=True)
    return found.book, found


# Shares by hand (Funds B): no fund goes below zero in a share by hand


def _share_effects(t: Txn, book: Book) -> dict[tuple[str, str], Decimal]:
    return {
        (fund.casefold(), currency): n
        for (fund, currency), n in net(flows(t, book)[0]).items()
        if currency != book.operating
    }


def guard(
    ledger: Ledger,
    book_id: str,
    changes: list[tuple[str | None, str | None]],
    confirming: Iterable[str] = (),
) -> None:
    """Refuse a write by hand that would leave a fund short of a share: a transaction written,
    changed or confirmed that takes more of one from a fund than the fund holds, or a deletion
    that leaves a fund below zero in one. `changes` are each transaction's text before and after
    (None: not there); `confirming`, the after-texts being confirmed."""
    parsed = [
        (engine.parse_one(before) if before else None, engine.parse_one(after) if after else None)
        for before, after in changes
    ]
    op = investments.operating_currency(ledger._header(book_id))

    def moves_shares(d: engine.Directive | None) -> bool:
        return d is not None and any(p.amount_currency and p.amount_currency != op for p in d.postings)

    if not any(moves_shares(d) for pair in parsed for d in pair):
        return
    book = Book.load(ledger, book_id)
    confirming = {engine.parse_one(text).id for text in confirming}
    changes = parsed
    delta: dict[tuple[str, str], Decimal] = defaultdict(Decimal)
    checked: list[dict[tuple[str, str], Decimal]] = []
    for before, after in changes:
        old = _share_effects(book.txn_of(before), book) if before else {}
        new = _share_effects(book.txn_of(after), book) if after else {}
        for k, v in old.items():
            delta[k] -= v
        for k, v in new.items():
            delta[k] += v
        if after is not None and (new != old or after.id in confirming):
            checked.append(new)
    if not any(delta.values()) and not any(any(v < 0 for v in e.values()) for e in checked):
        return
    holdings = share_holdings(ledger, book_id, book)

    def held_after(key: tuple[str, str]) -> Decimal:
        return holdings.get(key, Decimal(0)) + delta.get(key, Decimal(0))

    for new in checked:
        for key, n in new.items():
            if n < 0 and held_after(key) < 0:
                fund, currency = key
                had = held_after(key) - n
                raise FundRefused(
                    f"it takes {amount_text(-n, currency, op)} from {book.name(fund)}, which has "
                    f"{amount_text(had, currency, op)}: say which fund's {currency} it is"
                )
    for key, d in delta.items():
        if d < 0 and held_after(key) < 0:
            fund, currency = key
            raise FundRefused(f"it would leave {book.name(fund)} at {amount_text(held_after(key), currency, op)}")


def share_holdings(ledger: Ledger, book_id: str, book: Book | None = None, timeline: Timeline | None = None) -> dict[tuple[str, str], Decimal]:
    """What each fund holds of commodities but the operating currency, by casefolded name, with
    Unallocated's (what the accounts hold that no fund does): the whole book, whatever the
    dates."""
    if timeline is None:
        book, timeline = whole(ledger, book_id)
    book = timeline.book
    held: dict[tuple[str, str], Decimal] = {
        k: v for k, v in timeline.balances.items() if k[1] != book.operating and v != 0
    }
    roots = {root for root, type_ in book.types.items() if type_ in BALANCE_SHEET}
    accounts = ledger.store.balance_sheet_totals(book_id, roots)
    for currency, total in accounts.items():
        if currency == book.operating:
            continue
        in_funds = sum((n for (_, c), n in held.items() if c == currency), Decimal(0))
        held[(UNALLOCATED.casefold(), currency)] = total - in_funds
    return held


def short(ledger: Ledger, book_id: str) -> list[tuple[Txn, list[tuple[str, str, Decimal, Decimal]]]]:
    """The transactions that take a share from a fund that's below zero in it: each, with (fund,
    commodity, what it takes, what the fund holds) for each."""
    book, timeline = whole(ledger, book_id)
    below = {k: v for k, v in share_holdings(ledger, book_id, timeline=timeline).items() if v < 0}
    if not below:
        return []
    out = []
    seen: dict[str, Txn] = {}
    for e in timeline.entries:
        if e.txn is not None:
            seen[e.txn.id] = e.txn
    for t in seen.values():
        mine = net(timeline.effects.get(t.id, []))
        taken = [
            (book.name(fund), currency, -n, below[(fund.casefold(), currency)])
            for (fund, currency), n in mine.items()
            if n < 0 and (fund.casefold(), currency) in below
        ]
        if taken:
            out.append((t, taken))
    return out


def checked(
    ledger: Ledger, book_id: str, t: models.TransactionIn, current: models.TransactionIn | None = None
) -> models.TransactionIn:
    """`t` with its splits' funds named as their funds are, if they're allowed; refused
    (FundRefused) if not. A split's fund that hasn't changed from `current`'s (the same split, by
    place and account) isn't checked, so recategorizing never fails because of a fund."""
    before = [(p.account, " ".join(p.fund.split()).casefold() if p.fund else None) for p in current.postings] if current else []

    def unchanged(i: int, p: models.Posting) -> bool:
        return i < len(before) and before[i] == (p.account, " ".join(p.fund.split()).casefold() if p.fund else None)

    if not any(p.fund and not unchanged(i, p) for i, p in enumerate(t.postings)):
        return t
    book = Book.load(ledger, book_id)
    named_before = {f for _, f in before if f}
    postings = []
    for i, p in enumerate(t.postings):
        if not p.fund or unchanged(i, p):
            postings.append(p)
            continue
        name = book.name(p.fund)
        decl = book.decl(name)
        if name != UNALLOCATED:
            if decl is None:
                raise FundRefused(f"there's no fund called {name}")
            if decl.archived and name.casefold() not in named_before:
                raise FundRefused(f"{name} is archived")
        if book.type_of(p.account) in BALANCE_SHEET:
            owner = book.owner(p.account, t.date)
            if owner is not None and owner != name:
                raise FundRefused(
                    f"{p.account} belongs to {owner}, so its splits are {owner}'s: name a fund on what it pays for instead"
                )
        currency = p.units.currency if p.units else None
        if decl is not None and decl.kind == engine.KIND_BUDGET and currency and currency != book.operating:
            raise FundRefused(f"{name} is a budget: it holds {book.operating} only")
        postings.append(p.model_copy(update={"fund": name}))
    return t.model_copy(update={"postings": postings})


def with_owners(book: Book, owners: Owners) -> Book:
    """The book with its links replaced (a preview)."""
    return replace(book, owners=owners)

"""The Beancount adapter: every use of Beancount in this service goes through this module.

The rest of the service deals in directive *text* plus a few plain values extracted from it. A
directive's canonical text is what Beancount's printer produces for the parsed but unbooked entry,
with the directive's ID as its first metadata line, which makes it exactly the export format.

Only public Beancount API is used: the parser, the printer, and `loader.load_string`, which runs
the full pipeline (booking, plugins, validation). A Beancount upgrade has one place to break.
"""

from __future__ import annotations

import collections
import datetime
import glob
import os
import re
import uuid
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any, Callable

import beanquery
from beancount import loader
from beancount.core import account as bc_account
from beancount.core import amount as bc_amount
from beancount.core import data
from beancount.core.inventory import Inventory
from beancount.core.number import MISSING
from beancount.core.position import Cost as BookedCost
from beancount.core.position import CostSpec
from beancount.parser import parser, printer

from . import models

ID_KEY = "id"
KIND_KEY = "kind"
# An account's human name, since account names can't have spaces. Optional: the app falls back
# to the name's last segment.
DISPLAY_NAME_KEY = "display-name"
# What an account is for, in words: one line, from a chart of accounts or the editor.
DESCRIPTION_KEY = "description"
# A revalued asset (a house, a car): how many days its value stays current (M5).
REVALUE_EVERY_KEY = "revalue-every"
# Keys the books no longer read (Budgets and goals, 2026-11-29): a transaction's Funds A lines
# (`funds:`) and M11's `budget: FALSE`. Left in old text unseen, and dropped when it's next saved.
RETIRED_KEYS = ("funds", "budget")
OPENING_KEY = "opening"  # on a transaction: TRUE when it states a balance (an opening), not an event
# Reconciliation (M14): on a posting, the statement date it was reconciled with. A statement is a
# `custom "statement"` directive; `source: "bank"` on one marks an automatic reconciliation.
RECONCILED_KEY = "reconciled"
STATEMENT_TYPE = "statement"
SOURCE_KEY = "source"
# Keys an `open` no longer has read (Budgets and goals step 4, 2026-11-29): a divided account (M14)
# and its main part (M15). Left in old text unseen, and dropped when it's next saved.
RETIRED_OPEN_KEYS = ("divided", "main-part")
# An asset or liability that counts as spending (Loans step 2): the expense account it counts as.
OUTFLOW_KEY = "outflow"
CASHFLOW_KEY = "cashflow"
# On an asset or liability account's open: the payment cards it's paid with (M16), so a
# receipt's card names its account: "visa 9499, 0417" (the brand optional). One value, since
# Beancount metadata has no lists.
CARDS_KEY = "cards"
CARD_BRANDS = ("visa", "mastercard", "amex", "discover", "other")
# On a posting: what it is, in words ("Eggs Hppy 18", a receipt's line) (M16).
MEMO_KEY = "memo"
# On a posting: its tags, one string, "#gift #hsa-eligible" (tags are a split's since
# 2026-11-12). A transaction's own Beancount `#tag`s aren't read.
TAGS_KEY = "tags"
_TAG = re.compile(r"[A-Za-z0-9\-_/.]+")
# Funds (Budgets and goals): a fund is a `custom "fund"` directive, a budget or a goal; a budget's
# amount a dated `custom "fund-budget"`; a move between funds a `custom "fund-move"`; an account
# belonging to a fund, from a day, `custom "fund-account" <account> "<fund>"` ("" for none of its
# own from then on). On a posting, `fund:` names the fund it's for. Unallocated is what isn't in a
# fund: never declared.
FUND_KEY = "fund"
FUND_TYPE = "fund"
FUND_MOVE_TYPE = "fund-move"
FUND_BUDGET_TYPE = "fund-budget"
FUND_ACCOUNT_TYPE = "fund-account"
UNALLOCATED = "Unallocated"
KIND_BUDGET = "budget"
MUTED_KEY = "muted"
EVERY_KEY = "every"
ROLLOVER_KEY = "rollover"
LEFTOVER_KEY = "leftover"
REFILL_KEY = "refill"
TOP_UP = "top-up"
NOTE_KEY = "note"
TARGET_KEY = "target"
ARCHIVED_KEY = "archived"
NODE = "node"
ROOT_OPTIONS = (
    ("name_assets", "asset"),
    ("name_liabilities", "liability"),
    ("name_equity", "equity"),
    ("name_income", "income"),
    ("name_expenses", "expense"),
)

NodePostingError = collections.namedtuple("NodePostingError", "source message entry")
TOMBSTONE_TYPE = "luminous-money"
TOMBSTONE_VALUE = "deleted"

_HEADER_LINE = re.compile(r"^(?:option|plugin)\s.*$", re.MULTILINE)


class ParseFailure(Exception):
    """Input that can't be stored as-is. Storing it anyway would lose data."""

    def __init__(self, errors: list[str]):
        super().__init__("; ".join(errors))
        self.errors = errors


@dataclass(frozen=True)
class Posting:
    account: str
    number: Decimal | None  # None when elided, to be filled in by booking
    currency: str | None
    # The posting's change to its account in units, with an elided amount filled in when that's
    # unambiguous (see `_amounts`). None when only full booking could say.
    amount: Decimal | None = None
    amount_currency: str | None = None
    reconciled: datetime.date | None = None  # its `reconciled:` statement date (M14)
    flag: str | None = None  # `!`: a split still to confirm (M16)
    memo: str | None = None  # its `memo:` (M16)
    tags: tuple[str, ...] = ()  # its `tags:`, sorted
    fund: str | None = None  # its `fund:`: the fund it's for (Budgets and goals)
    # What it weighs in balancing, as booking would (units, or units at a cost or price; a blank
    # amount as booking fills it), for funds' flows. None when only booking could say.
    weight: Decimal | None = None
    weight_currency: str | None = None


@dataclass(frozen=True)
class Directive:
    id: str
    date: datetime.date
    kind: str  # "transaction", "open", "price", ...
    flag: str | None  # transactions only
    text: str
    postings: tuple[Posting, ...] = ()
    payee: str | None = None  # transactions only
    narration: str | None = None  # transactions only
    price: tuple[str, Decimal, str] | None = None  # price directives only: commodity, number, currency
    opening: bool = False  # transactions only: True with `opening: TRUE`, a balance stated, never spending


@dataclass(frozen=True)
class Parsed:
    header: list[str]
    directives: list[Directive]  # canonical order: date, then directive type, then input order
    tombstones: list[str]  # IDs deleted by `custom "luminous-money" "deleted" "<id>"`


@dataclass(frozen=True)
class Problem:
    message: str
    directive_id: str | None


@dataclass(frozen=True)
class Loaded:
    entries: list[data.Directive]
    options: dict[str, Any]
    problems: list[Problem] = field(default_factory=list)


def new_id() -> str:
    return uuid.uuid4().hex


def parse_text(text: str, *, fresh_ids: bool = False) -> Parsed:
    """Parse Beancount text. With `fresh_ids`, every directive gets a new ID (and tombstones are
    dropped): a copy, not the same directives again."""
    entries, errors, options = parser.parse_string(text)
    if options["include"]:
        errors = [*errors, "include is only supported when importing files; inline the included text"]
    return _parsed([(text, entries, errors)], fresh_ids=fresh_ids)


def parse_file(path: str) -> Parsed:
    """Parse a ledger file and everything it includes, without booking it."""
    return _parsed(_parse_recursive(os.path.abspath(path), seen=set()))


def _parse_recursive(path: str, seen: set[str]) -> list[tuple[str, list, list]]:
    if path in seen:
        return []
    seen.add(path)
    with open(path, encoding="utf-8") as f:
        text = f.read()
    entries, errors, options = parser.parse_string(text, report_filename=path)
    results = [(text, entries, errors)]
    for pattern in options["include"]:
        full = pattern if os.path.isabs(pattern) else os.path.join(os.path.dirname(path), pattern)
        matches = sorted(glob.glob(full))
        if not matches:
            results.append(("", [], [f"{path}: include matched nothing: {pattern}"]))
        for match in matches:
            results.extend(_parse_recursive(os.path.abspath(match), seen))
    return results


def _parsed(sources: list[tuple[str, list, list]], *, fresh_ids: bool = False) -> Parsed:
    messages = [e if isinstance(e, str) else _message(e) for _, _, errs in sources for e in errs]
    if messages:
        raise ParseFailure(messages)

    header = [line for text, _, _ in sources for line in _HEADER_LINE.findall(text)]
    positioned = [entry for _, entries, _ in sources for entry in entries]
    order = {id(entry): i for i, entry in enumerate(positioned)}
    positioned.sort(key=lambda e: (e.date, data.SORT_ORDER.get(type(e), 0), order[id(e)]))

    directives, tombstones = [], []
    for entry in positioned:
        if _is_tombstone(entry):
            if not fresh_ids:
                tombstones.append(entry.values[1].value)
        else:
            directives.append(to_directive(entry, new_id() if fresh_ids else None))
    return Parsed(header=_dedupe(header), directives=directives, tombstones=tombstones)


def to_directive(entry: data.Directive, directive_id: str | None = None) -> Directive:
    """Canonicalize a parsed entry, keeping its `id` metadata or assigning a new one."""
    meta = {k: v for k, v in entry.meta.items() if k not in ("filename", "lineno", ID_KEY)}
    directive_id = directive_id or entry.meta.get(ID_KEY) or new_id()
    entry = entry._replace(meta={ID_KEY: str(directive_id), **meta})
    postings = ()
    if isinstance(entry, data.Transaction):
        amounts = _amounts(entry)
        postings = tuple(
            Posting(
                account=p.account,
                number=None if p.units is MISSING or p.units.number is MISSING else p.units.number,
                currency=None if p.units is MISSING or p.units.currency is MISSING else p.units.currency,
                amount=amount[0] if amount else None,
                amount_currency=amount[1] if amount else None,
                reconciled=_mark(p.meta),
                flag=p.flag,
                memo=_memo(p.meta),
                tags=tuple(tags_of(p.meta)),
                fund=fund_of_meta(p.meta),
                weight=weight[0] if weight else None,
                weight_currency=weight[1] if weight else None,
            )
            for p, amount, weight in zip(entry.postings, amounts, _weights(entry, amounts))
        )
    return Directive(
        id=str(directive_id),
        date=entry.date,
        kind=type(entry).__name__.lower(),
        flag=getattr(entry, "flag", None),
        text=printer.format_entry(entry).rstrip("\n") + "\n",
        postings=postings,
        payee=getattr(entry, "payee", None),
        narration=getattr(entry, "narration", None),
        price=(entry.currency, entry.amount.number, entry.amount.currency) if isinstance(entry, data.Price) else None,
        opening=isinstance(entry, data.Transaction) and entry.meta.get(OPENING_KEY) is True,
    )


def _memo(meta: dict | None) -> str | None:
    value = (meta or {}).get(MEMO_KEY)
    return value if isinstance(value, str) and value else None


def tags_of(meta: dict | None) -> list[str]:
    """A posting's `tags:`, sorted: whitespace apart, each with or without its `#`. Refused
    (ParseFailure) if it isn't a string of tags Beancount allows."""
    value = (meta or {}).get(TAGS_KEY)
    if value is None:
        return []
    if not isinstance(value, str):
        raise ParseFailure([f"{TAGS_KEY}: must be a string"])
    tags = {word.removeprefix("#") for word in value.split()}
    bad = sorted(tag for tag in tags if not _TAG.fullmatch(tag))
    if bad:
        raise ParseFailure([f"{TAGS_KEY}: {bad[0]!r} isn't a tag (letters, digits, -, _, / and .)"])
    return sorted(tags)


def tags_text(tags: list[str]) -> str:
    """A posting's `tags:` value: "#gift #hsa-eligible"."""
    return " ".join(f"#{tag}" for tag in sorted(set(tags)))


def fund_of_meta(meta: dict | None) -> str | None:
    """A posting's `fund:`, its inner spaces made one. Refused (ParseFailure) if it isn't a
    string."""
    value = (meta or {}).get(FUND_KEY)
    if value is None:
        return None
    if not isinstance(value, str):
        raise ParseFailure([f"{FUND_KEY}: must be a string"])
    return " ".join(value.split()) or None


def _posting_meta_in(p: models.Posting) -> dict[str, Any] | None:
    """A posting's metadata as written: its own, with its tags as `tags:` and its fund as
    `fund:`."""
    meta = {k: v for k, v in _meta_in(p.meta).items() if k not in (TAGS_KEY, FUND_KEY)}
    if p.tags:
        meta[TAGS_KEY] = tags_text(p.tags)
    if p.fund:
        meta[FUND_KEY] = " ".join(p.fund.split())
    return meta or None


def _weights(entry: data.Transaction, amounts: list[tuple[Decimal, str] | None]) -> list[tuple[Decimal, str] | None]:
    """Each posting's weight, as booking would weigh it: an explicit amount's `_weight`, a blank
    one's filled-in amount (when it has no cost or price). None when only booking could say."""
    out = []
    for p, amount in zip(entry.postings, amounts):
        explicit = not (p.units is MISSING or p.units.number is MISSING or p.units.currency is MISSING)
        out.append(_weight(p) if explicit else (amount if amount and p.cost is None and p.price is None else None))
    return out


def confirmed(entry: data.Transaction) -> data.Transaction:
    """Confirming a transaction confirms its splits (M16): a `*` transaction's postings lose
    their flags, whoever wrote it, so nothing confirmed still says a split is unconfirmed."""
    if entry.flag != "*" or not any(p.flag for p in entry.postings):
        return entry
    return entry._replace(postings=[p._replace(flag=None) for p in entry.postings])


def cards_of(meta: dict) -> list[models.Card]:
    """An open's `cards:`, as cards (anything unreadable in it skipped)."""
    value = meta.get(CARDS_KEY)
    cards = []
    for part in value.split(",") if isinstance(value, str) else []:
        words = part.split()
        if not words or not re.fullmatch(r"\d{4}", words[-1]):
            continue
        brand = words[0].lower() if len(words) > 1 else None
        cards.append(models.Card(brand=(brand if brand in CARD_BRANDS else "other") if brand else None, last_four=words[-1]))
    return cards


def cards_text(cards: list[models.Card]) -> str:
    return ", ".join(f"{c.brand} {c.last_four}" if c.brand else c.last_four for c in cards)


def _mark(meta: dict | None) -> datetime.date | None:
    value = (meta or {}).get(RECONCILED_KEY)
    return value if isinstance(value, datetime.date) else None


def _weight(p: data.Posting) -> tuple[Decimal, str] | None:
    """What a posting with an explicit amount contributes to balancing, as booking would weigh
    it: its units, or for a lot at a known cost its units times the cost (`{{total}}`: the
    total), or with a price its units times the price. None when only booking could say (a
    reduction like `{}` that leaves the lot to booking)."""
    units = p.units
    cost = p.cost
    if cost is not None:
        per = getattr(cost, "number_per", getattr(cost, "number", MISSING))
        total = getattr(cost, "number_total", None)
        currency = cost.currency
        if currency is MISSING or currency is None:
            return None
        if total not in (None, MISSING):
            return ((total + (units.number * per if per not in (None, MISSING) else 0)) * (1 if units.number > 0 else -1), currency)
        if per in (None, MISSING):
            return None
        return (units.number * per, currency)
    if p.price is not None and p.price is not MISSING:
        if p.price.number is MISSING or p.price.currency is MISSING:
            return None
        return (units.number * p.price.number, p.price.currency)
    return (units.number, units.currency)


def _amounts(entry: data.Transaction) -> list[tuple[Decimal, str] | None]:
    """Each posting's change to its account, in units, without full booking.

    Explicit amounts are themselves. A single elided amount is filled in, as booking would, when
    that's unambiguous: the other postings' weights (units, or for lots and prices their cost or
    price) are all in one currency, so the elided one is minus their sum. Anything else (several
    elided amounts, mixed currencies, a reduction whose lot only booking can pick) is left to
    booking: None.
    """
    explicit = [
        None if p.units is MISSING or p.units.number is MISSING or p.units.currency is MISSING else (p.units.number, p.units.currency)
        for p in entry.postings
    ]
    elided = [i for i, amount in enumerate(explicit) if amount is None]
    if len(elided) != 1:
        return explicit
    weights = [_weight(p) for i, p in enumerate(entry.postings) if i != elided[0]]
    currencies = {w[1] for w in weights if w}
    if all(weights) and len(currencies) == 1:
        explicit[elided[0]] = (-sum((w[0] for w in weights), Decimal(0)), currencies.pop())
    return explicit


def parse_one(text: str, directive_id: str | None = None) -> Directive:
    """Parse text that must hold exactly one directive (the unit of a write).

    With `directive_id`, the directive takes that ID; an explicit, different `id` in the text is
    an error rather than being silently overwritten.
    """
    entries, errors, _ = parser.parse_string(text)
    if errors:
        raise ParseFailure([_message(e) for e in errors])
    if _HEADER_LINE.search(text) or len(entries) != 1 or _is_tombstone(entries[0]):
        raise ParseFailure(["expected exactly one directive, with no options or plugins"])
    given = entries[0].meta.get(ID_KEY)
    if directive_id is not None and given is not None and str(given) != directive_id:
        raise ParseFailure([f"directive id {given} does not match {directive_id}"])
    return to_directive(entries[0], directive_id)


def transaction_directive(t: models.TransactionIn, directive_id: str | None = None) -> Directive:
    """Render a structured transaction as a canonical directive.

    The printed text is parsed again before it's returned. That validates what Pydantic can't
    (account names, currencies, flags, metadata keys) and guarantees the stored text is exactly
    what parsing it would produce.
    """
    meta = {k: v for k, v in _meta_in(t.meta).items() if k not in RETIRED_KEYS}
    entry = data.Transaction(
        meta=meta,
        date=t.date,
        flag=t.flag,
        payee=t.payee,
        narration=t.narration,
        tags=frozenset(),
        links=frozenset(t.links),
        postings=[
            data.Posting(
                account=p.account,
                units=_amount_in(p.units) if p.units else MISSING,
                cost=_cost_in(p.cost),
                price=_amount_in(p.price) if p.price else None,
                flag=p.flag,
                meta=_posting_meta_in(p),
            )
            for p in t.postings
        ],
    )
    directive = to_directive(confirmed(entry), directive_id)
    return parse_one(directive.text, directive.id)


def transactions(texts: list[str]) -> list[tuple[str, models.TransactionIn]]:
    """Structured views of stored transactions as (id, transaction), in the given order.
    Non-transactions are skipped."""
    entries, errors, _ = parser.parse_string("\n".join(texts))
    if errors:
        raise ParseFailure([_message(e) for e in errors])
    return [(str(e.meta[ID_KEY]), _transaction_model(e)) for e in entries if isinstance(e, data.Transaction)]


def accounts(header: list[str], texts: list[str], versions: dict[str, str] | None = None) -> list[models.Account]:
    """The chart of accounts, sorted by name.

    - Opened accounts come from `open` and `close` directives. An `open` with `kind: "node"`
      metadata is a node (holds sub-accounts); any other is a leaf (holds transactions).
    - The five top-level accounts always exist as nodes. Beancount can't open them, and every
      book has them.
    - A parent that was never opened but has accounts under it is an implicit node. Beancount
      won't accept postings to it either.
    """
    types = root_types(header)
    entries, errors, _ = parser.parse_string("\n".join(texts))
    if errors:
        raise ParseFailure([_message(e) for e in errors])

    def type_of(name: str):
        return types.get(name.split(":")[0])

    found: dict[str, models.Account] = {}
    for entry in entries:
        if isinstance(entry, data.Open):
            found[entry.account] = models.Account(
                name=entry.account,
                type=type_of(entry.account),
                kind="node" if entry.meta.get(KIND_KEY) == NODE else "leaf",
                open=entry.date,
                currencies=list(entry.currencies or []),
                display_name=entry.meta.get(DISPLAY_NAME_KEY),
                description=entry.meta[DESCRIPTION_KEY] if isinstance(entry.meta.get(DESCRIPTION_KEY), str) else None,
                booking=entry.booking.name if entry.booking else None,
                updated_at=(versions or {}).get(str(entry.meta.get(ID_KEY))),
                revalue_every=int(entry.meta[REVALUE_EVERY_KEY]) if REVALUE_EVERY_KEY in entry.meta else None,
                cards=cards_of(entry.meta),
                outflow=entry.meta[OUTFLOW_KEY] if isinstance(entry.meta.get(OUTFLOW_KEY), str) else None,
                cashflow=entry.meta[CASHFLOW_KEY] if isinstance(entry.meta.get(CASHFLOW_KEY), bool) else None,
            )
    for entry in entries:
        if isinstance(entry, data.Close) and entry.account in found:
            found[entry.account].close = entry.date

    parents = {":".join(name.split(":")[:i]) for name in found for i in range(1, name.count(":") + 1)}
    for name in [*types, *parents]:
        if name not in found:
            found[name] = models.Account(name=name, type=type_of(name), kind="node", implicit=True)
    return sorted(found.values(), key=lambda a: a.name)


def segment(text: str) -> str:
    """Turn a human name into one valid account-name segment: "PNC checking" becomes
    "PNC-checking". Letters, digits and dashes only, starting with a capital or digit."""
    words = [re.sub(r"[^\w-]|_", "", word) for word in text.split()]
    part = "-".join(w for w in words if w)
    if not part:
        raise ParseFailure([f"can't make an account name from {text!r}"])
    return part[0].upper() + part[1:]


def one_line(text: str) -> str:
    """Text as one line: runs of whitespace (line breaks too) become one space."""
    return " ".join(text.split())


def decimal_text(number: Decimal) -> str:
    return format(number, "f")


def book_title(header: list[str]) -> str | None:
    """The book's name: its `option "title"`, if it has one."""
    for line in header:
        if line.startswith('option "title"'):
            _, _, options = parser.parse_string(line)
            return options["title"]
    return None


def with_title(header: list[str], title: str) -> list[str]:
    """The header with its title set to `title`, replacing any existing one."""
    escaped = title.replace("\\", "\\\\").replace('"', '\\"')
    line = f'option "title" "{escaped}"'
    _, errors, options = parser.parse_string(line)
    if errors or options["title"] != title:
        raise ParseFailure([f"can't use {title!r} as a book name"])
    return [line, *(existing for existing in header if not existing.startswith('option "title"'))]


def root_types(header: list[str]) -> dict[str, str]:
    """Top-level account names (renamable with options) and the type each stands for."""
    _, _, options = parser.parse_string("\n".join(header))
    return {options[key]: type_ for key, type_ in ROOT_OPTIONS}


def opened(text: str) -> str | None:
    """The account an `open` directive's text opens."""
    first = text.split("\n", 1)[0].split()
    return first[2] if len(first) > 2 and first[1] == "open" else None


_KEEP = object()


def reopened(
    text: str,
    *,
    booking: str | None,
    revalue_every: int | None,
    display_name: object = _KEEP,
    description: object = _KEEP,
    cards: object = _KEEP,
    outflow: object = _KEEP,
    cashflow: object = _KEEP,
) -> Directive:
    """An `open` directive with its booking method and `revalue-every` set (None: removed), and
    its `display-name` and `description` (None or "": removed), cards, outflow and cashflow
    (none: removed) set if given, kept if not. Retired keys go."""
    entries, errors, _ = parser.parse_string(text)
    if errors or len(entries) != 1 or not isinstance(entries[0], data.Open):
        raise ParseFailure(["not an open directive"])
    entry = entries[0]
    meta = {k: v for k, v in entry.meta.items() if k != REVALUE_EVERY_KEY and k not in RETIRED_OPEN_KEYS}
    if revalue_every:
        meta[REVALUE_EVERY_KEY] = Decimal(revalue_every)
    if display_name is not _KEEP:
        meta.pop(DISPLAY_NAME_KEY, None)
        if display_name:
            meta[DISPLAY_NAME_KEY] = str(display_name)
    if description is not _KEEP:
        meta.pop(DESCRIPTION_KEY, None)
        if description:
            meta[DESCRIPTION_KEY] = one_line(str(description))
    if cards is not _KEEP:
        meta.pop(CARDS_KEY, None)
        if cards:
            meta[CARDS_KEY] = cards_text(cards)  # type: ignore[arg-type]
    if outflow is not _KEEP:
        meta.pop(OUTFLOW_KEY, None)
        if outflow:
            meta[OUTFLOW_KEY] = str(outflow)
    if cashflow is not _KEEP:
        meta.pop(CASHFLOW_KEY, None)
        if cashflow is not None:
            meta[CASHFLOW_KEY] = bool(cashflow)
    return to_directive(entry._replace(meta=meta, booking=data.Booking[booking] if booking else None))


def with_accounts(
    text: str,
    directive_id: str,
    rename: Callable[[str], str],
    *,
    drop: Callable[[str], bool] = lambda _: False,
) -> Directive | None:
    """The directive with every account it names passed through `rename`: postings, `open` and
    `close`, `balance`, `pad` (both accounts), `note`, `document`, and `custom` account values.
    None if it's about an account `drop` says is going (its open, close, balance, pad, note,
    document, budget or statement): those go with it. Unchanged directives come back as they were."""
    entries, errors, _ = parser.parse_string(text)
    if errors or len(entries) != 1:
        raise ParseFailure([f"directive {directive_id} doesn't parse"])
    entry = entries[0]
    if isinstance(entry, data.Transaction):
        entry = entry._replace(postings=[p._replace(account=rename(p.account)) for p in entry.postings])
    elif isinstance(entry, (data.Open, data.Close, data.Balance, data.Note, data.Document)):
        if drop(entry.account):
            return None
        entry = entry._replace(account=rename(entry.account))
        if isinstance(entry, data.Open) and isinstance(entry.meta.get(OUTFLOW_KEY), str):
            entry = entry._replace(meta={**entry.meta, OUTFLOW_KEY: rename(entry.meta[OUTFLOW_KEY])})
    elif isinstance(entry, data.Pad):
        if drop(entry.account):
            return None
        entry = entry._replace(account=rename(entry.account), source_account=rename(entry.source_account))
    elif isinstance(entry, data.Custom):
        # A statement (M14) or what fund an account belongs to is the account's own: it doesn't
        # move to a substitute.
        if entry.type in ("budget", STATEMENT_TYPE, FUND_ACCOUNT_TYPE) and entry.values and isinstance(entry.values[0].value, str):
            if drop(entry.values[0].value):
                return None
        entry = entry._replace(
            values=[
                v._replace(value=rename(v.value)) if v.dtype == bc_account.TYPE else v
                for v in entry.values
            ]
        )
    return to_directive(entry, directive_id)




def moved_postings(text: str, directive_id: str, frm: str, to: str) -> Directive:
    """A transaction with its postings to `frm` posting to `to` instead (their amounts, metadata
    and reconciliation marks as they were)."""
    entries, errors, _ = parser.parse_string(text)
    if errors or len(entries) != 1 or not isinstance(entries[0], data.Transaction):
        raise ParseFailure([f"directive {directive_id} isn't a transaction"])
    entry = entries[0]
    entry = entry._replace(postings=[p._replace(account=to) if p.account == frm else p for p in entry.postings])
    return to_directive(entry, directive_id)


def closed(name: str, date: datetime.date) -> Directive:
    """A `close` directive for the account."""
    return parse_one(f"{date.isoformat()} close {name}\n")


def open_directive(
    name: str,
    date: datetime.date,
    kind: str,
    *,
    currencies: list[str] | None = None,
    meta: dict[str, object] | None = None,
    booking: str | None = None,
) -> Directive:
    """An `open` directive. Built as an entry and printed, so metadata values are quoted and
    escaped properly; parsed again to validate the name."""
    entry_meta = {**({KIND_KEY: NODE} if kind == NODE else {}), **(meta or {})}
    entry = data.Open(
        data.new_metadata("<new>", 0, entry_meta),
        date,
        name,
        currencies or None,
        data.Booking[booking] if booking else None,
    )
    return parse_one(to_directive(entry).text)


def node_posting_message(account: str) -> str:
    return f"{account} is a node account and can't hold transactions; post to one of its sub-accounts"


def _validate_node_postings(entries: list[data.Directive], _options: dict) -> list[NodePostingError]:
    """Imported data can post to a node account; flag it like any other ledger problem."""
    nodes = {e.account for e in entries if isinstance(e, data.Open) and e.meta.get(KIND_KEY) == NODE}
    return [
        NodePostingError(entry.meta, node_posting_message(p.account), entry)
        for entry in entries
        if isinstance(entry, data.Transaction)
        for p in entry.postings
        if p.account in nodes
    ]


def _transaction_model(entry: data.Transaction) -> models.TransactionIn:
    return models.TransactionIn(
        date=entry.date,
        flag=entry.flag,
        payee=entry.payee,
        narration=entry.narration or "",
        links=sorted(entry.links or ()),
        meta=_meta_out({k: v for k, v in entry.meta.items() if k not in RETIRED_KEYS}),
        postings=[
            models.Posting(
                account=p.account,
                units=_amount_out(p.units),
                cost=_cost_out(p.cost),
                price=_amount_out(p.price),
                flag=p.flag,
                tags=tags_of(p.meta),
                fund=fund_of_meta(p.meta),
                meta=_meta_out({k: v for k, v in (p.meta or {}).items() if k not in (TAGS_KEY, FUND_KEY)}),
            )
            for p in entry.postings
        ],
    )


def _num(number: Decimal) -> str:
    return format(number, "f")


def _amount_in(a: models.Amount) -> bc_amount.Amount:
    return bc_amount.Amount(Decimal(a.number), a.currency)


def _amount_out(a: Any) -> models.Amount | None:
    """Incomplete amounts (an elided number or currency) have no JSON form and come back as None."""
    if a is None or a is MISSING or a.number is MISSING or a.currency is MISSING:
        return None
    return models.Amount(number=_num(a.number), currency=a.currency)


def _cost_in(c: models.Cost | None) -> CostSpec | None:
    if c is None:
        return None
    return CostSpec(
        number_per=MISSING if c.number is None else Decimal(c.number),
        number_total=None if c.total is None else Decimal(c.total),
        currency=c.currency or MISSING,
        date=c.date,
        label=c.label,
        merge=False,
    )


def _cost_out(c: Any) -> models.Cost | None:
    if c is None:
        return None
    if isinstance(c, BookedCost):
        number, total = c.number, None
    else:
        number, total = c.number_per, c.number_total
    return models.Cost(
        number=None if number in (None, MISSING) else _num(number),
        total=None if total in (None, MISSING) else _num(total),
        currency=None if c.currency is MISSING else c.currency,
        date=c.date,
        label=c.label,
    )


def _meta_in(meta: models.Meta) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key, value in meta.items():
        if isinstance(value, models.MetaNumber):
            out[key] = Decimal(value.number)
        elif isinstance(value, models.MetaDate):
            out[key] = value.date
        elif isinstance(value, models.Amount):
            out[key] = _amount_in(value)
        else:
            out[key] = value
    return out


def _meta_out(meta: dict[str, Any] | None) -> models.Meta:
    out: models.Meta = {}
    for key, value in (meta or {}).items():
        if key in ("filename", "lineno", ID_KEY) or key.startswith("__"):
            continue
        if isinstance(value, (bool, str)):
            out[key] = value
        elif isinstance(value, Decimal):
            out[key] = models.MetaNumber(number=_num(value))
        elif isinstance(value, datetime.date):
            out[key] = models.MetaDate(date=value)
        elif isinstance(value, bc_amount.Amount) and (converted := _amount_out(value)):
            out[key] = converted
    return out


def moved_opens(open_texts: list[str], earliest: dict[str, datetime.date]) -> list[Directive]:
    """The `open` directives among `open_texts` dated after `earliest[account]`, moved back to it."""
    entries, errors, _ = parser.parse_string("\n".join(open_texts))
    if errors:
        raise ParseFailure([_message(e) for e in errors])
    return [
        to_directive(e._replace(date=earliest[e.account]))
        for e in entries
        if isinstance(e, data.Open) and e.account in earliest and e.date > earliest[e.account]
    ]


def rewritten(
    text: str,
    *,
    date: datetime.date | None = None,
    flag: str | None = None,
    marks: dict[int, datetime.date | None] | None = None,
) -> Directive:
    """A transaction with its date or flag changed, and the postings at the indexes in `marks`
    given that `reconciled:` mark (None: removed). Everything else stays as it was."""
    entries, errors, _ = parser.parse_string(text)
    if errors or len(entries) != 1 or not isinstance(entries[0], data.Transaction):
        raise ParseFailure(["not a transaction"])
    entry = entries[0]
    postings = list(entry.postings)
    for i, mark in (marks or {}).items():
        meta = {k: v for k, v in (postings[i].meta or {}).items() if k != RECONCILED_KEY}
        if mark is not None:
            meta[RECONCILED_KEY] = mark
        postings[i] = postings[i]._replace(meta=meta or None)
    entry = entry._replace(postings=postings, date=date or entry.date, flag=flag or entry.flag)
    return to_directive(confirmed(entry))


@dataclass(frozen=True)
class Statement:
    """A statement an account was reconciled with (M14): its date, ending balance, and where it
    came from ("bank", for an automatic one)."""

    account: str
    date: datetime.date
    number: Decimal
    currency: str
    source: str | None = None


def statement_directive(statement: Statement) -> Directive:
    """`2026-09-30 custom "statement" Assets:Bank:Checking 4212.18 USD`: kept as Beancount, so an
    export carries it, but not a `balance` assertion: what it holds is checked against the
    postings reconciled with it, not against dates (a transfer's two banks can date it apart)."""
    text = (
        f'{statement.date.isoformat()} custom "{STATEMENT_TYPE}" {statement.account} '
        f"{decimal_text(statement.number)} {statement.currency}\n"
    )
    if statement.source:
        text += f'  {SOURCE_KEY}: "{statement.source}"\n'
    return parse_one(text)


def statement_of(text: str) -> Statement | None:
    """A statement directive's contents; None for any other directive."""
    entries, errors, _ = parser.parse_string(text)
    if errors or len(entries) != 1 or not isinstance(entries[0], data.Custom) or entries[0].type != STATEMENT_TYPE:
        return None
    entry = entries[0]
    if len(entry.values) != 2 or entry.values[0].dtype != bc_account.TYPE or not isinstance(entry.values[1].value, bc_amount.Amount):
        return None
    source = entry.meta.get(SOURCE_KEY)
    return Statement(
        account=entry.values[0].value,
        date=entry.date,
        number=entry.values[1].value.number,
        currency=entry.values[1].value.currency,
        source=source if isinstance(source, str) else None,
    )


@dataclass(frozen=True)
class BalanceCheck:
    account: str
    date: datetime.date
    number: Decimal
    currency: str


def balance_check(text: str) -> BalanceCheck | None:
    """A `balance` directive's account, date and amount (from an imported book, say)."""
    entries, errors, _ = parser.parse_string(text)
    if errors or len(entries) != 1 or not isinstance(entries[0], data.Balance):
        return None
    entry = entries[0]
    return BalanceCheck(
        account=entry.account, date=entry.date, number=entry.amount.number, currency=entry.amount.currency
    )


def with_flag(text: str, flag: str) -> Directive:
    entries, errors, _ = parser.parse_string(text)
    if errors or len(entries) != 1 or not isinstance(entries[0], data.Transaction):
        raise ParseFailure(["only transactions carry a flag"])
    return to_directive(confirmed(entries[0]._replace(flag=flag)))


def tombstone(directive_id: str, date: datetime.date) -> str:
    return f'{date.isoformat()} custom "{TOMBSTONE_TYPE}" "{TOMBSTONE_VALUE}" "{directive_id}"\n'


def render(header: list[str], texts: list[str]) -> str:
    """Assemble a complete Beancount ledger: the header, then the directives in the given order."""
    parts = ["\n".join(header) + "\n"] if header else []
    parts.extend(texts)
    return "\n".join(parts)


def load(header: list[str], texts: list[str]) -> Loaded:
    """Book, run plugins over, and validate a ledger. This is the full Beancount pipeline."""
    entries, errors, options = loader.load_string(render(header, texts))
    # Run here rather than through `extra_validations`: Beancount 3.2 appends those to its global
    # list of validations on every load, so they'd run once more each time.
    errors = [*errors, *_validate_node_postings(entries, options)]
    return Loaded(entries=entries, options=options, problems=[_problem(e) for e in errors])


def query(loaded: Loaded, bql: str) -> tuple[list[str], list[list[Any]]]:
    connection = beanquery.connect("beancount:", entries=loaded.entries, errors=[], options=loaded.options)
    cursor = connection.execute(bql)
    columns = [c.name for c in cursor.description]
    return columns, [[_plain(v) for v in row] for row in cursor.fetchall()]


def _plain(value: Any) -> Any:
    """Render query values as JSON-friendly values without losing precision (numbers become strings)."""
    if value is None or isinstance(value, (bool, int, str)):
        return value
    if isinstance(value, (Decimal, datetime.date)):
        return str(value)
    if isinstance(value, Inventory):
        return [str(position) for position in value]
    if isinstance(value, (set, frozenset, list, tuple)):
        return [_plain(v) for v in value]
    return str(value)


def _problem(error: data.BeancountError | Any) -> Problem:
    source = getattr(error, "source", None) or {}
    entry = getattr(error, "entry", None)
    directive_id = source.get(ID_KEY) or (entry.meta.get(ID_KEY) if entry is not None else None)
    return Problem(message=_message(error), directive_id=directive_id)


def _message(error: Any) -> str:
    source = getattr(error, "source", None) or {}
    where = f"{source.get('filename')}:{source.get('lineno')}: " if source.get("filename") else ""
    return f"{where}{getattr(error, 'message', error)}"


def _is_tombstone(entry: data.Directive) -> bool:
    return (
        isinstance(entry, data.Custom)
        and entry.type == TOMBSTONE_TYPE
        and len(entry.values) == 2
        and entry.values[0].value == TOMBSTONE_VALUE
    )


def _dedupe(lines: list[str]) -> list[str]:
    return list(dict.fromkeys(lines))


# Funds (Budgets and goals)


def _string(text: str) -> str:
    """A Beancount string literal."""
    return '"' + text.replace("\\", "\\\\").replace('"', '\\"') + '"'


@dataclass(frozen=True)
class FundDeclaration:
    """A `custom "fund"` directive's contents: a budget (`kind: "budget"`) or a goal."""

    name: str
    date: datetime.date
    description: str | None = None
    target: tuple[Decimal, str] | None = None
    archived: datetime.date | None = None
    kind: str = "goal"
    muted: bool = False


def fund_directive(f: FundDeclaration, directive_id: str | None = None) -> Directive:
    """`2026-11-02 custom "fund" "Emergency"`, with `kind` (a budget's), `description`, `target`,
    `muted` and `archived` as its metadata."""
    text = f"{f.date.isoformat()} custom {_string(FUND_TYPE)} {_string(f.name)}\n"
    if f.kind == KIND_BUDGET:
        text += f"  {KIND_KEY}: {_string(KIND_BUDGET)}\n"
    if f.description:
        text += f"  {DESCRIPTION_KEY}: {_string(one_line(f.description))}\n"
    if f.target:
        text += f"  {TARGET_KEY}: {decimal_text(f.target[0])} {f.target[1]}\n"
    if f.muted:
        text += f"  {MUTED_KEY}: TRUE\n"
    if f.archived:
        text += f"  {ARCHIVED_KEY}: {f.archived.isoformat()}\n"
    return parse_one(text, directive_id)


def fund_of(text: str) -> FundDeclaration | None:
    """A fund directive's contents; None for any other directive."""
    entries, errors, _ = parser.parse_string(text)
    if errors or len(entries) != 1 or not isinstance(entries[0], data.Custom) or entries[0].type != FUND_TYPE:
        return None
    entry = entries[0]
    if len(entry.values) != 1 or not isinstance(entry.values[0].value, str):
        return None
    description, target, archived = (entry.meta.get(k) for k in (DESCRIPTION_KEY, TARGET_KEY, ARCHIVED_KEY))
    return FundDeclaration(
        name=entry.values[0].value,
        date=entry.date,
        description=description if isinstance(description, str) and description else None,
        target=(target.number, target.currency) if isinstance(target, bc_amount.Amount) else None,
        archived=archived if isinstance(archived, datetime.date) else None,
        kind=KIND_BUDGET if entry.meta.get(KIND_KEY) == KIND_BUDGET else "goal",
        muted=entry.meta.get(MUTED_KEY) is True,
    )


@dataclass(frozen=True)
class FundMove:
    """A `custom "fund-move"` directive's contents: an amount from one fund to another (either can
    be Unallocated)."""

    date: datetime.date
    from_fund: str
    to_fund: str
    number: Decimal
    currency: str
    note: str | None = None


def move_directive(m: FundMove, directive_id: str | None = None) -> Directive:
    """`2026-11-02 custom "fund-move" "Unallocated" "Wedding" 2500.00 USD`, with a `note`."""
    text = (
        f"{m.date.isoformat()} custom {_string(FUND_MOVE_TYPE)} {_string(m.from_fund)} {_string(m.to_fund)} "
        f"{decimal_text(m.number)} {m.currency}\n"
    )
    if m.note:
        text += f"  {NOTE_KEY}: {_string(one_line(m.note))}\n"
    return parse_one(text, directive_id)


def _move_of_entry(entry: data.Directive) -> FundMove | None:
    if not isinstance(entry, data.Custom) or entry.type != FUND_MOVE_TYPE:
        return None
    values = [v.value for v in entry.values]
    if len(values) != 3 or not isinstance(values[0], str) or not isinstance(values[1], str) or not isinstance(values[2], bc_amount.Amount):
        raise ParseFailure(['a fund move is "<from>" "<to>" <amount> <commodity>'])
    note = entry.meta.get(NOTE_KEY)
    return FundMove(
        date=entry.date,
        from_fund=values[0],
        to_fund=values[1],
        number=values[2].number,
        currency=values[2].currency,
        note=note if isinstance(note, str) and note else None,
    )


def move_of(text: str) -> FundMove | None:
    """A fund move's contents; None for any other directive."""
    entries, errors, _ = parser.parse_string(text)
    if errors or len(entries) != 1:
        return None
    return _move_of_entry(entries[0])


def balance_sheet_units(text: str, roots: set[str]) -> list[tuple[str, Decimal, str]] | None:
    """Each of a transaction's postings under `roots` (its asset and liability accounts): its
    account and the units it changes (a lone blank amount filled in, as booking would). None when
    one of them only full booking could say."""
    entries, errors, _ = parser.parse_string(text)
    if errors or len(entries) != 1 or not isinstance(entries[0], data.Transaction):
        return None
    entry = entries[0]
    found = []
    for p, amount in zip(entry.postings, _amounts(entry)):
        if p.account.split(":", 1)[0] not in roots:
            continue
        if amount is None:
            return None
        found.append((p.account, amount[0], amount[1]))
    return found


def with_split_funds(text: str, directive_id: str, rename: Callable[[str | None], str | None]) -> Directive:
    """A transaction with each split's `fund:` passed through `rename` (None: the key goes);
    everything else as it was."""
    entries, errors, _ = parser.parse_string(text)
    if errors or len(entries) != 1 or not isinstance(entries[0], data.Transaction):
        raise ParseFailure([f"directive {directive_id} isn't a transaction"])
    entry = entries[0]
    postings = []
    for p in entry.postings:
        meta = {k: v for k, v in (p.meta or {}).items() if k != FUND_KEY}
        fund = rename(fund_of_meta(p.meta))
        if fund:
            meta[FUND_KEY] = fund
        postings.append(p._replace(meta=meta or None))
    return to_directive(entry._replace(postings=postings), directive_id)


@dataclass(frozen=True)
class FundAccount:
    """A `custom "fund-account"` directive's contents: from `date`, `account` (and what's under
    it) belongs to `fund` (Unallocated: kept out of any). None: the account has none of its own
    from then on."""

    date: datetime.date
    account: str
    fund: str | None


def fund_account_directive(d: FundAccount, directive_id: str | None = None) -> Directive:
    """`2019-04-01 custom "fund-account" Assets:Retirement:Roth-IRA "Retirement"`."""
    return parse_one(
        f"{d.date.isoformat()} custom {_string(FUND_ACCOUNT_TYPE)} {d.account} {_string(d.fund or '')}\n", directive_id
    )


def fund_account_of(text: str) -> FundAccount | None:
    """A belongs-to directive's contents; None for any other directive."""
    entries, errors, _ = parser.parse_string(text)
    if errors or len(entries) != 1 or not isinstance(entries[0], data.Custom) or entries[0].type != FUND_ACCOUNT_TYPE:
        return None
    values = entries[0].values
    if len(values) != 2 or values[0].dtype != bc_account.TYPE or not isinstance(values[1].value, str):
        return None
    return FundAccount(date=entries[0].date, account=values[0].value, fund=values[1].value or None)


@dataclass(frozen=True)
class FundBudget:
    """A `custom "fund-budget"` directive's contents: from `date`, the budget `fund` takes
    `number` each period of `every` `unit`s (counted from `date`), with an optional `target` (the
    marker short of it). What's left at a period's end stays (`rollover`) or goes to `leftover`
    (None: Unallocated). Rolling over, each period's refill is the full amount, or (`top_up`)
    only what tops it up to the amount. 0 ends its refills."""

    date: datetime.date
    fund: str
    unit: str
    every: int
    number: Decimal
    currency: str
    target: Decimal | None = None
    rollover: bool = False
    leftover: str | None = None
    top_up: bool = False


# Fava's period words, as (unit, how many of it).
PERIOD_WORDS = {
    "daily": ("day", 1),
    "weekly": ("week", 1),
    "monthly": ("month", 1),
    "quarterly": ("month", 3),
    "yearly": ("year", 1),
}
UNIT_WORDS = {"day": "daily", "week": "weekly", "month": "monthly", "year": "yearly"}


def period_text(unit: str, every: int) -> tuple[str, int]:
    """A period as Fava writes it: its word and how many of it ("quarterly" for 3 months)."""
    if unit == "month" and every % 3 == 0:
        return "quarterly", every // 3
    return UNIT_WORDS[unit], every


def fund_budget_directive(b: FundBudget, directive_id: str | None = None) -> Directive:
    """`2026-11-01 custom "fund-budget" "Baby" "monthly" 1000.00 USD`, with `every`, `target`,
    `rollover` (with `refill: "top-up"`) and `leftover` as its metadata."""
    word, count = period_text(b.unit, b.every)
    text = (
        f"{b.date.isoformat()} custom {_string(FUND_BUDGET_TYPE)} {_string(b.fund)} {_string(word)} "
        f"{decimal_text(b.number)} {b.currency}\n"
    )
    if count > 1:
        text += f"  {EVERY_KEY}: {count}\n"
    if b.target is not None:
        text += f"  {TARGET_KEY}: {decimal_text(b.target)} {b.currency}\n"
    if b.rollover:
        text += f"  {ROLLOVER_KEY}: TRUE\n"
        if b.top_up:
            text += f"  {REFILL_KEY}: {_string(TOP_UP)}\n"
    elif b.leftover:
        text += f"  {LEFTOVER_KEY}: {_string(b.leftover)}\n"
    return parse_one(text, directive_id)


def fund_budget_of(text: str) -> FundBudget | None:
    """A budget version's contents; None for any other directive (or one that can't be read)."""
    entries, errors, _ = parser.parse_string(text)
    if errors or len(entries) != 1 or not isinstance(entries[0], data.Custom) or entries[0].type != FUND_BUDGET_TYPE:
        return None
    entry = entries[0]
    values = [v.value for v in entry.values]
    if len(values) != 3 or not isinstance(values[0], str) or values[1] not in PERIOD_WORDS:
        return None
    if not isinstance(values[2], bc_amount.Amount):
        return None
    unit, count = PERIOD_WORDS[values[1]]
    every = entry.meta.get(EVERY_KEY, 1)
    target = entry.meta.get(TARGET_KEY)
    leftover = entry.meta.get(LEFTOVER_KEY)
    return FundBudget(
        date=entry.date,
        fund=values[0],
        unit=unit,
        every=count * int(every),
        number=values[2].number,
        currency=values[2].currency,
        target=target.number if isinstance(target, bc_amount.Amount) and target.currency == values[2].currency else None,
        rollover=entry.meta.get(ROLLOVER_KEY) is True,
        leftover=leftover if isinstance(leftover, str) and leftover else None,
        top_up=entry.meta.get(ROLLOVER_KEY) is True and entry.meta.get(REFILL_KEY) == TOP_UP,
    )


def balance_sheet_weights(text: str, roots: set[str]) -> list[tuple[Decimal, str]] | None:
    """What each of a transaction's postings under `roots` (its asset and liability accounts)
    weighs, as booking would (units, or units times a cost or price; a blank amount as booking
    fills it). None when only full booking could say."""
    entries, errors, _ = parser.parse_string(text)
    if errors or len(entries) != 1 or not isinstance(entries[0], data.Transaction):
        return None
    entry = entries[0]
    filled = _amounts(entry)
    weights = []
    for p, amount in zip(entry.postings, filled):
        if p.account.split(":", 1)[0] not in roots:
            continue
        explicit = not (p.units is MISSING or p.units.number is MISSING or p.units.currency is MISSING)
        weight = _weight(p) if explicit else (amount if p.cost is None and p.price is None else None)
        if weight is None:
            return None
        weights.append(weight)
    return weights

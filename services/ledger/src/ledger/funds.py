"""Funds (Budgets and goals): what money is for, as a ledger of its own beside the accounts (where
it is). `fundbook` works out what everything does to them; this is what the API reads and writes.

- **A fund is a `custom "fund"` directive:** a budget (`kind: "budget"`: for spending, it refills)
  or a goal (for saving), with a `description`, a goal's `target` (shown as progress), `muted`
  (works, but kept out of the way) and the date it was `archived`.
- **A budget's amount** is a dated `custom "fund-budget"` version: per period, what's left at a
  period's end staying or going elsewhere.
- **Accounts belong to funds** (`custom "fund-account"`, dated): budgets own expense accounts,
  goals any other; Unallocated keeps an account out of any.
- **Unallocated** is net worth less every fund: never written, only worked out. It says where it
  sits: the accounts no fund owns, less what funds hold beyond their own accounts.
- **Renaming** rewrites the fund's directive, every split naming it, its moves, links and
  budget versions, in one write. **Archiving** moves what's left (to Unallocated or another fund)
  that day, ends a budget's refills, and takes it out of the pickers; its history stays.
  **Deleting** takes every mention of it: its links and budget versions go, its moves with
  Unallocated go and its moves with other funds keep their side, splits lose its `fund:`, and
  budgets leave to Unallocated what they left to it. What it held is Unallocated's.
- Setting funds up is a manager's; naming funds on transactions and moving money, anyone who
  can write.
"""

from __future__ import annotations

import dataclasses
import datetime
from collections import defaultdict
from decimal import Decimal

from . import chart, engine, fundbook, investments, models
from .fundbook import UNALLOCATED, FundRefused
from .service import Ledger, NotFound


CENT = Decimal("0.01")


def _amount(number: Decimal, currency: str) -> models.Amount:
    return models.Amount(number=engine.decimal_text(number), currency=currency)


def _find(ledger: Ledger, book_id: str, name: str) -> tuple[str, engine.FundDeclaration]:
    """A declared fund's directive ID and declaration, by name (any case)."""
    found = fundbook.Book.load(ledger, book_id).declared.get(" ".join(name.split()).casefold())
    if found is None:
        raise NotFound(name)
    return found


def _check_target(ledger: Ledger, book_id: str, target: models.Amount | None) -> tuple[Decimal, str] | None:
    if target is None:
        return None
    currency = investments.operating_currency(ledger._header(book_id))
    if target.currency != currency:
        raise FundRefused(f"a target is in {currency}")
    number = Decimal(target.number)
    if number <= 0:
        raise FundRefused("a target is more than 0")
    return number, currency


def _plain(number: Decimal) -> Decimal:
    """A share amount as plainly as it's held: 10.000 is 10, 20.4810 is 20.481."""
    return number.quantize(Decimal(1)) if number == number.to_integral() else number.normalize()


def _holding(number: Decimal, currency: str, target: str, known) -> models.FundHolding:
    found = investments.rate(currency, target, known)
    return models.FundHolding(
        amount=_amount(number if currency == target else _plain(number), currency),
        value=_amount((number * found[0]).quantize(Decimal("0.01")), target) if found else None,
        price=_amount(found[0], target) if found and currency != target else None,
        price_date=found[1] if found else None,
    )


def _holdings(held: dict[str, Decimal], target: str, known) -> list[models.FundHolding]:
    """Holdings, the operating currency first, then A–Z."""
    order = sorted((c for c, n in held.items() if n != 0), key=lambda c: (c != target, c))
    return [_holding(held[c], c, target, known) for c in order]


def _value(holdings: list[models.FundHolding]) -> Decimal:
    return sum((Decimal(h.value.number) for h in holdings if h.value), Decimal(0)).quantize(Decimal("0.01"))


def _link_model(link_id: str, d: engine.FundAccount, updated_at: str) -> models.FundAccount:
    return models.FundAccount(id=link_id, account=d.account, fund=d.fund, date=d.date, updated_at=updated_at)


def budget_model(version_id: str, b: engine.FundBudget, updated_at: str) -> models.FundBudgetVersion:
    return models.FundBudgetVersion(
        id=version_id,
        fund=b.fund,
        start=b.date,
        amount=_amount(b.number, b.currency),
        every=b.every,
        unit=b.unit,
        target=_amount(b.target, b.currency) if b.target is not None else None,
        rollover=b.rollover,
        leftover=None if b.rollover else b.leftover,
        top_up=b.rollover and b.top_up,
        updated_at=updated_at,
    )


def timeline(
    ledger: Ledger, book_id: str, on: datetime.date, book: fundbook.Book | None = None, *, later: bool = True
) -> fundbook.Timeline:
    """Every fund as of `on`: transactions and moves whatever their dates (as balances count
    them; with `later` False, only those up to `on`), what's worked out (refills, covers,
    leftovers) up to `on`."""
    if book is None:
        return fundbook.timeline_of(ledger, book_id, on, later=later)
    return fundbook.Timeline(book, book.transactions(ledger.store, book_id), on, later=later)


def _history_count(found: fundbook.Timeline, name: str) -> int:
    return sum(1 for e in found.of(name) if e.kind in ("transaction", "move", "joined"))


def listing(ledger: Ledger, book_id: str, on: datetime.date | None = None) -> models.Funds:
    """Every fund (declared ones, and any only used, as in an imported book), with what it holds
    and its value; net worth, Unallocated and where it sits. Values at `on`'s prices (today's by
    default)."""
    on = on or datetime.date.today()
    header = ledger._header(book_id)
    currency = investments.operating_currency(header)
    known = investments.prices(ledger, book_id, on)
    book, _ = fundbook.loaded(ledger, book_id)
    found = timeline(ledger, book_id, on)
    linked = book.owners.linked(on)

    funds = []
    names = {k for k in found.names if k != UNALLOCATED.casefold()}
    for key in sorted({*book.declared, *names}):
        directive_id, decl = book.declared.get(key, (None, None))
        name = decl.name if decl else found.names[key]
        holdings = _holdings(found.held(name), currency, known)
        version = book.budget_in_force(name, on) if decl and decl.kind == engine.KIND_BUDGET else None
        funds.append(
            models.Fund(
                name=name,
                kind=decl.kind if decl else "goal",
                description=decl.description if decl else None,
                target=_amount(*decl.target) if decl and decl.target else None,
                muted=decl.muted if decl else False,
                created=decl.date if decl else None,
                archived=decl.archived if decl else None,
                holdings=holdings,
                value=_amount(_value(holdings), currency),
                unpriced=[h.amount.currency for h in holdings if h.value is None],
                accounts=sorted(a for a, f in linked.items() if f.casefold() == key),
                budget=budget_model(version[0], version[1], book.versions.get(version[0], ""))
                if version and version[1].number > 0
                else None,
                entries=_history_count(found, name),
                updated_at=book.versions.get(directive_id) if directive_id else None,
            )
        )
    funds.sort(key=lambda f: (f.archived is not None, f.name.casefold()))

    tree = chart.tree(ledger, book_id, on)
    tops = [a for a in tree if ":" not in a.name and a.type in fundbook.BALANCE_SHEET]
    net_worth = sum((Decimal(a.value.number) for a in tops), Decimal(0))
    in_funds = sum((Decimal(f.value.number) for f in funds), Decimal(0))
    accounts_hold: dict[str, Decimal] = defaultdict(Decimal)
    for a in tops:
        for amount in a.total:
            accounts_hold[amount.currency] += Decimal(amount.number)
    for (_, c), n in found.balances.items():
        accounts_hold[c] -= n
    unallocated = net_worth - in_funds
    pooled = _pooled(book, tree, on)
    pooled_value = sum((Decimal(p.value.number) for p in pooled), Decimal(0))
    return models.Funds(
        on=on,
        currency=currency,
        net_worth=_amount(net_worth, currency),
        unallocated=_amount(unallocated, currency),
        unpriced=sorted({u for a in tops for u in a.unpriced}),
        unallocated_holdings=_holdings(accounts_hold, currency, known),
        pooled=pooled,
        set_aside=_amount(pooled_value - unallocated, currency),
        funds=funds,
        owners=[_link_model(i, d, book.versions.get(i, "")) for i, d in book.owners.entries],
        budgets=[
            budget_model(i, b, book.versions.get(i, ""))
            for key in sorted(book.budgets)
            for i, b in book.budgets[key]
        ],
    )


def _pooled(book: fundbook.Book, tree: list[models.TreeAccount], on: datetime.date) -> list[models.PooledAccount]:
    """The accounts no fund owns, the top-most of each pooled subtree below the roots, valued."""

    def owned(name: str) -> bool:
        found = book.owner(name, on)
        return found is not None and found != UNALLOCATED

    names = [a.name for a in tree if a.type in fundbook.BALANCE_SHEET]
    holds_owned = {n for n in names if owned(n)}
    for n in list(holds_owned):
        for p in fundbook.parents(n)[1:]:
            holds_owned.add(p)
    out = []
    for a in tree:
        if a.type not in fundbook.BALANCE_SHEET or ":" not in a.name or a.name in holds_owned:
            continue
        parent = a.name.rsplit(":", 1)[0]
        if ":" in parent and parent not in holds_owned:
            continue  # its parent is pooled, and listed instead
        if Decimal(a.value.number) != 0:
            out.append(models.PooledAccount(account=a.name, value=a.value))
    return out


def get(ledger: Ledger, book_id: str, name: str) -> models.Fund:
    key = " ".join(name.split()).casefold()
    found = next((f for f in listing(ledger, book_id).funds if f.name.casefold() == key), None)
    if found is None:
        raise NotFound(name)
    return found


def create(ledger: Ledger, book_id: str, f: models.FundIn) -> models.Fund:
    name = fundbook.valid_name(f.name)
    taken = fundbook.Book.load(ledger, book_id).declared.get(name.casefold())
    if taken:
        raise FundRefused(f"there's a fund called {taken[1].name} already")
    if f.kind == "budget" and f.target is not None:
        raise FundRefused("a budget's target is on its amount (its budget), not the fund")
    decl = engine.FundDeclaration(
        name=name,
        date=datetime.date.today(),
        description=(f.description or "").strip() or None,
        target=_check_target(ledger, book_id, f.target),
        kind=f.kind,
        muted=f.muted,
    )
    ledger._insert(book_id, engine.fund_directive(decl))
    return get(ledger, book_id, name)


def patch(ledger: Ledger, book_id: str, name: str, p: models.FundPatch) -> models.Fund:
    """Change a fund's description, target or muting (only those given; null clears one)."""
    directive_id, decl = _find(ledger, book_id, name)
    changes = p.model_dump(exclude_unset=True, exclude={"updated_at"})
    if "description" in changes:
        decl = dataclasses.replace(decl, description=(p.description or "").strip() or None)
    if "target" in changes:
        if decl.kind == engine.KIND_BUDGET and p.target is not None:
            raise FundRefused("a budget's target is on its amount (its budget), not the fund")
        decl = dataclasses.replace(decl, target=_check_target(ledger, book_id, p.target))
    if "muted" in changes and p.muted is not None:
        decl = dataclasses.replace(decl, muted=p.muted)
    ledger._put(book_id, engine.fund_directive(decl, directive_id), p.updated_at)
    return get(ledger, book_id, decl.name)


def rename(ledger: Ledger, book_id: str, name: str, r: models.FundRename) -> models.Fund:
    """Rename a fund everywhere it's named, history included, in one write."""
    book = fundbook.Book.load(ledger, book_id)
    found = book.declared.get(" ".join(name.split()).casefold())
    if found is None:
        raise NotFound(name)
    directive_id, decl = found
    to = fundbook.valid_name(r.to)
    taken = book.declared.get(to.casefold())
    if taken and to.casefold() != decl.name.casefold():
        raise FundRefused(f"there's a fund called {taken[1].name} already")
    old = decl.name.casefold()

    def same(fund: str | None) -> bool:
        return fund is not None and " ".join(fund.split()).casefold() == old

    with ledger.store.transaction():
        ledger.store.check_version(book_id, directive_id, r.updated_at)
        directives = [engine.fund_directive(dataclasses.replace(decl, name=to), directive_id)]
        for row in ledger.store.fund_users(book_id, decl.name):
            directives.append(engine.with_split_funds(row.text, row.id, lambda f: to if same(f) else f))
        for move_id, _, m, _ in book.moves:
            if same(m.from_fund) or same(m.to_fund):
                moved = dataclasses.replace(
                    m, from_fund=to if same(m.from_fund) else m.from_fund, to_fund=to if same(m.to_fund) else m.to_fund
                )
                directives.append(engine.move_directive(moved, move_id))
        for link_id, d in book.owners.entries:
            if same(d.fund):
                directives.append(engine.fund_account_directive(dataclasses.replace(d, fund=to), link_id))
        for history in book.budgets.values():
            for version_id, b in history:
                if same(b.fund) or same(b.leftover):
                    changed = dataclasses.replace(
                        b, fund=to if same(b.fund) else b.fund, leftover=to if same(b.leftover) else b.leftover
                    )
                    directives.append(engine.fund_budget_directive(changed, version_id))
        ledger.store.put(book_id, directives)
    return get(ledger, book_id, to)


def _other_side(book: fundbook.Book, name: str, keep: str | None = None) -> str:
    """A move's other side, as it's kept: Unallocated, or an active fund (an archived one only if
    it's `keep`, the side the move already had)."""
    clean = " ".join(name.split())
    if clean.casefold() == UNALLOCATED.casefold():
        return UNALLOCATED
    decl = book.decl(clean)
    if decl is None:
        raise FundRefused(f"there's no fund called {clean}")
    if decl.archived and decl.name != keep:
        raise FundRefused(f"{decl.name} is archived")
    return decl.name


def archive(ledger: Ledger, book_id: str, name: str, a: models.FundArchive) -> models.Fund:
    """Archive a fund on a day (today by default), no earlier than its last entry: what's left in
    it moves to `a.to` (Unallocated, or an active fund) that day, a budget's refills end, and it
    leaves the pickers."""
    book = fundbook.Book.load(ledger, book_id)
    found = book.declared.get(" ".join(name.split()).casefold())
    if found is None:
        raise NotFound(name)
    directive_id, decl = found
    if decl.archived:
        raise FundRefused(f"{decl.name} is archived already")
    day = a.date or datetime.date.today()
    used = sorted(acct for acct, f in book.owners.linked(datetime.date.today()).items() if f.casefold() == decl.name.casefold())
    if used:
        raise FundRefused(f"{', '.join(used)} belong{'s' if len(used) == 1 else ''} to {decl.name}: give them another fund, or none, first")
    to = _other_side(book, a.to)
    if to == decl.name:
        raise FundRefused("what's left has to go to another fund, or Unallocated")
    archived = dataclasses.replace(decl, archived=day)
    as_archived = dataclasses.replace(book, declared={**book.declared, decl.name.casefold(): (directive_id, archived)})
    whole = fundbook.Timeline(as_archived, book.transactions(ledger.store, book_id), max(day, datetime.date.today()), later=True)
    mine = [e for e in whole.of(decl.name) if e.kind in ("transaction", "move", "joined")]
    last = max((e.date for e in mine), default=None)
    if last and last > day:
        raise FundRefused(f"{decl.name} has entries up to {last.isoformat()}: archive it then or later")
    left: dict[str, Decimal] = defaultdict(Decimal)
    for e in whole.of(decl.name):
        if e.date <= day:
            left[e.currency] += e.number
    directives = []
    for currency, number in sorted(left.items()):
        if number > 0:
            directives.append(engine.move_directive(engine.FundMove(day, decl.name, to, number, currency, "Archived")))
        elif number < 0:
            directives.append(engine.move_directive(engine.FundMove(day, to, decl.name, -number, currency, "Archived")))
    directives.append(engine.fund_directive(archived, directive_id))
    with ledger.store.transaction():
        ledger.store.check_version(book_id, directive_id, a.updated_at)
        ledger.store.put(book_id, directives)
    return get(ledger, book_id, decl.name)


def unarchive(ledger: Ledger, book_id: str, name: str, v: models.FundVersion) -> models.Fund:
    directive_id, decl = _find(ledger, book_id, name)
    ledger._put(book_id, engine.fund_directive(dataclasses.replace(decl, archived=None), directive_id), v.updated_at)
    return get(ledger, book_id, decl.name)


def delete(ledger: Ledger, book_id: str, name: str, updated_at: str) -> None:
    """Delete a fund and every mention of it, in one write: its declaration and budget versions,
    the links of accounts belonging to it, and its moves with Unallocated go; a move with another
    fund keeps that fund's side, its own side Unallocated's; splits naming it lose their `fund:`;
    a budget leaving what's left to it leaves it to Unallocated. What it held is Unallocated's.
    Transactions are otherwise as they were: amounts, accounts and reconciliation marks."""
    book = fundbook.Book.load(ledger, book_id)
    found = book.declared.get(" ".join(name.split()).casefold())
    if found is None:
        raise NotFound(name)
    directive_id, decl = found
    old = decl.name.casefold()

    def same(fund: str | None) -> bool:
        return fund is not None and " ".join(fund.split()).casefold() == old

    gone = [directive_id, *(i for i, _ in book.budgets.get(old, ()))]
    directives = []
    for row in ledger.store.fund_users(book_id, decl.name):
        directives.append(engine.with_split_funds(row.text, row.id, lambda f: None if same(f) else f))
    for move_id, _, m, _ in book.moves:
        if not (same(m.from_fund) or same(m.to_fund)):
            continue
        moved = dataclasses.replace(
            m,
            from_fund=UNALLOCATED if same(m.from_fund) else m.from_fund,
            to_fund=UNALLOCATED if same(m.to_fund) else m.to_fund,
        )
        if moved.from_fund.casefold() == moved.to_fund.casefold():
            gone.append(move_id)
        else:
            directives.append(engine.move_directive(moved, move_id))
    gone += [link_id for link_id, d in book.owners.entries if same(d.fund)]
    for key, history in book.budgets.items():
        if key == old:
            continue
        for version_id, b in history:
            if same(b.leftover):
                directives.append(engine.fund_budget_directive(dataclasses.replace(b, leftover=None), version_id))
    with ledger.store.transaction():
        ledger.store.check_version(book_id, directive_id, updated_at)
        if directives:
            ledger.store.put(book_id, directives)
        ledger.store.delete(book_id, gone)


def history(ledger: Ledger, book_id: str, name: str) -> models.FundHistory:
    """A fund and its history, newest first, with a running balance per commodity: what its
    transactions did, its moves, refills, covers, what was left at a period's end, and accounts
    joining or leaving it."""
    fund = get(ledger, book_id, name)
    found = timeline(ledger, book_id, datetime.date.today())
    merged: list[list] = []
    for e in found.of(fund.name):
        last = merged[-1] if merged else None
        if (
            last is not None
            and e.kind == "transaction"
            and last[0].kind == "transaction"
            and last[0].txn is e.txn
            and last[0].currency == e.currency
        ):
            last[1] += e.number
            if abs(e.number) > abs(last[2]):
                last[0], last[2] = e, e.number
            continue
        merged.append([e, e.number, e.number])
    running: dict[str, Decimal] = defaultdict(Decimal)
    entries = []
    for e, number, _ in merged:
        if number == 0:
            continue
        running[e.currency] += number
        move = e.move[1] if e.move else None
        entries.append(
            models.FundEntry(
                id=e.txn.id if e.txn else (e.move[0] if e.move else None),
                kind=e.kind,
                reads=e.reads,
                date=e.date,
                flag=e.txn.flag if e.txn else None,
                payee=e.txn.payee if e.txn else None,
                narration=e.txn.narration if e.txn else None,
                amount=_amount(number, e.currency),
                balance=_amount(running[e.currency], e.currency),
                other=e.other,
                note=move.note if move else None,
                updated_at=e.txn.updated_at if e.txn else (e.move[2] if e.move else None),
            )
        )
    entries.reverse()
    return models.FundHistory(fund=fund, entries=entries)


def short(ledger: Ledger, book_id: str) -> list[models.ShortTransaction]:
    """Transactions that take a share a fund doesn't have, in the order they were added."""
    found = [
        models.ShortTransaction(
            id=t.id,
            date=t.date,
            flag=t.flag,
            payee=t.payee,
            narration=t.narration,
            added=t.created_at,
            updated_at=t.updated_at,
            takes=[models.ShortTake(fund=f, amount=_amount(n, c), holding=_amount(h, c)) for f, c, n, h in taken],
        )
        for t, taken in fundbook.short(ledger, book_id)
    ]
    return sorted(found, key=lambda s: s.added)


def covers(ledger: Ledger, book_id: str, since: datetime.date | None = None) -> list[models.Cover]:
    """Each day a budget (or a goal, before it was created) would have ended below zero, and what
    covered it: Unallocated, moves in that day, or both. Oldest first."""
    found = timeline(ledger, book_id, datetime.date.today())
    op = found.book.operating
    return [
        models.Cover(
            fund=c.fund,
            date=c.date,
            short=_amount(c.short, op),
            unallocated=_amount(c.unallocated, op),
            moves=[_move_model(*m) for m in c.moves],
        )
        for c in found.coverings
        if since is None or c.date >= since
    ]


def overspent(ledger: Ledger, book_id: str, since: datetime.date | None = None) -> list[models.Overspent]:
    """What left a goal worth less than nothing, while it still was at that day's end, valued at
    that day's prices (so prices moving later never make or clear one), oldest first: every
    transaction or move that did, though it was below zero already."""
    found = timeline(ledger, book_id, datetime.date.today())
    op = found.book.operating
    known: dict[datetime.date, investments.Prices] = {}
    out: list[models.Overspent] = []
    for o in found.overspends:
        if since is not None and o.date < since:
            continue
        if any(c != op for held in (o.held, *(h for _, h in o.by)) for c in held) and o.date not in known:
            known[o.date] = investments.prices(ledger, book_id, o.date)
        prices = known.get(o.date, {})
        if _value(_holdings(o.held, op, prices)) >= 0:
            continue
        for by, after in o.by:
            value = _value(_holdings(after, op, prices))
            if value >= 0:
                continue
            if isinstance(by, fundbook.Txn):
                takes = [
                    _amount(-n, c)
                    for (f, c), n in sorted(fundbook.net(found.effects.get(by.id, [])).items())
                    if f.casefold() == o.fund.casefold() and n < 0
                ]
                out.append(
                    models.Overspent(
                        fund=o.fund,
                        date=o.date,
                        transaction_id=by.id,
                        payee=by.payee,
                        narration=by.narration,
                        takes=takes,
                        value=_amount(value, op),
                    )
                )
            else:
                move_id, m, _ = by
                out.append(
                    models.Overspent(
                        fund=o.fund,
                        date=o.date,
                        move_id=move_id,
                        to_fund=found.book.name(m.to_fund),
                        takes=[_amount(m.number, m.currency)],
                        value=_amount(value, op),
                    )
                )
    return out


# Moves


def _move(ledger: Ledger, book_id: str, move_id: str) -> tuple[engine.FundMove, str]:
    row = ledger.get(book_id, move_id)
    move = engine.move_of(row.text) if row.kind == "custom" else None
    if move is None:
        raise NotFound(move_id)
    return move, row.updated_at


def _move_model(move_id: str, m: engine.FundMove, updated_at: str) -> models.FundMove:
    return models.FundMove(
        id=move_id,
        date=m.date,
        from_fund=m.from_fund,
        to_fund=m.to_fund,
        amount=_amount(m.number, m.currency),
        note=m.note,
        updated_at=updated_at,
    )


def _checked(ledger: Ledger, book_id: str, m: engine.FundMove, before: engine.FundMove | None = None) -> engine.FundMove:
    book = fundbook.Book.load(ledger, book_id)
    from_fund = _other_side(book, m.from_fund, before.from_fund if before else None)
    to_fund = _other_side(book, m.to_fund, before.to_fund if before else None)
    if from_fund == to_fund:
        raise FundRefused("a move goes from one fund to another")
    if m.number <= 0:
        raise FundRefused("a move's amount is more than 0")
    if m.currency not in _commodities(ledger, book_id):
        raise FundRefused(f"the book holds no {m.currency}")
    for side in (from_fund, to_fund):
        decl = book.decl(side)
        if decl and decl.kind == engine.KIND_BUDGET and m.currency != book.operating:
            raise FundRefused(f"{decl.name} is a budget: it holds {book.operating} only")
    return dataclasses.replace(m, from_fund=from_fund, to_fund=to_fund, note=(m.note or "").strip() or None)


def _commodities(ledger: Ledger, book_id: str) -> set[str]:
    """What a move can be in: the operating currency, and any commodity the book declares or its
    accounts have held."""
    header = ledger._header(book_id)
    roots = {root for root, type_ in engine.root_types(header).items() if type_ in fundbook.BALANCE_SHEET}
    held = ledger.store.balance_sheet_totals(book_id, roots)
    return {investments.operating_currency(header), *held, *investments.commodities(ledger, book_id)}


def _check_shares(ledger: Ledger, book_id: str, add: list[engine.FundMove], remove: list[engine.FundMove] = ()) -> None:
    """Refuse moves (and changes to them) that would leave a fund below zero in a share."""
    operating = investments.operating_currency(ledger._header(book_id))
    delta: dict[tuple[str, str], Decimal] = defaultdict(Decimal)
    for sign, moves in ((1, add), (-1, remove)):
        for m in moves:
            if m.currency == operating:
                continue
            delta[(m.from_fund.casefold(), m.currency)] -= sign * m.number
            delta[(m.to_fund.casefold(), m.currency)] += sign * m.number
    if not any(v < 0 for v in delta.values()):
        return
    held = fundbook.share_holdings(ledger, book_id)
    for (fund, currency), d in delta.items():
        have = held.get((fund, currency), Decimal(0))
        if d < 0 and have + d < 0:
            name = next((m.from_fund for m in add if m.from_fund.casefold() == fund), None) or next(
                (m.to_fund for m in remove if m.to_fund.casefold() == fund), fund
            )
            raise FundRefused(
                f"{name} has {fundbook.amount_text(have, currency, operating)}, not "
                f"{fundbook.amount_text(-d, currency, operating)}"
            )


def create_move(ledger: Ledger, book_id: str, m: models.FundMoveIn) -> models.FundMove:
    return create_moves(ledger, book_id, models.FundMovesIn(moves=[m]))[0]


def create_moves(ledger: Ledger, book_id: str, batch: models.FundMovesIn) -> list[models.FundMove]:
    """Several moves in one write: all of them, or none."""
    moves = [
        _checked(
            ledger,
            book_id,
            engine.FundMove(m.date, m.from_fund, m.to_fund, Decimal(m.amount.number), m.amount.currency, m.note),
        )
        for m in batch.moves
    ]
    _check_shares(ledger, book_id, moves)
    directives = [engine.move_directive(move) for move in moves]
    with ledger.store.transaction():
        ledger.store.put(book_id, directives)
    return [_move_model(d.id, move, ledger.get(book_id, d.id).updated_at) for d, move in zip(directives, moves)]


def patch_move(ledger: Ledger, book_id: str, move_id: str, p: models.FundMovePatch) -> models.FundMove:
    before, _ = _move(ledger, book_id, move_id)
    changes = p.model_dump(exclude_unset=True, exclude={"updated_at"})
    move = dataclasses.replace(
        before,
        date=p.date if "date" in changes and p.date else before.date,
        from_fund=p.from_fund if "from_fund" in changes and p.from_fund else before.from_fund,
        to_fund=p.to_fund if "to_fund" in changes and p.to_fund else before.to_fund,
        number=Decimal(p.amount.number) if "amount" in changes and p.amount else before.number,
        currency=p.amount.currency if "amount" in changes and p.amount else before.currency,
        note=p.note if "note" in changes else before.note,
    )
    move = _checked(ledger, book_id, move, before)
    _check_shares(ledger, book_id, [move], [before])
    ledger._put(book_id, engine.move_directive(move, move_id), p.updated_at)
    return _move_model(move_id, move, ledger.get(book_id, move_id).updated_at)


def delete_move(ledger: Ledger, book_id: str, move_id: str, updated_at: str) -> None:
    move, _ = _move(ledger, book_id, move_id)
    _check_shares(ledger, book_id, [], [move])
    ledger.delete(book_id, move_id, expected=updated_at)


# Belongs to


def _link(ledger: Ledger, book_id: str, link_id: str) -> tuple[engine.FundAccount, str]:
    row = ledger.get(book_id, link_id)
    d = engine.fund_account_of(row.text) if row.kind == "custom" else None
    if d is None:
        raise NotFound(link_id)
    return d, row.updated_at


def _link_checked(ledger: Ledger, book_id: str, d: engine.FundAccount) -> engine.FundAccount:
    """A belongs-to as it's kept: an account below its root, and a fund named as it is (none,
    Unallocated, or an active one): a budget for an expense account, a goal for any other."""
    book = fundbook.Book.load(ledger, book_id)
    if not any(a.name == d.account for a in ledger.accounts(book_id)) or ":" not in d.account:
        raise FundRefused(f"there's no account called {d.account}")
    type_ = book.type_of(d.account)
    if type_ == "equity" or type_ is None:
        raise FundRefused("an equity account doesn't belong to a fund")
    fund = d.fund and " ".join(d.fund.split())
    if not fund:
        return dataclasses.replace(d, fund=None)
    if fund.casefold() == UNALLOCATED.casefold():
        return dataclasses.replace(d, fund=UNALLOCATED)
    decl = book.decl(fund)
    if decl is None:
        raise FundRefused(f"there's no fund called {fund}")
    if decl.archived:
        raise FundRefused(f"{decl.name} is archived")
    if type_ == "expense" and decl.kind != engine.KIND_BUDGET:
        raise FundRefused(f"{decl.name} is a goal: an expense account belongs to a budget")
    if type_ != "expense" and decl.kind == engine.KIND_BUDGET:
        raise FundRefused(f"{decl.name} is a budget: only an expense account belongs to one")
    return dataclasses.replace(d, fund=decl.name)


def _link_effect(
    ledger: Ledger, book_id: str, link_id: str | None, d: engine.FundAccount | None
) -> models.FundAccountEffect:
    """What changing the book's links this way does to each fund today, and why it can't be saved,
    if it can't (it would leave a fund below zero in a share)."""
    today = datetime.date.today()
    book = fundbook.Book.load(ledger, book_id)
    changed = fundbook.with_owners(book, book.owners.replaced(link_id, d))
    txns = book.transactions(ledger.store, book_id)
    now = fundbook.Timeline(book, txns, today, later=True)
    before = now.balances
    after = fundbook.Timeline(changed, txns, today, later=True).balances
    delta: dict[str, dict[str, Decimal]] = defaultdict(lambda: defaultdict(Decimal))
    names: dict[str, str] = {}
    for key in {*before, *after}:
        diff = after.get(key, Decimal(0)) - before.get(key, Decimal(0))
        if diff:
            delta[key[0]][key[1]] += diff
            names[key[0]] = book.name(key[0])
    unallocated: dict[str, Decimal] = defaultdict(Decimal)
    for amounts in delta.values():
        for c, n in amounts.items():
            unallocated[c] -= n
    known = investments.prices(ledger, book_id, today)
    operating = book.operating
    changes = []
    for key, amounts in [*sorted(delta.items()), (UNALLOCATED.casefold(), unallocated)]:
        holdings = _holdings(amounts, operating, known)
        if holdings:
            changes.append(
                models.FundChange(
                    fund=names.get(key, UNALLOCATED),
                    amounts=[h.amount for h in holdings],
                    value=_amount(_value(holdings), operating),
                )
            )
    problem = None
    held = fundbook.share_holdings(ledger, book_id, timeline=now) if any(
        c != operating for amounts in delta.values() for c in amounts
    ) else {}
    for key, amounts in [*delta.items(), (UNALLOCATED.casefold(), unallocated)]:
        for c, n in amounts.items():
            have = held.get((key, c), Decimal(0))
            if c != operating and n < 0 and have + n < 0:
                problem = f"it would leave {names.get(key, UNALLOCATED)} at {fundbook.amount_text(have + n, c, operating)}"
    return models.FundAccountEffect(changes=changes, problem=problem)


def preview_link(ledger: Ledger, book_id: str, p: models.FundAccountPreview) -> models.FundAccountEffect:
    d = None if p.delete else _link_checked(ledger, book_id, engine.FundAccount(p.date, p.account, p.fund))
    return _link_effect(ledger, book_id, p.id, d)


def create_link(ledger: Ledger, book_id: str, d: models.FundAccountIn) -> models.FundAccount:
    made = _link_checked(ledger, book_id, engine.FundAccount(d.date, d.account, d.fund))
    effect = _link_effect(ledger, book_id, None, made)
    if effect.problem:
        raise FundRefused(effect.problem)
    directive = ledger._insert(book_id, engine.fund_account_directive(made))
    return _link_model(directive.id, made, ledger.get(book_id, directive.id).updated_at)


def patch_link(ledger: Ledger, book_id: str, link_id: str, p: models.FundAccountPatch) -> models.FundAccount:
    before, _ = _link(ledger, book_id, link_id)
    changes = p.model_dump(exclude_unset=True, exclude={"updated_at"})
    d = _link_checked(
        ledger,
        book_id,
        dataclasses.replace(
            before,
            fund=p.fund if "fund" in changes else before.fund,
            date=p.date if "date" in changes and p.date else before.date,
        ),
    )
    effect = _link_effect(ledger, book_id, link_id, d)
    if effect.problem:
        raise FundRefused(effect.problem)
    ledger._put(book_id, engine.fund_account_directive(d, link_id), p.updated_at)
    return _link_model(link_id, d, ledger.get(book_id, link_id).updated_at)


def delete_link(ledger: Ledger, book_id: str, link_id: str, updated_at: str) -> None:
    _link(ledger, book_id, link_id)
    effect = _link_effect(ledger, book_id, link_id, None)
    if effect.problem:
        raise FundRefused(effect.problem)
    ledger.delete(book_id, link_id, expected=updated_at)


# A budget's amount


def put_budget(ledger: Ledger, book_id: str, name: str, b: models.FundBudgetIn) -> models.FundBudgetVersion | None:
    """Write the version of a budget's amount starting `b.start` (new, or replacing the one
    there). Ending a budget that has nothing before it removes that version instead; returns None
    then."""
    book = fundbook.Book.load(ledger, book_id)
    decl = book.decl(" ".join(name.split()))
    if decl is None:
        raise NotFound(name)
    if decl.kind != engine.KIND_BUDGET:
        raise FundRefused(f"{decl.name} is a goal: only a budget has an amount per period")
    if decl.archived:
        raise FundRefused(f"{decl.name} is archived")
    amount = Decimal(b.amount).quantize(CENT)
    if amount < 0:
        raise FundRefused("a budget is 0 or more")
    target = Decimal(b.target).quantize(CENT) if b.target is not None and amount > 0 else None
    if target is not None and not 0 < target <= amount:
        raise FundRefused("a target is more than 0 and no more than the budget")
    leftover = None
    if not b.rollover and b.leftover:
        leftover = _other_side(book, b.leftover)
        if leftover == UNALLOCATED:
            leftover = None
        elif leftover == decl.name:
            raise FundRefused("what's left goes to another fund; to keep it, it rolls over")
    mine = book.budgets.get(decl.name.casefold(), [])
    there = next(((i, v) for i, v in mine if v.date == b.start), None)
    if there is not None:
        ledger.store.check_version(book_id, there[0], b.updated_at or "")
    if amount == 0 and not any(v.date < b.start and v.number > 0 for _, v in mine):
        if there is not None:
            ledger.delete(book_id, there[0], expected=book.versions.get(there[0], ""))
        return None
    version = engine.FundBudget(
        date=b.start,
        fund=decl.name,
        unit=b.unit,
        every=b.every,
        number=amount,
        currency=book.operating,
        target=target,
        rollover=b.rollover,
        leftover=leftover,
        top_up=b.rollover and b.top_up,
    )
    directive = engine.fund_budget_directive(version, there[0] if there else None)
    ledger._put(book_id, directive, book.versions.get(there[0]) if there else None)
    return budget_model(directive.id, version, ledger.get(book_id, directive.id).updated_at)

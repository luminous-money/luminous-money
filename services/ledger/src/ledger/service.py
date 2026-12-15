"""The ledger service's operations: books, writes, the engine, import/export and backups.

Import and restore are the same operation: apply Beancount text containing directives (upserted
by `id` metadata) and tombstones (deleted by ID). A backup chunk is just such text, so restoring
a backup means applying its chunks in cursor order.
"""

from __future__ import annotations

import datetime
import threading
from dataclasses import dataclass, field
from decimal import Decimal

from . import engine, fundbook, investments, models, outflows
from .store import Row, Store, split_tags

# New books: dollars, and sales draw on the oldest lots first (US tax reporting's default).
DEFAULT_HEADER = ['option "operating_currency" "USD"', 'option "booking_method" "FIFO"']


class NotFound(KeyError):
    pass


class TooLarge(Exception):
    """A file over the limit (413)."""


class NameTaken(ValueError):
    """A book name the owner already uses: the input's problem (422), not a conflict (409)."""


@dataclass(frozen=True)
class Applied:
    put: int
    deleted: int


@dataclass(frozen=True)
class Backup:
    since: int
    cursor: int
    chunks: dict[str, str]  # book id -> Beancount text (header, changed directives, tombstones)
    deleted_books: list[str] = field(default_factory=list)  # deleted since the cursor


# Account ledger cursors name a row by its key, (date, ordinal): "2024-01-31~12".


def _ledger_key(cursor: str) -> tuple[str, int]:
    date, _, ordinal = cursor.partition("~")
    return date, int(ordinal)


def _ledger_cursor(key: tuple[str, int]) -> str:
    return f"{key[0]}~{key[1]}"


_BEFORE_ALL = "0000-01-01~-1"  # every row is newer


class Ledger:
    def __init__(self, store: Store):
        self.store = store
        self._loaded: dict[str, tuple[int, engine.Loaded]] = {}
        self._load_lock = threading.Lock()

    # Books

    def books(self, user_id: str | None = None) -> list[models.Book]:
        """Every book, or those `user_id` owns or is a member of (with their role), oldest first."""
        if user_id is None:
            return [self.book(book_id) for book_id in self.store.books()]
        return [self.book(book_id, user_id) for book_id in self.store.books_for(user_id)]

    def book(self, book_id: str, user_id: str | None = None) -> models.Book:
        """The book, with `user_id`'s role in it if given."""
        row = self.store.book(book_id)
        if row is None or row["deleted"]:
            raise NotFound(book_id)
        header = [line for line in row["header"].split("\n") if line]
        return models.Book(
            id=row["id"],
            name=engine.book_title(header) or row["id"],
            currency=investments.operating_currency(header),
            owner_id=row["owner_id"],
            role=self.role(book_id, user_id) if user_id else None,
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )

    def owns(self, book_id: str, user_id: str) -> bool:
        return self.role(book_id, user_id) == "owner"

    # Sharing (M13)

    ROLES = ("read", "write", "manage", "owner")

    def role(self, book_id: str, user_id: str) -> str | None:
        """What `user_id` may do in the book: owner, manage, write or read; None if nothing (or
        if there's no such book)."""
        row = self.store.book(book_id)
        if row is None or row["deleted"]:
            return None
        if row["owner_id"] == user_id:
            return "owner"
        member = self.store.member(book_id, user_id)
        return member["role"] if member else None

    def can(self, book_id: str, user_id: str, need: str) -> bool:
        role = self.role(book_id, user_id)
        return role is not None and self.ROLES.index(role) >= self.ROLES.index(need)

    def members(self, book_id: str) -> list[models.Member]:
        """The owner, then the members in the order they joined."""
        row = self.store.book(book_id)
        if row is None or row["deleted"]:
            raise NotFound(book_id)
        owner = [models.Member(user_id=row["owner_id"], role="owner", updated_at=None)] if row["owner_id"] else []
        return owner + [models.Member(user_id=m["user_id"], role=m["role"], updated_at=m["updated_at"]) for m in self.store.members(book_id)]

    def set_member(self, book_id: str, user_id: str, m: models.MemberIn) -> models.Member:
        """Add a member, or change one's role (against the version read). The owner's is fixed."""
        with self.store.transaction():
            if self.role(book_id, user_id) == "owner":
                raise ValueError("the owner's role can't change")
            self.store.put_member(book_id, user_id, m.role, m.updated_at)
        return next(x for x in self.members(book_id) if x.user_id == user_id)

    def remove_member(self, book_id: str, user_id: str) -> None:
        """Take a member out of the book (the owner can't be)."""
        with self.store.transaction():
            if self.role(book_id, user_id) == "owner":
                raise ValueError("the owner can't leave their own book")
            if not self.store.remove_member(book_id, user_id):
                raise NotFound(user_id)

    def _check_name(self, name: str, owner_id: str | None, book_id: str | None = None) -> None:
        """Book names are unique per owner, ignoring case: the switcher shows names alone."""
        if owner_id is None:
            return
        for other in self.store.books(owner_id):
            if other != book_id and (engine.book_title(self.store.header(other) or []) or "").casefold() == name.casefold():
                raise NameTaken(f"you already have a book named {name!r}")

    def create_book(
        self,
        book_id: str | None = None,
        header: list[str] | None = None,
        *,
        name: str | None = None,
        owner_id: str | None = None,
        text: str | None = None,
    ) -> models.Book:
        """Create a book. Its ID is generated unless given; its name becomes its title.

        With `text` (Beancount, such as an export), the book starts with its contents, as a copy:
        every directive gets a new ID, and the text's own title gives way to `name`. Text that
        doesn't parse creates nothing."""
        book_id = book_id or engine.new_id()
        parsed = engine.parse_text(text, fresh_ids=True) if text is not None else None
        header = header or (parsed and parsed.header) or DEFAULT_HEADER
        if name is not None:
            header = engine.with_title(header, name)
        with self.store.transaction():
            if self.store.book(book_id) is not None:
                raise ValueError(f"book {book_id} already exists")
            if name is not None:
                self._check_name(name, owner_id)
            self.store.put_book(book_id, header, owner_id)
            if parsed is not None:
                self.store.put(book_id, parsed.directives)
        return self.book(book_id)

    def rename_book(self, book_id: str, name: str, *, expected: str | None = None) -> models.Book:
        """Rename a book: its title changes, so exports and backups carry the new name too."""
        header = engine.with_title(self._header(book_id), name)
        with self.store.transaction():
            if expected is not None:
                self.store.check_book_version(book_id, expected)
            self._check_name(name, self.store.book(book_id)["owner_id"], book_id)
            self.store.put_book(book_id, header)
        return self.book(book_id)

    def delete_book(self, book_id: str, *, expected: str | None = None) -> None:
        """Delete a book and everything in it. Its directives become tombstones, so the next
        incremental backup carries the deletion."""
        with self.store.transaction():
            if self.store.book(book_id) is None or self.store.book(book_id)["deleted"]:
                raise NotFound(book_id)
            if expected is not None:
                self.store.check_book_version(book_id, expected)
            self.store.delete_book(book_id)
        with self._load_lock:
            self._loaded.pop(book_id, None)

    def _header(self, book_id: str) -> list[str]:
        header = self.store.header(book_id)
        if header is None:
            raise NotFound(book_id)
        return header

    # Import, export, restore

    def apply_text(self, book_id: str, text: str, *, owner_id: str | None = None) -> Applied:
        return self._apply(book_id, engine.parse_text(text), owner_id)

    def apply_file(self, book_id: str, path: str, *, owner_id: str | None = None) -> Applied:
        return self._apply(book_id, engine.parse_file(path), owner_id)

    def _apply(self, book_id: str, parsed: engine.Parsed, owner_id: str | None = None) -> Applied:
        """Apply parsed input atomically, creating the book (owned by `owner_id`) if needed.
        Header lines are merged."""
        with self.store.transaction():
            current = self.store.header(book_id)
            merged = list(dict.fromkeys((current or []) + parsed.header)) or DEFAULT_HEADER
            if merged != current:
                self.store.put_book(book_id, merged, owner_id)
            self.store.put(book_id, parsed.directives)
            deleted = self.store.delete(book_id, parsed.tombstones)
        return Applied(put=len(parsed.directives), deleted=len(deleted))

    def export(self, book_id: str) -> str:
        """The whole book as a self-contained Beancount ledger."""
        return engine.render(self._header(book_id), [r.text for r in self.store.live(book_id)])

    # Backups

    def backup(self, since: int = 0, books: list[str] | None = None) -> Backup:
        """Everything changed after cursor `since`, as one Beancount chunk per changed book.

        Directives come out in ordinal order, so applying chunks in order reproduces the same
        within-day ordering: existing directives keep their ordinal, and new ones append, just as
        they did when they were created. Taken in one read transaction so the cursor and chunks
        agree.
        """
        with self.store.transaction():
            cursor = self.store.cursor()
            chunks = {}
            books = self.store.books(deleted=True) if books is None else books
            for book_id in books:
                if not self.store.book_changed_since(book_id, since):
                    continue
                today = datetime.date.today()
                texts = [
                    engine.tombstone(r.id, today) if r.deleted else r.text
                    for r in self.store.changed_since(book_id, since)
                ]
                chunks[book_id] = engine.render(self._header(book_id), texts)
            deleted = self.store.books_deleted_since(since, books)
        return Backup(since=since, cursor=cursor, chunks=chunks, deleted_books=deleted)

    # Directives

    def get(self, book_id: str, directive_id: str) -> Row:
        row = self.store.get(book_id, directive_id)
        if row is None or row.deleted:
            raise NotFound(directive_id)
        return row

    def create(self, book_id: str, text: str) -> engine.Directive:
        return self._insert(book_id, self._postable(book_id, engine.parse_one(text)))

    def update(self, book_id: str, directive_id: str, text: str, *, expected: str | None = None) -> engine.Directive:
        """Replace a directive. With `expected` (the version read), refuse if it has moved on."""
        self.get(book_id, directive_id)
        return self._put(book_id, self._postable(book_id, engine.parse_one(text, directive_id)), expected)

    def create_transaction(self, book_id: str, t: models.TransactionIn, *, staging: bool = False) -> engine.Directive:
        header = self._header(book_id)
        t = fundbook.checked(self, book_id, _marked(t))
        directive = self._postable(book_id, engine.transaction_directive(t))
        self._guard(book_id, header, [(None, directive.text)], staging=staging)
        return self._insert(book_id, directive)

    def update_transaction(
        self,
        book_id: str,
        directive_id: str,
        t: models.TransactionIn,
        *,
        expected: str | None = None,
        staging: bool = False,
    ) -> engine.Directive:
        row = self.get(book_id, directive_id)
        if row.kind != "transaction":
            raise ValueError(f"directive {directive_id} is not a transaction")
        current = self.transaction(book_id, directive_id)
        header = self._header(book_id)
        t = fundbook.checked(self, book_id, _marked(t, current), current)
        directive = self._postable(book_id, engine.transaction_directive(t, directive_id))
        self._guard(book_id, header, [(row.text, directive.text)], [(row, directive)], staging=staging)
        return self._put(book_id, directive, expected)

    def patch_transaction(
        self, book_id: str, directive_id: str, patch: models.TransactionPatch, *, staging: bool = False
    ) -> engine.Directive:
        """Change only the fields given, against the version given."""
        return self.update_transaction(
            book_id, directive_id, self._patched(book_id, directive_id, patch), expected=patch.updated_at, staging=staging
        )

    def _guard(
        self,
        book_id: str,
        header: list[str],
        changes: list[tuple[str | None, str | None]],
        updates: list[tuple[Row, engine.Directive]] = (),
        *,
        staging: bool = False,
    ) -> None:
        """Refuse a write by hand that leaves a fund short of a share (Funds B); what `app` stages
        by itself isn't refused, and is listed as short until it's fixed."""
        if staging:
            return
        confirming = [d.text for row, d in updates if row.flag == "!" and d.flag == "*"]
        fundbook.guard(self, book_id, changes, confirming)

    def _patched(self, book_id: str, directive_id: str, patch: models.TransactionPatch) -> models.TransactionIn:
        """The transaction with `patch`'s fields applied (not written)."""
        current = self.transaction(book_id, directive_id)
        changes = patch.model_dump(exclude_unset=True, exclude={"updated_at", "id"})
        return models.TransactionIn.model_validate(
            {**current.model_dump(include=set(models.TransactionIn.model_fields)), **changes}
        )

    def set_flag(self, book_id: str, directive_id: str, flag: str, *, expected: str | None = None) -> engine.Directive:
        """Confirm (`*`) or re-stage (`!`) a transaction."""
        return self._put(book_id, engine.with_flag(self.get(book_id, directive_id).text, flag), expected)

    def delete(self, book_id: str, directive_id: str, *, expected: str | None = None, staging: bool = False) -> None:
        row = self.get(book_id, directive_id)
        if row.kind == "transaction":
            self._guard(book_id, self._header(book_id), [(row.text, None)], staging=staging)
        with self.store.transaction():
            if expected is not None:
                self.store.check_version(book_id, directive_id, expected)
            self.store.delete(book_id, [directive_id])

    def transaction(self, book_id: str, directive_id: str) -> models.Transaction:
        found = self._with_versions([self.get(book_id, directive_id)])
        if not found:
            raise NotFound(directive_id)
        return found[0]

    # Attachments (M16)

    ATTACHMENT_LIMIT = 5 * 1024 * 1024

    def attach(self, book_id: str, transaction_id: str, filename: str, content_type: str, data: bytes) -> models.Attachment:
        """Keep a file for a transaction (at most 5 MB)."""
        if self.get(book_id, transaction_id).kind != "transaction":
            raise NotFound(transaction_id)
        if len(data) > self.ATTACHMENT_LIMIT:
            raise TooLarge("an attachment is at most 5 MB")
        if not data:
            raise engine.ParseFailure(["the file is empty"])
        with self.store.transaction():
            row = self.store.add_attachment(book_id, transaction_id, filename or "attachment", content_type, data)
        return _attachment(row)

    def attachments(self, book_id: str, transaction_id: str) -> list[models.Attachment]:
        self.get(book_id, transaction_id)
        return [_attachment(r) for r in self.store.attachments_of(book_id, [transaction_id])]

    def attachment(self, book_id: str, attachment_id: str) -> tuple[models.Attachment, bytes]:
        row = self.store.attachment(book_id, attachment_id)
        if row is None:
            raise NotFound(attachment_id)
        return _attachment(row), self.store.attachment_bytes(book_id, attachment_id)

    def detach(self, book_id: str, attachment_id: str) -> None:
        with self.store.transaction():
            if not self.store.delete_attachment(book_id, attachment_id):
                raise NotFound(attachment_id)

    def transactions(self, book_id: str, **filters) -> list[models.Transaction]:
        """Transactions matching `Store.find` filters, structured, in ledger order."""
        self._header(book_id)
        return self._with_versions(self.store.find(book_id, kind="transaction", **filters))

    def _with_versions(self, rows: list[Row]) -> list[models.Transaction]:
        by_id = {r.id: r for r in rows}
        held: dict[str, int] = {}
        if rows:
            book_id = self.store.book_of(rows[0].id)
            for a in self.store.attachments_of(book_id, list(by_id)) if book_id else []:
                held[a["directive_id"]] = held.get(a["directive_id"], 0) + 1
        return [
            models.Transaction(
                id=directive_id,
                created_at=by_id[directive_id].created_at,
                updated_at=by_id[directive_id].updated_at,
                attachments=held.get(directive_id, 0),
                **body.model_dump(),
            )
            for directive_id, body in engine.transactions([r.text for r in rows])
        ]

    def _kinds(self, book_id: str) -> dict[str, str]:
        return {a.name: a.kind for a in self.accounts(book_id)}

    def _postable(
        self, book_id: str, directive: engine.Directive, kinds: dict[str, str] | None = None
    ) -> engine.Directive:
        """Refuse writes that post to node accounts. (Imports aren't refused; validation flags them.)"""
        if directive.postings:
            kinds = kinds if kinds is not None else self._kinds(book_id)
            nodes = sorted({p.account for p in directive.postings if kinds.get(p.account) == "node"})
            if nodes:
                raise engine.ParseFailure([engine.node_posting_message(name) for name in nodes])
        return directive

    def accounts(self, book_id: str) -> list[models.Account]:
        header = self._header(book_id)
        rows = [r for kind in ("open", "close") for r in self.store.find(book_id, kind=kind, limit=None)]
        return engine.accounts(header, [r.text for r in rows], {r.id: r.updated_at for r in rows})

    def set_account(self, book_id: str, name: str, patch: models.AccountPatch) -> models.Account:
        """Change an account's settings (only those given), against its version: how its sales
        pick lots, whether it's a revalued asset (and how often), its display name and
        description, its payment cards, what it counts as spending as, and whether it's a cashflow
        account."""
        changes = patch.model_dump(exclude_unset=True, exclude={"updated_at"})
        accounts = {a.name: a for a in self.accounts(book_id)}
        account = accounts.get(name)
        if account is None or account.implicit:
            raise NotFound(name)
        if "cards" in changes:
            changes["cards"] = patch.cards or []
            self._check_cards(accounts, name, changes["cards"])
        if changes.get("outflow"):
            self._check_outflow(accounts, account, changes["outflow"])
        if changes.get("cashflow") is not None and account.type not in ("asset", "liability"):
            raise engine.ParseFailure([f"only an asset or liability is a cashflow account, not {account.name}"])
        row = next(r for r in self.store.find(book_id, kind="open", limit=None) if engine.opened(r.text) == name)
        directive = engine.reopened(
            row.text,
            booking=changes.get("booking", account.booking),
            revalue_every=changes.get("revalue_every", account.revalue_every),
            **({"display_name": changes["display_name"]} if "display_name" in changes else {}),
            **({"description": changes["description"]} if "description" in changes else {}),
            **({"cards": changes["cards"]} if "cards" in changes else {}),
            **({"outflow": changes["outflow"]} if "outflow" in changes else {}),
            **({"cashflow": changes["cashflow"]} if "cashflow" in changes else {}),
        )
        self._put(book_id, engine.parse_one(directive.text, row.id), patch.updated_at)
        return self._account(book_id, name)

    # The kinds of account reconciled (M14), by root.
    RECONCILED_TYPES = ("asset", "liability")

    def reconciling_roots(self, header: list[str]) -> list[str]:
        """The top-level accounts whose accounts are reconciled: assets and liabilities."""
        return [root for root, type_ in engine.root_types(header).items() if type_ in self.RECONCILED_TYPES]

    def _check_outflow(self, accounts: dict[str, models.Account], account: models.Account, target: str) -> None:
        """Counting as spending (Loans step 2) is for an asset or liability, as an expense account
        that's an open leaf."""
        if account.type not in ("asset", "liability"):
            raise engine.ParseFailure([f"only an asset or liability counts as spending, not {account.name}"])
        found = accounts.get(target)
        if found is None or found.type != "expense" or found.kind != "leaf" or found.implicit or found.close:
            raise engine.ParseFailure([f"{target} isn't an open expense account that holds transactions"])

    def _check_cards(self, accounts: dict[str, models.Account], name: str, cards: list[models.Card]) -> None:
        """Cards go on an asset or liability account that holds transactions (a leaf), and a card
        is one account's: the same last four with the same brand, or with either brand left
        open."""
        if not cards:
            return
        account = accounts[name]
        if account.type not in self.RECONCILED_TYPES or account.kind == "node":
            raise engine.ParseFailure(["only an asset or liability account takes payment cards"])

        def same(a: models.Card, b: models.Card) -> bool:
            return a.last_four == b.last_four and (a.brand is None or b.brand is None or a.brand == b.brand)

        for i, card in enumerate(cards):
            if any(same(card, other) for other in cards[:i]):
                raise engine.ParseFailure([f"the card ending {card.last_four} is listed twice"])
            for other in accounts.values():
                if other.name != name and any(same(card, theirs) for theirs in other.cards):
                    raise engine.ParseFailure([f"the card ending {card.last_four} is {other.name}'s already"])

    def create_account(self, book_id: str, a: models.AccountIn) -> models.Account:
        """Open an account by its fully qualified name. Its root sets the type.

        Top-level accounts are built in, so a new account is always below one. Its nearest existing
        ancestor must be a node: leaves hold transactions, not sub-accounts. Levels in between that
        don't exist at all are opened as nodes along the way, in the same write. A name that's only
        implicit so far can be opened explicitly, but only as a node, since it already has
        accounts under it.

        A leaf can come with an opening balance: its balance on a date, from a statement. It's
        recorded as a transaction against `Equity:Opening-Balances` on that date (even when it's
        zero: its date is the account's `as_of`, which says where imports start, and it can be
        moved like any transaction), marked `opening: TRUE` (a balance stated, never spending), and
        the account opens then and holds that currency. All of it is one write.
        """
        directives = self._opened(book_id, a)
        with self.store.transaction():
            self.store.put(book_id, directives)
        return self._account(book_id, a.name)

    def create_accounts(self, book_id: str, batch: list[models.AccountIn]) -> list[models.Account]:
        """Open many accounts in one atomic write, in order, each as `create_account` would given
        those before it (so a node comes before what's under it): all of them, or none. A refusal
        names the account it's about."""
        with self.store.transaction():
            for a in batch:
                try:
                    self.store.put(book_id, self._opened(book_id, a))
                except engine.ParseFailure as e:
                    raise engine.ParseFailure([f"{a.name}: {error}" for error in e.errors]) from e
        accounts = {x.name: x for x in self.accounts(book_id)}
        return [accounts[a.name] for a in batch]

    def _opened(self, book_id: str, a: models.AccountIn) -> list[engine.Directive]:
        """What opening an account writes (`create_account`), checked against the book as it is."""
        opening = a.opening_balance
        if (opening or a.opening_holdings) and a.kind != "leaf":
            raise engine.ParseFailure(["only a leaf account can have an opening balance or holdings"])
        if a.opening_holdings and not opening:
            raise engine.ParseFailure(["opening holdings need an opening balance's date (its amount can be 0)"])
        opened = a.open or (opening.date if opening else None)
        meta: dict[str, object] = {
            **({engine.REVALUE_EVERY_KEY: Decimal(a.revalue_every)} if a.revalue_every else {}),
            **({engine.DISPLAY_NAME_KEY: a.display_name.strip()} if a.display_name and a.display_name.strip() else {}),
            **({engine.DESCRIPTION_KEY: engine.one_line(a.description)} if a.description and a.description.strip() else {}),
        }
        directives = self._account_directives(
            book_id,
            a.name,
            a.kind,
            opened,
            # Only a plain cash account is held to its currency: holdings bring their own.
            currencies=[opening.currency] if opening and not a.opening_holdings else None,
            meta=meta,
            booking=a.booking,
        )
        if opening:
            if self.OPENING_BALANCES not in {x.name for x in self.accounts(book_id) if not x.implicit}:
                directives += self._account_directives(book_id, self.OPENING_BALANCES, "leaf", opening.date)
            transaction = models.TransactionIn(
                date=opening.date,
                flag="*",
                narration="Opening balance",
                meta={engine.OPENING_KEY: True},
                postings=[
                    models.Posting(account=a.name, units=models.Amount(number=opening.amount, currency=opening.currency)),
                    *investments.opening_lots(self, book_id, a.name, a.opening_holdings, opening),
                    models.Posting(account=self.OPENING_BALANCES),
                ],
            )
            directives.append(engine.transaction_directive(transaction))
        return directives

    def _account(self, book_id: str, name: str) -> models.Account:
        return next(x for x in self.accounts(book_id) if x.name == name)

    def _account_directives(
        self,
        book_id: str,
        name: str,
        kind: str,
        opened: datetime.date | None,
        *,
        currencies: list[str] | None = None,
        meta: dict[str, object] | None = None,
        booking: str | None = None,
    ) -> list[engine.Directive]:
        """The `open` directives for a new account and any nodes on the way, after checking the
        account rules (see `create_account`)."""
        tree = {x.name: x for x in self.accounts(book_id)}
        roots = engine.root_types(self._header(book_id))
        segments = name.split(":")
        existing = tree.get(name)
        if segments[0] not in roots:
            raise engine.ParseFailure([f"account names start with one of {', '.join(roots)}"])
        if len(segments) == 1:
            raise engine.ParseFailure(["top-level accounts are built in; name an account under one"])
        if existing and not existing.implicit:
            raise ValueError(f"{name} already exists")
        if existing and kind == "leaf":
            raise engine.ParseFailure([f"{name} already has sub-accounts, so it can only be a node"])
        ancestor = next(
            tree[n] for i in range(len(segments) - 1, 0, -1) if (n := ":".join(segments[:i])) in tree
        )
        if ancestor.kind != "node":
            raise engine.ParseFailure([f"{ancestor.name} is a leaf account and can't have sub-accounts"])
        if ancestor.close:
            raise engine.ParseFailure([f"{ancestor.name} is closed"])

        opened = opened or self._default_open(book_id, ancestor, tree)
        depth = ancestor.name.count(":") + 1
        en_route = [":".join(segments[:i]) for i in range(depth + 1, len(segments))]
        directives = [engine.open_directive(n, opened, "node") for n in en_route]
        directives.append(engine.open_directive(name, opened, kind, currencies=currencies, meta=meta, booking=booking))
        return directives

    # Opening balances and summaries

    OPENING_BALANCES = "Equity:Opening-Balances"

    def compact(
        self,
        book_id: str,
        date_from: datetime.date | None,
        tags: list[str] | None = None,
        lens: str | None = None,
    ) -> list[models.CompactTransaction]:
        """Every transaction dated `date_from` or later (or every one), oldest first, in compact
        form: the context categorizers work from, and reports' posting stream, read with plain SQL
        so a long window stays fast. With `tags`, only those with a split that has all of them
        (M17), every split kept: each says its own tags. With `lens`
        "outflows", as outflows read them (outflows.py, Loans step 2).

        What funds make of each transaction (and the lens) is the slow part, and the same for a
        transaction whatever window asked for it, so it's kept per book version
        (`_COMPACT`): a report's second window, or the next report, only reads the SQL."""
        self._header(book_id)
        # The version before the rows: a write between them leaves the memo older than its rows,
        # never newer, and the next call starts a new one.
        memo = _compact_memo(str(self.store._path), book_id, lens, self.store.book_seq(book_id))
        rows = self.store.compact(book_id, date_from.isoformat() if date_from else None, tags)
        order: list[str] = []
        missing: dict[str, list] = {}
        for r in rows:
            if not order or order[-1] != r["id"]:
                order.append(r["id"])
            if r["id"] not in memo:
                missing.setdefault(r["id"], []).append(r)
        if missing:
            built = _compact_transactions([r for group in missing.values() for r in group])
            read = self.with_funds(book_id, built, lens)
            if lens == "outflows":
                read = self.outflows(book_id, read)
            memo.update((t.id, t) for t in read)
        return [memo[i] for i in order]

    def outflows(
        self, book_id: str, transactions: list[models.CompactTransaction]
    ) -> list[models.CompactTransaction]:
        """Compact transactions as outflows read them: what's paid into an account that counts as
        spending is spending, and the expenses paid out of one are masked."""
        accounts = self.accounts(book_id)
        found = outflows.targets(accounts)
        if not found:
            return transactions
        header = self._header(book_id)
        types = engine.root_types(header)
        currency = investments.operating_currency(header)

        def is_expense(name: str) -> bool:
            return types.get(name.split(":")[0]) == "expense"

        out = []
        for t in transactions:
            lensed = outflows.lensed(t, found, is_expense, currency)
            if lensed is not t:
                paid_in: dict[str, list[models.FundShare]] = {}
                for p in t.postings:
                    if outflows.target_of(p.account, found) and p.funds:
                        paid_in.setdefault(outflows.target_of(p.account, found)[0], []).extend(p.funds)
                lensed = lensed.model_copy(
                    update={
                        "postings": [
                            p.model_copy(update={"funds": _merged(paid_in.get(p.outflow_of, []))})
                            if p.outflow_of and not p.funds
                            else p
                            for p in lensed.postings
                        ]
                    }
                )
            out.append(lensed)
        return out

    def fund_effects(self, book_id: str, ids: list[str]) -> dict[str, list[models.FundLine]]:
        """What each of these transactions does to each fund, Unallocated left out."""
        if not ids:
            return {}
        book, txns = fundbook.loaded(self, book_id)
        # A book with no funds, links or splits naming one: everything is Unallocated's, which
        # rows leave out.
        if not book.declared and not book.owners.entries and not self.store.names_funds(book_id):
            return {}
        wanted = set(ids)
        return {t.id: _net(fundbook.flows(t, book)[0]) for t in txns if t.id in wanted}

    def with_funds(
        self, book_id: str, transactions: list[models.CompactTransaction], lens: str | None = None
    ) -> list[models.CompactTransaction]:
        """Compact transactions with what they do to funds (`funds`, Unallocated left out) and who
        pays or gets each expense and income split (each posting's `funds`), as the lens reads it:
        with "outflows", what an account that counts as spending paid out of it is masked, and
        what's paid into one is a share of the split the lens adds for it."""
        if not transactions:
            return transactions
        book, txns = fundbook.loaded(self, book_id)
        wanted = {t.id for t in transactions}
        read = {t.id: t for t in txns if t.id in wanted}
        dropped = "masked" if lens == "outflows" else "outflow"
        out = []
        for t in transactions:
            found = read.get(t.id)
            if found is None:
                out.append(t)
                continue
            effects, shares = fundbook.flows(found, book)
            by_split: dict[int, dict[tuple[str, str], Decimal]] = {}
            for share in shares:
                if share.reads != dropped:
                    mine = by_split.setdefault(share.split, {})
                    mine[(share.fund, share.currency)] = mine.get((share.fund, share.currency), Decimal(0)) + share.number
            postings = [
                p.model_copy(update={"funds": _shares(by_split.get(i, {}))}) for i, p in enumerate(t.postings)
            ]
            out.append(t.model_copy(update={"funds": _net(effects), "postings": postings}))
        return out

    def tags(self, book_id: str) -> list[models.TagUse]:
        """The book's tags, alphabetically, with how many transactions have a split with each and
        their first and last dates (M17)."""
        self._header(book_id)
        return [models.TagUse(**dict(r)) for r in self.store.tags(book_id)]

    def summary(self, book_id: str, names: list[str]) -> list[models.AccountSummary]:
        """The named accounts (those that exist, in the order asked), with their balances and the
        dates of their opening balances."""
        openings = self.store.opening_dates(book_id, self.OPENING_BALANCES)
        by_name = {a.name: a for a in self.accounts(book_id)}
        return [
            investments.valued(
                self,
                book_id,
                models.AccountSummary(
                    **by_name[name].model_dump(),
                    balance=self.balance(book_id, name),
                    as_of=openings.get(name),
                ),
            )
            for name in dict.fromkeys(names)
            if name in by_name
        ]

    def balance(self, book_id: str, account: str) -> list[models.Amount]:
        """The account's balance, unconfirmed transactions included, one amount per currency.

        Plain SQL over each posting's stored amount, so it's fast at any book size. If any of the
        account's amounts could only be worked out by full booking (rare: lots, prices, mixed
        currencies), the whole balance comes from Beancount instead.
        """
        totals: dict[str, Decimal] = {}
        for row in self.store.account_entries(book_id, account):
            for piece in row["amounts"].split(";"):
                if piece == "?":
                    return self._booked_balance(book_id, account)
                number, currency = piece.split(" ")
                totals[currency] = totals.get(currency, Decimal(0)) + Decimal(number)
        return [models.Amount(number=engine.decimal_text(n), currency=c) for c, n in sorted(totals.items())]

    def _booked_balance(self, book_id: str, account: str) -> list[models.Amount]:
        pattern = f"^{account}(:|$)"  # account names are letters, digits, dashes and colons
        _, rows = self.query(book_id, f"SELECT sum(units(position)) AS total WHERE account ~ '{pattern}'")
        positions = rows[0][0] if rows and rows[0][0] else []
        return [models.Amount(number=n, currency=c) for n, c in (p.split(" ")[:2] for p in positions)]

    def account_ledger(
        self,
        book_id: str,
        account: str,
        *,
        cursor: str | None = None,
        after: str | None = None,
        date: datetime.date | None = None,
        limit: int = 200,
        reconciled: bool | None = None,
        tags: list[str] | None = None,
        search: str | None = None,
        attached: bool | None = None,
    ) -> models.LedgerPage:
        """One account's ledger: its transactions newest first, with running balances.

        Pages are keyset pages, so they stay stable as transactions are added. A page is the
        newest `limit` rows; or, from `cursor` (a row's date and ordinal), the `limit` just older
        than it; or, from `after`, the `limit` just newer; or, from `date`, the newest `limit` on
        or before it. Each page names the cursors either side of it, so pages can be loaded
        outward from any one until the whole ledger is. Running balances accumulate from the
        oldest transaction, unconfirmed ones included; after an amount only booking could work
        out, they're unknown (None). With `reconciled`, only the rows that are (or aren't); with
        `tags`, only those with a split (in any account) that has all of them (M17); with
        `search`, only those whose payee, narration or a split's memo has every word of it (as
        the journal's); with `attached`, only those holding a file (True) or none (False): any
        way, the balances stay the account's.
        """
        rows = []
        totals: dict[str, Decimal] | None = {}
        is_node = any(a.name.startswith(account + ":") for a in self.accounts(book_id))
        for entry in self.store.account_entries(book_id, account):
            pieces = entry["amounts"].split(";")
            amount = None
            net: dict[str, Decimal] | None = None
            if "?" not in pieces:
                net = {}
                for number, currency in (piece.split(" ") for piece in pieces):
                    net[currency] = net.get(currency, Decimal(0)) + Decimal(number)
                net = {c: n for c, n in net.items() if n != 0} or net  # a transfer within the subtree nets to 0
                if len(net) == 1:
                    [(currency, number)] = net.items()
                    amount = (number, currency)
            if totals is not None and net is not None:
                for currency, number in net.items():
                    totals[currency] = totals.get(currency, Decimal(0)) + number
            else:
                totals = None
            others = entry["others"].split(",") if entry["others"] else []
            rows.append(
                (
                    (entry["date"], entry["ordinal"]),
                    models.LedgerRow(
                        id=entry["id"],
                        date=datetime.date.fromisoformat(entry["date"]),
                        flag=entry["flag"],
                        payee=entry["payee"],
                        narration=entry["narration"],
                        amount=_amount(amount),
                        balance=_amount((totals[amount[1]], amount[1])) if totals is not None and amount else None,
                        amounts=[_amount((n, c)) for c, n in sorted((net or {}).items())],
                        balances=[_amount((n, c)) for c, n in sorted((totals or {}).items()) if n != 0],
                        counterpart=others[0] if entry["splits"] == 2 and len(others) == 1 else None,
                        splits=entry["splits"],
                        tags=split_tags(entry["tags"]),
                        reconciled=entry["reconciled"] if not entry["unreconciled"] else None,
                        parts=_parts(entry["parts"]) if is_node else [],
                        updated_at=entry["updated_at"],
                    ),
                )
            )
        rows.reverse()
        if reconciled is not None:
            rows = [r for r in rows if (r[1].reconciled is not None) == reconciled]
        if tags:
            kept = self.store.with_tags(book_id, tags)
            rows = [r for r in rows if r[1].id in kept]
        if search and search.strip():
            found = self.store.matching(book_id, search.strip())
            rows = [r for r in rows if r[1].id in found]
        if attached is not None:
            held = self.store.holding_files(book_id)
            rows = [r for r in rows if (r[1].id in held) == attached]
        if after:  # the `limit` rows just newer, so up to the row it names
            end = sum(1 for r in rows if r[0] > _ledger_key(after))
            top = max(end - limit, 0)
        else:
            if cursor:
                top = next((i for i, r in enumerate(rows) if r[0] < _ledger_key(cursor)), len(rows))
            elif date:
                top = next((i for i, r in enumerate(rows) if r[0][0] <= date.isoformat()), len(rows))
            else:
                top = 0
            end = min(top + limit, len(rows))
        page = rows[top:end]
        nets = self.fund_effects(book_id, [r[1].id for r in page])
        return models.LedgerPage(
            rows=[r[1].model_copy(update={"funds": nets.get(r[1].id, [])}) for r in page],
            next_cursor=_ledger_cursor(page[-1][0]) if page and end < len(rows) else None,
            # Past the oldest row, every row is newer than the page.
            prev_cursor=(_ledger_cursor(page[0][0]) if page else _BEFORE_ALL) if top > 0 else None,
        )

    def journal(
        self,
        book_id: str,
        *,
        cursor: str | None = None,
        after: str | None = None,
        date: datetime.date | None = None,
        limit: int = 200,
        reconciled: bool | None = None,
        tags: list[str] | None = None,
        search: str | None = None,
        accounts: list[str] | None = None,
        attached: bool | None = None,
        lens: str | None = None,
    ) -> models.JournalPage:
        """Every transaction in the book, newest first, in keyset pages as an account's ledger
        has them (`cursor`: older than a row; `after`: just newer; `date`: from it back), read
        with plain SQL a page at a time. With `reconciled`, only those whose asset and liability
        postings all are, or those with one that isn't; with `tags`, only those with a split that
        has all of them (M17); with `search`, only those whose payee, narration or a split's memo has every word
        of it; with `accounts`, only those with a split in any of them or under one; with
        `attached`, only those holding a file, a receipt say (True), or none (False). With `lens`
        "outflows", each one's splits as outflows read them, as reports do (outflows.py): what
        filters them and whether they're reconciled is as booked."""
        roots = self.reconciling_roots(self._header(book_id))
        filtered = None if reconciled is None else (reconciled, roots)
        search = (search or "").strip() or None

        def page_of(**where):
            return self.store.journal(
                book_id,
                reconciled=filtered,
                tags=tags,
                search=search,
                accounts=accounts,
                attached=attached,
                **where,
            )

        def key(row) -> tuple[str, int]:
            return row["date"], row["ordinal"]

        if after:
            newer = page_of(newer_than=_ledger_key(after), limit=limit + 1)
            page = list(reversed(newer[:limit]))
            more_newer = len(newer) > limit
            more_older = bool(page) and bool(page_of(older_than=key(page[-1]), limit=1))
        else:
            older = page_of(
                older_than=_ledger_key(cursor) if cursor else None,
                through=date.isoformat() if date else None,
                limit=limit + 1,
            )
            page = older[:limit]
            more_older = len(older) > limit
            if not (cursor or date):
                more_newer = False  # the full view starts at the newest
            elif page:
                more_newer = bool(page_of(newer_than=key(page[0]), limit=1))
            else:  # nothing on or before it: all there is, if anything, is newer
                more_newer = bool(page_of(limit=1))
        postings: dict[str, list[models.CompactPosting]] = {}
        for p in self.store.postings_of([r["id"] for r in page]) if page else []:
            amount = models.Amount(number=p["amount"], currency=p["amount_currency"]) if p["amount"] is not None else None
            postings.setdefault(p["directive_id"], []).append(
                models.CompactPosting(
                    account=p["account"],
                    amount=amount,
                    reconciled=p["reconciled"],
                    flag=p["posting_flag"],
                    memo=p["memo"],
                    tags=split_tags(p["split_tags"]),
                    fund=p["fund"],
                )
            )
        read = {
            t.id: t
            for t in self.with_funds(
                book_id,
                [
                    models.CompactTransaction(
                        id=r["id"],
                        date=datetime.date.fromisoformat(r["date"]),
                        flag=r["flag"],
                        payee=r["payee"],
                        narration=r["narration"],
                        opening=bool(r["opening"]),
                        postings=postings.get(r["id"], []),
                    )
                    for r in page
                ],
                lens,
            )
        }
        postings = {i: t.postings for i, t in read.items()}
        shown = postings
        if lens == "outflows" and page:
            read = self.outflows(
                book_id,
                [
                    models.CompactTransaction(
                        id=r["id"],
                        date=datetime.date.fromisoformat(r["date"]),
                        flag=r["flag"],
                        payee=r["payee"],
                        narration=r["narration"],
                        opening=bool(r["opening"]),
                        postings=postings.get(r["id"], []),
                    )
                    for r in page
                ],
            )
            shown = {t.id: t.postings for t in read}

        def is_reconciled(mine: list[models.CompactPosting]) -> bool | None:
            reconciling = [p for p in mine if p.account.split(":")[0] in roots]
            return all(p.reconciled for p in reconciling) if reconciling else None

        return models.JournalPage(
            rows=[
                models.JournalRow(
                    id=r["id"],
                    date=datetime.date.fromisoformat(r["date"]),
                    flag=r["flag"],
                    payee=r["payee"],
                    narration=r["narration"],
                    tags=split_tags(r["tags"]),
                    funds=read[r["id"]].funds if r["id"] in read else [],
                    postings=shown.get(r["id"], []),
                    reconciled=is_reconciled(postings.get(r["id"], [])),
                    updated_at=r["updated_at"],
                )
                for r in page
            ],
            next_cursor=_ledger_cursor(key(page[-1])) if page and more_older else None,
            prev_cursor=(_ledger_cursor(key(page[0])) if page else _BEFORE_ALL) if more_newer else None,
        )

    def create_transactions(
        self, book_id: str, batch: list[models.TransactionIn], *, staging: bool = False
    ) -> list[engine.Directive]:
        """Create many transactions in one atomic write: all of them, or none."""
        header = self._header(book_id)
        kinds = self._kinds(book_id)
        directives = [
            self._postable(book_id, engine.transaction_directive(fundbook.checked(self, book_id, _marked(t))), kinds)
            for t in batch
        ]
        self._guard(book_id, header, [(None, d.text) for d in directives], staging=staging)
        with self.store.transaction():
            self._write(book_id, directives)
        return directives

    def apply_changes(
        self, book_id: str, changes: models.TransactionChanges, *, staging: bool = False
    ) -> list[engine.Directive]:
        """Create, change and delete transactions in one atomic write: all of it, or none. An
        update or deletion whose version has moved on refuses the whole write (StaleVersion).
        Returns the created transactions."""
        header = self._header(book_id)
        kinds = self._kinds(book_id)
        created = [
            self._postable(book_id, engine.transaction_directive(fundbook.checked(self, book_id, _marked(t))), kinds)
            for t in changes.create
        ]
        with self.store.transaction():
            for d in [*changes.update, *changes.delete]:
                row = self.store.get(book_id, d.id)
                if row is None or row.deleted or row.kind != "transaction":
                    raise NotFound(d.id)
                self.store.check_version(book_id, d.id, d.updated_at)
            updated = []
            rows = []
            for u in changes.update:
                current = self.transaction(book_id, u.id)
                t = fundbook.checked(self, book_id, _marked(self._patched(book_id, u.id, u), current), current)
                updated.append(self._postable(book_id, engine.transaction_directive(t, u.id), kinds))
                rows.append(self.store.get(book_id, u.id))
            deleted = [self.store.get(book_id, d.id) for d in changes.delete]
            self._guard(
                book_id,
                header,
                [(None, d.text) for d in created]
                + [(r.text, d.text) for r, d in zip(rows, updated)]
                + [(r.text, None) for r in deleted],
                list(zip(rows, updated)),
                staging=staging,
            )
            self._write(book_id, created + updated)
            self.store.delete(book_id, [d.id for d in changes.delete])
        return created

    def _default_open(self, book_id: str, parent: models.Account, tree: dict[str, models.Account]) -> datetime.date:
        """Early enough for the account to take any of the book's transactions."""
        if parent.open:
            return parent.open
        under = [x.open for x in tree.values() if x.open and x.name.startswith(parent.name + ":")]
        if under:
            return min(under)
        first = self.store.find(book_id, limit=1)
        return datetime.date.fromisoformat(first[0].date) if first else datetime.date.today()

    def _insert(self, book_id: str, directive: engine.Directive) -> engine.Directive:
        self._header(book_id)
        with self.store.transaction():
            if self.store.get(book_id, directive.id) is not None:
                raise ValueError(f"directive {directive.id} already exists")
            self._write(book_id, [directive])
        return directive

    def _put(self, book_id: str, directive: engine.Directive, expected: str | None = None) -> engine.Directive:
        with self.store.transaction():
            if expected is not None:
                self.store.check_version(book_id, directive.id, expected)
            self._write(book_id, [directive])
        return directive

    def _write(self, book_id: str, directives: list[engine.Directive]) -> None:
        """Put directives, then make sure every account they post to opens by its first posting.

        An account's open date is incidental here: it's whenever its history starts. So a posting
        dated before it (an opening balance moved back, or an old import categorized into a new
        account) moves the open back to meet it, rather than leaving the book invalid.
        """
        self.store.put(book_id, directives)
        accounts = {p.account for d in directives for p in d.postings}
        if not accounts:
            return
        earliest = {
            account: datetime.date.fromisoformat(date)
            for account, date in self.store.first_postings(book_id, accounts).items()
        }
        opens = [r.text for r in self.store.find(book_id, kind="open", limit=None)]
        moved = engine.moved_opens(opens, earliest)
        if moved:
            self.store.put(book_id, moved)

    # The engine

    def load(self, book_id: str) -> engine.Loaded:
        """The booked, validated book, cached until the book next changes."""
        header = self._header(book_id)
        with self._load_lock:
            seq = self.store.book_seq(book_id)
            cached = self._loaded.get(book_id)
            if cached is not None and cached[0] == seq:
                return cached[1]
            loaded = engine.load(header, [r.text for r in self.store.live(book_id)])
            self._loaded[book_id] = (seq, loaded)
            return loaded

    def problems(self, book_id: str) -> list[engine.Problem]:
        return self.load(book_id).problems

    def query(self, book_id: str, bql: str) -> tuple[list[str], list[list]]:
        return engine.query(self.load(book_id), bql)


def _attachment(row) -> models.Attachment:
    return models.Attachment(
        id=row["id"],
        transaction_id=row["directive_id"],
        filename=row["filename"],
        content_type=row["content_type"],
        size=row["size"],
        sha256=row["sha256"],
        created_at=row["created_at"],
    )


def _parts(text: str | None) -> list[models.CompactPosting]:
    """A ledger row's postings under a node ("account number currency" or "account ?", ';'-joined)."""
    out = []
    for piece in (text or "").split(";"):
        if not piece:
            continue
        account, _, rest = piece.partition(" ")
        number, _, currency = rest.partition(" ")
        amount = models.Amount(number=number, currency=currency) if rest != "?" else None
        out.append(models.CompactPosting(account=account, amount=amount))
    return out


def _marked(t: models.TransactionIn, current: models.TransactionIn | None = None) -> models.TransactionIn:
    """`t` with its postings' reconciled marks as they are in `current`, whatever it says itself:
    marks belong to reconciliations (M14), so an edit keeps them, and a new transaction has none.
    A posting keeps its mark while it stays in the same account (the nth posting to an account
    takes the nth's mark)."""
    held: dict[str, list] = {}
    for p in current.postings if current else []:
        held.setdefault(p.account, []).append(p.meta.get(engine.RECONCILED_KEY))
    postings = []
    for p in t.postings:
        meta = {k: v for k, v in p.meta.items() if k != engine.RECONCILED_KEY}
        mark = held[p.account].pop(0) if held.get(p.account) else None
        if mark is not None:
            meta[engine.RECONCILED_KEY] = mark
        postings.append(p.model_copy(update={"meta": meta}))
    return t.model_copy(update={"postings": postings})


def _net(effects: list[fundbook.Effect]) -> list[models.FundLine]:
    """What a transaction does to each fund, Unallocated left out."""
    return [
        models.FundLine(fund=f, amount=models.Amount(number=engine.decimal_text(n), currency=c))
        for (f, c), n in sorted(fundbook.net(effects).items())
        if f != fundbook.UNALLOCATED
    ]


def _shares(found: dict[tuple[str, str], Decimal]) -> list[models.FundShare]:
    return [
        models.FundShare(fund=f, amount=models.Amount(number=engine.decimal_text(n), currency=c))
        for (f, c), n in sorted(found.items())
        if n != 0
    ]


def _merged(shares: list[models.FundShare]) -> list[models.FundShare]:
    found: dict[tuple[str, str], Decimal] = {}
    for s in shares:
        key = (s.fund, s.amount.currency)
        found[key] = found.get(key, Decimal(0)) + Decimal(s.amount.number)
    return _shares(found)


def _amount(value: tuple[Decimal, str] | None) -> models.Amount | None:
    return None if value is None else models.Amount(number=engine.decimal_text(value[0]), currency=value[1])


# Compact transactions, kept per book version (`Ledger.compact`): what funds and the lens make of
# each, by ID. A new version starts afresh; a few books' latest are kept.
_COMPACT: dict[tuple[str, str, str | None], tuple[int, dict[str, models.CompactTransaction]]] = {}


def _compact_memo(path: str, book_id: str, lens: str | None, seq: int) -> dict[str, models.CompactTransaction]:
    key = (path, book_id, lens)
    found = _COMPACT.get(key)
    if found is None or found[0] != seq:
        if len(_COMPACT) > 32:
            _COMPACT.clear()
        found = (seq, {})
        _COMPACT[key] = found
    return found[1]


def _compact_transactions(rows: list) -> list[models.CompactTransaction]:
    """Compact transactions from `Store.compact`'s rows (one per posting, a transaction's
    together, in order)."""
    out: list[models.CompactTransaction] = []
    for r in rows:
        if not out or out[-1].id != r["id"]:
            out.append(
                models.CompactTransaction(
                    id=r["id"],
                    date=datetime.date.fromisoformat(r["date"]),
                    flag=r["flag"],
                    payee=r["payee"],
                    narration=r["narration"],
                    opening=bool(r["opening"]),
                    tags=split_tags(r["tags"]),
                    postings=[],
                )
            )
        amount = models.Amount(number=r["amount"], currency=r["amount_currency"]) if r["amount"] is not None else None
        # What a posting in another commodity weighs in the book's currency (its cost, or
        # price): cash flow nets a purchase of shares against the cash that paid for it.
        weight = (
            models.Amount(number=r["weight"], currency=r["weight_currency"])
            if r["weight"] is not None and r["weight_currency"] != r["amount_currency"]
            else None
        )
        out[-1].postings.append(
            models.CompactPosting(
                account=r["account"],
                amount=amount,
                weight=weight,
                reconciled=r["reconciled"],
                flag=r["posting_flag"],
                memo=r["memo"],
                tags=split_tags(r["split_tags"]),
                fund=r["fund"],
            )
        )
    return out

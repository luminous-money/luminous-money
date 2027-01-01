/**
 * Covers: each day a budget would have ended below zero, and what covered it. Unallocated covers
 * what nothing else does, and each of those waits at the top, oldest first, until someone who can
 * change the book confirms it or takes it from another fund. Below, every cover, newest first:
 * Unallocated's can still be taken from another fund, and a move that took its place changed or
 * deleted (which brings Unallocated's back).
 */
import { useState } from "react";
import { Link } from "wouter";

import { coverKey, type BookCover } from "../../shared/covers.js";
import { UNALLOCATED } from "../../shared/funds.js";
import { Crumbs } from "../components/Crumbs.js";
import { MoveMoneyDialog } from "../components/Funds.js";
import { BusyButton, Loading } from "../components/Loading.js";
import { formatMoney, isZero } from "../lib/decimal.js";
import { formatDay } from "../lib/format.js";
import { pickable } from "../lib/funds.js";
import { withBack } from "../lib/navigation.js";
import { explain, useCanWrite, useConfirmCovers, useCovers, useFunds } from "../lib/queries.js";

const money = (a: { number: string; currency: string }) => formatMoney(a.number, a.currency);

/** How many past covers show at first, and with each Show more. */
const PAGE = 30;

type Move = BookCover["moves"][number];

export function CoversPage({ book }: { book: string }) {
  const covers = useCovers(book);
  const canWrite = useCanWrite(book);
  const listing = useFunds(book).data;
  const confirmAll = useConfirmCovers(book);
  const [shown, setShown] = useState(PAGE);
  const [dialog, setDialog] = useState<{ cover: BookCover } | { move: Move } | null>(null);
  const all = covers.data ?? [];
  const waiting = all.filter((c) => c.unconfirmed);
  const past = all.filter((c) => !c.unconfirmed).reverse();

  const card = (c: BookCover) => (
    <CoverCard
      key={coverKey(c)}
      book={book}
      cover={c}
      canWrite={canWrite}
      confirming={confirmAll.isPending}
      // Once the funds are read, so it starts from another fund.
      onTake={listing && (() => setDialog({ cover: c }))}
      onChange={(move) => setDialog({ move })}
    />
  );

  return (
    <main>
      <header className="page-head">
        <Crumbs />
        <h1>Covers</h1>
        <p className="muted">When a budget ran out, and what made up the difference</p>
      </header>
      {covers.isPending && <Loading />}
      {covers.error && <p className="card error">{explain(covers.error)}</p>}

      {covers.data && (
        <section aria-label="To confirm">
          <div className="account-card-top">
            <h2 className="section-title">To confirm</h2>
            {canWrite && waiting.length > 1 && (
              <BusyButton
                busy={confirmAll.isPending}
                label="Confirming…"
                onClick={() => confirmAll.mutate(waiting)}
              >
                Confirm all
              </BusyButton>
            )}
          </div>
          {confirmAll.error && <p className="card error">{explain(confirmAll.error)}</p>}
          {waiting.length > 0 ? (
            <ol className="stack plain-list">{waiting.map(card)}</ol>
          ) : (
            <p className="card done">Nothing to confirm.</p>
          )}
        </section>
      )}

      {past.length > 0 && (
        <section className="past-covers" aria-label="Past covers">
          <h2 className="section-title">Past covers</h2>
          <ol className="stack plain-list">{past.slice(0, shown).map(card)}</ol>
          {past.length > shown && (
            <div className="actions">
              <button type="button" onClick={() => setShown(shown + PAGE)}>
                Show more
              </button>
            </div>
          )}
        </section>
      )}

      {dialog && "cover" in dialog && (
        <MoveMoneyDialog
          book={book}
          start={{
            to: dialog.cover.fund,
            // Another fund than Unallocated, which is what covered it.
            from: pickable(listing).find((f) => f.name !== dialog.cover.fund)?.name,
            amount: dialog.cover.unallocated,
            date: dialog.cover.date,
            note: `In place of ${UNALLOCATED}'s cover`,
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog && "move" in dialog && (
        <MoveMoneyDialog book={book} move={dialog.move} onClose={() => setDialog(null)} />
      )}
    </main>
  );
}

/** A day's cover: how short the fund was, and each thing that covered it, with what can be done
 * about it. Confirming is the card's own, so several can be confirmed at once. */
function CoverCard({
  book,
  cover: c,
  canWrite,
  confirming,
  onTake,
  onChange,
}: {
  book: string;
  cover: BookCover;
  canWrite: boolean;
  /** All of them are being confirmed. */
  confirming: boolean;
  onTake: (() => void) | undefined;
  onChange: (move: Move) => void;
}) {
  const confirm = useConfirmCovers(book);
  const busy = confirm.isPending || confirming;
  const covered = !isZero(c.unallocated.number);
  return (
    <li className="card cover">
      <div className="account-card-top">
        <h2>
          <Link
            href={withBack(
              `/books/${book}/funds/${encodeURIComponent(c.fund)}`,
              `/books/${book}/covers`
            )}
          >
            {c.fund}
          </Link>
        </h2>
        <span className="small muted">{formatDay(c.date)}</span>
      </div>
      <p>Went {money(c.short)} below zero.</p>
      <ul className="cover-by" aria-label="Covered by">
        {c.moves.map((m) => (
          <li key={m.id}>
            <span>From {m.from_fund}</span>
            <span className="num">{money(m.amount)}</span>
            {canWrite && (
              <button type="button" onClick={() => onChange(m)}>
                Change…
              </button>
            )}
          </li>
        ))}
        {covered && (
          <li>
            <span>From {UNALLOCATED}</span>
            <span className="num">{money(c.unallocated)}</span>
            {canWrite && (
              <button type="button" disabled={busy || !onTake} onClick={onTake}>
                Take it from…
              </button>
            )}
          </li>
        )}
      </ul>
      {canWrite && c.unconfirmed && (
        <div className="actions">
          <BusyButton
            className="primary"
            busy={busy}
            label="Confirming…"
            onClick={() => confirm.mutate([c])}
          >
            Confirm
          </BusyButton>
        </div>
      )}
      {confirm.error && <p className="small error">{explain(confirm.error)}</p>}
    </li>
  );
}

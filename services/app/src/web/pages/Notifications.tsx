/**
 * Notifications (Funds B): what needs attention in the book, in the order it was added, oldest
 * first. Each says what happened, when, and what to do, and opens what needs fixing. Some can be
 * dismissed (a bank feed's problem, which its accounts' pages and Bank connections go on saying;
 * Unallocated covering a budget, which Take it from… replaces with a move from another fund; a
 * goal overspent, which Move money in… brings back);
 * others go once what's wrong is fixed (a sale that needs a fund, a shop's login). A batch of
 * receipts that failed is kept in the queue: Try again carries on from where it stopped, Discard
 * gives up on it.
 */
import type { Notification } from "../../shared/notifications.js";
import { useState } from "react";
import { Link } from "wouter";

import { MoveMoneyDialog } from "../components/Funds.js";
import { displayName } from "../lib/accounts.js";
import { formatDay } from "../lib/format.js";
import { withBack } from "../lib/navigation.js";
import { pickable } from "../lib/funds.js";
import {
  explain,
  useAccounts,
  useDismissNotification,
  useFailedBatch,
  useFunds,
  useNotifications,
} from "../lib/queries.js";
import { Loading } from "../components/Loading.js";
import { Crumbs } from "../components/Crumbs.js";

export function NotificationsPage({ book }: { book: string }) {
  const queue = useNotifications(book);
  const dismiss = useDismissNotification(book);
  const batch = useFailedBatch(book);
  const here = `/books/${book}/notifications`;
  const items = queue.data ?? [];
  const [replacing, setReplacing] = useState<Notification | null>(null);
  const listing = useFunds(
    book,
    items.some((n) => n.kind === "cover" || n.kind === "overspent")
  ).data;
  return (
    <main>
      <header className="page-head">
        <Crumbs />
        <h1>Notifications</h1>
        <p className="muted">What needs you, oldest first</p>
      </header>
      {queue.isPending && <Loading />}
      {queue.error && <p className="card error">{explain(queue.error)}</p>}
      {queue.data && items.length === 0 && (
        <p className="card done">Nothing needs you right now.</p>
      )}
      {items.length > 0 && (
        <ol className="stack notifications" aria-label="Notifications">
          {items.map((n) => (
            <li key={n.id} className="card notification">
              <div className="account-card-top">
                <h2>{n.title}</h2>
                <span className="small muted">{formatDay(n.added.slice(0, 10))}</span>
              </div>
              <p>{n.detail}</p>
              {n.kind === "cover" && n.cover ? (
                <p className="small">
                  {/* Once the funds are read, so it starts from another fund. */}
                  <button type="button" disabled={!listing} onClick={() => setReplacing(n)}>
                    Take it from…
                  </button>{" "}
                  <Link
                    href={withBack(
                      `/books/${book}/funds/${encodeURIComponent(n.cover.fund)}`,
                      here
                    )}
                  >
                    See {n.cover.fund}
                  </Link>
                </p>
              ) : n.kind === "overspent" && n.overspent ? (
                <p className="small">
                  <button type="button" disabled={!listing} onClick={() => setReplacing(n)}>
                    Move money in…
                  </button>{" "}
                  <Link
                    href={withBack(
                      `/books/${book}/funds/${encodeURIComponent(n.overspent.fund)}`,
                      here
                    )}
                  >
                    See {n.overspent.fund}
                  </Link>
                  {n.transaction_id && (
                    <>
                      {" "}
                      <span className="muted">or</span>{" "}
                      <Link
                        href={withBack(`/books/${book}/transactions/${n.transaction_id}`, here)}
                      >
                        open what spent it
                      </Link>
                    </>
                  )}
                </p>
              ) : n.kind === "bank-feed" ? (
                <BankFeedLinks book={book} here={here} notification={n} />
              ) : n.kind === "receipt-failed" && n.receipt_batch ? (
                <p className="small">
                  <button
                    type="button"
                    disabled={batch.retry.isPending || batch.discard.isPending}
                    onClick={() => batch.retry.mutate(n.receipt_batch!)}
                  >
                    Try again
                  </button>{" "}
                  <button
                    type="button"
                    disabled={batch.retry.isPending || batch.discard.isPending}
                    onClick={() => {
                      if (
                        window.confirm(
                          "Discard these receipts? Their photos go, and nothing is made from them."
                        )
                      )
                        batch.discard.mutate(n.receipt_batch!);
                    }}
                  >
                    Discard
                  </button>
                </p>
              ) : n.kind === "shop-card" && n.href ? (
                <p className="small">
                  <Link href={withBack(n.href, here)}>Include or exclude it ›</Link>
                </p>
              ) : n.kind === "bank-account" && n.href ? (
                <p className="small">
                  <Link href={withBack(n.href, here)}>Link it ›</Link>
                </p>
              ) : n.href ? (
                <p className="small">
                  <Link href={n.href}>Log in again ›</Link>
                </p>
              ) : (
                <p className="small">
                  <Link
                    href={withBack(
                      `/books/${book}/review?only=${encodeURIComponent(n.transaction_id ?? "")}`,
                      here
                    )}
                  >
                    Give it a fund in review ›
                  </Link>{" "}
                  <span className="muted">or</span>{" "}
                  <Link href={withBack(`/books/${book}/transactions/${n.transaction_id}`, here)}>
                    open it
                  </Link>
                </p>
              )}
              {n.dismissable ? (
                <div className="actions">
                  <button
                    type="button"
                    disabled={dismiss.isPending}
                    onClick={() => dismiss.mutate(n.id)}
                  >
                    Dismiss
                  </button>
                </div>
              ) : n.kind === "receipt-failed" ? null : (
                <p className="small muted">Goes once it&apos;s fixed.</p>
              )}
            </li>
          ))}
        </ol>
      )}
      {dismiss.error && <p className="card error">{explain(dismiss.error)}</p>}
      {(batch.retry.error ?? batch.discard.error) && (
        <p className="card error">{explain(batch.retry.error ?? batch.discard.error)}</p>
      )}
      {replacing?.cover && (
        <MoveMoneyDialog
          book={book}
          start={{
            to: replacing.cover.fund,
            // Another fund than Unallocated, which is what covered it.
            from: pickable(listing).find((f) => f.name !== replacing.cover!.fund)?.name,
            amount: replacing.cover.amount,
            date: replacing.date,
            note: `In place of Unallocated's cover`,
          }}
          onClose={() => setReplacing(null)}
        />
      )}
      {replacing?.overspent && (
        <MoveMoneyDialog
          book={book}
          start={{
            // From Unallocated unless another fund is picked: the dialog's own default.
            to: replacing.overspent.fund,
            amount: replacing.overspent.short,
            date: replacing.date,
            note: `${replacing.overspent.fund} was overspent`,
          }}
          onClose={() => setReplacing(null)}
        />
      )}
    </main>
  );
}

/** A bank feed's problem: the accounts it names, if any (each page says so until it's fixed),
 * its connection on Bank connections, and SimpleFIN Bridge, where connections are fixed. */
function BankFeedLinks({
  book,
  here,
  notification: n,
}: {
  book: string;
  here: string;
  notification: Notification;
}) {
  const accounts = useAccounts(book).data;
  const name = (account: string) =>
    displayName(accounts?.find((a) => a.name === account) ?? { name: account });
  return (
    <>
      {!!n.accounts?.length && (
        <p className="small">
          About{" "}
          {n.accounts.map((account, i) => (
            <span key={account}>
              {i > 0 && ", "}
              <Link href={withBack(`/books/${book}/accounts/${encodeURIComponent(account)}`, here)}>
                {name(account)}
              </Link>
            </span>
          ))}
        </p>
      )}
      <p className="small">
        {n.external && (
          <>
            <a href={n.external.url} target="_blank" rel="noreferrer">
              {n.external.label}
            </a>{" "}
            <span className="muted">or</span>{" "}
          </>
        )}
        <Link href={withBack(n.href ?? `/books/${book}/connections`, here)}>
          See the connection ›
        </Link>
      </p>
    </>
  );
}

/** Covers: the ledger's, with which still wait for the book to confirm them, and the one
 * notification that says so. */
import { coverKey, type BookCover } from "../shared/covers.js";
import { add, formatMoney, isZero, sameDecimal } from "../shared/decimal.js";
import type { Notification } from "../shared/notifications.js";
import type { AppDb } from "./db.js";
import type { Funds, LedgerPort } from "./ledger.js";
import { dayWords } from "./notifications.js";

/** The book's covers, oldest first. */
export async function bookCovers(
  ledger: LedgerPort,
  db: AppDb,
  book: string,
  since?: string,
  funds: Promise<Funds> = ledger.funds(book)
): Promise<BookCover[]> {
  const [covers, listing] = await Promise.all([ledger.covers(book, since), funds]);
  const muted = new Set(listing.funds.filter((f) => f.muted).map((f) => f.name));
  const start = db.coversStart();
  const confirmed = db.confirmedCovers(book);
  return covers.map((c) => {
    const amount = confirmed.get(coverKey(c));
    return {
      ...c,
      unconfirmed:
        !isZero(c.unallocated.number) &&
        c.date >= start &&
        !muted.has(c.fund) &&
        !(amount !== undefined && sameDecimal(amount, c.unallocated.number)),
    };
  });
}

/** One notification for all that wait, as old as the oldest: it opens Covers, and goes once
 * they're confirmed or covered by other funds. */
export function coversNotification(book: string, covers: BookCover[]): Notification[] {
  const waiting = covers.filter((c) => c.unconfirmed);
  const [first] = waiting;
  if (!first) return [];
  const funds = [...new Set(waiting.map((c) => c.fund))];
  const total = formatMoney(
    waiting.reduce((sum, c) => add(sum, c.unallocated.number), "0"),
    first.unallocated.currency
  );
  const named =
    funds.length > 3
      ? `${funds.slice(0, 2).join(", ")} and ${funds.length - 2} others`
      : funds.join(", ").replace(/, ([^,]*)$/, " and $1");
  return [
    {
      id: "covers",
      kind: "covers",
      added: `${first.date}T23:59:59Z`,
      dismissable: false,
      title: waiting.length === 1 ? "A cover to confirm" : `${waiting.length} covers to confirm`,
      detail:
        waiting.length === 1
          ? `Unallocated covered ${first.fund} by ${total} on ${dayWords(first.date)}.`
          : `Unallocated covered ${named} by ${total} in all.`,
      href: `/books/${book}/covers`,
      count: waiting.length,
    },
  ];
}

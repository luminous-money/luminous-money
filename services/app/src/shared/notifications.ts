/**
 * Notifications (Funds B): what in a book needs someone's attention, oldest first, behind the
 * masthead's bell. Some can be dismissed; others go only when what's wrong is fixed: a sale (or
 * anything else that came in by itself) that takes a share a fund doesn't have, which goes once
 * the transaction is saved with a fund that has it; and a shop's login Amazon wants a person
 * for (Amazon orders), which goes once a sync gets in, and a card Amazon shows that the book
 * hasn't included or excluded while it reads only those included, which goes once it has. A
 * batch of receipts that failed waits for its sender to try it again or discard it. A bank
 * feed's problem (a login its bank wants, say) can be dismissed, by each person for themselves: the accounts it's about say so on
 * their pages, and Bank connections on its connection, until it's fixed. So can a new bank
 * account on a connection shared with all its accounts, until it's linked. And so can a cover
 * (Budgets and goals): Unallocated topping up a budget spending took below zero, which goes once a
 * move from another fund takes its place; and an overspend (2026-12-14): a transaction or move
 * that left a goal worth less than nothing (at that day's prices) while it still was at the day's
 * end, which goes once a move in that day brings it back. Prices alone never make one.
 */
export type Notification = {
  /** Stable while it lasts: the kind and what it's about. */
  id: string;
  /** A sale needing a fund (Funds B), a shop's login needing a person (Amazon orders), a new
   * card on a shop to include or exclude, a batch of receipts that failed after it was sent, a
   * bank feed's problem, a new bank account to link (shared connections), or a cover (Budgets and
   * goals), or an overspent goal. */
  kind:
    | "needs-fund"
    | "shop-login"
    | "shop-card"
    | "receipt-failed"
    | "bank-feed"
    | "bank-account"
    | "cover"
    | "overspent";
  /** When it was added (ISO 8601): the queue's order. */
  added: string;
  /** Whether it can be dismissed; if not, it goes once it's fixed. */
  dismissable: boolean;
  title: string;
  detail: string;
  /** The transaction to open, to fix it (a sale's). */
  transaction_id?: string;
  /** That transaction's date. */
  date?: string;
  /** Where to fix it when it isn't a transaction (a shop's page, to log in again). */
  href?: string;
  /** The book's accounts it's about (a bank feed's problem), each saying so on its page. */
  accounts?: string[];
  /** Where it's fixed outside the app (SimpleFIN Bridge, for a login a bank wants). */
  external?: { label: string; url: string };
  /** A cover's fund and what Unallocated put in (on `date`): Take it from… moves it from
   * another fund. */
  cover?: { fund: string; amount: { number: string; currency: string } };
  /** An overspent goal, and what brings it back to zero (on `date`): Move money in… moves it
   * from another fund. */
  overspent?: { fund: string; short: { number: string; currency: string } };
  /** A failed batch of receipts, kept in the queue: Try again carries on from where it stopped,
   * Discard gives up on it. */
  receipt_batch?: string;
};

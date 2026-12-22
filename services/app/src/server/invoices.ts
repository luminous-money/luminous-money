/**
 * Attach invoice (HSA tracking, Kael 2026-12-21): an Amazon order's invoice fetched on demand
 * for a transaction read from it, where the book says something's eligible and Amazon didn't
 * mark it (so its reader kept none). It's a login and a page or two at Amazon, so it runs in the
 * background, kept as it goes (`invoice_fetch`): the card and the page say "Fetching invoice…"
 * across a reload, a restart carries on, and one that fails says why until it's tried again.
 * Kept beside the transaction rather than on it, so a fetch doesn't change the transaction's
 * version under an edit being made in review (attaching doesn't either).
 */
import { amazonOrders } from "../shared/orders.js";
import type { AppDb } from "./db.js";
import type { LedgerPort } from "./ledger.js";
import type { ShopsPort } from "./shops.js";

export type InvoiceDeps = {
  db: AppDb;
  ledgerFor: (user: string) => LedgerPort;
  shopsFor?: (user: string) => ShopsPort;
};

/** Why a transaction can't have its invoice fetched, or null (and its orders). */
export function invoiceProblem(
  deps: InvoiceDeps,
  meta: Record<string, unknown> | null | undefined,
  attachments: number
): { problem: string } | { orders: string[] } {
  if (!deps.shopsFor) return { problem: "Amazon's reader isn't running here" };
  const orders = amazonOrders(meta);
  if (!orders.length) return { problem: "it wasn't read from an Amazon order" };
  if (attachments) return { problem: "it has a file already" };
  return { orders };
}

/** Start fetching a transaction's invoices as `user`; false if it's fetching already. */
export function startInvoiceFetch(
  deps: InvoiceDeps,
  book: string,
  transaction: string,
  user: string,
  orders: string[]
): boolean {
  if (!deps.db.startInvoiceFetch(book, transaction, user, orders)) return false;
  void fetchInvoices(deps, book, transaction, user, orders);
  return true;
}

/** Fetch and attach each order's invoice; the fetch is gone when done, failed with why if not. */
export async function fetchInvoices(
  deps: InvoiceDeps,
  book: string,
  transaction: string,
  user: string,
  orders: string[]
): Promise<void> {
  try {
    const ledger = deps.ledgerFor(user);
    // Carried on after a restart: one attached since is enough (a file documents it).
    if ((await ledger.transaction(book, transaction)).attachments)
      return deps.db.endInvoiceFetch(transaction);
    const shops = deps.shopsFor!(user);
    for (const order of orders)
      await ledger.attach(book, transaction, await shops.fetchInvoice(book, "amazon", order));
    deps.db.endInvoiceFetch(transaction);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.warn(`invoices: ${book}'s transaction ${transaction}: ${detail}`);
    deps.db.endInvoiceFetch(transaction, detail);
  }
}

/** Carry on the fetches a restart cut off. */
export function resumeInvoiceFetches(deps: InvoiceDeps): void {
  if (!deps.shopsFor) return;
  for (const f of deps.db.invoiceFetches())
    void fetchInvoices(deps, f.book_id, f.transaction_id, f.user_id, f.orders);
}

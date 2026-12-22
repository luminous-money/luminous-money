/**
 * Attach invoice (HSA tracking, Kael 2026-12-21): for a transaction read from an Amazon order,
 * tagged eligible and holding no file, on its review card and its page. The fetch runs on the
 * server (a login and a page or two at Amazon); while it does, the button says "Fetching
 * invoice…" and waits, across a reload; one that failed says why, and the button's back.
 */
import { explain, useFetchInvoice, useInvoiceFetches } from "../lib/queries.js";
import { amazonOrders } from "../../shared/orders.js";
import { HSA_FSA_ELIGIBLE } from "../../shared/tags.js";

/** Whether a transaction is one to offer it on: from an Amazon order, eligible, no file. */
export function invoiceOffered(t: {
  meta?: Record<string, unknown> | null;
  postings: { tags?: string[] | null }[];
  attachments?: number | null;
}): boolean {
  return (
    !t.attachments &&
    amazonOrders(t.meta).length > 0 &&
    t.postings.some((p) => p.tags?.includes(HSA_FSA_ELIGIBLE))
  );
}

export function InvoiceButton({ book, transaction }: { book: string; transaction: string }) {
  const fetches = useInvoiceFetches(book);
  const start = useFetchInvoice(book);
  const mine = fetches.data?.find((f) => f.transaction_id === transaction);
  const fetching = start.isPending || mine?.state === "fetching";
  const failed = fetching
    ? null
    : start.error
      ? explain(start.error)
      : mine?.state === "failed"
        ? mine.detail
        : null;
  return (
    <span className="invoice-fetch">
      <button type="button" disabled={fetching} onClick={() => start.mutate(transaction)}>
        {fetching ? "Fetching invoice…" : "Attach invoice"}
      </button>
      {failed && (
        <span className="error small" role="alert">
          {" "}
          The invoice couldn&apos;t be fetched: {failed}
        </span>
      )}
    </span>
  );
}

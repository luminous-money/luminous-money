/**
 * Lu (the in-app assistant), as `app` tells it what happened: transactions a bank sync or an
 * import brought, a receipt captured (for routines that run after them), and a person or a book
 * deleted (forgotten there too). Optional: without Lu, nothing changes, and nothing waits on it.
 */
export type LuEvent = "sync" | "receipt";

export type LuPort = {
  /** Something happened in a book: told, not waited on. */
  happened(book: string, kind: LuEvent, ids: string[]): void;
  forgetUser(user: string): Promise<void>;
  forgetBook(user: string, book: string): Promise<void>;
};

export function httpLu(base: string, fetcher: typeof fetch = fetch): LuPort {
  return {
    happened(book, kind, ids) {
      if (!ids.length) return;
      fetcher(`${base}/internal/events`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ book, kind, ids }),
      }).catch(() => {
        // Lu isn't deployed, or is down: routines simply don't run for this.
      });
    },
    async forgetUser(user) {
      const response = await fetcher(`${base}/api/lu/v1/me`, {
        method: "DELETE",
        headers: { "x-user-id": user },
      });
      if (!response.ok) throw new Error(`lu said ${response.status}`);
    },
    async forgetBook(user, book) {
      const response = await fetcher(`${base}/api/lu/v1/books/${encodeURIComponent(book)}`, {
        method: "DELETE",
        headers: { "x-user-id": user },
      });
      if (!response.ok) throw new Error(`lu said ${response.status}`);
    },
  };
}

/** The transactions an import (a file's, or a bank feed's) staged: what a routine looks at. */
export const stagedIds = (rows: { outcome?: string; transaction_id?: string | null }[]) =>
  rows.flatMap((r) => (r.outcome === "staged" && r.transaction_id ? [r.transaction_id] : []));

/**
 * What the app server needs from the ledger, as an interface (so the import logic can be tested
 * against a fake), and its real implementation over HTTP, acting as the user. Inside the stack,
 * services trust X-User-Id: Traefik set it on the request that reached us, and we pass it on.
 */
import {
  createLedgerClient,
  type Account,
  type AccountIn,
  type AccountPatch,
  type components,
  type AccountSummary,
  type CompactTransaction,
  type FetchResult,
  type Holdings,
  type PriceOut,
  type TradeIn,
  type TradePreview,
  type Transaction,
  type TransactionIn,
} from "@luminous-money/ledger-client";

import { viaHeader } from "./acting.js";
import type { FileIn } from "./images.js";

export type Book = components["schemas"]["Book"];
export type Attachment = components["schemas"]["Attachment"];
export type Change = components["schemas"]["Change"];
export type LedgerPage = components["schemas"]["LedgerPage"];
export type TransactionEdit = components["schemas"]["TransactionEdit"];
export type PriceIn = components["schemas"]["PriceIn"];
export type PricesOnIn = components["schemas"]["PricesOnIn"];
export type PriceOn = components["schemas"]["PriceOn"];
export type TreeAccount = components["schemas"]["TreeAccount"];
export type PurgePreview = components["schemas"]["PurgePreview"];
export type Purged = components["schemas"]["Purged"];
export type BudgetStatus = components["schemas"]["BudgetStatus"];
export type Member = components["schemas"]["Member"];
export type Role = NonNullable<Book["role"]>;
export type ReconcileState = components["schemas"]["ReconcileState"];
export type ReconcileIn = components["schemas"]["ReconcileIn"];
export type Funds = components["schemas"]["Funds"];
export type Fund = components["schemas"]["Fund"];
export type ShortTransaction = components["schemas"]["ShortTransaction"];
export type Cover = components["schemas"]["Cover"];
export type Overspent = components["schemas"]["Overspent"];
export type FundIn = components["schemas"]["FundIn"];
export type FundAccount = components["schemas"]["FundAccount"];
export type FundAccountIn = components["schemas"]["FundAccountIn"];
export type Reconciled = components["schemas"]["Reconciled"];
export type Reconciliations = components["schemas"]["Reconciliations"];
export type DayBalances = components["schemas"]["DayBalances"];

export class LedgerError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The ledger's code for it, if it gave one ("stale": a version that has moved on). */
    readonly code?: string
  ) {
    super(message);
  }
}

export interface LedgerPort {
  /** The user's books, oldest first. */
  listBooks(): Promise<Book[]>;
  /** The book, if it exists and the user owns it. */
  book(book: string): Promise<Book | undefined>;
  /** A new book, named `name` (unique among the user's books), optionally starting as a copy of
   * Beancount `text` (an export). */
  createBook(name: string, text?: string): Promise<Book>;
  /** Delete the book and everything in it, against the version read. */
  deleteBook(book: string, updated_at: string): Promise<void>;
  accounts(book: string): Promise<Account[]>;
  /** The accounts asked for that exist, with balances and opening-balance dates. */
  summary(book: string, accounts: string[]): Promise<AccountSummary[]>;
  /** A leaf by its full name (nodes on the way are made too), with any of AccountIn's extras:
   * an opening balance, opening holdings. */
  createAccount(book: string, name: string, extra?: Partial<AccountIn>): Promise<Account>;
  /** Open many accounts in one write, in order (a chart of accounts): all of them, or none. */
  createAccounts(book: string, accounts: AccountIn[]): Promise<Account[]>;
  /** Rename or move an account and everything under it (every directive naming them). */
  renameAccount(book: string, account: string, to: string, updated_at?: string): Promise<Account>;
  /** Close an account and its subtree (after an optional closing transfer); the names closed. */
  archiveAccount(
    book: string,
    account: string,
    archive: { date?: string; transfer_to?: string; updated_at?: string }
  ): Promise<string[]>;
  unarchiveAccount(book: string, account: string): Promise<string[]>;
  /** Delete an account and its subtree, moving their splits to `substitute`; the names deleted. */
  deleteAccount(
    book: string,
    account: string,
    substitute?: string,
    updated_at?: string
  ): Promise<string[]>;
  /** What deleting an account with its transactions would do (what goes, what else changes). */
  purgePreview(book: string, account: string): Promise<PurgePreview>;
  /** Delete an account and its subtree with every transaction that posts to them. */
  purgeAccount(book: string, account: string, updated_at?: string): Promise<Purged>;
  /** An account's (or a brokerage's) holdings: units, cost basis, value per commodity. */
  holdings(book: string, account: string): Promise<Holdings>;
  /** Record a price (one per commodity and date: the same date replaces it). */
  addPrice(book: string, price: PriceIn): Promise<PriceOut>;
  /** A commodity's price on each of some days: the book's, else fetched and recorded. */
  pricesOn(book: string, query: PricesOnIn): Promise<PriceOn[]>;
  /** What a trade would write: its transaction (lots booked, gains split), not written. */
  previewTrade(book: string, account: string, trade: TradeIn): Promise<TradePreview>;
  accountLedger(book: string, account: string, cursor?: string): Promise<LedgerPage>;
  /** All of them or none. */
  createTransactions(
    book: string,
    transactions: TransactionIn[],
    options?: Staging
  ): Promise<Transaction[]>;
  transaction(book: string, id: string): Promise<Transaction>;
  /** These transactions, in ledger order; one that's gone is left out. */
  transactionsById(book: string, ids: string[]): Promise<Transaction[]>;
  /** Every transaction from `from` on (or every one), oldest first, compactly: categorizers'
   * context and reports' stream. With `tags`, only those with a split that has every one (M17),
   * every split kept, each with its own tags. */
  compact(
    book: string,
    from?: string,
    tags?: string[],
    lens?: "outflows"
  ): Promise<CompactTransaction[]>;
  /** Change a transaction's fields (only those given), against the version read. */
  patch(
    book: string,
    id: string,
    changes: Partial<Pick<TransactionIn, "postings" | "payee" | "narration" | "flag" | "meta">>,
    updated_at: string,
    options?: Staging
  ): Promise<Transaction>;
  /** Every budget and goal, with what it holds; net worth, Unallocated and where it sits, every
   * account's belongs-to. */
  funds(book: string): Promise<Funds>;
  /** What Unallocated covered of budgets that spending took below zero (and goals, for what
   * they spent before they were created), oldest first. */
  covers(book: string, since?: string): Promise<Cover[]>;
  /** What left a goal worth less than nothing (while it still was at the day's end), oldest
   * first. */
  overspent(book: string, since?: string): Promise<Overspent[]>;
  /** A new budget or goal (a manager). */
  createFund(book: string, fund: FundIn): Promise<Fund>;
  /** From a day, an account belongs to a fund (a manager). */
  createLink(book: string, link: FundAccountIn): Promise<FundAccount>;
  /** Transactions that take a share a fund doesn't have, oldest added first (Funds B). */
  shortTransactions(book: string): Promise<ShortTransaction[]>;
  /** Rename a fund everywhere it's named in the books, history included (a manager). */
  renameFund(book: string, fund: string, to: string, updated_at: string): Promise<Fund>;
  /** Delete a fund and every mention of it in the books (a manager). */
  deleteFund(book: string, fund: string, updated_at: string): Promise<void>;
  /** The book's unconfirmed (`!`) transactions. */
  unconfirmed(book: string): Promise<Transaction[]>;
  /** Who has the book: its owner, then its members (M13). */
  members(book: string): Promise<Member[]>;
  /** Add a member, or change one's role (against the version read): the caller must manage. */
  putMember(
    book: string,
    user: string,
    member: { role: "read" | "write" | "manage"; updated_at?: string | null }
  ): Promise<Member>;
  /** Take a member out (a manager), or leave (the caller themselves). */
  removeMember(book: string, user: string): Promise<void>;
  /** Every account with its balance and its subtree's (the chart of accounts). */
  accountTree(book: string): Promise<TreeAccount[]>;
  /** A commodity's prices, newest first; without one, every commodity's (one call), by
   * commodity. */
  priceHistory(book: string, commodity?: string): Promise<PriceOut[]>;
  /** Every budget in force on `on`, and this month's total, budgets and Other. */
  budgetStatus(book: string, on: string, basis: "period" | "month"): Promise<BudgetStatus>;
  /** Fetch the latest prices of commodities still held that name a source. */
  fetchPrices(book: string): Promise<FetchResult>;
  /** Attach a file to a transaction (M16; at most 5 MB). */
  attach(
    book: string,
    transaction: string,
    file: { name: string; type: string; bytes: Uint8Array }
  ): Promise<Attachment>;
  /** An attachment's file, as it was attached. */
  attachmentFile(book: string, attachment: string): Promise<FileIn>;
  /** Who changed a directive (a transaction), and through what, oldest first (attribution). */
  history(book: string, directive: string): Promise<Change[]>;
  /** Change an account's settings (only those given), against its version. */
  setAccount(book: string, account: string, patch: AccountPatch): Promise<Account>;
  /** What reconciling an account needs, with transactions to 14 days past `through` (M14). */
  reconciliation(book: string, account: string, through?: string): Promise<ReconcileState>;
  /** Reconcile an account with a statement: refused (422) unless it balances. */
  reconcile(book: string, account: string, r: ReconcileIn): Promise<Reconciled>;
  /** The account's reconciliations and balance checks, newest first. */
  reconciliations(book: string, account: string): Promise<Reconciliations>;
  /** An account's balance at the end of each day it changed in [from, to]. */
  dayBalances(book: string, account: string, from: string, to: string): Promise<DayBalances>;
  /** Create, change and delete (with the versions read) in one write, or not at all. Returns
   * the created transactions. */
  applyChanges(
    book: string,
    changes: {
      create: TransactionIn[];
      update?: TransactionEdit[];
      delete: { id: string; updated_at: string }[];
    },
    options?: Staging
  ): Promise<Transaction[]>;
}

/**
 * A write `app` makes by itself (an import, a bank feed, a receipt, a schedule), not one a
 * person made (Funds B): the ledger keeps a transaction that takes a share a fund doesn't have,
 * and lists it as short, rather than refusing it.
 */
export type Staging = { staging?: boolean };

/** Staging: what `app` writes by itself. */
export const STAGING: Staging = { staging: true };

const stagingQuery = (options?: Staging) => (options?.staging ? { staging: true } : {});

/** How many transactions one read by ID asks for. */
const BY_ID = 100;

export function httpLedger(baseUrl: string, userId: string): LedgerPort {
  const client = createLedgerClient({ baseUrl, headers: { "X-User-Id": userId, ...viaHeader() } });
  const unwrap = async <T>(
    call: Promise<{ data?: T; error?: unknown; response: Response }>
  ): Promise<T> => {
    const { data, error, response } = await call;
    if (response.ok && data !== undefined) return data;
    const { detail, code } = (error ?? {}) as { detail?: unknown; code?: string };
    throw new LedgerError(
      response.status,
      typeof detail === "string" ? detail : JSON.stringify(detail ?? response.statusText),
      code
    );
  };

  return {
    listBooks: () => unwrap(client.GET("/api/ledger/v1/books")),
    createBook: (name, text) =>
      unwrap(client.POST("/api/ledger/v1/books", { body: { name, text: text ?? null } })),
    async deleteBook(book, updated_at) {
      const { error, response } = await client.DELETE("/api/ledger/v1/books/{book_id}", {
        params: { path: { book_id: book }, query: { updated_at } },
      });
      if (response.ok) return;
      const detail = (error as { detail?: unknown } | undefined)?.detail;
      throw new LedgerError(
        response.status,
        typeof detail === "string" ? detail : "couldn't delete"
      );
    },
    async book(book) {
      const { data, response } = await client.GET("/api/ledger/v1/books/{book_id}", {
        params: { path: { book_id: book } },
      });
      if (response.status === 404) return undefined;
      if (!data) throw new LedgerError(response.status, "couldn't read the book");
      return data;
    },
    accounts: (book) =>
      unwrap(
        client.GET("/api/ledger/v1/books/{book_id}/accounts", {
          params: { path: { book_id: book } },
        })
      ),
    summary: (book, accounts) =>
      unwrap(
        client.GET("/api/ledger/v1/books/{book_id}/accounts/summary", {
          params: { path: { book_id: book }, query: { account: accounts } },
        })
      ),
    createAccount: (book, name, extra = {}) =>
      unwrap(
        client.POST("/api/ledger/v1/books/{book_id}/accounts", {
          params: { path: { book_id: book } },
          body: { name, kind: "leaf", ...extra },
        })
      ),
    createAccounts: (book, accounts) =>
      unwrap(
        client.POST("/api/ledger/v1/books/{book_id}/accounts/batch", {
          params: { path: { book_id: book } },
          body: accounts,
        })
      ),
    renameAccount: (book, account, to, updated_at) =>
      unwrap(
        client.POST("/api/ledger/v1/books/{book_id}/accounts/{account}/rename", {
          params: { path: { book_id: book, account } },
          body: { to, updated_at: updated_at ?? null },
        })
      ),
    archiveAccount: (book, account, a) =>
      unwrap(
        client.POST("/api/ledger/v1/books/{book_id}/accounts/{account}/archive", {
          params: { path: { book_id: book, account } },
          body: {
            date: a.date ?? null,
            transfer_to: a.transfer_to ?? null,
            updated_at: a.updated_at ?? null,
          },
        })
      ),
    unarchiveAccount: (book, account) =>
      unwrap(
        client.POST("/api/ledger/v1/books/{book_id}/accounts/{account}/unarchive", {
          params: { path: { book_id: book, account } },
        })
      ),
    deleteAccount: (book, account, substitute, updated_at) =>
      unwrap(
        client.DELETE("/api/ledger/v1/books/{book_id}/accounts/{account}", {
          params: { path: { book_id: book, account }, query: { substitute, updated_at } },
        })
      ),
    purgePreview: (book, account) =>
      unwrap(
        client.GET("/api/ledger/v1/books/{book_id}/accounts/{account}/purge", {
          params: { path: { book_id: book, account } },
        })
      ),
    purgeAccount: (book, account, updated_at) =>
      unwrap(
        client.POST("/api/ledger/v1/books/{book_id}/accounts/{account}/purge", {
          params: { path: { book_id: book, account } },
          body: { updated_at: updated_at ?? null },
        })
      ),
    holdings: (book, account) =>
      unwrap(
        client.GET("/api/ledger/v1/books/{book_id}/accounts/{account}/holdings", {
          params: { path: { book_id: book, account } },
        })
      ),
    addPrice: (book, price) =>
      unwrap(
        client.POST("/api/ledger/v1/books/{book_id}/prices", {
          params: { path: { book_id: book } },
          body: price,
        })
      ),
    pricesOn: (book, query) =>
      unwrap(
        client.POST("/api/ledger/v1/books/{book_id}/prices/on", {
          params: { path: { book_id: book } },
          body: query,
        })
      ),
    previewTrade: (book, account, trade) =>
      unwrap(
        client.POST("/api/ledger/v1/books/{book_id}/accounts/{account}/trades/preview", {
          params: { path: { book_id: book, account } },
          body: trade,
        })
      ),
    accountLedger: (book, account, cursor) =>
      unwrap(
        client.GET("/api/ledger/v1/books/{book_id}/accounts/{account}/ledger", {
          params: { path: { book_id: book, account }, query: { cursor, limit: 1000 } },
        })
      ),
    transaction: (book, id) =>
      unwrap(
        client.GET("/api/ledger/v1/books/{book_id}/transactions/{directive_id}", {
          params: { path: { book_id: book, directive_id: id } },
        })
      ),
    transactionsById: async (book, ids) => {
      // In chunks, to keep each request's URL short.
      const chunks = Array.from({ length: Math.ceil(ids.length / BY_ID) }, (_, i) =>
        ids.slice(i * BY_ID, (i + 1) * BY_ID)
      );
      const found = await Promise.all(
        chunks.map((id) =>
          unwrap(
            client.GET("/api/ledger/v1/books/{book_id}/transactions", {
              params: { path: { book_id: book }, query: { id, limit: id.length } },
            })
          )
        )
      );
      return found.flat();
    },
    members: (book) =>
      unwrap(
        client.GET("/api/ledger/v1/books/{book_id}/members", {
          params: { path: { book_id: book } },
        })
      ),
    putMember: (book, user, member) =>
      unwrap(
        client.PUT("/api/ledger/v1/books/{book_id}/members/{user_id}", {
          params: { path: { book_id: book, user_id: user } },
          body: member,
        })
      ),
    removeMember: async (book, user) => {
      const { response, error } = await client.DELETE(
        "/api/ledger/v1/books/{book_id}/members/{user_id}",
        {
          params: { path: { book_id: book, user_id: user } },
        }
      );
      if (response.ok) return;
      const detail = (error as { detail?: unknown } | undefined)?.detail;
      throw new LedgerError(
        response.status,
        typeof detail === "string" ? detail : "couldn't remove"
      );
    },
    accountTree: (book) =>
      unwrap(
        client.GET("/api/ledger/v1/books/{book_id}/accounts/tree", {
          params: { path: { book_id: book } },
        })
      ),
    priceHistory: (book, commodity) =>
      unwrap(
        client.GET("/api/ledger/v1/books/{book_id}/prices", {
          params: { path: { book_id: book }, query: commodity === undefined ? {} : { commodity } },
        })
      ),
    budgetStatus: (book, on, basis) =>
      unwrap(
        client.GET("/api/ledger/v1/books/{book_id}/budgets/status", {
          params: { path: { book_id: book }, query: { on, basis } },
        })
      ),
    compact: (book, from, tags, lens) =>
      unwrap(
        client.GET("/api/ledger/v1/books/{book_id}/transactions/compact", {
          params: {
            path: { book_id: book },
            query: { from, tag: tags?.length ? tags : undefined, ...(lens ? { lens } : {}) },
          },
        })
      ),
    funds: (book) =>
      unwrap(
        client.GET("/api/ledger/v1/books/{book_id}/funds", { params: { path: { book_id: book } } })
      ),
    covers: (book, since) =>
      unwrap(
        client.GET("/api/ledger/v1/books/{book_id}/funds/covers", {
          params: { path: { book_id: book }, query: since ? { since } : {} },
        })
      ),
    overspent: (book, since) =>
      unwrap(
        client.GET("/api/ledger/v1/books/{book_id}/funds/overspent", {
          params: { path: { book_id: book }, query: since ? { since } : {} },
        })
      ),
    createFund: (book, fund) =>
      unwrap(
        client.POST("/api/ledger/v1/books/{book_id}/funds", {
          params: { path: { book_id: book } },
          body: fund,
        })
      ),
    createLink: (book, link) =>
      unwrap(
        client.POST("/api/ledger/v1/books/{book_id}/fund-accounts", {
          params: { path: { book_id: book } },
          body: link,
        })
      ),
    renameFund: (book, fund, to, updated_at) =>
      unwrap(
        client.POST("/api/ledger/v1/books/{book_id}/funds/{name}/rename", {
          params: { path: { book_id: book, name: fund } },
          body: { to, updated_at },
        })
      ),
    async deleteFund(book, fund, updated_at) {
      const { error, response } = await client.DELETE(
        "/api/ledger/v1/books/{book_id}/funds/{name}",
        {
          params: { path: { book_id: book, name: fund }, query: { updated_at } },
        }
      );
      if (response.ok) return;
      const { detail, code } = (error ?? {}) as { detail?: unknown; code?: string };
      throw new LedgerError(
        response.status,
        typeof detail === "string" ? detail : "couldn't delete it",
        code
      );
    },
    patch: (book, id, changes, updated_at, options) =>
      unwrap(
        client.PATCH("/api/ledger/v1/books/{book_id}/transactions/{directive_id}", {
          params: { path: { book_id: book, directive_id: id }, query: stagingQuery(options) },
          body: { ...changes, updated_at },
        })
      ),
    shortTransactions: (book) =>
      unwrap(
        client.GET("/api/ledger/v1/books/{book_id}/funds/short", {
          params: { path: { book_id: book } },
        })
      ),
    fetchPrices: (book) =>
      unwrap(
        client.POST("/api/ledger/v1/books/{book_id}/prices/fetch", {
          params: { path: { book_id: book } },
        })
      ),
    unconfirmed: (book) =>
      unwrap(
        client.GET("/api/ledger/v1/books/{book_id}/transactions", {
          params: { path: { book_id: book }, query: { flag: "!", limit: 5000 } },
        })
      ),
    applyChanges: (book, changes, options) =>
      unwrap(
        client.POST("/api/ledger/v1/books/{book_id}/transactions/changes", {
          params: { path: { book_id: book }, query: stagingQuery(options) },
          body: { ...changes, update: changes.update ?? [] },
        })
      ),
    async attach(book, transaction, file) {
      // The body is the file itself (no multipart), so this goes around the typed client.
      const response = await fetch(
        `${baseUrl}/api/ledger/v1/books/${encodeURIComponent(book)}/transactions/${encodeURIComponent(transaction)}/attachments?filename=${encodeURIComponent(file.name)}`,
        {
          method: "POST",
          headers: {
            "X-User-Id": userId,
            ...viaHeader(),
            "content-type": file.type || "application/octet-stream",
          },
          body: file.bytes,
        }
      );
      const body = (await response.json().catch(() => ({}))) as Partial<Attachment> & {
        detail?: unknown;
      };
      if (!response.ok || !body.id)
        throw new LedgerError(
          response.status,
          typeof body.detail === "string" ? body.detail : "couldn't attach the file"
        );
      return body as Attachment;
    },
    async attachmentFile(book, attachment) {
      const response = await fetch(
        `${baseUrl}/api/ledger/v1/books/${encodeURIComponent(book)}/attachments/${encodeURIComponent(attachment)}`,
        { headers: { "X-User-Id": userId, ...viaHeader() } }
      );
      if (!response.ok) throw new LedgerError(response.status, "couldn't read the attachment");
      const disposition = response.headers.get("content-disposition") ?? "";
      return {
        name: /filename="([^"]*)"/.exec(disposition)?.[1] || "attachment",
        type: (response.headers.get("content-type") ?? "").split(";")[0]!.trim(),
        bytes: new Uint8Array(await response.arrayBuffer()),
      };
    },
    history: (book, directive) =>
      unwrap(
        client.GET("/api/ledger/v1/books/{book_id}/directives/{directive_id}/history", {
          params: { path: { book_id: book, directive_id: directive } },
        })
      ),
    setAccount: (book, account, patch) =>
      unwrap(
        client.PATCH("/api/ledger/v1/books/{book_id}/accounts/{account}", {
          params: { path: { book_id: book, account } },
          body: patch,
        })
      ),
    reconciliation: (book, account, through) =>
      unwrap(
        client.GET("/api/ledger/v1/books/{book_id}/accounts/{account}/reconciliation", {
          params: { path: { book_id: book, account }, query: { through } },
        })
      ),
    reconcile: (book, account, r) =>
      unwrap(
        client.POST("/api/ledger/v1/books/{book_id}/accounts/{account}/reconciliations", {
          params: { path: { book_id: book, account } },
          body: r,
        })
      ),
    reconciliations: (book, account) =>
      unwrap(
        client.GET("/api/ledger/v1/books/{book_id}/accounts/{account}/reconciliations", {
          params: { path: { book_id: book, account } },
        })
      ),
    dayBalances: (book, account, from, to) =>
      unwrap(
        client.GET("/api/ledger/v1/books/{book_id}/accounts/{account}/balances", {
          params: { path: { book_id: book, account }, query: { from, to } },
        })
      ),
    createTransactions: (book, transactions, options) =>
      unwrap(
        client.POST("/api/ledger/v1/books/{book_id}/transactions/batch", {
          params: { path: { book_id: book }, query: stagingQuery(options) },
          body: transactions,
        })
      ),
  };
}

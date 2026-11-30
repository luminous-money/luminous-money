/** The ledger API, reached through the same origin that served the app. */
import {
  createLedgerClient,
  type Account,
  type AccountIn,
  type AccountPatch,
  type AccountSummary,
  type CommodityOut,
  type Holdings,
  type PriceOut,
  type TradeIn,
  type TradePreview,
  type components as Components,
  type Book,
  type components,
  type LedgerPage,
  type Transaction,
  type TransactionIn,
} from "@luminous-money/ledger-client";

import { statusMessage } from "./format.js";
import { apiFetch } from "./session.js";

// Every call refreshes the session on a 401 (see session.ts).
export const ledger = createLedgerClient({
  baseUrl: window.location.origin,
  fetch: (request) => apiFetch(request),
});

export type TreeAccount = Components["schemas"]["TreeAccount"];
export type JournalPage = Components["schemas"]["JournalPage"];
export type JournalRow = Components["schemas"]["JournalRow"];
export type FundBudgetVersion = Components["schemas"]["FundBudgetVersion"];
export type FundBudgetIn = Components["schemas"]["FundBudgetIn"];
export type SpendingTotal = Components["schemas"]["SpendingTotal"];
export type BudgetSummary = Components["schemas"]["BudgetSummary"];
export type BudgetLine = Components["schemas"]["BudgetLine"];
export type BudgetStatus = Components["schemas"]["BudgetStatus"];
export type BudgetBasis = BudgetStatus["basis"];
export type Reconciliations = Components["schemas"]["Reconciliations"];
export type Reconciliation = Components["schemas"]["Reconciliation"];
export type Attachment = Components["schemas"]["Attachment"];
export type TagUse = Components["schemas"]["TagUse"];
export type Funds = Components["schemas"]["Funds"];
export type Fund = Components["schemas"]["Fund"];
export type FundLine = Components["schemas"]["FundLine"];
export type FundIn = Components["schemas"]["FundIn"];
export type FundPatch = Components["schemas"]["FundPatch"];
export type FundHistory = Components["schemas"]["FundHistory"];
export type FundEntry = Components["schemas"]["FundEntry"];
export type FundMove = Components["schemas"]["FundMove"];
export type FundMoveIn = Components["schemas"]["FundMoveIn"];
export type FundMovePatch = Components["schemas"]["FundMovePatch"];
export type FundHolding = Components["schemas"]["FundHolding"];
export type FundAccount = Components["schemas"]["FundAccount"];
export type FundAccountIn = Components["schemas"]["FundAccountIn"];
export type FundAccountPatch = Components["schemas"]["FundAccountPatch"];
export type FundAccountPreview = Components["schemas"]["FundAccountPreview"];
export type FundAccountEffect = Components["schemas"]["FundAccountEffect"];
export type FundShare = Components["schemas"]["FundShare"];
export type Cover = Components["schemas"]["Cover"];
export type ShortTransaction = Components["schemas"]["ShortTransaction"];

export type TransactionChanges = Omit<components["schemas"]["TransactionPatch"], "updated_at">;
export type AccountKind = components["schemas"]["AccountIn"]["kind"];
/** Where a ledger page is: older than `cursor`, newer than `after`, or from `date` back. */
export type LedgerPageAt = { cursor?: string; after?: string; date?: string };
/** Which of the journal's transactions to list: reconciled or not; with a split that has every
 * one of `tags` (M17); whose payee, narration or a split's memo has every word of `q`; with a split in any
 * of `accounts` or under one; counted in budgets or kept out of them (`budgeted`). */
export type JournalFilter = {
  reconciled?: boolean;
  tags?: string[];
  q?: string;
  accounts?: string[];
  budgeted?: boolean;
  /** Only those holding a file, a receipt say (true), or none (false): HSA tracking's "No
   * receipt", with the `hsa-fsa-eligible` tag. */
  attached?: boolean;
  /** "outflows": each one's splits as outflows read them, as Reports do (what's paid into an
   * account that counts as spending added as spending, what's paid out of one masked). */
  lens?: "outflows";
};

/** An API error with its status, so callers can tell a conflict (409) from a rejection (422),
 * and the server's code for it, if it gave one. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string
  ) {
    super(message);
  }

  get conflict() {
    return this.status === 409;
  }

  /** An edit made against a version that has since moved on (a 409 the server marks "stale"),
   * as opposed to the other conflicts (a name already taken, say). */
  get stale() {
    return this.conflict && this.code === "stale";
  }
}

type Result<T> = { data?: T; error?: unknown; response: Response };

/** Unwrap a client call, turning API errors into readable exceptions. */
export async function unwrap<T>(call: Promise<Result<T>>): Promise<T> {
  const { data, error, response } = await call;
  if (response.ok && data !== undefined) return data;
  throw new ApiError(
    response.status,
    describe(error) ?? statusMessage(response.status, response.statusText),
    (error as { code?: string } | undefined)?.code
  );
}

function describe(error: unknown): string | undefined {
  const detail = (error as { detail?: unknown } | undefined)?.detail;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    return detail
      .map((d) => (typeof d === "string" ? d : ((d as { msg?: string }).msg ?? JSON.stringify(d))))
      .join("; ");
  }
  return undefined;
}

export const api = {
  // Books are listed, created and deleted through the app API (appApi), which keeps their settings.

  renameBook: (book_id: string, name: string, version: string): Promise<Book> =>
    unwrap(
      ledger.PATCH("/api/ledger/v1/books/{book_id}", {
        params: { path: { book_id } },
        body: { name, updated_at: version },
      })
    ),

  /** What an account (and everything under it) holds, valued. */
  holdings: (book_id: string, account: string): Promise<Holdings> =>
    unwrap(
      ledger.GET("/api/ledger/v1/books/{book_id}/accounts/{account}/holdings", {
        params: { path: { book_id, account } },
      })
    ),

  commodities: (book_id: string): Promise<CommodityOut[]> =>
    unwrap(
      ledger.GET("/api/ledger/v1/books/{book_id}/commodities", { params: { path: { book_id } } })
    ),

  setCommodity: (
    book_id: string,
    currency: string,
    body: {
      name: string | null;
      price_source: string | null;
      stale_after: number | null;
      updated_at: string | null;
    }
  ): Promise<CommodityOut> =>
    unwrap(
      ledger.PUT("/api/ledger/v1/books/{book_id}/commodities/{currency}", {
        params: { path: { book_id, currency } },
        body,
      })
    ),

  addPrice: (
    book_id: string,
    body: { date: string; commodity: string; price: { number: string; currency: string } }
  ): Promise<PriceOut> =>
    unwrap(
      ledger.POST("/api/ledger/v1/books/{book_id}/prices", { params: { path: { book_id } }, body })
    ),

  revalue: (
    book_id: string,
    account: string,
    body: { date: string; value: { number: string; currency: string } }
  ): Promise<Transaction> =>
    unwrap(
      ledger.POST("/api/ledger/v1/books/{book_id}/accounts/{account}/revalue", {
        params: { path: { book_id, account } },
        body,
      })
    ),

  setAccount: (book_id: string, account: string, body: AccountPatch): Promise<Account> =>
    unwrap(
      ledger.PATCH("/api/ledger/v1/books/{book_id}/accounts/{account}", {
        params: { path: { book_id, account } },
        body,
      })
    ),

  previewTrade: (book_id: string, account: string, body: TradeIn): Promise<TradePreview> =>
    unwrap(
      ledger.POST("/api/ledger/v1/books/{book_id}/accounts/{account}/trades/preview", {
        params: { path: { book_id, account } },
        body,
      })
    ),

  trade: (book_id: string, account: string, body: TradeIn): Promise<Transaction> =>
    unwrap(
      ledger.POST("/api/ledger/v1/books/{book_id}/accounts/{account}/trades", {
        params: { path: { book_id, account } },
        body,
      })
    ),

  /** The accounts asked for that exist, with balances and opening-balance dates. */
  summary: (book_id: string, accounts: string[]): Promise<AccountSummary[]> =>
    unwrap(
      ledger.GET("/api/ledger/v1/books/{book_id}/accounts/summary", {
        params: { path: { book_id }, query: { account: accounts } },
      })
    ),

  /** A page of an account's ledger: the newest, or one either side of a row, or from a date. */
  accountLedger: (
    book_id: string,
    account: string,
    page: LedgerPageAt = {},
    { reconciled, tags = [], q, attached }: JournalFilter = {}
  ): Promise<LedgerPage> =>
    unwrap(
      ledger.GET("/api/ledger/v1/books/{book_id}/accounts/{account}/ledger", {
        params: {
          path: { book_id, account },
          query: {
            ...page,
            limit: 200,
            reconciled,
            tag: tags.length ? tags : undefined,
            q: q?.trim() || undefined,
            attached,
          },
        },
      })
    ),

  /** A page of the book's journal: every account's transactions, newest first, paged as an
   * account's ledger is, filtered as `filter` says (see `JournalFilter`). */
  journal: (
    book_id: string,
    page: LedgerPageAt = {},
    { reconciled, tags = [], q, accounts = [], budgeted, attached, lens }: JournalFilter = {}
  ): Promise<JournalPage> =>
    unwrap(
      ledger.GET("/api/ledger/v1/books/{book_id}/journal", {
        params: {
          path: { book_id },
          query: {
            ...page,
            limit: 200,
            reconciled,
            tag: tags.length ? tags : undefined,
            q: q?.trim() || undefined,
            account: accounts.length ? accounts : undefined,
            budgeted,
            attached,
            lens,
          },
        },
      })
    ),

  /** Every fund with what it holds, net worth, and Unallocated (Funds A). */
  funds: (book_id: string): Promise<Funds> =>
    unwrap(ledger.GET("/api/ledger/v1/books/{book_id}/funds", { params: { path: { book_id } } })),

  /** A fund and its history, newest first, with a running balance. */
  fundHistory: (book_id: string, name: string): Promise<FundHistory> =>
    unwrap(
      ledger.GET("/api/ledger/v1/books/{book_id}/funds/{name}/entries", {
        params: { path: { book_id, name } },
      })
    ),

  createFund: (book_id: string, body: FundIn): Promise<Fund> =>
    unwrap(
      ledger.POST("/api/ledger/v1/books/{book_id}/funds", { params: { path: { book_id } }, body })
    ),

  patchFund: (book_id: string, name: string, body: FundPatch): Promise<Fund> =>
    unwrap(
      ledger.PATCH("/api/ledger/v1/books/{book_id}/funds/{name}", {
        params: { path: { book_id, name } },
        body,
      })
    ),

  archiveFund: (
    book_id: string,
    name: string,
    body: { updated_at: string; date?: string | null; to: string }
  ): Promise<Fund> =>
    unwrap(
      ledger.POST("/api/ledger/v1/books/{book_id}/funds/{name}/archive", {
        params: { path: { book_id, name } },
        body,
      })
    ),

  unarchiveFund: (book_id: string, name: string, updated_at: string): Promise<Fund> =>
    unwrap(
      ledger.POST("/api/ledger/v1/books/{book_id}/funds/{name}/unarchive", {
        params: { path: { book_id, name } },
        body: { updated_at },
      })
    ),

  async deleteFund(book_id: string, name: string, updated_at: string) {
    const { response, error } = await ledger.DELETE("/api/ledger/v1/books/{book_id}/funds/{name}", {
      params: { path: { book_id, name }, query: { updated_at } },
    });
    if (!response.ok) throw new ApiError(response.status, describe(error) ?? "couldn't delete it");
  },

  /** Move money from one fund to another (either can be Unallocated): no account changes. */
  moveFunds: (book_id: string, body: FundMoveIn): Promise<FundMove> =>
    unwrap(
      ledger.POST("/api/ledger/v1/books/{book_id}/fund-moves", {
        params: { path: { book_id } },
        body,
      })
    ),

  /** Several moves in one write (a move with several amounts): all of them, or none. */
  moveFundsBatch: (book_id: string, moves: FundMoveIn[]): Promise<FundMove[]> =>
    unwrap(
      ledger.POST("/api/ledger/v1/books/{book_id}/fund-moves/batch", {
        params: { path: { book_id } },
        body: { moves },
      })
    ),

  /** A commodity's prices, newest first. */
  prices: (book_id: string, commodity: string): Promise<PriceOut[]> =>
    unwrap(
      ledger.GET("/api/ledger/v1/books/{book_id}/prices", {
        params: { path: { book_id }, query: { commodity } },
      })
    ),

  /** Transactions that take a share a fund doesn't have (Funds B). */
  shortTransactions: (book_id: string): Promise<ShortTransaction[]> =>
    unwrap(
      ledger.GET("/api/ledger/v1/books/{book_id}/funds/short", { params: { path: { book_id } } })
    ),

  /** From a day, an account belongs to a fund (a manager): a budget for an expense account, a
   * goal for any other, or Unallocated to keep it out. */
  createLink: (book_id: string, body: FundAccountIn): Promise<FundAccount> =>
    unwrap(
      ledger.POST("/api/ledger/v1/books/{book_id}/fund-accounts", {
        params: { path: { book_id } },
        body,
      })
    ),

  /** What making, changing or deleting a belongs-to would do to each fund today. */
  previewLink: (book_id: string, body: FundAccountPreview): Promise<FundAccountEffect> =>
    unwrap(
      ledger.POST("/api/ledger/v1/books/{book_id}/fund-accounts/preview", {
        params: { path: { book_id } },
        body,
      })
    ),

  patchLink: (book_id: string, link_id: string, body: FundAccountPatch): Promise<FundAccount> =>
    unwrap(
      ledger.PATCH("/api/ledger/v1/books/{book_id}/fund-accounts/{link_id}", {
        params: { path: { book_id, link_id } },
        body,
      })
    ),

  async deleteLink(book_id: string, link_id: string, updated_at: string) {
    const { response, error } = await ledger.DELETE(
      "/api/ledger/v1/books/{book_id}/fund-accounts/{link_id}",
      { params: { path: { book_id, link_id }, query: { updated_at } } }
    );
    if (!response.ok) throw new ApiError(response.status, describe(error) ?? "couldn't delete it");
  },

  /** What Unallocated covered of funds that spending took below zero, oldest first. */
  covers: (book_id: string, since?: string): Promise<Cover[]> =>
    unwrap(
      ledger.GET("/api/ledger/v1/books/{book_id}/funds/covers", {
        params: { path: { book_id }, query: since ? { since } : {} },
      })
    ),

  patchMove: (book_id: string, move_id: string, body: FundMovePatch): Promise<FundMove> =>
    unwrap(
      ledger.PATCH("/api/ledger/v1/books/{book_id}/fund-moves/{move_id}", {
        params: { path: { book_id, move_id } },
        body,
      })
    ),

  async deleteMove(book_id: string, move_id: string, updated_at: string) {
    const { response, error } = await ledger.DELETE(
      "/api/ledger/v1/books/{book_id}/fund-moves/{move_id}",
      {
        params: { path: { book_id, move_id }, query: { updated_at } },
      }
    );
    if (!response.ok) throw new ApiError(response.status, describe(error) ?? "couldn't delete it");
  },

  /** The book's tags (M17), alphabetically, each with how many transactions have it. */
  tags: (book_id: string): Promise<TagUse[]> =>
    unwrap(ledger.GET("/api/ledger/v1/books/{book_id}/tags", { params: { path: { book_id } } })),

  /** A transaction's attachments (M16), oldest first. */
  attachments: (book_id: string, transaction: string): Promise<Attachment[]> =>
    unwrap(
      ledger.GET("/api/ledger/v1/books/{book_id}/transactions/{directive_id}/attachments", {
        params: { path: { book_id, directive_id: transaction } },
      })
    ),

  async detach(book_id: string, attachment: string) {
    const { response, error } = await ledger.DELETE(
      "/api/ledger/v1/books/{book_id}/attachments/{attachment_id}",
      { params: { path: { book_id, attachment_id: attachment } } }
    );
    if (!response.ok) throw new ApiError(response.status, describe(error) ?? "couldn't remove it");
  },

  /** Where an attachment's file is (the session's cookie lets an <img> load it). */
  attachmentUrl: (book_id: string, attachment: string) =>
    `/api/ledger/v1/books/${encodeURIComponent(book_id)}/attachments/${encodeURIComponent(attachment)}`,

  /** An account's reconciliations (and balance checks from imported books), newest first. */
  reconciliations: (book_id: string, account: string): Promise<Reconciliations> =>
    unwrap(
      ledger.GET("/api/ledger/v1/books/{book_id}/accounts/{account}/reconciliations", {
        params: { path: { book_id, account } },
      })
    ),

  /** Undo an account's latest reconciliation. */
  async undoReconciliation(book_id: string, account: string, statement_date: string) {
    const { response, error } = await ledger.DELETE(
      "/api/ledger/v1/books/{book_id}/accounts/{account}/reconciliations/{statement_date}",
      { params: { path: { book_id, account, statement_date } } }
    );
    if (!response.ok) throw new ApiError(response.status, describe(error) ?? "couldn't undo it");
  },

  createTransaction: (book_id: string, body: TransactionIn): Promise<Transaction> =>
    unwrap(
      ledger.POST("/api/ledger/v1/books/{book_id}/transactions", {
        params: { path: { book_id } },
        body,
      })
    ),

  /** The chart of accounts: every account, with its own and its subtree's balances. */
  /** Every budget in force on `on`, measured over its period (or all per month). */
  budgetStatus: (book_id: string, on: string, basis: BudgetBasis): Promise<BudgetStatus> =>
    unwrap(
      ledger.GET("/api/ledger/v1/books/{book_id}/budgets/status", {
        params: { path: { book_id }, query: { on, basis } },
      })
    ),

  /** Set a budget's amount from `start` on (0 ends its refills); null when that left none. */
  setBudget: (
    book_id: string,
    name: string,
    body: FundBudgetIn
  ): Promise<FundBudgetVersion | null> =>
    unwrap(
      ledger.PUT("/api/ledger/v1/books/{book_id}/funds/{name}/budget", {
        params: { path: { book_id, name } },
        body,
      })
    ),

  /** The monthly total's versions, oldest first. */
  spendingTotals: (book_id: string): Promise<SpendingTotal[]> =>
    unwrap(
      ledger.GET("/api/ledger/v1/books/{book_id}/spending-total", { params: { path: { book_id } } })
    ),

  /** Set the monthly total from `start` on (0 ends it; a manager). */
  setSpendingTotal: (
    book_id: string,
    body: { start: string; amount: string; updated_at?: string | null }
  ): Promise<SpendingTotal | null> =>
    unwrap(
      ledger.PUT("/api/ledger/v1/books/{book_id}/spending-total", {
        params: { path: { book_id } },
        body,
      })
    ),

  accountTree: (book_id: string): Promise<TreeAccount[]> =>
    unwrap(
      ledger.GET("/api/ledger/v1/books/{book_id}/accounts/tree", { params: { path: { book_id } } })
    ),

  accounts: (book_id: string): Promise<Account[]> =>
    unwrap(
      ledger.GET("/api/ledger/v1/books/{book_id}/accounts", { params: { path: { book_id } } })
    ),

  createAccount: (book_id: string, body: AccountIn): Promise<Account> =>
    unwrap(
      ledger.POST("/api/ledger/v1/books/{book_id}/accounts", {
        params: { path: { book_id } },
        body,
      })
    ),

  /** Open many accounts in one write (an imported chart of accounts): all, or none. */
  createAccounts: (book_id: string, body: AccountIn[]): Promise<Account[]> =>
    unwrap(
      ledger.POST("/api/ledger/v1/books/{book_id}/accounts/batch", {
        params: { path: { book_id } },
        body,
      })
    ),

  staged: (book_id: string): Promise<Transaction[]> =>
    unwrap(
      ledger.GET("/api/ledger/v1/books/{book_id}/transactions", {
        params: { path: { book_id }, query: { flag: "!", limit: 1000 } },
      })
    ),

  transaction: (book_id: string, directive_id: string): Promise<Transaction> =>
    unwrap(
      ledger.GET("/api/ledger/v1/books/{book_id}/transactions/{directive_id}", {
        params: { path: { book_id, directive_id } },
      })
    ),

  /** Delete a transaction, against the version read. */
  deleteTransaction: async (book_id: string, t: Transaction): Promise<void> => {
    await unwrap(
      ledger.POST("/api/ledger/v1/books/{book_id}/transactions/changes", {
        params: { path: { book_id } },
        body: { create: [], delete: [{ id: t.id, updated_at: t.updated_at }] },
      })
    );
  },

  /** Change only the given fields, against the version read. */
  patch: (
    book_id: string,
    directive_id: string,
    changes: TransactionChanges,
    version: string
  ): Promise<Transaction> =>
    unwrap(
      ledger.PATCH("/api/ledger/v1/books/{book_id}/transactions/{directive_id}", {
        params: { path: { book_id, directive_id } },
        body: { ...changes, updated_at: version },
      })
    ),
};

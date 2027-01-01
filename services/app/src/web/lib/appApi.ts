/** The app API (imports and CSV profiles), at /api/app/v1 on the same origin. */
import type { BulkEdit, BulkResult } from "../../shared/bulk.js";
import type { BookCover, CoverConfirmation } from "../../shared/covers.js";
import type { Notification } from "../../shared/notifications.js";
import type { StoredCharge } from "../../shared/orders.js";
import type { CsvProfile, ImportBatch, ImportResult, ProposedMatch } from "../../shared/imports.js";
import {
  UPCOMING_DAYS,
  type Schedule,
  type ScheduleIn,
  type SchedulePatch,
  type UpcomingOccurrence,
} from "../../shared/schedule.js";
import type { CategoryRule, CategoryRuleIn, CategoryRulePatch } from "../../shared/rules.js";
import type { ProposalSummary } from "../../shared/imports.js";
import type { Book, components } from "@luminous-money/ledger-client";

import type {
  BankConnection,
  BankStatus,
  LinkAttempt,
  LinkPreview,
  LinkRequest,
  RereadPreview,
} from "../../shared/bank-feeds.js";
import type { ChartChoice, ChartPlan } from "../../shared/chart.js";
import type {
  Migration,
  MigrationState,
  ReferenceSummary,
  RuleSuggestion,
  Source,
  Step,
} from "../../shared/migration.js";

import { statusMessage } from "./format.js";
import { ApiError, type Attachment } from "./ledger.js";
import type { PairedTransfer } from "../../shared/transfers.js";
import type { SystemInfo } from "../../shared/system.js";
import type { LoanIn, LoanPatch, LoanRead, LoanRebaseIn, LoanView } from "../../shared/loans.js";
import type { ReconcileDraft, ReconcileView, Reconciled } from "../../shared/reconcile.js";
import type { CashFlow } from "../../shared/cashflow.js";
import type {
  Breakdown,
  LargestTransactions,
  NetWorth,
  SpendingThisMonth,
  TypicalPeriods,
} from "@luminous-money/ledger-graphs-api";
import { apiFetch } from "./session.js";

export type {
  Schedule,
  ScheduleIn,
  SchedulePatch,
  UpcomingOccurrence,
} from "../../shared/schedule.js";
export type { CategoryRule, CategoryRuleIn, RuleConditions } from "../../shared/rules.js";
export type {
  BankAccount,
  BankConnection,
  BankError,
  BankStatus,
  BrokerageActivity,
  LinkAttempt,
  LinkMode,
  LinkPreview,
  LinkRequest,
  RereadPreview,
} from "../../shared/bank-feeds.js";
export type {
  BankComparison,
  ReconcileDraft,
  ReconcileItem,
  ReconcileView,
  Reconciled,
} from "../../shared/reconcile.js";
export type {
  ProposalSummary,
  CsvProfile,
  ImportBatch,
  ImportResult,
  ImportRow,
  Candidate,
  Outcome,
  ProposedMatch,
} from "../../shared/imports.js";

/** A book: the ledger's, with what the app keeps about it. */
export type BookInfo = Book & { time_zone: string | null };
/** Sharing (M13). */
export type Role = "owner" | "manage" | "write" | "read";
export type BookMember = {
  user_id: string;
  role: Role;
  updated_at: string | null;
  name: string | null;
  email: string | null;
};
export type BookInvite = {
  id: string;
  role: Exclude<Role, "owner">;
  /** Whose it is: only the account with this email can accept it. */
  email: string | null;
  label: string | null;
  invited_by: string | null;
  expires_at: string;
  created_at: string;
};
export type Invitation = BookInvite & {
  book: { id: string; name: string };
  state: "open" | "used" | "expired";
  member: boolean;
  /** Whether it names the caller's email. */
  for_you: boolean;
};

export type BreakdownOptions = {
  side: "expenses" | "income" | "funds";
  depth: number;
  /** The first month (YYYY-MM), or "start": the first posting's. */
  from: string;
  /** The last month (YYYY-MM); the server stops at today. */
  through: string;
  /** Drilled into: the accounts just under it. */
  of?: string;
  /** How many slices before Other (6 by default): Other's paging adds more. */
  slices?: number;
  /** Left out: accounts (each with what's under it), and transactions. */
  exclude?: string[];
  excludeTransactions?: string[];
} & ReportReading;

/** A breakdown, and every account at its level in its months, left out or not: what can be left
 * out there. */
export type LevelBreakdown = Breakdown & {
  level: { account: string; label: string }[];
  /** Each transaction left out: when, who, and what it would have added here (null: nothing). */
  left_out: {
    transaction: string;
    date: string | null;
    payee: string | null;
    amount: number | null;
  }[];
};

/** How a report reads the books: only the splits with every one of `tags` (M17), as cash flow
 * or as booked, and with `noGoals`, what goals paid for left out (a once-in-decades
 * roof from its goal, as budgets leave it out). */
export type ReportReading = {
  tags?: string[];
  lens?: Lens;
  noGoals?: boolean;
};

/** How Reports' breakdown and largest read the books: as cash flow (the default: the cash flow
 * card's in and out by category), or as booked. */
export type Lens = "cashflow" | "actual";

/** A split a Cash flow breakdown counts: its share of its transaction's flow (server/reports.ts). */
export type FlowSplit = {
  transaction: string;
  date: string;
  flag: string;
  payee: string | null;
  narration: string | null;
  side: "in" | "out";
  account: string;
  amount: string;
  currency: string;
  memo: string | null;
  tags: string[];
  unconfirmed: boolean;
};

/** `&tag=…` for each tag (M17), and `&lens=actual` for the books as booked. */
const readingQuery = ({ tags = [], lens = "cashflow", noGoals = false }: ReportReading = {}) =>
  tags.map((tag) => `&tag=${encodeURIComponent(tag)}`).join("") +
  (lens === "actual" ? "&lens=actual" : "") +
  (noGoals ? "&goals=without" : "");

export type BookSettings = {
  time_zone: string | null;
  /** 0 Sunday to 6 Saturday. */
  week_start: number;
  updated_at: string | null;
};

/** A price run's result: the ledger's, with when it ran. */
export type PriceFetch = {
  ran_on: string;
  at: string;
  result: {
    fetched: { commodity: string; date: string; price: { number: string; currency: string } }[];
    errors: Record<string, string>;
  };
};

/** An import the app couldn't run, with a code for the ones the user can fix. */
export class ImportError extends ApiError {}

async function json<T>(response: Response): Promise<T> {
  if (response.ok) return (await response.json()) as T;
  const body = (await response.json().catch(() => ({}))) as { detail?: string; code?: string };
  throw new ImportError(
    response.status,
    body.detail ?? statusMessage(response.status, response.statusText),
    body.code
  );
}

/** A chart of accounts to plan or add: its text, and what to do with some of its rows. */
export type ChartUpload = {
  text: string;
  include_hidden?: boolean;
  choices?: Record<string, ChartChoice>;
};

/** An invoice being fetched for a transaction (Attach invoice), or one that failed and why. */
export type InvoiceFetch = {
  transaction_id: string;
  state: "fetching" | "failed";
  detail: string | null;
};

const base = (book: string) => `/api/app/v1/books/${encodeURIComponent(book)}`;

const post = (body: unknown, method = "POST"): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

/** Bank feeds: connections are the user's; links go into a book. */
export const bankFeeds = {
  /** The connections the book sees: the caller's own, and those shared with it. */
  connections: async (book: string): Promise<BankConnection[]> =>
    json(await apiFetch(`${base(book)}/simplefin/connections`)),
  connect: async (setupToken: string): Promise<BankConnection> =>
    json(await apiFetch("/api/app/v1/simplefin/connections", post({ setup_token: setupToken }))),
  disconnect: async (id: string): Promise<void> => {
    const response = await apiFetch(`/api/app/v1/simplefin/connections/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (!response.ok) await json(response);
  },
  sync: async (
    book: string,
    id: string
  ): Promise<{ batches: number; staged: number; matched: number; connection: BankConnection }> =>
    json(
      await apiFetch(`${base(book)}/simplefin/connections/${encodeURIComponent(id)}/sync`, post({}))
    ),
  /** Share the caller's connection with the book, or change what's shared (null `updated_at`:
   * not shared yet). */
  share: async (
    book: string,
    id: string,
    share: { all: boolean; accounts: string[]; updated_at: string | null }
  ): Promise<BankConnection> =>
    json(
      await apiFetch(
        `${base(book)}/simplefin/connections/${encodeURIComponent(id)}/share`,
        post(share, "PUT")
      )
    ),
  unshare: async (book: string, id: string, updatedAt: string): Promise<void> => {
    const response = await apiFetch(
      `${base(book)}/simplefin/connections/${encodeURIComponent(id)}/share?updated_at=${encodeURIComponent(updatedAt)}`,
      { method: "DELETE" }
    );
    if (!response.ok) await json(response);
  },
  preview: async (book: string, link: LinkRequest): Promise<LinkPreview> =>
    json(await apiFetch(`${base(book)}/simplefin/links/preview`, post(link))),
  link: async (book: string, link: LinkRequest): Promise<{ preview: LinkPreview }> =>
    json(await apiFetch(`${base(book)}/simplefin/links`, post(link))),
  unlink: async (book: string, id: string): Promise<void> => {
    const response = await apiFetch(`${base(book)}/simplefin/links/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (!response.ok) await json(response);
  },
  attempts: async (book: string): Promise<LinkAttempt[]> =>
    json(await apiFetch(`${base(book)}/simplefin/attempts`)),
  attempt: async (book: string, link: LinkRequest): Promise<LinkAttempt> =>
    json(await apiFetch(`${base(book)}/simplefin/attempts`, post(link))),
  confirm: async (book: string, id: string): Promise<unknown> =>
    json(
      await apiFetch(`${base(book)}/simplefin/attempts/${encodeURIComponent(id)}/confirm`, post({}))
    ),
  cancel: async (book: string, id: string): Promise<void> => {
    const response = await apiFetch(`${base(book)}/simplefin/attempts/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (!response.ok) await json(response);
  },
  status: async (book: string): Promise<Record<string, BankStatus>> =>
    json(await apiFetch(`${base(book)}/simplefin/status`)),
  /** Where a brokerage link's dividends go (null: the default), against the version read. */
  setDividends: async (
    book: string,
    id: string,
    dividends: string | null,
    updated_at: string
  ): Promise<{ id: string; dividends: string | null; updated_at: string }> =>
    json(
      await apiFetch(
        `${base(book)}/simplefin/links/${encodeURIComponent(id)}`,
        post({ dividends, updated_at }, "PATCH")
      )
    ),
  rereadPreview: async (book: string, id: string): Promise<RereadPreview> =>
    json(
      await apiFetch(
        `${base(book)}/simplefin/links/${encodeURIComponent(id)}/reread/preview`,
        post({})
      )
    ),
  /** Read a brokerage link again: in the background (it fetches prices for its history). */
  reread: async (book: string, id: string): Promise<RereadPreview> =>
    awaited<RereadPreview>(
      book,
      await apiFetch(`${base(book)}/simplefin/links/${encodeURIComponent(id)}/reread`, {
        ...post({}),
        headers: { "content-type": "application/json", prefer: "respond-async" },
      })
    ),
};

const accountPath = (book: string, account: string) =>
  `${base(book)}/accounts/${encodeURIComponent(account)}`;

/** Renaming a fund (Funds A): through the app, so rules and schedules that name it follow. */
export const renameFund = async (book: string, fund: string, to: string, updatedAt: string) =>
  json<import("./ledger.js").Fund>(
    await apiFetch(
      `${base(book)}/funds/${encodeURIComponent(fund)}/rename`,
      post({ to, updated_at: updatedAt })
    )
  );

/** Delete a fund and every mention of it: through the app, so its rules, schedules and stars
 * follow. */
export const deleteFund = async (book: string, fund: string, updatedAt: string) =>
  json<{ deleted: string }>(
    await apiFetch(
      `${base(book)}/funds/${encodeURIComponent(fund)}?updated_at=${encodeURIComponent(updatedAt)}`,
      { method: "DELETE" }
    )
  );

/** Renaming, archiving and deleting accounts: through the app, so what it keeps by account name
 * follows. */
export const accountChanges = {
  rename: async (book: string, account: string, to: string, updatedAt?: string): Promise<unknown> =>
    json(
      await apiFetch(`${accountPath(book, account)}/rename`, post({ to, updated_at: updatedAt }))
    ),
  archive: async (
    book: string,
    account: string,
    archive: { date?: string; transfer_to?: string; updated_at?: string }
  ): Promise<string[]> =>
    json(await apiFetch(`${accountPath(book, account)}/archive`, post(archive))),
  unarchive: async (book: string, account: string): Promise<string[]> =>
    json(await apiFetch(`${accountPath(book, account)}/unarchive`, post({}))),
  remove: async (book: string, account: string, substitute?: string): Promise<string[]> =>
    json(
      await apiFetch(
        `${accountPath(book, account)}${substitute ? `?substitute=${encodeURIComponent(substitute)}` : ""}`,
        { method: "DELETE" }
      )
    ),
  /** What deleting it with its transactions would do: what goes, and what else changes. */
  purgePreview: async (book: string, account: string): Promise<PurgePreview> =>
    json(await apiFetch(`${accountPath(book, account)}/purge`)),
  /** Delete it (and its subtree) with every transaction that posts to it. */
  purge: async (book: string, account: string, updatedAt?: string): Promise<unknown> =>
    json(await apiFetch(`${accountPath(book, account)}/purge`, post({ updated_at: updatedAt }))),
};

export type PurgePreview = components["schemas"]["PurgePreview"];

/** What reading a receipt made: the transaction (new, or the one it was read into). */
export type Captured = {
  transaction_id: string;
  read: boolean;
  matched: boolean;
  note: string | null;
  /** What the AI's part cost (USD, estimated); null if it wasn't asked, or isn't known. */
  ai_cost: number | null;
};

const transactionPath = (book: string, transaction: string) =>
  `${base(book)}/transactions/${encodeURIComponent(transaction)}`;

/** Receipts (M16): the file and the hints, read by the ai service if the book has it, staged
 * unconfirmed with the receipt attached (or read into the bank's copy, if that's here). */
/** Where reading a receipt is (server/receipts.ts): the AI reading it, then categorizing its
 * splits, then saving it. */
export type ReceiptStep = "reading" | "categorizing" | "saving";

/** Work whose outcome isn't known: it may have finished though we couldn't hear back (a timeout,
 * a lost connection, the server restarting). Pages say where to look before trying again. */
export class OutcomeUnknown extends ApiError {}

type JobView<T> = { id: string } & (
  | { state: "running"; step: string | null }
  | { state: "done"; result: T }
  | { state: "failed"; status: number; detail: string }
);

const ASK_EVERY = 1500;
/** How long blips while asking after a job (no connection for a moment, a proxy restarting) are
 * ridden out, and how long a job is waited for at all. */
const BLIPS_FOR = 60_000;
const WAIT_FOR = 10 * 60_000;

/**
 * Background work (`Prefer: respond-async`, server/jobs.ts: reading a receipt is a minute or
 * more of AI calls, longer than a proxy may wait for one request), asked after every 1.5 seconds
 * until it's done, telling `onStep` where it is. An answer that isn't a job (done at once, or
 * refused) is read as usual.
 */
async function awaited<T>(
  book: string,
  started: Response,
  onStep?: (step: ReceiptStep) => void,
  waitFor = WAIT_FOR
): Promise<T> {
  if (started.status === 504) throw new OutcomeUnknown(504, statusMessage(504, started.statusText));
  if (started.status !== 202) return json<T>(started);
  const { id } = (await started.json()) as { id: string };
  const until = Date.now() + waitFor;
  let blipsSince: number | null = null;
  let lastBlip = "";
  while (Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, ASK_EVERY));
    let response: Response | null = null;
    try {
      response = await apiFetch(`${base(book)}/jobs/${id}`);
    } catch (error) {
      lastBlip = (error as Error).message;
    }
    if (!response || [502, 503, 504].includes(response.status)) {
      if (response) lastBlip = statusMessage(response.status, response.statusText);
      blipsSince ??= Date.now();
      if (Date.now() - blipsSince > BLIPS_FOR)
        throw new OutcomeUnknown(
          response?.status ?? 0,
          `Lost touch with the server while it was working on this (${lastBlip}). It may still have finished: look before trying again.`
        );
      continue;
    }
    blipsSince = null;
    if (response.status === 404) {
      const body = (await response.json().catch(() => ({}))) as { detail?: string };
      throw new OutcomeUnknown(404, body.detail ?? statusMessage(404, response.statusText));
    }
    const job = await json<JobView<T>>(response);
    if (job.state === "done") return job.result;
    if (job.state === "failed") throw new ApiError(job.status, job.detail);
    if (job.step) onStep?.(job.step as ReceiptStep);
  }
  throw new OutcomeUnknown(
    0,
    `It's still being worked on after ${Math.round(waitFor / 60_000)} minutes. It may yet finish: look before trying again.`
  );
}

const inBackground = { headers: { prefer: "respond-async" } };

export const receipts = {
  /** Send a batch of receipts (in order) and what the person said about them. The server
   * checks the files and answers at once, reading them in the background; what it makes lands
   * in review, and a failure in Notifications. */
  send: async (
    book: string,
    files: { blob: Blob; name: string }[],
    prompt: string | null,
    account: string | null
  ): Promise<void> => {
    const form = new FormData();
    for (const f of files) form.append("file", f.blob, f.name);
    if (prompt) form.set("prompt", prompt);
    if (account) form.set("account", account);
    const response = await apiFetch(`${base(book)}/receipts`, {
      method: "POST",
      body: form,
      ...inBackground,
    });
    if (response.status !== 202) await json<unknown>(response);
  },
  /** Try a failed batch again, from where it stopped (in the background). */
  retry: async (book: string, batch: string): Promise<void> => {
    const response = await apiFetch(
      `${base(book)}/receipts/batches/${encodeURIComponent(batch)}/retry`,
      { method: "POST", ...inBackground }
    );
    if (response.status !== 202) await json<unknown>(response);
  },
  /** Give up on a failed batch: its files go. */
  discard: async (book: string, batch: string): Promise<void> => {
    const response = await apiFetch(`${base(book)}/receipts/batches/${encodeURIComponent(batch)}`, {
      method: "DELETE",
    });
    if (response.status !== 204) await json<unknown>(response);
  },
  /** Read a receipt the transaction holds into it, sending it back to review. */
  readInto: async (
    book: string,
    transaction: string,
    attachment: string,
    onStep?: (step: ReceiptStep) => void
  ): Promise<Captured> => {
    const form = new FormData();
    form.set("attachment", attachment);
    return awaited(
      book,
      await apiFetch(`${transactionPath(book, transaction)}/receipt`, {
        method: "POST",
        body: form,
        ...inBackground,
      }),
      onStep
    );
  },
};

/** What a receipt read is doing, in words, for a button or a status line. */
export const receiptStepWords: Record<ReceiptStep, string> = {
  reading: "Reading the receipt…",
  categorizing: "Finding where it belongs…",
  saving: "Saving it…",
};

/** Attachments (M16) go through the app, which keeps images as any browser shows them (an
 * iPhone's HEIC becomes a JPEG). The body is the file itself. */
export const attachments = {
  add: async (
    book: string,
    transaction: string,
    file: Blob,
    filename: string
  ): Promise<Attachment> =>
    json(
      await apiFetch(
        `${transactionPath(book, transaction)}/attachments?filename=${encodeURIComponent(filename)}`,
        {
          method: "POST",
          headers: { "content-type": file.type || "application/octet-stream" },
          body: file,
        }
      )
    ),
};

/** Reconciling an account (M14): the screen's view, saving for later, finishing. */
export const reconciling = {
  view: async (book: string, account: string, through?: string): Promise<ReconcileView> =>
    json(
      await apiFetch(
        `${base(book)}/reconcile/${encodeURIComponent(account)}${through ? `?through=${through}` : ""}`
      )
    ),
  saveDraft: async (
    book: string,
    account: string,
    draft: {
      statement_date: string | null;
      balance: string | null;
      ticked: string[];
      updated_at: string | null;
    }
  ): Promise<ReconcileDraft> =>
    json(
      await apiFetch(
        `${base(book)}/reconcile/${encodeURIComponent(account)}/draft`,
        post(draft, "PUT")
      )
    ),
  discardDraft: async (book: string, account: string): Promise<void> => {
    const response = await apiFetch(
      `${base(book)}/reconcile/${encodeURIComponent(account)}/draft`,
      {
        method: "DELETE",
      }
    );
    if (!response.ok) await json(response);
  },
  finish: async (
    book: string,
    account: string,
    statement: { statement_date: string; balance: string; transactions: string[] }
  ): Promise<Reconciled> =>
    json(await apiFetch(`${base(book)}/reconcile/${encodeURIComponent(account)}`, post(statement))),
};

export const appApi = {
  /** What the book made of a shop's charges (Amazon orders), newest first. */
  orders: async (book: string, shop: string): Promise<StoredCharge[]> =>
    json(await apiFetch(`${base(book)}/orders?shop=${encodeURIComponent(shop)}`)),
  /** Read the book's waiting charges now. */
  readOrders: async (book: string): Promise<{ read: number; waiting: number; failed: number }> =>
    json(await apiFetch(`${base(book)}/orders/read`, { method: "POST" })),

  /** The user's books, oldest first, with their time zones. */
  books: async (): Promise<BookInfo[]> => json(await apiFetch("/api/app/v1/books")),
  /** What needs attention in the book (Funds B), oldest first: the bell's queue. */
  notifications: async (book: string): Promise<Notification[]> =>
    json(await apiFetch(`${base(book)}/notifications`)),
  /** Dismiss one, for the caller: the queue left. */
  dismissNotification: async (book: string, id: string): Promise<Notification[]> =>
    json(
      await apiFetch(`${base(book)}/notifications/${encodeURIComponent(id)}/dismissed`, {
        method: "PUT",
      })
    ),
  /** The days a fund was covered, and by what, oldest first. */
  covers: async (book: string): Promise<BookCover[]> =>
    json(await apiFetch(`${base(book)}/covers`)),
  /** Say Unallocated's covers are right, for the book: every cover, as it is now. */
  confirmCovers: async (book: string, covers: CoverConfirmation[]): Promise<BookCover[]> =>
    json(
      await apiFetch(`${base(book)}/covers/confirmed`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ covers }),
      })
    ),

  /** A new book in `time_zone`; with `text` (Beancount, e.g. an export), a copy of it. */
  createBook: async (body: { name: string; time_zone: string; text?: string }): Promise<BookInfo> =>
    json(
      await apiFetch("/api/app/v1/books", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
    ),

  /** Delete the book and everything in it, against the version read. */
  deleteBook: async (book: string, updatedAt: string): Promise<void> => {
    const response = await apiFetch(`${base(book)}?updated_at=${encodeURIComponent(updatedAt)}`, {
      method: "DELETE",
    });
    if (!response.ok) await json(response);
  },

  /** The account's CSV profiles (its bank's file formats), oldest first. */
  profiles: async (book: string, account: string): Promise<CsvProfile[]> =>
    json(await apiFetch(`${base(book)}/profiles/${encodeURIComponent(account)}`)),

  /** Save a profile: in place of the account's others (`replace`), or alongside them (`add`). */
  saveProfile: async (
    book: string,
    account: string,
    profile: CsvProfile,
    mode: "replace" | "add"
  ): Promise<CsvProfile[]> =>
    json(
      await apiFetch(`${base(book)}/profiles/${encodeURIComponent(account)}`, {
        method: mode === "replace" ? "PUT" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(mode === "replace" ? [profile] : profile),
      })
    ),

  async importFile(book: string, account: string, file: File): Promise<ImportResult> {
    const form = new FormData();
    form.set("account", account);
    form.set("file", file);
    return json(await apiFetch(`${base(book)}/imports`, { method: "POST", body: form }));
  },

  /** The caller's starred accounts in the book, in the order they were starred. */
  stars: async (book: string): Promise<string[]> => json(await apiFetch(`${base(book)}/stars`)),

  setStar: async (book: string, account: string, starred: boolean): Promise<string[]> =>
    json(
      await apiFetch(`${base(book)}/stars/${encodeURIComponent(account)}`, {
        method: starred ? "PUT" : "DELETE",
      })
    ),

  /** The caller's starred funds in the book, budgets and goals alike (home's Budgets and Goals
   * cards), in the order they were starred. */
  fundStars: async (book: string): Promise<string[]> =>
    json(await apiFetch(`${base(book)}/fund-stars`)),

  setFundStar: async (book: string, fund: string, starred: boolean): Promise<string[]> =>
    json(
      await apiFetch(`${base(book)}/fund-stars/${encodeURIComponent(fund)}`, {
        method: starred ? "PUT" : "DELETE",
      })
    ),

  /** Import rows whose match is up for review. */
  /** Migrating the book from another system: its progress, and each step's work. */
  migration: {
    get: async (book: string): Promise<{ migration: Migration | null }> =>
      json(await apiFetch(`${base(book)}/migration`)),
    start: async (book: string, source: Source): Promise<Migration> =>
      json(await apiFetch(`${base(book)}/migration`, post({ source }))),
    /** Its step, done, and what the page did itself, against the version read. */
    change: async (
      book: string,
      changes: { updated_at: string; step?: Step; done?: boolean } & Partial<
        Pick<MigrationState, "bank" | "ai" | "reference">
      > & { rules?: "skipped"; suggest?: "skipped" }
    ): Promise<Migration> =>
      json(await apiFetch(`${base(book)}/migration`, post(changes, "PATCH"))),
    previewAccounts: async (book: string, chart: ChartUpload): Promise<ChartPlan> =>
      json(await apiFetch(`${base(book)}/migration/accounts/preview`, post(chart))),
    addAccounts: async (
      book: string,
      chart: ChartUpload
    ): Promise<{ migration: Migration; plan: ChartPlan }> =>
      json(await apiFetch(`${base(book)}/migration/accounts`, post(chart))),
    history: async (
      book: string,
      text: string
    ): Promise<{
      migration: Migration;
      problems: { line: number; problem: string }[];
      unmapped: Record<string, string | null>;
    }> => json(await apiFetch(`${base(book)}/migration/history`, post({ text }))),
    reference: async (book: string): Promise<ReferenceSummary> =>
      json(await apiFetch(`${base(book)}/migration/reference`)),
    rules: async (book: string): Promise<RuleSuggestion[]> =>
      json(await apiFetch(`${base(book)}/migration/rules`)),
    addRules: async (
      book: string,
      rules: Pick<RuleSuggestion, "key" | "match" | "account" | "payee">[]
    ): Promise<{ migration: Migration; added: number }> =>
      json(await apiFetch(`${base(book)}/migration/rules`, post({ rules }))),
    uncategorized: async (book: string): Promise<{ count: number }> =>
      json(await apiFetch(`${base(book)}/migration/uncategorized`)),
    suggest: async (book: string): Promise<Migration> =>
      json(await apiFetch(`${base(book)}/migration/suggest`, post({}))),
  },

  /** Sharing a book (M13): who has it, and invitations by link. */
  sharing: {
    members: async (
      book: string
    ): Promise<{ role: Role; members: BookMember[]; invites: BookInvite[] }> =>
      json(await apiFetch(`${base(book)}/members`)),
    setRole: async (
      book: string,
      user: string,
      role: BookInvite["role"],
      updatedAt: string
    ): Promise<BookMember> =>
      json(
        await apiFetch(`${base(book)}/members/${encodeURIComponent(user)}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ role, updated_at: updatedAt }),
        })
      ),
    remove: async (book: string, user: string): Promise<void> => {
      const response = await apiFetch(`${base(book)}/members/${encodeURIComponent(user)}`, {
        method: "DELETE",
      });
      if (!response.ok) await json(response);
    },
    invite: async (
      book: string,
      invite: { role: BookInvite["role"]; email: string; label: string }
    ): Promise<BookInvite & { token: string }> =>
      json(
        await apiFetch(`${base(book)}/invites`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(invite),
        })
      ),
    revoke: async (book: string, id: string): Promise<void> => {
      const response = await apiFetch(`${base(book)}/invites/${id}`, { method: "DELETE" });
      if (!response.ok) await json(response);
    },
    invitation: async (token: string): Promise<Invitation> =>
      json(await apiFetch(`/api/app/v1/invites/${encodeURIComponent(token)}`)),
    accept: async (token: string): Promise<{ book: string }> =>
      json(
        await apiFetch(`/api/app/v1/invites/${encodeURIComponent(token)}/accept`, {
          method: "POST",
        })
      ),
  },

  /** Reports (M12): datasets to draw, measured on `on` (the caller's today). */
  reports: {
    spending: async (book: string, on: string): Promise<SpendingThisMonth> =>
      json(await apiFetch(`${base(book)}/reports/spending?on=${on}`)),
    /** What came into and went out of the cashflow accounts (shared/cashflow.ts): tags only, as
     * it's no lens's and no fund's. */
    cashFlow: async (book: string, on: string, tags: string[] = []): Promise<CashFlow> =>
      json(await apiFetch(`${base(book)}/reports/cash-flow?on=${on}${readingQuery({ tags })}`)),
    breakdown: async (
      book: string,
      on: string,
      options: BreakdownOptions
    ): Promise<LevelBreakdown> =>
      json(
        await apiFetch(
          `${base(book)}/reports/breakdown?${new URLSearchParams([
            ["on", on],
            ["side", options.side],
            ["depth", String(options.depth)],
            ["from", options.from],
            ["through", options.through],
            ...(options.of ? [["of", options.of]] : []),
            ...(options.slices ? [["slices", String(options.slices)]] : []),
            ...(options.exclude ?? []).map((account) => ["exclude", account]),
            ...(options.excludeTransactions ?? []).map((id) => ["exclude_transaction", id]),
          ])}${readingQuery(options)}`
        )
      ),
    /** The splits a Cash flow breakdown counts, newest first: its transactions window. */
    flowSplits: async (
      book: string,
      on: string,
      options: BreakdownOptions
    ): Promise<{ currency: string; splits: FlowSplit[] }> =>
      json(
        await apiFetch(
          `${base(book)}/reports/breakdown/splits?${new URLSearchParams({
            on,
            side: options.side,
            from: options.from,
            through: options.through,
            ...(options.of ? { of: options.of } : {}),
          })}${readingQuery(options)}`
        )
      ),
    largest: async (
      book: string,
      on: string,
      reading: ReportReading = {}
    ): Promise<LargestTransactions> =>
      json(await apiFetch(`${base(book)}/reports/largest?on=${on}${readingQuery(reading)}`)),
    netWorth: async (book: string, on: string): Promise<NetWorth> =>
      json(await apiFetch(`${base(book)}/reports/net-worth?on=${on}`)),
    typical: async (book: string, on: string, account: string): Promise<TypicalPeriods> =>
      json(
        await apiFetch(
          `${base(book)}/reports/typical?on=${on}&account=${encodeURIComponent(account)}`
        )
      ),
  },

  /** Transfers paired in review, each with the two transactions it was made of. */
  transfers: async (book: string): Promise<PairedTransfer[]> =>
    json(await apiFetch(`${base(book)}/transfers`)),

  /** Reject a paired transfer: the two it was made of come back in its place. */
  rejectTransfer: async (book: string, id: string): Promise<{ restored: string[] }> =>
    json(await apiFetch(`${base(book)}/transfers/${id}/reject`, { method: "POST" })),

  matches: async (book: string): Promise<ProposedMatch[]> =>
    json(await apiFetch(`${base(book)}/matches`)),

  /** Set a row's transaction: a candidate (swapping if another row holds it), or null for a
   * new one. */
  assign: async (book: string, row: ProposedMatch, transaction: string | null) =>
    json<ProposedMatch[]>(
      await apiFetch(`${base(book)}/imports/${row.batch_id}/rows/${row.line}/assign`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ transaction }),
      })
    ),

  confirmMatch: async (book: string, row: ProposedMatch) =>
    json<ProposedMatch[]>(
      await apiFetch(`${base(book)}/imports/${row.batch_id}/rows/${row.line}/confirm`, {
        method: "POST",
      })
    ),

  schedules: async (book: string): Promise<Schedule[]> =>
    json(await apiFetch(`${base(book)}/schedules`)),

  schedule: async (book: string, id: string): Promise<Schedule> =>
    json(await apiFetch(`${base(book)}/schedules/${id}`)),

  createSchedule: async (book: string, schedule: ScheduleIn): Promise<Schedule> =>
    json(
      await apiFetch(`${base(book)}/schedules`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(schedule),
      })
    ),

  editSchedule: async (book: string, id: string, patch: SchedulePatch): Promise<Schedule> =>
    json(
      await apiFetch(`${base(book)}/schedules/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(patch),
      })
    ),

  async deleteSchedule(book: string, schedule: Schedule): Promise<void> {
    const response = await apiFetch(
      `${base(book)}/schedules/${schedule.id}?updated_at=${encodeURIComponent(schedule.updated_at)}`,
      { method: "DELETE" }
    );
    if (!response.ok) await json(response);
  },

  upcoming: async (book: string, days = UPCOMING_DAYS): Promise<UpcomingOccurrence[]> =>
    json(await apiFetch(`${base(book)}/schedules/upcoming?days=${days}`)),

  // Loans

  loans: async (book: string): Promise<LoanView[]> => json(await apiFetch(`${base(book)}/loans`)),

  loan: async (book: string, id: string): Promise<LoanView> =>
    json(await apiFetch(`${base(book)}/loans/${id}`)),

  createLoan: async (book: string, loan: LoanIn): Promise<LoanView> =>
    json(
      await apiFetch(`${base(book)}/loans`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(loan),
      })
    ),

  editLoan: async (book: string, id: string, patch: LoanPatch): Promise<LoanView> =>
    json(
      await apiFetch(`${base(book)}/loans/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(patch),
      })
    ),

  rebaseLoan: async (book: string, id: string, rebase: LoanRebaseIn): Promise<LoanView> =>
    json(
      await apiFetch(`${base(book)}/loans/${id}/rebase`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(rebase),
      })
    ),

  extraPayment: async (
    book: string,
    id: string,
    payment: { date: string; amount: string; from?: string | null }
  ): Promise<LoanView> =>
    json(
      await apiFetch(`${base(book)}/loans/${id}/extra`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payment),
      })
    ),

  async deleteLoan(book: string, loan: LoanView): Promise<void> {
    const response = await apiFetch(
      `${base(book)}/loans/${loan.id}?updated_at=${encodeURIComponent(loan.updated_at)}`,
      { method: "DELETE" }
    );
    if (!response.ok) await json(response);
  },

  /** Read a lender's schedule (a PDF or an image) with the book's AI, in the background: a
   * long one can take several minutes. */
  readLoanTable: async (book: string, file: Blob, filename: string): Promise<LoanRead> => {
    const form = new FormData();
    form.set("file", file, filename);
    return awaited(
      book,
      await apiFetch(`${base(book)}/loans/read`, { method: "POST", body: form, ...inBackground }),
      undefined,
      20 * 60_000
    );
  },

  /** Transaction ID to schedule ID, for every transaction a schedule staged. */
  scheduled: async (book: string): Promise<Record<string, string>> =>
    json(await apiFetch(`${base(book)}/schedules/occurrences`)),

  /** The book's settings: its time zone and the day its weeks start (0 Sunday). */
  settings: async (book: string): Promise<BookSettings> =>
    json(await apiFetch(`${base(book)}/settings`)),

  /** Change some of the book's settings, against the version read. */
  patchSettings: async (
    book: string,
    patch: { updated_at: string; time_zone?: string; week_start?: number }
  ): Promise<BookSettings> =>
    json(
      await apiFetch(`${base(book)}/settings`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(patch),
      })
    ),

  /** The book's time zone (IANA), or null if it was never set. */
  timeZone: async (book: string): Promise<string | null> =>
    (await json<{ time_zone: string | null }>(await apiFetch(`${base(book)}/settings`))).time_zone,

  setTimeZone: async (book: string, timeZone: string): Promise<string> =>
    (
      await json<{ time_zone: string }>(
        await apiFetch(`${base(book)}/settings`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ time_zone: timeZone }),
        })
      )
    ).time_zone,

  rules: async (book: string): Promise<CategoryRule[]> =>
    json(await apiFetch(`${base(book)}/rules`)),

  rule: async (book: string, id: string): Promise<CategoryRule> =>
    json(await apiFetch(`${base(book)}/rules/${id}`)),

  /** Create or change a rule; the answer says how many unconfirmed transactions it covers. */
  saveRule: async (
    book: string,
    rule: CategoryRuleIn | CategoryRulePatch,
    id?: string
  ): Promise<CategoryRule & { covers: number }> =>
    json(
      await apiFetch(`${base(book)}/rules${id ? `/${id}` : ""}`, {
        method: id ? "PATCH" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(rule),
      })
    ),

  async deleteRule(book: string, rule: CategoryRule): Promise<void> {
    const response = await apiFetch(
      `${base(book)}/rules/${rule.id}?updated_at=${encodeURIComponent(rule.updated_at)}`,
      { method: "DELETE" }
    );
    if (!response.ok) await json(response);
  },

  applyRule: async (book: string, id: string): Promise<{ applied: number }> =>
    json(await apiFetch(`${base(book)}/rules/${id}/apply`, { method: "POST" })),

  /** Attach invoice (HSA tracking): fetch a transaction's Amazon order's invoice and attach it,
   * in the background; `invoiceFetches` says how it's going. */
  fetchInvoice: async (book: string, transaction: string): Promise<InvoiceFetch> =>
    json(await apiFetch(`${base(book)}/transactions/${transaction}/invoice`, { method: "POST" })),
  /** The book's invoice fetches: each still fetching, or failed with why. */
  invoiceFetches: async (book: string): Promise<InvoiceFetch[]> =>
    json(await apiFetch(`${base(book)}/invoice-fetches`)),

  /** Transaction ID to what categorization proposed, for transactions still waiting. */
  proposals: async (book: string): Promise<Record<string, ProposalSummary>> =>
    json(await apiFetch(`${base(book)}/proposals`)),

  /** Record whether a confirmed transaction kept its proposal (no proposal: nothing to do). */
  settle: async (book: string, transaction: string): Promise<void> => {
    await apiFetch(`${base(book)}/proposals/${transaction}/settle`, { method: "POST" });
  },

  /** Suggest categories for unconfirmed transactions (from `account`, if given; only
   * `transactions`, if given: a selection, which the book's AI is asked about too, if it's set
   * up: `ai` says whether it was). */
  suggest: async (
    book: string,
    account?: string,
    transactions?: string[]
  ): Promise<{
    suggested: number;
    ai?: boolean;
    ai_error?: string | null;
    ai_cost?: number | null;
  }> =>
    json(
      await apiFetch(
        `${base(book)}/suggest${account ? `?account=${encodeURIComponent(account)}` : ""}`,
        transactions ? post({ transactions }) : { method: "POST" }
      )
    ),

  /** Select mode's bulk edits: the selection, with the versions read, in one write. */
  bulk: async (book: string, edit: BulkEdit): Promise<BulkResult> =>
    json(await apiFetch(`${base(book)}/transactions/bulk`, post(edit))),

  categorizers: async (
    book: string
  ): Promise<{ name: string; settled: number; accepted: number }[]> =>
    json(await apiFetch(`${base(book)}/categorizers`)),

  /** The last morning price run (or "fetch now"): when, and what it fetched or couldn't. */
  lastPriceFetch: async (book: string): Promise<PriceFetch | null> =>
    json(await apiFetch(`${base(book)}/prices/fetch`)),

  fetchPricesNow: async (book: string): Promise<PriceFetch> =>
    json(await apiFetch(`${base(book)}/prices/fetch`, { method: "POST" })),

  lastImports: async (book: string): Promise<Record<string, string>> =>
    json(await apiFetch(`${base(book)}/imports/latest`)),

  batches: async (book: string, account?: string): Promise<ImportBatch[]> =>
    json(
      await apiFetch(
        `${base(book)}/imports${account ? `?account=${encodeURIComponent(account)}` : ""}`
      )
    ),
};

/** The system page (production readiness): whether the caller is an admin, and for admins,
 * what's running and whether a newer release is out. Anyone else gets 404 for the facts. */
export const systemApi = {
  access: async (): Promise<{ admin: boolean }> =>
    json(await apiFetch("/api/app/v1/system/access")),
  info: async (): Promise<SystemInfo> => json(await apiFetch("/api/app/v1/system")),
  /** Ask GitHub for the latest release now. */
  check: async (): Promise<SystemInfo> =>
    json(await apiFetch("/api/app/v1/system/check", { method: "POST" })),
};

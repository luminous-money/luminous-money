/**
 * The app API's import types, shared by the server and the PWA. (The ledger's API has generated
 * types; the app API is small enough to share hand-written ones instead.)
 */
export type { CsvProfile } from "@luminous-money/csv-import";
import type { TagSource } from "./tags.js";

/** What became of one CSV row. */
export type Outcome =
  /** Staged as an unconfirmed transaction in the account, for review. */
  | "staged"
  /** The same event as a transaction already in the account: it claims that one instead of
   * adding another (proposed until confirmed in review). */
  | "matched"
  /** Already imported before (same fingerprint): skipped. */
  | "duplicate"
  /** Dated on or before the account's opening balance, which already includes it: skipped. */
  | "before-opening"
  /** Couldn't be read (see `error`): skipped. */
  | "unreadable"
  /** A brokerage's sweep into or out of its core money market, which the books count as cash:
   * nothing to bring in (kept, so it never comes again). */
  | "left-out";

/** An existing transaction that might be the same event as an imported row. */
export type Candidate = {
  transaction_id: string;
  date: string;
  flag: string;
  payee: string | null;
  narration: string | null;
  amount: string;
  /** Days between the row's date and the candidate's (negative: the candidate is earlier). */
  days: number;
  /** 1 for the same day, falling with distance in days. */
  score: number;
};

export type ImportRow = {
  line: number;
  date: string | null;
  amount: string | null;
  description: string;
  payee: string | null;
  outcome: Outcome;
  error: string | null;
  transaction_id: string | null;
  /** Transactions already in the account that might be the same event, best first. The row's
   * transaction is the best one no other row took (`matched`), else a new one (`staged`). */
  candidates: Candidate[];
  /** For a row with candidates: whether its transaction is still `proposed`, or `confirmed` in
   * review. Null for a row without candidates (nothing to review on the matching side). */
  match: "proposed" | "confirmed" | null;
  /** For a staged row: the category (and payee) it was staged with, and who proposed it. */
  proposal?: ProposalSummary | null;
};

/** What categorization proposed for a staged transaction. */
export type ProposalSummary = {
  /** Who proposed the category ("rules", "history", or an external provider); null if only a
   * payee was proposed. */
  categorizer: string | null;
  accounts: string[];
  payee: string | null;
  confidence: number | null;
  reason: string | null;
  /** The rule its category came from, if one did (review links to it). */
  rule_id?: string;
  /** The tags it put on splits, and who proposed each (HSA tracking; Tags, more). */
  tags?: TagSource[];
};

/** Where a batch of rows came from: a CSV file, or a bank feed. */
export type ImportSource = "csv" | "simplefin";

export type ImportBatch = {
  id: string;
  account: string;
  source: ImportSource;
  /** The file's name, or (for a bank feed) the institution's. */
  filename: string;
  created_at: string;
  rows: number;
  staged: number;
  matched: number;
  duplicates: number;
  skipped: number;
  unreadable: number;
  /** A file with a balance column: its last balance (stored sign) and that day (M14). */
  end_date?: string | null;
  end_balance?: string | null;
};

/** Whether the books agree with an imported file's last balance (M14). Stored signs. */
export type FileBalanceCheck = { date: string; file: string; books: string; currency: string };

export type ImportResult = {
  batch: ImportBatch;
  rows: ImportRow[];
  /** For a file with a balance column. */
  balance_check?: FileBalanceCheck | null;
};

/** Another row of the account's imports, holding a candidate (so taking it is a swap). */
export type Holder = { batch_id: string; line: number; date: string | null; description: string };

/** A row whose match is up for review: where it came from, its transaction, and its
 * candidates, each with the row holding it, if another does. */
export type ProposedMatch = Omit<ImportRow, "candidates" | "error" | "match"> & {
  batch_id: string;
  account: string;
  filename: string;
  candidates: (Candidate & { holder: Holder | null })[];
};

/**
 * Merging: transactions that are one event made one, the way the matcher links a bank row to a
 * transaction already in the books (docs/design.md, "Merging").
 *
 * One of them stays: the one that didn't come from an import (a schedule's, a receipt's, one
 * typed in), since it says what the money was; among imports alone, a confirmed one, else the
 * earliest. The others go, and the rows that held them hold the one that stays, as matches:
 * final when it's confirmed, proposed for review otherwise. What stays takes the bank's amount in
 * each row's account, as confirming a match does (a blank split absorbs a difference, or a
 * two-split transaction's other side follows), and the bank's date (the earliest row's). It's
 * confirmed if any of them was: what's confirmed stays confirmed.
 *
 * It's Select mode's Merge (`bulk.ts`), and how the generator joins an occurrence to a bank row
 * that came in before it was due (`schedules.ts`). One atomic ledger write, then the rows.
 */
import type { Transaction } from "@luminous-money/ledger-client";

import { negate } from "../shared/decimal.js";
import type { Candidate } from "../shared/imports.js";
import type { AppDb, HeldRow } from "./db.js";
import { withBankAmount } from "./imports.js";
import type { LedgerPort, Staging, TransactionEdit } from "./ledger.js";
import { candidate } from "./pipeline/matcher.js";

/** Why these can't be merged. */
export class MergeProblem extends Error {}

export type Merged = {
  /** The transaction that stays. */
  kept: string;
  /** How many went into it. */
  merged: number;
  /** The bank rows that hold it now. */
  rows: number;
};

const named = (t: Transaction) => t.payee || t.narration || "(no description)";

/** `postings` taking the bank's `amount` in `account`, or why they can't. */
function takeAmount(
  t: Transaction,
  postings: Transaction["postings"],
  account: string,
  amount: string
): Transaction["postings"] {
  const next = withBankAmount(postings, account, amount);
  if (!next || postings.some((p) => !p.units)) return next ?? postings;
  if (next.length === 2) {
    const other = next.find((p) => p.account !== account)!;
    return next.map((p) =>
      p === other ? { ...p, units: { ...p.units!, number: negate(amount) } } : p
    );
  }
  const was = postings.find((p) => p.account === account)!.units!.number;
  throw new MergeProblem(
    `${named(t)} is ${was} in ${account} and the bank says ${amount}: leave one of its splits blank to take the difference`
  );
}

/** Which of `transactions` stays, and the change that makes it the merged one, or why they
 * can't be merged. */
export function planMerge(
  db: AppDb,
  book: string,
  transactions: Transaction[]
): { keep: Transaction; absorb: Transaction[]; rows: HeldRow[]; edit: TransactionEdit } {
  if (transactions.length < 2) throw new MergeProblem("choose at least two to merge");
  const holders = db.holders(
    book,
    transactions.map((t) => t.id)
  );
  const imported = (t: Transaction) =>
    holders.some((r) => r.transaction_id === t.id && r.outcome === "staged");
  const own = transactions.filter((t) => !imported(t));
  if (own.length > 1)
    throw new MergeProblem(
      `${own.length} of these didn't come from a bank or a file, and a merge keeps one and joins the bank's rows to it: delete the extra ones instead`
    );
  const keep =
    own[0] ??
    [...transactions].sort(
      (a, b) =>
        Number(b.flag === "*") - Number(a.flag === "*") ||
        a.date.localeCompare(b.date) ||
        a.id.localeCompare(b.id)
    )[0]!;
  const absorb = transactions.filter((t) => t !== keep);
  const attached = absorb.find((t) => t.attachments);
  if (attached)
    throw new MergeProblem(
      `${named(attached)} has attachments, which merging would lose: move them first`
    );

  const gone = new Set(absorb.map((t) => t.id));
  const rows = holders.filter((r) => gone.has(r.transaction_id!));
  let postings = keep.postings;
  for (const row of rows) {
    if (!keep.postings.some((p) => p.account === row.account))
      throw new MergeProblem(
        `${named(keep)} has no split in ${row.account}, where the bank's row is`
      );
    if (row.amount) postings = takeAmount(keep, postings, row.account, row.amount);
  }
  const dates = rows.map((r) => r.date).filter((d): d is string => !!d);
  const date = dates.sort()[0] ?? keep.date;
  const flag = transactions.some((t) => t.flag === "*") ? "*" : keep.flag;
  return {
    keep,
    absorb,
    rows,
    edit: {
      id: keep.id,
      updated_at: keep.updated_at,
      ...(date !== keep.date ? { date } : {}),
      ...(flag !== keep.flag ? { flag } : {}),
      ...(postings !== keep.postings ? { postings: postings as TransactionEdit["postings"] } : {}),
    },
  };
}

/** Point the bank's `rows` at the transaction that stays (`keep`, as it is now), as matches:
 * final when it's confirmed, proposed for review otherwise. */
export function relink(
  db: AppDb,
  rows: HeldRow[],
  keep: Pick<Transaction, "id" | "date" | "flag" | "payee" | "narration"> & {
    postings: { account: string; units?: { number: string; currency: string } | null }[];
  }
): void {
  const { date, flag } = keep;
  db.setRows(
    rows.map((row) => {
      const units = keep.postings.find((p) => p.account === row.account)?.units;
      const linked: Candidate = candidate(row.date ?? date, {
        id: keep.id,
        date,
        flag,
        payee: keep.payee ?? null,
        narration: keep.narration ?? null,
        amount: { number: row.amount ?? units?.number ?? "0", currency: units?.currency ?? "" },
      });
      return {
        batch: row.batch_id,
        line: row.line,
        outcome: "matched",
        transaction_id: keep.id,
        match: flag === "*" ? "confirmed" : "proposed",
        candidates: [
          linked,
          ...row.candidates.filter(
            (c) => c.transaction_id !== keep.id && c.transaction_id !== row.transaction_id
          ),
        ],
      };
    })
  );
}

/** Merge `transactions` (as read, so a stale one refuses all of it): see the top. */
export async function merge(
  db: AppDb,
  ledger: LedgerPort,
  book: string,
  transactions: Transaction[],
  options?: Staging
): Promise<Merged> {
  const { keep, absorb, rows, edit } = planMerge(db, book, transactions);
  await ledger.applyChanges(
    book,
    {
      create: [],
      update: Object.keys(edit).length > 2 ? [edit] : [],
      delete: absorb.map((t) => ({ id: t.id, updated_at: t.updated_at })),
    },
    options
  );
  relink(db, rows, {
    ...keep,
    date: edit.date ?? keep.date,
    flag: edit.flag ?? keep.flag,
  });
  return { kept: keep.id, merged: absorb.length, rows: rows.length };
}

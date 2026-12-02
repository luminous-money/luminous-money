/**
 * Scheduled transactions: checking schedules, the generator, and what's coming.
 *
 * The generator stages each due occurrence of every schedule that isn't paused, acting as the
 * schedule's owner toward the ledger: unconfirmed (`!`) for review, or confirmed if the schedule
 * confirms automatically. It runs at startup, after a schedule is saved, and once a day just
 * after midnight in each book's time zone. An occurrence is due on its (weekend-adjusted) date,
 * in the book's time zone.
 *
 * A schedule's `last_applied` date is the last nominal date it ran for. The generator stages
 * the occurrences after it (or from the start, if it has never run) through today, then moves
 * it past them. So each occurrence is staged once: one deleted with "Not this time" doesn't
 * come back. Editing a schedule resets it to now: its unconfirmed occurrences from today on are
 * deleted (except ones an import already matched), and staged again as edited.
 *
 * A bank row that came in before its occurrence was due is joined to it, as the matcher would
 * have done had the occurrence come first (`stageOccurrences`).
 *
 * A schedule whose transactions the ledger refuses keeps the error, and is retried on the next
 * run; the others carry on.
 */
import type { Account, Transaction, TransactionIn } from "@luminous-money/ledger-client";

import {
  addDays,
  due,
  occurrences,
  problem,
  upcoming,
  type Occurrence,
  type Schedule,
  type ScheduleIn,
  type SchedulePatch,
  type UpcomingOccurrence,
} from "../shared/schedule.js";
import { UNALLOCATED } from "../shared/funds.js";
import { StaleVersion, type AppDb, type StoredSchedule } from "./db.js";
import type { DailyJob } from "./daily.js";
import { fundChoices, type FundChoices } from "./funds.js";
import { STAGING, type LedgerPort } from "./ledger.js";
import { stageLoanPayments } from "./loan-payments.js";
import { merge } from "./merge.js";
import { assign } from "./pipeline/assign.js";
import { DEFAULT_WINDOW_DAYS, matcher } from "./pipeline/matcher.js";
import type { Existing, Incoming } from "./pipeline/types.js";

export const SCHEDULE_KEY = "schedule";
export const SCHEDULE_DATE_KEY = "schedule-date";

/** Today's date in `timeZone` (IANA), or where the app runs if none is given. */
export function todayIn(timeZone?: string): string {
  return new Date().toLocaleDateString("en-CA", timeZone ? { timeZone } : undefined);
}

/** Today in the book's time zone. */
export const bookToday = (db: AppDb, book: string) => todayIn(db.timeZone(book));

const DECIMAL = /^-?\d+(\.\d+)?$/;
const AMOUNT = /^\d+(\.\d+)?$/;

/** Why a schedule can't be saved, or null if it can. With `funds` (the book's active funds), the
 * funds its splits name must be among them. The ledger checks the transaction again when an
 * occurrence is staged. */
export function scheduleProblem(
  s: ScheduleIn,
  accounts: Account[],
  funds?: FundChoices
): string | null {
  if (!s.name?.trim()) return "Name the schedule";
  const rule = problem(s.rule);
  if (rule) return rule;
  const postings = s.template?.postings ?? [];
  if (postings.length < 2) return "A transaction needs at least two splits";
  if (postings.filter((p) => !p.units).length > 1) return "Leave at most one amount blank";
  if (postings.some((p) => p.units && (!DECIMAL.test(p.units.number) || !p.units.currency)))
    return "Amounts must be numbers like 12.50, with a currency";
  if (postings.some((p) => p.tolerance && !AMOUNT.test(p.tolerance)))
    return "A match tolerance is an amount, like 25.00";
  const tolerant = postings.filter((p) => p.tolerance && Number(p.tolerance) > 0);
  if (tolerant.length && (tolerant.some((p) => !p.units) || postings.every((p) => p.units)))
    return "A split with a match tolerance needs an amount, and another split left blank to absorb the difference";
  const byName = new Map(accounts.map((a) => [a.name, a]));
  for (const p of postings) {
    const account = byName.get(p.account);
    if (!account || account.kind !== "leaf" || account.implicit || account.close)
      return `${p.account || "An account"} isn't an open account that holds transactions`;
  }
  const unknown =
    funds && postings.find((p) => p.fund && p.fund !== UNALLOCATED && !funds.active.has(p.fund));
  if (unknown) return `${unknown.fund} isn't an active fund`;
  return null;
}

/** The funds a schedule's splits may name, if they name any. */
const fundsFor = (ledger: LedgerPort, book: string, s: ScheduleIn | null) =>
  fundChoices(ledger, book, s?.template?.postings?.map((p) => p.fund) ?? []);

/** Something the caller has to fix: 404 (no such book or schedule) or 422 (not a valid one). */
export class ScheduleProblem extends Error {
  constructor(
    readonly status: 404 | 422,
    message: string
  ) {
    super(message);
  }
}

type Services = {
  db: AppDb;
  ledgerFor: (userId: string) => LedgerPort;
  user: string;
  book: string;
};

/** Create a schedule owned by `user`, and stage every occurrence from its start through today
 * (`on`, by default today in the book's time zone). */
export async function createSchedule({
  db,
  ledgerFor,
  user,
  book,
  input,
  on,
}: Services & { input: ScheduleIn | null; on?: string }): Promise<Schedule> {
  const ledger = ledgerFor(user);
  if (!(await ledger.book(book))) throw new ScheduleProblem(404, "not found");
  const problem = input
    ? scheduleProblem(input, await ledger.accounts(book), await fundsFor(ledger, book, input))
    : "send a schedule";
  if (!input || problem) throw new ScheduleProblem(422, problem!);
  const id = db.addSchedule({
    user_id: user,
    book_id: book,
    name: input.name.trim(),
    rule: input.rule,
    template: input.template,
    paused: input.paused ?? false,
    auto_confirm: input.auto_confirm ?? false,
  });
  await runSchedules({ db, ledgerFor, on, id });
  return view(db.schedule(book, id)!);
}

/**
 * Change a schedule (only the fields given), against the version read, and reset it to now:
 * its unconfirmed occurrences dated today (`on`) or later are deleted, except ones an import
 * matched, and `last_applied` becomes yesterday (or the last occurrence kept), so today's
 * occurrence on is staged as edited. Dates before today are never staged by an edit.
 */
export async function editSchedule({
  db,
  ledgerFor,
  user,
  book,
  id,
  patch,
  on = bookToday(db, book),
}: Services & { id: string; patch: SchedulePatch | null; on?: string }): Promise<Schedule> {
  const ledger = ledgerFor(user);
  if (!(await ledger.book(book))) throw new ScheduleProblem(404, "not found");
  const current = db.schedule(book, id);
  if (!current) throw new ScheduleProblem(404, "not found");
  if (!patch?.updated_at) throw new ScheduleProblem(422, "send the updated_at you read");
  if (db.loanOf(id))
    throw new ScheduleProblem(422, "this schedule follows a loan: change the loan");
  const { updated_at, ...changes } = patch;
  const merged = { ...current, ...changes };
  const problem = scheduleProblem(
    merged,
    await ledger.accounts(book),
    await fundsFor(ledger, book, merged)
  );
  if (problem) throw new ScheduleProblem(422, problem);
  if (current.updated_at !== updated_at)
    throw new StaleVersion("the schedule changed since it was read");

  const from = db.occurrencesFrom(id, on);
  const held = db.heldByImports(from.map((o) => o.transaction_id));
  const remove: { id: string; updated_at: string }[] = [];
  const forget: string[] = [];
  let kept = addDays(on, -1);
  for (const o of from) {
    const staged = held.has(o.transaction_id)
      ? undefined
      : await ledger.transaction(book, o.transaction_id).catch(() => null);
    if (staged === null)
      forget.push(o.nominal); // already deleted
    else if (staged?.flag === "!") {
      remove.push({ id: staged.id, updated_at: staged.updated_at });
      forget.push(o.nominal);
    } else if (o.nominal > kept) kept = o.nominal; // confirmed or matched: it stays
  }
  if (remove.length) await ledger.applyChanges(book, { create: [], delete: remove }, STAGING);
  db.forgetOccurrences(id, forget);
  db.updateSchedule(book, id, updated_at, {
    name: merged.name.trim(),
    rule: merged.rule,
    template: merged.template,
    paused: merged.paused,
    auto_confirm: merged.auto_confirm,
    last_applied: kept,
  });
  await runSchedules({ db, ledgerFor, on, id });
  return view(db.schedule(book, id)!);
}

/** The transaction an occurrence stages. Tolerances stay with the schedule. */
export function occurrenceTransaction(
  s: Pick<StoredSchedule, "id" | "template" | "auto_confirm">,
  occurrence: Occurrence
): TransactionIn {
  const { template } = s;
  return {
    date: occurrence.date,
    flag: s.auto_confirm ? "*" : "!",
    payee: template.payee,
    narration: template.narration,
    links: template.links,
    meta: { ...template.meta, [SCHEDULE_KEY]: s.id, [SCHEDULE_DATE_KEY]: occurrence.nominal },
    postings: template.postings.map(
      ({ tolerance: _tolerance, ...p }) => p
    ) as TransactionIn["postings"],
  };
}

/** The next occurrence a schedule will stage, if any (none while paused or ended). */
function next(s: StoredSchedule): Occurrence | null {
  if (s.paused) return null;
  const from = s.last_applied ?? s.rule.start;
  return occurrences(s.rule, s.last_applied, addDays(from, 800))[0] ?? null;
}

/** A schedule as the API shows it. */
export function view(s: StoredSchedule): Schedule {
  return {
    id: s.id,
    book_id: s.book_id,
    name: s.name,
    rule: s.rule,
    template: s.template,
    paused: s.paused,
    auto_confirm: s.auto_confirm,
    last_applied: s.last_applied,
    last_error: s.last_error,
    next: next(s),
    created_at: s.created_at,
    updated_at: s.updated_at,
  };
}

/** Occurrences still to stage from `from` through `days` later, across the book's active
 * schedules, by date. */
export function upcomingOccurrences(
  db: AppDb,
  book: string,
  from: string,
  days: number
): UpcomingOccurrence[] {
  const to = addDays(from, days);
  return db
    .schedules(book)
    .filter((s) => !s.paused)
    .flatMap((s) =>
      upcoming(s.rule, from, 1000, days + 3)
        .filter((o) => o.date <= to && (!s.last_applied || o.nominal > s.last_applied))
        .map((o) => ({ ...o, schedule_id: s.id, name: s.name, template: s.template }))
    )
    .sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
}

/** What every occurrence carries: its schedule and nominal date. */
export const occurrenceMeta = (id: string) => (o: Occurrence) => ({
  [SCHEDULE_KEY]: id,
  [SCHEDULE_DATE_KEY]: o.nominal,
});

/**
 * Stage every due occurrence of the active schedules (all of them, or one book's, or one
 * schedule), each due by today in its book's time zone (or `on`). Each schedule's occurrences
 * are one atomic ledger write; a loan's are worked out by the loan (loan-payments.ts), and
 * `flag` overrides how they're staged. Returns how many were staged.
 */
export async function runSchedules({
  db,
  ledgerFor,
  on,
  book,
  id,
  flag,
}: {
  db: AppDb;
  ledgerFor: (userId: string) => LedgerPort;
  on?: string;
  book?: string;
  id?: string;
  flag?: "*" | "!";
}): Promise<number> {
  let staged = 0;
  for (const s of db.activeSchedules()) {
    if ((book && s.book_id !== book) || (id && s.id !== id)) continue;
    const occurrences = due(s.rule, s.last_applied, on ?? bookToday(db, s.book_id));
    if (!occurrences.length) continue;
    const loan = db.loanOf(s.id);
    try {
      if (loan) {
        staged += await stageLoanPayments({
          db,
          ledger: ledgerFor(s.user_id),
          loan,
          schedule: s,
          occurrences,
          meta: occurrenceMeta(s.id),
          ...(flag ? { flag } : {}),
        });
        continue;
      }
      staged += await stageOccurrences(db, ledgerFor(s.user_id), s, occurrences);
    } catch (error) {
      db.setScheduleError(s.id, error instanceof Error ? error.message : String(error));
    }
  }
  return staged;
}

/**
 * Stage a schedule's due occurrences, minding what the bank brought in before they were due
 * (Kael, 2026-12-01: paid on the 27th, the payroll occurrence on the 30th sat beside it). A
 * bank row's transaction the matcher would have paired with an occurrence, had the occurrence
 * come first, is joined to it: one already confirmed stands for the occurrence as it is; one
 * unconfirmed is merged into the staged occurrence (merge.ts), its row now holding it, as if
 * it had come in after. One that can't be merged stays beside it, as before.
 */
async function stageOccurrences(
  db: AppDb,
  ledger: LedgerPort,
  s: StoredSchedule,
  occurrences: Occurrence[]
): Promise<number> {
  const transactions = occurrences.map((o) => occurrenceTransaction(s, o));
  const found = await bankMatches(db, ledger, s, transactions);
  const standing = new Map<number, string>();
  for (const [i, matched] of found) {
    const confirmed = matched.find((t) => t.flag === "*");
    if (confirmed) standing.set(i, confirmed.id);
  }
  const fresh = transactions.filter((_, i) => !standing.has(i));
  const created = fresh.length ? await ledger.createTransactions(s.book_id, fresh, STAGING) : [];
  let next = 0;
  const ids = occurrences.map((_, i) => standing.get(i) ?? created[next++]!.id);
  db.recordOccurrences(
    s.id,
    occurrences.map((o, i) => ({ ...o, transaction_id: ids[i]! }))
  );
  for (const [i, matched] of found) {
    if (standing.has(i)) continue;
    const [occurrence] = await ledger.transactionsById(s.book_id, [ids[i]!]);
    await merge(db, ledger, s.book_id, [occurrence!, ...matched], STAGING).catch(() => undefined);
  }
  return occurrences.length;
}

/**
 * For each of a schedule's occurrences (`transactions`, by index), the transactions staged from
 * bank rows that the matcher pairs with it, at most one in each of its accounts: within the
 * matcher's window of its date, at its amount (or within the split's tolerance), each paired
 * once, the closest first. Not one another occurrence already stands for, a paired transfer's
 * (its rows are in two accounts), or one with attachments (merging would lose them).
 */
async function bankMatches(
  db: AppDb,
  ledger: LedgerPort,
  s: StoredSchedule,
  transactions: TransactionIn[]
): Promise<Map<number, Transaction[]>> {
  const found = new Map<number, Transaction[]>();
  const splits = s.template.postings.filter((p) => p.units);
  const accounts = new Set(splits.map((p) => p.account));
  const dates = transactions.map((t) => t.date).sort();
  if (!dates.length) return found;
  const rows = db
    .bankRows(
      s.book_id,
      addDays(dates[0]!, -DEFAULT_WINDOW_DAYS),
      addDays(dates.at(-1)!, DEFAULT_WINDOW_DAYS)
    )
    .filter((r) => accounts.has(r.account));
  if (!rows.length) return found;

  const scheduled = db.scheduledTransactions(s.book_id);
  const holders = db.holders(
    s.book_id,
    rows.map((r) => r.transaction_id!)
  );
  const accountOf = new Map<string, Set<string>>();
  for (const r of holders)
    accountOf.set(
      r.transaction_id!,
      (accountOf.get(r.transaction_id!) ?? new Set()).add(r.account)
    );
  const ids = [...accountOf]
    .filter(([id, where]) => where.size === 1 && !scheduled[id])
    .map(([id]) => id);
  const read = (await ledger.transactionsById(s.book_id, ids)).filter((t) => !t.attachments);

  const taken = new Set<string>();
  for (const split of splits) {
    const existing: Existing[] = read
      .filter((t) => !taken.has(t.id) && accountOf.get(t.id)!.has(split.account))
      .map((t) => ({
        id: t.id,
        date: t.date,
        flag: t.flag,
        payee: t.payee ?? null,
        narration: t.narration ?? null,
        amount: t.postings.find((p) => p.account === split.account)?.units ?? null,
        ...(split.tolerance ? { tolerance: split.tolerance } : {}),
      }));
    if (!existing.length) continue;
    const incoming: Incoming[] = transactions.map((t, i) => ({
      line: i,
      date: t.date,
      amount: split.units!,
      description: "",
      payee: null,
    }));
    const resolved = await matcher().resolve(incoming, { account: split.account, existing });
    const paired = assign(new Map(resolved.map((r) => [r.line, r.candidates])));
    for (const [i, id] of paired) {
      taken.add(id);
      found.set(i, [...(found.get(i) ?? []), read.find((t) => t.id === id)!]);
    }
  }
  return found;
}

/** The generator as a daily job: just after midnight in each book with active schedules. */
export function schedulesJob(db: AppDb, ledgerFor: (userId: string) => LedgerPort): DailyJob {
  return {
    name: "scheduler",
    at: 0,
    zones: () => db.activeSchedules().map((s) => db.timeZone(s.book_id)),
    run: async () => {
      const n = await runSchedules({ db, ledgerFor });
      return n ? `staged ${n} occurrence${n === 1 ? "" : "s"}` : undefined;
    },
  };
}

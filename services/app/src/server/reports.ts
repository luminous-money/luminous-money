/**
 * Reports (M12): `app` reads the ledger's posting stream (`transactions/compact`, only the
 * window each report needs) and runs `@luminous-money/ledger-graphs-api` over it, so the PWA
 * gets datasets ready to draw. The caller passes "today" (`on`), as budgets do.
 *
 * - **Spent this month:** what budgets and Unallocated paid for (everything but what goals paid
 *   for), through the outflows lens, against the monthly total, and a month simulated from the
 *   last 12.
 * - **Cash flow** (6 months; shared/cashflow.ts: what comes into and goes out of the cashflow
 *   accounts, not income less expenses, so no lens or funds), **breakdowns** (over any range of
 *   months, stopping at today: their
 *   monthly average, or with tags their sum; each with every month's amounts, for a bar a month),
 *   **largest transactions** (this month), **net worth** (24 month ends), and an account's
 *   **typical periods** (12 months for weeks and months, 5 years for years).
 * - **By tag** (M17): cash flow, breakdowns and the largest can count only the splits with every
 *   one of some tags (a split's own, since tags are splits'): the receipt's `#gift`, not the
 *   groceries beside it. The ledger keeps the transactions with such a split, and their other
 *   splits are left out here. Then the largest covers all time, as a tag usually marks a trip or
 *   project rather than this month's spending.
 * - **Cash flow or Actual** (Kael, 2026-12-05): breakdowns and the largest read the books as
 *   cash flow by default (`lens: "cashflow"`): the cash flow card's In and Out by category, each
 *   transaction's flow shared over the splits it came from or went to (shared/cashflow.ts's
 *   `flowShares`), what goes into an account that counts as spending (Loans) as the expense it
 *   counts as, money moved to or from other accounts as "To …" or "From …". Its income and
 *   spending sides are In and Out (`In:` and `Out:` before each account, in the stream).
 *   `lens: "actual"` reads income and expenses as booked, plain double-entry. Spending by fund
 *   reads through the ledger's outflows lens under Cash flow, as booked under Actual. Spent this
 *   month reads outflows as budgets do; net worth and typical periods, the books as they are.
 * - **Leaving out what goals paid for** (Budgets and goals): breakdowns and the largest
 *   count everything unless `noGoals` asks to leave out the part of each expense a goal paid for
 *   (the stream's `funds` on each split says who paid), as budgets and home's bar do: a roof paid
 *   from Special Home Maintenance is still an expense, but not this month's spending.
 * - **By fund** (Budgets and goals): a breakdown's third side, `funds`, is spending by the fund
 *   that paid (budgets, goals, Unallocated; muted funds together as one "Muted" slice, so totals
 *   still add up), under either lens.
 */
import {
  breakdown,
  DEFAULT_ROOTS,
  type Breakdown,
  fromTransactions,
  largestTransactions,
  netWorth,
  spendingThisMonth,
  typicalPeriods,
  type Posting,
  type Price,
  type Roots,
} from "@luminous-money/ledger-graphs-api";

import { cashFlow, cashflowAccounts, flowShares } from "../shared/cashflow.js";
import { UNALLOCATED } from "../shared/funds.js";
import { hasTags } from "../shared/tags.js";
import type { LedgerPort } from "./ledger.js";

export class ReportProblem extends Error {
  constructor(
    readonly status: 404 | 422,
    message: string
  ) {
    super(message);
  }
}

/** The first of the month `n` months before `date`'s. */
function monthsBefore(date: string, n: number): string {
  const [y, m] = date.split("-").map(Number) as [number, number];
  const index = y * 12 + (m - 1) - n;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}-01`;
}

async function context(ledger: LedgerPort, book: string) {
  const [info, accounts] = await Promise.all([ledger.book(book), ledger.accounts(book)]);
  if (!info) throw new ReportProblem(404, "not found");
  // The book's own names for its top-level accounts, by type.
  const roots: Roots = { ...DEFAULT_ROOTS };
  const keys = {
    asset: "assets",
    liability: "liabilities",
    equity: "equity",
    income: "income",
    expense: "expenses",
  } as const;
  for (const a of accounts) if (!a.name.includes(":") && a.type) roots[keys[a.type]] = a.name;
  return { currency: info.currency, accounts, roots };
}

/** How the breakdown and the largest read the books: as cash flow (the default), or as booked. */
export type Lens = "cashflow" | "actual";

/** How the stream is read for funds: leaving out what goals paid for, and spending by fund. */
type FundReading = { noGoals?: boolean; byFund?: boolean };

/** What the funds' kinds say: which are goals, and which are muted. */
async function fundKinds(ledger: LedgerPort, book: string) {
  const { funds } = await ledger.funds(book);
  return {
    goals: new Set(funds.filter((f) => f.kind === "goal").map((f) => f.name)),
    muted: new Set(funds.filter((f) => f.muted).map((f) => f.name)),
  };
}

type CompactPosting = Awaited<ReturnType<LedgerPort["compact"]>>[number]["postings"][number];

/** Who paid a split, each as a part of it (adding up to 1): its shares, or all Unallocated's. */
function payers(p: CompactPosting): { fund: string; part: number }[] {
  const shares = (p.funds ?? []).filter((s) => s.amount.currency === p.amount?.currency);
  const total = shares.reduce((sum, s) => sum + Number(s.amount.number), 0);
  if (!shares.length || total === 0) return [{ fund: UNALLOCATED, part: 1 }];
  return shares.map((s) => ({ fund: s.fund, part: Number(s.amount.number) / total }));
}

const scaled = (p: CompactPosting, part: number) => ({
  ...p,
  amount: { ...p.amount!, number: (Number(p.amount!.number) * part).toFixed(2) },
});

/** The posting stream from `from` (or all of it), through the ledger's outflows lens if asked;
 * with `tags`, only the splits with every one of them; with `noGoals`, each expense
 * less what goals paid of it; with `byFund`, each expense as one posting per fund that paid
 * (`<expenses>:<fund>`). The lens reads whole transactions first (a split it adds has the tags of
 * the one it comes from, and who paid). */
const stream = async (
  ledger: LedgerPort,
  book: string,
  from: string | undefined,
  tags: string[] = [],
  lens: "outflows" | null = null,
  funds: FundReading & { expenses?: string } = {}
): Promise<Posting[]> => {
  const [transactions, kinds] = await Promise.all([
    ledger.compact(book, from, tags.length ? tags : undefined, lens ?? undefined),
    funds.noGoals || funds.byFund ? fundKinds(ledger, book) : null,
  ]);
  const expenses = funds.expenses ?? DEFAULT_ROOTS.expenses;
  const isExpense = (p: CompactPosting) =>
    p.account === expenses || p.account.startsWith(`${expenses}:`);
  const read = (p: CompactPosting): CompactPosting[] => {
    if (!kinds || !p.amount || !isExpense(p)) return [p];
    let shares = payers(p);
    if (funds.noGoals) {
      const kept = shares.filter((s) => !kinds.goals.has(s.fund));
      const part = kept.reduce((sum, s) => sum + s.part, 0);
      if (part === 0) return [];
      if (!funds.byFund) return [part === 1 ? p : scaled(p, part)];
      shares = kept;
    }
    if (!funds.byFund) return [p];
    return shares.map((s) => ({
      ...scaled(p, s.part),
      account: `${expenses}:${kinds.muted.has(s.fund) ? "Muted" : s.fund.replaceAll(":", " ")}`,
    }));
  };
  return fromTransactions(
    transactions.map((t) => ({
      ...t,
      postings: (tags.length
        ? t.postings.filter((p) => hasTags(p.tags, tags))
        : t.postings
      ).flatMap(read),
    }))
  );
};

export async function spendingReport(ledger: LedgerPort, book: string, on: string) {
  const { currency, roots } = await context(ledger, book);
  const [status, postings] = await Promise.all([
    ledger.budgetStatus(book, on, "month"),
    stream(ledger, book, monthsBefore(on, 12), [], "outflows", {
      noGoals: true,
      expenses: roots.expenses,
    }),
  ]);
  const total = status.summary.total;
  return spendingThisMonth({
    postings,
    today: on,
    currency,
    roots,
    accounts: [roots.expenses],
    budget: total ? Number(total.number) : null,
  });
}

export async function cashFlowReport(
  ledger: LedgerPort,
  book: string,
  on: string,
  months = 6,
  tags: string[] = []
) {
  const { currency, accounts, roots } = await context(ledger, book);
  const transactions = await ledger.compact(
    book,
    monthsBefore(on, months - 1),
    tags.length ? tags : undefined
  );
  const counted = cashflowAccounts(accounts);
  return cashFlow({
    transactions,
    currency,
    today: on,
    months,
    tags,
    cashflow: (account) => counted(account).on,
    isEquity: (account) => account === roots.equity || account.startsWith(`${roots.equity}:`),
  });
}

/** Where a cash flow share goes in the stream: `In:` or `Out:` before its account. */
const FLOW_ROOT = { in: "In", out: "Out" } as const;

/** A cash flow share, with its transaction's who and when, and its split's. */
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
  /** Its own split isn't confirmed yet. */
  unconfirmed: boolean;
};

/** Each transaction's cash flow from `from` (or all of it) as the splits it came from or went to
 * (shared/cashflow.ts's `flowShares`), newest last; with `noGoals`, what goes to an expense less
 * what goals paid of it. */
async function flowSplits(
  ledger: LedgerPort,
  book: string,
  from: string | undefined,
  tags: string[] = [],
  noGoals = false
): Promise<{ splits: FlowSplit[]; currency: string; roots: Roots }> {
  const [{ currency, accounts, roots }, transactions, kinds] = await Promise.all([
    context(ledger, book),
    ledger.compact(book, from, tags.length ? tags : undefined),
    noGoals ? fundKinds(ledger, book) : null,
  ]);
  const counted = cashflowAccounts(accounts);
  const isEquity = (account: string) =>
    account === roots.equity || account.startsWith(`${roots.equity}:`);
  const isExpense = (account: string) =>
    account === roots.expenses || account.startsWith(`${roots.expenses}:`);
  // An asset or liability that counts as spending (Loans), or under one, as the expense.
  const targets = new Map(
    accounts
      .filter((a) => a.outflow && (a.type === "asset" || a.type === "liability"))
      .map((a) => [a.name, a.outflow!])
  );
  const spendingAs = (account: string) => {
    const parts = account.split(":");
    for (let n = parts.length; n > 0; n--) {
      const found = targets.get(parts.slice(0, n).join(":"));
      if (found) return found;
    }
    return undefined;
  };
  const splits: FlowSplit[] = [];
  for (const t of transactions) {
    for (const share of flowShares(
      t,
      currency,
      (account) => counted(account).on,
      isEquity,
      tags,
      spendingAs
    )) {
      const p = t.postings[share.posting]!;
      let cents = share.cents;
      if (kinds && share.side === "out" && isExpense(share.account)) {
        const kept = payers(p)
          .filter((s) => !kinds.goals.has(s.fund))
          .reduce((n, s) => n + s.part, 0);
        cents = Math.round(cents * kept);
      }
      if (!cents) continue;
      splits.push({
        transaction: t.id,
        date: t.date,
        flag: t.flag,
        payee: t.payee ?? null,
        narration: t.narration ?? null,
        side: share.side,
        account: share.account,
        amount: (cents / 100).toFixed(2),
        currency,
        memo: p.memo ?? null,
        tags: p.tags ?? [],
        unconfirmed: t.flag === "!" || p.flag === "!",
      });
    }
  }
  return { splits, currency, roots };
}

/** Cash flow shares as the stream the graphs read: each under `In:` or `Out:`, positive. */
const flowStream = (splits: FlowSplit[]): Posting[] =>
  splits.map((s) => ({
    transaction: s.transaction,
    date: s.date,
    flag: s.flag,
    payee: s.payee,
    narration: s.narration,
    account: `${FLOW_ROOT[s.side]}:${s.account}`,
    amount: s.amount,
    currency: s.currency,
  }));

const under = (account: string, root: string) => account === root || account.startsWith(`${root}:`);

/** A Cash flow slice's label: an income's or an expense's own, money moved from or to any other
 * account "From …" or "To …", and an expense's money back "… refunds". */
function flowLabel(side: "in" | "out", account: string, label: string, roots: Roots) {
  const own = side === "in" ? roots.income : roots.expenses;
  if (under(account, own)) return label;
  if (side === "in" && under(account, roots.expenses)) return `${label} refunds`;
  if (side === "out" && under(account, roots.income)) return `${label} paid back`;
  return `${side === "in" ? "From" : "To"} ${label}`;
}

/** The month (YYYY-MM) `n` months before `month`. */
const monthBefore = (month: string, n: number) => monthsBefore(`${month}-01`, n).slice(0, 7);

export async function breakdownReport(
  ledger: LedgerPort,
  book: string,
  on: string,
  options: {
    /** Expenses or income by account, or spending by the fund that paid. */
    side: "expenses" | "income" | "funds";
    of?: string;
    depth?: number;
    slices?: number;
    /** The first month (YYYY-MM) counted, or "start": the first posting's. By default, the
     * six months through `through`. */
    from?: string;
    /** The last month counted (by default, and at the latest, `on`'s). */
    through?: string;
    /** Summed over the months, not their monthly average (for a tag's trip or project). */
    total?: boolean;
    tags?: string[];
    lens?: Lens;
    /** Leave out what goals paid for. */
    noGoals?: boolean;
  } & Leaving
) {
  const {
    tags = [],
    lens = "cashflow",
    noGoals = false,
    total = false,
    exclude = [],
    excludeTransactions = [],
    ...rest
  } = options;
  // Months ahead are asked for as they are, and the window stops at today.
  const through = rest.through ?? on.slice(0, 7);
  const from = rest.from === "start" ? undefined : (rest.from ?? monthBefore(through, 5));
  if (from && from > through)
    throw new ReportProblem(422, `from (${from}) is after through (${through})`);
  const byFund = rest.side === "funds";
  if (lens === "cashflow" && !byFund)
    return cashFlowBreakdown(ledger, book, on, {
      ...rest,
      side: rest.side as "expenses" | "income",
      from,
      through,
      total,
      tags,
      noGoals,
      exclude,
      excludeTransactions,
    });
  const { currency, roots } = await context(ledger, book);
  const postings = await stream(ledger, book, from && `${from}-01`, tags, readsOutflows(lens), {
    noGoals,
    byFund,
    expenses: roots.expenses,
  });
  const root = byFund ? roots.expenses : roots[rest.side as "expenses" | "income"];
  if (byFund && rest.of) throw new ReportProblem(422, "spending by fund has no accounts under it");
  if (rest.of && !(rest.of === root || rest.of.startsWith(`${root}:`)))
    throw new ReportProblem(422, `${rest.of} isn't under ${root}`);
  const read = (from_: Posting[], slices?: number) =>
    breakdown({
      postings: from_,
      today: on,
      currency,
      roots,
      root,
      ...(rest.of ? { of: rest.of } : {}),
      ...(byFund ? { depth: 1 } : rest.depth ? { depth: rest.depth } : {}),
      ...(slices ? { slices } : {}),
      ...(from ? { from } : {}),
      through,
      average: !total,
    });
  const leaving = leaves({ exclude, excludeTransactions });
  return {
    ...read(
      postings.filter((p) => !leaving(p.account, p.transaction)),
      rest.slices
    ),
    level: levelOf(read(postings, EVERY)),
    left_out: leftOutOf(postings, excludeTransactions, {
      under: rest.of ?? root,
      from,
      through,
      on,
      currency,
      // Income is booked as credits; the breakdown reads it as earned, positive.
      sign: rest.side === "income" ? -1 : 1,
    }),
  };
}

/** What a breakdown leaves out (Kael, 2026-12-15): accounts, each with what's under it, and
 * transactions. The rest is broken down as if they weren't there, its total and shares too. */
export type Leaving = { exclude?: string[]; excludeTransactions?: string[] };

const leaves = ({ exclude = [], excludeTransactions = [] }: Leaving) => {
  const skipped = new Set(excludeTransactions);
  return (account: string, transaction: string) =>
    skipped.has(transaction) || exclude.some((left) => under(account, left));
};

/** A transaction a breakdown leaves out, as its selector lists it: when, who, and what it would
 * have added there (under the account open, in its months). Null where it has nothing there. */
export type LeftOut = {
  transaction: string;
  date: string | null;
  payee: string | null;
  amount: number | null;
};

/** Each transaction left out, with what it would have added under `under` in the months. */
function leftOutOf(
  postings: Posting[],
  ids: string[],
  at: {
    under: string;
    from: string | undefined;
    through: string;
    on: string;
    currency: string;
    sign: 1 | -1;
  }
): LeftOut[] {
  const wanted = new Set(ids);
  const found = new Map<string, { date: string; payee: string | null; cents: number }>();
  for (const p of postings) {
    if (!wanted.has(p.transaction) || !under(p.account, at.under)) continue;
    if ((at.from && p.date < `${at.from}-01`) || p.date.slice(0, 7) > at.through || p.date > at.on)
      continue;
    if (p.currency !== at.currency) continue;
    const seen = found.get(p.transaction) ?? {
      date: p.date,
      payee: p.payee ?? p.narration ?? null,
      cents: 0,
    };
    seen.cents += Math.round(Number(p.amount) * 100) * at.sign;
    found.set(p.transaction, seen);
  }
  return ids.map((transaction) => {
    const seen = found.get(transaction);
    return seen
      ? { transaction, date: seen.date, payee: seen.payee, amount: seen.cents / 100 }
      : { transaction, date: null, payee: null, amount: null };
  });
}

/** As many slices as there are: a breakdown with no Other, for a level's every account. */
const EVERY = Number.MAX_SAFE_INTEGER - 1;

/** A breakdown level's every account with something in its months (but what's open itself),
 * left out or not, largest first: what can be left out there. */
const levelOf = (every: Breakdown) =>
  every.slices
    .filter((slice) => slice.account !== every.of)
    .map(({ account, label }) => ({ account, label }));

/** Spending by fund reads through the ledger's outflows lens under Cash flow, as booked under
 * Actual. */
const readsOutflows = (lens: Lens) => (lens === "cashflow" ? "outflows" : null);

/** The Cash flow breakdown: In (`side: "income"`) or Out by category, the cash flow card's,
 * the top level being each root's accounts (`Out:Expenses:Food`, `Out:Assets:Investments`), or
 * `depth` levels under them, and
 * `of` any account. Its accounts are given back as they are in the books, with `of` "In" or
 * "Out" at the top. */
async function cashFlowBreakdown(
  ledger: LedgerPort,
  book: string,
  on: string,
  options: {
    side: "expenses" | "income";
    of?: string;
    depth?: number;
    slices?: number;
    from?: string | undefined;
    through: string;
    total: boolean;
    tags: string[];
    noGoals: boolean;
  } & Leaving
) {
  const side = options.side === "income" ? "in" : "out";
  const root = FLOW_ROOT[side];
  const { splits, currency, roots } = await flowSplits(
    ledger,
    book,
    options.from && `${options.from}-01`,
    options.tags,
    options.noGoals
  );
  const base = options.of ? `${root}:${options.of}` : root;
  const real = (account: string) => (account === root ? root : account.slice(root.length + 1));
  const read = (from_: FlowSplit[], slices?: number) => {
    const found = breakdown({
      postings: flowStream(from_),
      today: on,
      currency,
      roots,
      root: base,
      // A level under each root at the top: its own accounts.
      depth: (options.depth ?? 1) + 1,
      ...(slices ? { slices } : {}),
      ...(options.from ? { from: options.from } : {}),
      through: options.through,
      average: !options.total,
    });
    return {
      ...found,
      of: real(found.of),
      slices: found.slices.map((slice) => ({
        ...slice,
        account: real(slice.account),
        label: flowLabel(side, real(slice.account), slice.label, roots),
      })),
      other: found.other && { ...found.other, accounts: found.other.accounts.map(real) },
    };
  };
  const leaving = leaves(options);
  return {
    ...read(
      splits.filter((s) => !leaving(s.account, s.transaction)),
      options.slices
    ),
    level: levelOf(read(splits, EVERY)),
    left_out: leftOutOf(flowStream(splits), options.excludeTransactions ?? [], {
      under: base,
      from: options.from,
      through: options.through,
      on,
      currency,
      sign: 1,
    }),
  };
}

/** The splits a Cash flow breakdown counts (its In or Out, under `of` if given) in its months,
 * newest first: what its transactions window lists. */
export async function cashFlowSplits(
  ledger: LedgerPort,
  book: string,
  on: string,
  options: {
    side: "expenses" | "income";
    of?: string;
    from?: string;
    through?: string;
    tags?: string[];
    noGoals?: boolean;
  }
) {
  const through = options.through ?? on.slice(0, 7);
  const from = options.from === "start" ? undefined : (options.from ?? monthBefore(through, 5));
  const side = options.side === "income" ? "in" : "out";
  const { splits, currency } = await flowSplits(
    ledger,
    book,
    from && `${from}-01`,
    options.tags ?? [],
    options.noGoals ?? false
  );
  const last = `${through}-31`;
  return {
    currency,
    splits: splits
      .filter(
        (s) =>
          s.side === side &&
          s.date <= on &&
          s.date <= last &&
          (!from || s.date >= `${from}-01`) &&
          (!options.of || under(s.account, options.of))
      )
      .sort((a, b) => b.date.localeCompare(a.date) || b.transaction.localeCompare(a.transaction)),
  };
}

/** This month's largest expenses; with `tags`, the largest of all time, counting the splits with
 * every one of them. Under Cash flow, the largest Out (a 401(k) from checking too). */
export async function largestReport(
  ledger: LedgerPort,
  book: string,
  on: string,
  limit = 8,
  tags: string[] = [],
  lens: Lens = "cashflow",
  noGoals = false
) {
  const tagged = tags.length > 0;
  const since = tagged ? undefined : monthsBefore(on, 0);
  if (lens === "cashflow") {
    const { splits, currency, roots } = await flowSplits(ledger, book, since, tags, noGoals);
    const postings = flowStream(splits.filter((s) => s.side === "out"));
    const from = tagged ? (postings[0]?.date ?? on) : undefined;
    const found = largestTransactions({
      postings,
      today: on,
      currency,
      roots,
      root: FLOW_ROOT.out,
      limit,
      from,
    });
    return {
      ...found,
      transactions: found.transactions.map((t) => ({
        ...t,
        account: t.account.slice(FLOW_ROOT.out.length + 1),
      })),
    };
  }
  const { currency, roots } = await context(ledger, book);
  const postings = await stream(ledger, book, since, tags, null, {
    noGoals,
    expenses: roots.expenses,
  });
  const from = tagged ? (postings[0]?.date ?? on) : undefined;
  return largestTransactions({ postings, today: on, currency, roots, limit, from });
}

export async function netWorthReport(ledger: LedgerPort, book: string, on: string, months = 24) {
  const [{ currency, roots }, tree, postings] = await Promise.all([
    context(ledger, book),
    ledger.accountTree(book),
    stream(ledger, book, monthsBefore(on, months - 1)),
  ]);
  const balances = tree
    .filter((a) => a.name === roots.assets || a.name === roots.liabilities)
    .flatMap((a) =>
      a.total.map((t) => ({ account: a.name, amount: t.number, currency: t.currency }))
    );
  const commodities = new Set(
    [...balances.map((b) => b.currency), ...postings.map((p) => p.currency)].filter(
      (c) => c !== currency
    )
  );
  // Every commodity's prices in one call (one each was dozens of requests on a book with
  // holdings), keeping the ones valued here.
  const prices: Price[] = (commodities.size ? await ledger.priceHistory(book) : [])
    .filter((p) => commodities.has(p.commodity))
    .map((p) => ({
      commodity: p.commodity,
      date: p.date,
      number: p.price.number,
      currency: p.price.currency,
    }));
  return netWorth({ balances, postings, prices, today: on, currency, months, roots });
}

export async function typicalReport(
  ledger: LedgerPort,
  book: string,
  on: string,
  account: string,
  weekStart = 1
) {
  const { currency, roots, accounts } = await context(ledger, book);
  const found = accounts.find((a) => a.name === account);
  if (!found) throw new ReportProblem(404, `no ${account}`);
  if (found.type !== "expense" && found.type !== "income")
    throw new ReportProblem(422, "typical periods are for expense and income accounts");
  const postings = await stream(ledger, book, `${Number(on.slice(0, 4)) - 5}-01-01`);
  const since = postings.reduce<string | undefined>(
    (min, p) => (!min || p.date < min ? p.date : min),
    undefined
  );
  return typicalPeriods({ postings, account, today: on, currency, since, weekStart, roots });
}

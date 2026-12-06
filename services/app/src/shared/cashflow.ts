/**
 * Cash flow (Kael, 2026-12-05): how much spendable money came in, and how much went out. Its
 * money is the **cashflow accounts'** (checking, savings, cards, the taxable brokerage, an HSA's
 * cash); every other account is outside it (retirement, an HSA's investments, the 529, escrow,
 * what's owed you, a house, a car, loans but cards). So:
 *
 * - What comes into or goes out of the cashflow accounts flows: a paycheck's net pay is in,
 *   dinner on a card is out, a refund is in. A transaction's flow is its change to them.
 * - Within an outside account, it doesn't: a 401(k)'s dividends, gains and fees, escrow paying
 *   the tax bill. Nor does what goes straight from gross pay: withheld taxes, deferrals.
 * - Into an outside account is out, back is in, at face value: principal, escrow, the 529, a
 *   lamp bought for someone, a down payment; a withdrawal, sale proceeds, a repayment, a loan
 *   deposited. Outside to outside isn't (a car loan paying the dealer).
 * - Inside to inside isn't (paying the card, checking to the brokerage, buying a fund), but a
 *   sale's gain or loss is: shares weigh their cost, so it's what's left over.
 * - Equity never flows: an opening balance, a correction, `Equity:External`.
 *
 * An account is one if it's set so, or not if it's set not, or else as its nearest parent set
 * either way; set nowhere, it is under `Assets:Bank`, `Assets:Cash` or `Liabilities:Credit-Cards`
 * (the names the app suggests), or with a payment card.
 */

export const CASHFLOW_DEFAULTS = ["Assets:Bank", "Assets:Cash", "Liabilities:Credit-Cards"];

type AccountLike = {
  name: string;
  type?: string | null;
  cashflow?: boolean | null;
  cards?: unknown[] | null;
};

/** Whether an account is a cashflow account, and why: `from`, the account whose setting it is
 * (itself or a parent), or null for the default. */
export type Cashflow = { on: boolean; from: string | null };

const under = (name: string, root: string) => name === root || name.startsWith(`${root}:`);

/** Each account's answer, from the chart (an account not in it: by its parents and the
 * default). */
export function cashflowAccounts(accounts: AccountLike[]): (name: string) => Cashflow {
  const byName = new Map(accounts.map((a) => [a.name, a]));
  const found = new Map<string, Cashflow>();
  return (name) => {
    const known = found.get(name);
    if (known) return known;
    let answer: Cashflow | undefined;
    const parts = name.split(":");
    for (let n = parts.length; n > 0 && !answer; n--) {
      const at = parts.slice(0, n).join(":");
      const set = byName.get(at)?.cashflow;
      if (typeof set === "boolean") answer = { on: set, from: at };
    }
    if (!answer) {
      const own = byName.get(name);
      const type = own?.type ?? null;
      const spendable =
        type !== "income" &&
        type !== "expense" &&
        type !== "equity" &&
        (CASHFLOW_DEFAULTS.some((root) => under(name, root)) || !!own?.cards?.length);
      answer = { on: spendable, from: null };
    }
    found.set(name, answer);
    return answer;
  };
}

type Amount = { number: string; currency: string } | null | undefined;
export type FlowPosting = { account: string; amount?: Amount; weight?: Amount; tags?: string[] };
export type FlowTransaction = { date: string; postings: FlowPosting[] };

export type CashFlowMonth = {
  month: string;
  in: number;
  out: number;
  net: number;
  /** This month, still going. */
  partial: boolean;
};

export type CashFlow = {
  currency: string;
  months: CashFlowMonth[];
  totals: { in: number; out: number; net: number; average_net: number };
};

const cents = (n: number) => Math.round(n * 100);
const units = (c: number) => c / 100;

/** The month `n` months after `month` (YYYY-MM; before, `n` negative). */
function addMonths(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const index = y * 12 + (m - 1) + n;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/**
 * A transaction's cash flow, in cents of `currency`: positive in, negative out. Its change to the
 * cashflow accounts, with its equity (an opening balance says what's there, not what came);
 * shares at their weight. Where that can't be said (a sale whose lot only booking knows), it's
 * what the rest of it took or gave. With `tags`, only the tagged splits outside the cashflow
 * accounts count (a receipt's gift, not its groceries), as what they took.
 */
export function flowOf(
  t: FlowTransaction,
  currency: string,
  cashflow: (account: string) => boolean,
  isEquity: (account: string) => boolean,
  tags: string[] = []
): number {
  const value = (p: FlowPosting): number | undefined =>
    p.amount?.currency === currency
      ? cents(Number(p.amount.number))
      : p.weight?.currency === currency
        ? cents(Number(p.weight.number))
        : undefined;
  const inside = t.postings.filter((p) => cashflow(p.account));
  if (!inside.length) return 0;
  const rest = t.postings.filter((p) => !cashflow(p.account) && !isEquity(p.account));
  const sum = (ps: FlowPosting[]) => ps.reduce((n, p) => n + (value(p) ?? 0), 0);
  if (tags.length) return -sum(rest.filter((p) => tags.every((tag) => p.tags?.includes(tag))));
  const own = [...inside, ...t.postings.filter((p) => isEquity(p.account))];
  if (own.every((p) => value(p) !== undefined)) return sum(own);
  if (rest.every((p) => value(p) !== undefined)) return -sum(rest);
  return 0;
}

/** A transaction's cash flow as the splits it came from (in) or went to (out), in cents: its
 * `posting`'s index, and the account it's read as. */
export type FlowShare = { side: "in" | "out"; posting: number; account: string; cents: number };

/**
 * A transaction's cash flow (`flowOf`) shared out over the splits it came from or went to, the
 * Cash flow breakdown's (Kael, 2026-12-05): so its In and Out are the cash flow card's, by
 * category. The flow goes to the splits outside the cashflow accounts on its side (in: those
 * money came out of, as income; out: those it went into, as spending or a 401(k)), in proportion
 * to each, in cents, the last taking what rounding left. So a paycheck's flow, its net pay, is
 * all its income's, and what gross pay paid straight into a 401(k) or for premiums isn't
 * anything, as on the card; a receipt's charge is its items', a reward on it netted away. Where
 * no split outside is on its side (a sale's gain, unbooked), it's the cashflow accounts' it came
 * out of. `spendingAs` names an account that counts as spending (Loans: a mortgage's principal,
 * escrow) by the expense it counts as, for what goes into it.
 */
export function flowShares(
  t: FlowTransaction,
  currency: string,
  cashflow: (account: string) => boolean,
  isEquity: (account: string) => boolean,
  tags: string[] = [],
  spendingAs: (account: string) => string | undefined = () => undefined
): FlowShare[] {
  const flow = flowOf(t, currency, cashflow, isEquity, tags);
  if (flow === 0) return [];
  const side = flow > 0 ? "in" : "out";
  const value = (p: FlowPosting): number | undefined =>
    p.amount?.currency === currency
      ? cents(Number(p.amount.number))
      : p.weight?.currency === currency
        ? cents(Number(p.weight.number))
        : undefined;
  const onSide = (i: number) => {
    const v = value(t.postings[i]!);
    return v !== undefined && (side === "in" ? v < 0 : v > 0);
  };
  const indexes = t.postings.map((_, i) => i);
  const outside = indexes.filter((i) => {
    const p = t.postings[i]!;
    return (
      !cashflow(p.account) &&
      !isEquity(p.account) &&
      (!tags.length || tags.every((tag) => p.tags?.includes(tag)))
    );
  });
  let from = outside.filter(onSide);
  if (!from.length) from = indexes.filter((i) => cashflow(t.postings[i]!.account) && onSide(i));
  if (!from.length) return [];
  const weights = from.map((i) => Math.abs(value(t.postings[i]!)!));
  const whole = weights.reduce((n, w) => n + w, 0);
  const total = Math.abs(flow);
  let left = total;
  return from.map((i, k) => {
    const part = k === from.length - 1 ? left : Math.round((total * weights[k]!) / whole);
    left -= part;
    const account = t.postings[i]!.account;
    return {
      side,
      posting: i,
      account: (side === "out" && spendingAs(account)) || account,
      cents: part,
    };
  });
}

/** Cash flow over the `months` months through `today`'s (this one so far): each month's in, out
 * and net, and their totals. */
export function cashFlow({
  transactions,
  currency,
  today,
  months,
  cashflow,
  isEquity,
  tags = [],
}: {
  transactions: FlowTransaction[];
  currency: string;
  today: string;
  months: number;
  cashflow: (account: string) => boolean;
  isEquity: (account: string) => boolean;
  tags?: string[];
}): CashFlow {
  const current = today.slice(0, 7);
  const list = Array.from({ length: months }, (_, i) => addMonths(current, i - months + 1));
  const sums = new Map(list.map((m) => [m, { in: 0, out: 0 }]));
  for (const t of transactions) {
    const sum = sums.get(t.date.slice(0, 7));
    if (!sum || t.date > today) continue;
    const flow = flowOf(t, currency, cashflow, isEquity, tags);
    if (flow > 0) sum.in += flow;
    else sum.out -= flow;
  }
  const rows = list.map((month) => {
    const s = sums.get(month)!;
    return {
      month,
      in: units(s.in),
      out: units(s.out),
      net: units(s.in - s.out),
      partial: month === current,
    };
  });
  const totalIn = [...sums.values()].reduce((n, s) => n + s.in, 0);
  const totalOut = [...sums.values()].reduce((n, s) => n + s.out, 0);
  return {
    currency,
    months: rows,
    totals: {
      in: units(totalIn),
      out: units(totalOut),
      net: units(totalIn - totalOut),
      average_net: units(Math.round((totalIn - totalOut) / months)),
    },
  };
}

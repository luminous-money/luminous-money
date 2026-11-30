/**
 * Funds (Budgets and goals): what money is for, worked out the way the ledger does
 * (`services/ledger/src/ledger/fundbook.py`), so the PWA can say it while splits are edited and
 * the server can name funds the ledger will take.
 *
 * - A fund is a **budget** (for spending: it refills) or a **goal** (for saving). Unallocated is
 *   never a fund: it's what isn't in one.
 * - An account can **belong to** a fund (a dated link, the nearest up the tree winning; a link to
 *   Unallocated keeps a subtree out). Money in it is that fund's.
 * - **A split's fund** (its `fund`) says what pays for it (an expense), what gets it (income), or
 *   what the money is (a balance-sheet split). Blank, it's what its account belongs to.
 * - **What a transaction does** (`effectsOf`): each split weighs what booking weighs it, and money
 *   flows from each split that gives (an account going down, income) to each that takes (an
 *   account going up, an expense), in proportion; each flow is some fund's, by the plan's rules.
 * - **A whole transaction's fund** (a review card, Select mode's Fund…, a rule) goes on its
 *   expense and income splits, or with none, on the splits that went up (a transfer's receiving
 *   side): `withFund`.
 */
import { add, isMoney, isNegative, isZero, negate } from "./decimal.js";

export const UNALLOCATED = "Unallocated";

/** What a transaction does to one fund, all its splits together: `+` into it, `-` out of it. */
export type FundLine = { fund: string; amount: { number: string; currency: string } };

/** An account's belongs-to from a day; `fund` null: none of its own from then on. */
export type FundLink = { account: string; fund?: string | null; date: string };

type AccountType = "asset" | "liability" | "equity" | "income" | "expense";

type PostingLike = {
  account: string;
  units?: { number: string; currency: string } | null;
  cost?: { number?: string | null; total?: string | null; currency?: string | null } | null;
  price?: { number: string; currency: string } | null;
  fund?: string | null;
};

/** What funds read from a book: its accounts' types and what they count as, and its links. */
export type FundBook = {
  operating: string;
  accounts: { name: string; type?: AccountType | null; outflow?: string | null }[];
  links: FundLink[];
};

const BALANCE_SHEET = new Set<AccountType | null | undefined>(["asset", "liability"]);

/** The account, then each account above it. */
const parents = (account: string) => {
  const parts = account.split(":");
  return parts.map((_, i) => parts.slice(0, parts.length - i).join(":"));
};

/** The fund `account` belongs to on `date` (Unallocated: kept out), and the account whose link
 * says so; null when none does. */
export function ownerOf(
  links: FundLink[],
  account: string,
  date: string
): { fund: string; from: string } | null {
  for (const at of parents(account)) {
    const latest = links
      .filter((l) => l.account === at && l.date <= date)
      .sort((a, b) => a.date.localeCompare(b.date))
      .at(-1);
    if (latest?.fund) return { fund: latest.fund, from: at };
  }
  return null;
}

/** The usual names of the top-level accounts, for a book that doesn't list its own. */
const ROOTS: Record<string, AccountType> = {
  Assets: "asset",
  Liabilities: "liability",
  Equity: "equity",
  Income: "income",
  Expenses: "expense",
};

/** An account's type, by its top-level account's (the book's own names for them). */
export function typeOf(book: Pick<FundBook, "accounts">, account: string): AccountType | null {
  const root = account.split(":")[0]!;
  return book.accounts.find((a) => a.name === root)?.type ?? ROOTS[root] ?? null;
}

/** The expense account an asset or liability counts as, if it (or one above it) counts as
 * spending. */
export function countsAs(book: Pick<FundBook, "accounts">, account: string): string | null {
  for (const at of parents(account)) {
    const found = book.accounts.find((a) => a.name === at);
    if (found?.outflow && BALANCE_SHEET.has(found.type)) return found.outflow;
  }
  return null;
}

/** What a posting weighs, as booking would: its units, or units times a cost or price. */
function weight(p: PostingLike): { number: string; currency: string } | null {
  if (!p.units) return null;
  if (p.cost) {
    if (!p.cost.currency) return null;
    if (p.cost.total) {
      const total = isNegative(p.units.number) ? negate(p.cost.total) : p.cost.total;
      return { number: total, currency: p.cost.currency };
    }
    if (!p.cost.number) return null;
    return {
      number: (Number(p.units.number) * Number(p.cost.number)).toFixed(2),
      currency: p.cost.currency,
    };
  }
  if (p.price)
    return {
      number: (Number(p.units.number) * Number(p.price.number)).toFixed(2),
      currency: p.price.currency,
    };
  return p.units;
}

/** A transaction's splits with a lone blank amount filled in as booking would; null when that
 * can't be done (several blanks, or ones in different currencies). */
export function filledIn(postings: PostingLike[]): PostingLike[] | null {
  const blanks = postings.filter((p) => !p.units);
  if (!blanks.length) return postings;
  if (blanks.length > 1) return null;
  const known = postings.filter((p) => p.units).map(weight);
  if (!known.length || known.some((w) => !w)) return null;
  const currency = known[0]!.currency;
  if (known.some((w) => w!.currency !== currency)) return null;
  const rest = known.reduce((sum, w) => add(sum, w!.number), "0");
  return postings.map((p) => (p.units ? p : { ...p, units: { number: negate(rest), currency } }));
}

const places = (n: string) => n.split(".")[1]?.length ?? 0;

/** `units` shared out in proportion to `parts` (which make up the whole of it), in the units'
 * places, the largest part taking what rounding leaves. */
function shared(units: string, parts: number[]): string[] {
  const whole = parts.reduce((a, b) => a + b, 0);
  if (!parts.length || whole === 0) return parts.map(() => "0");
  const p = places(units);
  const out = parts.map((part) => ((Number(units) * part) / whole).toFixed(p));
  const largest = parts.reduce(
    (best, part, i) => (Math.abs(part) > Math.abs(parts[best]!) ? i : best),
    0
  );
  const given = out.reduce((sum, n) => add(sum, n), "0");
  out[largest] = add(out[largest]!, add(units, negate(given)));
  return out;
}

/** The fund a whole-transaction choice names, as kept (Unallocated as it's written). */
const named = (fund: string) =>
  fund.trim().toLowerCase() === "unallocated" ? UNALLOCATED : fund.trim();

/**
 * What a transaction does to each fund (Unallocated included), per commodity, netted: null when
 * its splits can't be read (two blanks, an amount still being typed). `book` says what accounts
 * are and what they belong to.
 */
export function effectsOf(
  postings: PostingLike[],
  book: FundBook,
  date: string
): { fund: string; currency: string; number: string }[] | null {
  let filled: PostingLike[] | null;
  try {
    filled = filledIn(postings);
  } catch {
    return null;
  }
  if (!filled) return null;
  type S = {
    idx: number;
    account: string;
    type: AccountType | null;
    units: string;
    currency: string;
    /** What booking weighs it, and in what. */
    w: number;
    group: string;
    fund: string | null;
  };
  const splits: S[] = [];
  for (const [idx, p] of filled.entries()) {
    if (!p.units || !p.units.number || Number.isNaN(Number(p.units.number))) continue;
    const w = weight(p);
    if (!w) return null;
    splits.push({
      idx,
      account: p.account,
      type: typeOf(book, p.account),
      units: p.units.number,
      currency: p.units.currency,
      w: Number(w.number),
      group: w.currency,
      fund: p.fund ? named(p.fund) : null,
    });
  }
  const onSheet = (s: S) => BALANCE_SHEET.has(s.type);
  const owner = (s: S) => ownerOf(book.links, s.account, date)?.fund ?? null;
  const own = (s: S) => owner(s) ?? s.fund;
  const label = (s: S) => s.fund ?? owner(s);
  const claim = (s: S) => {
    const target = countsAs(book, s.account);
    return target ? (ownerOf(book.links, target, date)?.fund ?? null) : null;
  };
  const payer = (i: S, j: S): string => {
    if (!onSheet(j) && j.fund) return j.fund;
    const mine = own(i);
    if (mine) return mine;
    if (countsAs(book, i.account)) return UNALLOCATED;
    if (!onSheet(j)) return label(j) ?? UNALLOCATED;
    return claim(j) ?? UNALLOCATED;
  };
  const receiver = (i: S, j: S): string => own(j) ?? (!onSheet(i) ? label(i) : null) ?? UNALLOCATED;

  const out = new Map<string, { fund: string; currency: string; number: string }>();
  const bump = (fund: string, currency: string, number: string) => {
    if (isZero(number)) return;
    const key = `${fund}\u0000${currency}`;
    out.set(key, { fund, currency, number: add(out.get(key)?.number ?? "0", number) });
  };
  const groups = new Map<string, S[]>();
  for (const s of splits) groups.set(s.group, [...(groups.get(s.group) ?? []), s]);
  for (const group of groups.values()) {
    const sources = group.filter((s) => s.w < 0);
    const uses = group.filter((s) => s.w > 0);
    const given = sources.reduce((sum, s) => sum - s.w, 0);
    const taken = uses.reduce((sum, s) => sum + s.w, 0);
    const whole = Math.max(given, taken);
    if (whole === 0) continue;
    const flow = (i: S, j: S) => (-i.w * j.w) / whole;
    const portions = new Map<string, string>();
    for (const [side, others, giving] of [
      [sources, uses, true],
      [uses, sources, false],
    ] as const) {
      for (const s of side) {
        const mine = others.map((o) => (giving ? flow(s, o) : flow(o, s)));
        const left = Math.abs(s.w) - mine.reduce((a, b) => a + b, 0);
        const cut = shared(s.units, [...mine, ...(left > 1e-9 ? [left] : [])]);
        others.forEach((o, k) => portions.set(`${s.idx}:${o.idx}`, cut[k]!));
        if (left > 1e-9) portions.set(`${s.idx}:-`, cut.at(-1)!);
      }
    }
    for (const i of sources)
      for (const j of uses) {
        const ui = portions.get(`${i.idx}:${j.idx}`) ?? "0";
        const uj = portions.get(`${j.idx}:${i.idx}`) ?? "0";
        if (isZero(ui) && isZero(uj)) continue;
        if (onSheet(i) && onSheet(j)) {
          bump(payer(i, j), i.currency, ui);
          bump(receiver(i, j), j.currency, uj);
        } else if (onSheet(i)) {
          bump(payer(i, j), i.currency, ui);
        } else if (onSheet(j)) {
          bump(receiver(i, j), j.currency, uj);
        } else {
          const outFund = label(j) ?? UNALLOCATED;
          const inFund = label(i) ?? UNALLOCATED;
          if (outFund !== inFund) {
            bump(outFund, j.currency, negate(uj));
            bump(inFund, i.currency, negate(ui));
          }
        }
      }
    for (const s of group) {
      const left = portions.get(`${s.idx}:-`);
      if (left && onSheet(s)) bump(own(s) ?? UNALLOCATED, s.currency, left);
    }
  }
  return [...out.values()].filter((e) => !isZero(e.number));
}

/** The splits a whole transaction's fund goes on: its expense and income splits, or with none,
 * those that went up (a transfer's receiving side). */
export function forWhole(postings: PostingLike[], book: Pick<FundBook, "accounts">): number[] {
  const off = postings.flatMap((p, i) => {
    const type = typeOf(book, p.account);
    return type === "expense" || type === "income" ? [i] : [];
  });
  if (off.length) return off;
  const filled = filledIn(postings) ?? postings;
  return filled.flatMap((p, i) =>
    p.units && !isNegative(p.units.number) && !isZero(p.units.number) ? [i] : []
  );
}

/** `postings` with `fund` on what a whole transaction's fund goes on (`forWhole`), or with it
 * cleared from every split (null). */
export function withFund<P extends PostingLike>(
  postings: readonly P[],
  fund: string | null,
  book: Pick<FundBook, "accounts">
): P[] {
  if (!fund) return postings.map((p) => (p.fund ? { ...p, fund: null } : p));
  const on = new Set(forWhole([...postings], book));
  return postings.map((p, i) => (on.has(i) ? { ...p, fund: named(fund) } : p));
}

/** The one fund a whole transaction names (`forWhole`'s splits all name it, and no other split
 * names another): "" for none named, null for anything else. */
export function wholeFundOf(
  postings: PostingLike[],
  book: Pick<FundBook, "accounts">
): string | null {
  const funds = [...new Set(postings.map((p) => p.fund).filter(Boolean))];
  if (!funds.length) return "";
  if (funds.length > 1) return null;
  const on = forWhole(postings, book);
  return on.every((i) => postings[i]?.fund === funds[0]) ? funds[0]! : null;
}

/** `items` taking the fund of the splits they replace, when those named one alone: itemizing (a
 * receipt's or an order's lines in place of the bank's other side) keeps what paid for it. */
export function inheritingFund<P extends PostingLike>(
  items: readonly P[],
  replaced: readonly PostingLike[]
): P[] {
  const funds = [...new Set(replaced.map((p) => p.fund).filter(Boolean))];
  if (funds.length !== 1) return [...items];
  return items.map((p) => (p.fund ? p : { ...p, fund: funds[0]! }));
}

/** An amount as the ledger words it: money with its cents ("1,200.00 USD"), anything else as
 * it's written ("12 VTI"). */
export const ledgerMoney = (number: string, currency: string) =>
  isMoney(currency)
    ? `${Number(number).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`
    : `${number} ${currency}`;

const NOT_IN_NAMES = /[;"\\/]/;

/** A fund's name as it's kept (trimmed, inner spaces made one), or why it can't be one. */
export function fundName(name: string): { name: string } | { problem: string } {
  const clean = name.split(/\s+/).filter(Boolean).join(" ");
  if (!clean) return { problem: "a fund needs a name" };
  if (clean.length > 60) return { problem: "a fund's name is at most 60 characters" };
  if (NOT_IN_NAMES.test(clean)) return { problem: "a fund's name can't hold ; \" \\ or /" };
  if (clean.toLowerCase() === UNALLOCATED.toLowerCase())
    return { problem: "Unallocated is what isn't in a fund: it can't be a fund's name" };
  return { name: clean };
}

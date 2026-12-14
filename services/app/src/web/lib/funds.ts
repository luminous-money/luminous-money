/**
 * Funds in the PWA (Budgets and goals): what a transaction does to each fund as its splits are
 * edited, the pickers' choices, and amounts in words. The rules (the flow rule, the whole
 * transaction's fund, belongs-to) are in `shared/funds.ts`, as the ledger has them.
 *
 * - **What a transaction does** is worked out from its splits (`effects`): a split's own fund, else
 *   what its account belongs to, as the ledger reads it. Unallocated comes last.
 * - **Pickers** offer active funds, budgets or goals as the place needs, muted ones last (never
 *   suggested first), and Unallocated.
 */
import { add, formatMoney, isMoney, isNegative, negate } from "./decimal.js";
import { effectsOf, ownerOf, UNALLOCATED, type FundBook } from "../../shared/funds.js";

type Listing = {
  currency: string;
  funds: {
    name: string;
    kind: "budget" | "goal";
    muted?: boolean;
    archived?: string | null;
    holdings: { amount: { number: string; currency: string } }[];
  }[];
  unallocated_holdings?: { amount: { number: string; currency: string } }[];
  owners?: { account: string; fund?: string | null; date: string }[];
};

/** What funds read from the book, for `effects` and `inherited`. */
export function fundBookOf(listing: Listing, accounts: FundBook["accounts"]): FundBook {
  return {
    operating: listing.currency,
    accounts,
    links: (listing.owners ?? []).map((o) => ({ account: o.account, fund: o.fund, date: o.date })),
  };
}

/** An amount with its sign, always: "+$500.00", "−$300.00", "+$0.00", "+10 VTI". */
export function signedMoney(number: string, currency: string): string {
  const shown = formatMoney(number, currency);
  return isNegative(number) ? shown : `+${shown}`;
}

/** What a transaction does to each fund, Unallocated last: per fund, its amounts per commodity.
 * Null when its splits can't be read. */
export function effects(
  postings: Parameters<typeof effectsOf>[0],
  book: FundBook,
  date: string
): { fund: string; amounts: { number: string; currency: string }[] }[] | null {
  const found = effectsOf(postings, book, date);
  if (!found) return null;
  const funds = [...new Set(found.map((e) => e.fund))].filter((f) => f !== UNALLOCATED);
  return [...funds, ...(found.some((e) => e.fund === UNALLOCATED) ? [UNALLOCATED] : [])].map(
    (fund) => ({
      fund,
      amounts: found
        .filter((e) => e.fund === fund)
        .map((e) => ({ number: e.number, currency: e.currency })),
    })
  );
}

/** The effects in words: "Emergency −$3,000.00 and +10 VTI · Unallocated +$0.00". */
export const effectsInWords = (found: ReturnType<typeof effects>): string =>
  (found ?? [])
    .map(
      (e) => `${e.fund} ${e.amounts.map((a) => signedMoney(a.number, a.currency)).join(" and ")}`
    )
    .join(" · ");

/** What a split's blank fund reads as: what its account belongs to ("Baby, from Expenses:Baby"),
 * or null when nothing does. */
export function inherited(book: FundBook, account: string, date: string): string | null {
  const found = account ? ownerOf(book.links, account, date) : null;
  if (!found) return null;
  return found.from === account ? found.fund : `${found.fund}, from ${found.from}`;
}

/** The funds a picker offers: active ones (only budgets or only goals if `kind` says), muted ones
 * last; a name kept on what's being edited stays even if it's archived. */
export function pickable(
  listing: Listing | undefined,
  kind?: "budget" | "goal",
  keep?: string | null
): { name: string; kind: "budget" | "goal"; muted: boolean }[] {
  const funds = (listing?.funds ?? []).filter(
    (f) => (!f.archived || f.name === keep) && (!kind || f.kind === kind)
  );
  return [...funds]
    .sort((a, b) => Number(!!a.muted) - Number(!!b.muted))
    .map((f) => ({ name: f.name, kind: f.kind, muted: !!f.muted }));
}

/** What a fund holds of each commodity, by fund (Unallocated included), from the funds list. */
export type Holdings = Map<string, Map<string, string>>;

export function holdingsOf(listing: Listing): Holdings {
  const out: Holdings = new Map();
  for (const f of listing.funds)
    out.set(f.name, new Map(f.holdings.map((h) => [h.amount.currency, h.amount.number])));
  out.set(
    UNALLOCATED,
    new Map((listing.unallocated_holdings ?? []).map((h) => [h.amount.currency, h.amount.number]))
  );
  return out;
}

/**
 * Funds this transaction would take below zero in a share: each fund's holding of each share it
 * takes from, less what the transaction did as saved, plus what it does now. Money is left out:
 * a budget below zero in money is covered by Unallocated, and a goal's money may go below zero
 * (overspending it is only when it's worth less than nothing, and isn't refused).
 */
export function shortOf(
  now: ReturnType<typeof effects>,
  saved: ReturnType<typeof effects>,
  holdings: Holdings
): { fund: string; currency: string; number: string; had: string; takes: string }[] {
  const before = new Map<string, string>();
  for (const e of saved ?? [])
    for (const a of e.amounts) before.set(`${e.fund}\u0000${a.currency}`, a.number);
  return (now ?? []).flatMap((e) =>
    e.amounts.flatMap((a) => {
      if (!isNegative(a.number) || isMoney(a.currency)) return [];
      const holding = holdings.get(e.fund)?.get(a.currency);
      const had = add(holding ?? "0", negate(before.get(`${e.fund}\u0000${a.currency}`) ?? "0"));
      const after = add(had, a.number);
      return isNegative(after)
        ? [{ fund: e.fund, currency: a.currency, number: after, had, takes: negate(a.number) }]
        : [];
    })
  );
}

/**
 * The only fund that could have made a sale (Funds B): when exactly one active goal holds enough
 * of every share the transaction takes from Unallocated, which doesn't have it. Null otherwise.
 */
export function suggestedFund(
  takes: { fund: string; currency: string; takes: string }[],
  holdings: Holdings,
  active: string[]
): string | null {
  const short = takes.filter((t) => t.fund === UNALLOCATED && !isMoney(t.currency));
  if (!short.length) return null;
  const able = active.filter((f) =>
    short.every((t) => {
      const have = holdings.get(f)?.get(t.currency);
      return have !== undefined && !isNegative(add(have, negate(t.takes)));
    })
  );
  return able.length === 1 ? able[0]! : null;
}

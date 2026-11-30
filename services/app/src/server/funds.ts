/**
 * Funds where the server writes them (Budgets and goals): a rule's fund on what it categorizes.
 * A rule names a fund; it goes on the transaction's category split (its expense or income, or a
 * transfer's receiving side), as a whole transaction's fund does. Where the ledger would refuse it
 * (a fund that's archived or gone, a split in an account that belongs to another fund, a budget on
 * shares), it's left off rather than failing the import.
 */
import type { Decision } from "./categorize/types.js";
import type { LedgerPort } from "./ledger.js";
import { forWhole, ownerOf, typeOf, UNALLOCATED, type FundBook } from "../shared/funds.js";

/** The funds a staged transaction may name (the active ones, with their kinds), and what funds
 * read from the book. */
export type FundChoices = { active: Map<string, "budget" | "goal">; book: FundBook };

/** What funds can be named, if any of `named` is one (decisions' funds): read once per batch. */
export async function fundChoices(
  ledger: LedgerPort,
  book: string,
  named: (string | null | undefined)[]
): Promise<FundChoices | undefined> {
  if (!named.some(Boolean)) return undefined;
  const [listing, accounts] = await Promise.all([ledger.funds(book), ledger.accounts(book)]);
  return {
    active: new Map(listing.funds.filter((f) => !f.archived).map((f) => [f.name, f.kind])),
    book: {
      operating: listing.currency,
      accounts,
      links: (listing.owners ?? []).map((o) => ({
        account: o.account,
        fund: o.fund,
        date: o.date,
      })),
    },
  };
}

type PostingLike = {
  account: string;
  units?: { number: string; currency: string } | null;
  fund?: string | null;
};

/** `postings` with `fund` on what a whole transaction's fund goes on, where the ledger would
 * take it; unchanged if a split names a fund already, or the fund can't be named. */
export function withChosenFund<P extends PostingLike>(
  postings: P[],
  fund: string | null | undefined,
  date: string,
  choices: FundChoices | undefined
): P[] {
  if (!fund || !choices || postings.some((p) => p.fund)) return postings;
  const kind = choices.active.get(fund);
  if (!kind && fund !== UNALLOCATED) return postings;
  const on = new Set(forWhole(postings, choices.book));
  return postings.map((p, i) => {
    if (!on.has(i)) return p;
    const type = typeOf(choices.book, p.account);
    if (type === "asset" || type === "liability") {
      const owner = ownerOf(choices.book.links, p.account, date)?.fund;
      if (owner && owner !== fund) return p; // the owner's, always
    }
    if (kind === "budget" && p.units && p.units.currency !== choices.book.operating) return p;
    return { ...p, fund };
  });
}

/** A decision's fund on the transaction's category split, when it can be named. */
export const decidedPostings = <P extends PostingLike>(
  decision: Decision,
  postings: P[],
  date: string,
  choices: FundChoices | undefined
): P[] => withChosenFund(postings, decision.category?.fund, date, choices);

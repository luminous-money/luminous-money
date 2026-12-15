/** Reports, as the Reports page shows them, and an account's balance day by day. */
import { ACCOUNT, BOOK, bool, date, int, oneOf, str, strs } from "../schemas.js";
import { seg, type Tool } from "../tool.js";

const KINDS = ["spending", "cash_flow", "breakdown", "largest", "net_worth", "typical"];

export const reportTools: Tool[] = [
  {
    name: "read_report",
    domain: "reports",
    description:
      "A report: `spending` (this month by day, what budgets and Unallocated paid for, against " +
      "the monthly total), `cash_flow` (money in and out of the cashflow accounts per month: " +
      "pay landing there, spending from them, money moved to accounts that aren't one like a " +
      "401(k), a 529, escrow or a loan's principal; not what happens inside those), `breakdown` (the " +
      "largest categories, or spending by the fund that paid), `largest` (the largest " +
      "expenses), `net_worth` (per month end), `typical` (an account's usual week, month, year).",
    input: {
      book: BOOK,
      kind: oneOf(KINDS, "Which report."),
      on: date("The day it's as of (default today)."),
      months: int("cash_flow (1-24, default 6), net_worth (2-120, default 24): how many."),
      tag: strs("cash_flow, breakdown, largest: only splits with every one of these tags."),
      lens: oneOf(
        ["cashflow", "actual"],
        "breakdown, largest: as cash flow (the default: cash_flow's in and out by category, " +
          "money moved to other accounts as `To …`) or as booked (actual: plain income and expenses)."
      ),
      no_goals: bool("breakdown, largest: true: leave out what goals paid for."),
      side: oneOf(
        ["expenses", "income", "funds"],
        "breakdown: expenses or income by account (as cash flow: out or in), or spending by the " +
          "fund that paid (default expenses)."
      ),
      of: str("breakdown: the accounts just under this one."),
      depth: int("breakdown: account levels (1-4)."),
      slices: int("breakdown: how many before Other (default 6)."),
      exclude: strs(
        "breakdown: accounts to leave out, each with what's under it; the rest is broken down " +
          "as if they weren't there. Its `level` lists the level's every account."
      ),
      exclude_transaction: strs("breakdown: transactions (IDs) to leave out."),
      from: str(
        "breakdown: the first month (YYYY-MM), or `start` for the first there is (default: " +
          "the six months through `through`)."
      ),
      through: str(
        "breakdown: the last month (YYYY-MM, default this one). It stops at `on`: a month " +
          "ahead adds nothing, and this month counts as the part of it gone."
      ),
      total: bool(
        "breakdown: true: summed over the months, not each a month's average. Either way " +
          "with every month's amounts (byMonth)."
      ),
      limit: int("largest: how many (1-50)."),
      account: { ...ACCOUNT, description: "typical: the expense or income account." },
    },
    required: ["book", "kind"],
    run: (ctx, { book, kind, no_goals, ...query }) =>
      ctx.app.get(`/books/${seg(book)}/reports/${String(kind).replace("_", "-")}`, {
        ...(query as Record<string, string>),
        goals: no_goals ? "without" : undefined,
      }),
  },
  {
    name: "read_daily_balances",
    domain: "reports",
    description:
      "An account's balance (with its subtree) at the end of each day it changed, between two " +
      "dates.",
    input: { book: BOOK, account: ACCOUNT, from: date("From."), to: date("To.") },
    required: ["book", "account", "from", "to"],
    run: (ctx, { book, account, from, to }) =>
      ctx.ledger.get(`/books/${seg(book)}/accounts/${seg(account)}/balances`, {
        from: from as string,
        to: to as string,
      }),
  },
];

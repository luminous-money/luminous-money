/** Budgets: funds that refill. This period's status, setting a budget's amount, and the monthly
 * total. */
import { BOOK, date, ledgerSchema, oneOf, str } from "../schemas.js";
import { seg, type Tool } from "../tool.js";

export const budgetTools: Tool[] = [
  {
    name: "read_budget_status",
    domain: "budgets",
    description:
      "Every budget with an amount in force, measured over its current period (spent, carried " +
      "in, covered, left), and this calendar month's total, budgets and Other.",
    input: {
      book: BOOK,
      on: date("The day to measure on (default today)."),
      basis: oneOf(["period", "month"], "Each over its own period, or all per month."),
    },
    required: ["book"],
    run: (ctx, { book, on, basis }) =>
      ctx.ledger.get(`/books/${seg(book)}/budgets/status`, {
        on: on as string | undefined,
        basis: basis as string | undefined,
      }),
  },
  {
    name: "write_set_budget",
    domain: "budgets",
    description:
      "Set a budget's amount from a period's start: per period, what's left at a period's end " +
      "(rolls over, or goes to a fund, Unallocated by default), an optional target (an amber " +
      "marker). An amount of 0 ends its refills then. A version already starting then is " +
      "replaced, against its `updated_at`.",
    input: { book: BOOK, fund: str("The budget's name."), budget: ledgerSchema("FundBudgetIn") },
    required: ["book", "fund", "budget"],
    run: (ctx, { book, fund, budget }) =>
      ctx.ledger.put(`/books/${seg(book)}/funds/${seg(fund)}/budget`, budget),
  },
  {
    name: "read_spending_total",
    domain: "budgets",
    description:
      "The monthly total's versions: about what the household spends a month. Other is it less " +
      "the budgets.",
    input: { book: BOOK },
    required: ["book"],
    run: (ctx, { book }) => ctx.ledger.get(`/books/${seg(book)}/spending-total`),
  },
  {
    name: "write_set_spending_total",
    domain: "budgets",
    description:
      "Set the monthly total from a month's first day (0 ends it). A version already starting " +
      "then is replaced, against its `updated_at`.",
    input: { book: BOOK, total: ledgerSchema("SpendingTotalIn") },
    required: ["book", "total"],
    run: (ctx, { book, total }) => ctx.ledger.put(`/books/${seg(book)}/spending-total`, total),
  },
];

/** Funds: budgets and goals, moves between them, accounts belonging to them, covers and
 * overspending. */
import { BOOK, UPDATED_AT, bool, date, ledgerSchema, obj, str } from "../schemas.js";
import { seg, without, type Tool } from "../tool.js";

const FUND = str("The fund's name (a budget's or a goal's).");
const funds = (book: unknown) => `/books/${seg(book)}/funds`;
const links = (book: unknown) => `/books/${seg(book)}/fund-accounts`;

export const fundTools: Tool[] = [
  {
    name: "read_funds",
    domain: "funds",
    description:
      "Every budget and goal with what it holds (per commodity), its kind, target, muting and " +
      "the accounts it owns; net worth, Unallocated (net worth less every fund) and where it " +
      "sits; every account's belongs-to; every budget's versions.",
    input: { book: BOOK, on: date("Valued at this day's prices (default today).") },
    required: ["book"],
    run: (ctx, { book, on }) => ctx.ledger.get(funds(book), { on: on as string | undefined }),
  },
  {
    name: "read_fund_entries",
    domain: "funds",
    description:
      "A fund's history, newest first, with its running balance: what transactions did to it, " +
      "moves, refills, what was left at a period's end, covers, accounts joining or leaving.",
    input: { book: BOOK, fund: FUND },
    required: ["book", "fund"],
    run: (ctx, { book, fund }) => ctx.ledger.get(`${funds(book)}/${seg(fund)}/entries`),
  },
  {
    name: "read_covers",
    domain: "funds",
    description:
      "Each day a budget would have ended below zero (and goals, for what they spent before " +
      "they were created), oldest first: how far (`short`), what Unallocated put in, and the " +
      "`moves` into it that day, which take Unallocated's place. `unconfirmed`: Unallocated's " +
      "waits in the Covers queue for the user to confirm, or to move money from another fund.",
    input: { book: BOOK, since: date("Only those on or after this day.") },
    required: ["book"],
    run: (ctx, { book, since }) =>
      ctx.app.get(`/books/${seg(book)}/covers`, { since: since as string | undefined }),
  },
  {
    name: "write_confirm_covers",
    domain: "funds",
    description:
      "Confirm that Unallocated covering these was right, for the whole book: they leave the " +
      "Covers queue. Refused if one's amount has changed since it was read.",
    input: {
      book: BOOK,
      covers: {
        type: "array",
        minItems: 1,
        description: "Each cover, as read_covers gives it.",
        items: obj(
          {
            fund: FUND,
            date: date("Its day."),
            amount: str("What Unallocated put in (`unallocated.number`), as read."),
          },
          ["fund", "date", "amount"]
        ),
      },
    },
    required: ["book", "covers"],
    run: (ctx, { book, covers }) => ctx.app.put(`/books/${seg(book)}/covers/confirmed`, { covers }),
  },
  {
    name: "read_overspent",
    domain: "funds",
    description:
      "What left a goal worth less than nothing, while it still was at that day's end (at that " +
      "day's prices), oldest first: each transaction or move out, with what it took and what it " +
      "left the goal worth. A move in that day brings it back.",
    input: { book: BOOK, since: date("Only those on or after this day.") },
    required: ["book"],
    run: (ctx, { book, since }) =>
      ctx.ledger.get(`${funds(book)}/overspent`, { since: since as string | undefined }),
  },
  {
    name: "read_short_transactions",
    domain: "funds",
    description: "Transactions that took more of a share than a fund held, kept to be fixed.",
    input: { book: BOOK },
    required: ["book"],
    run: (ctx, { book }) => ctx.ledger.get(`${funds(book)}/short`),
  },
  {
    name: "write_add_fund",
    domain: "funds",
    description:
      "Make a budget (`kind: budget`, for spending: give it an amount with write_set_budget) or a " +
      "goal (for saving, with an optional target), optionally muted.",
    input: { book: BOOK, fund: ledgerSchema("FundIn") },
    required: ["book", "fund"],
    additive: true,
    run: (ctx, { book, fund }) => ctx.ledger.post(funds(book), fund),
  },
  {
    name: "write_edit_fund",
    domain: "funds",
    description:
      "Change a fund's description, a goal's target, or muting, against its `updated_at`.",
    input: { book: BOOK, fund: FUND, changes: ledgerSchema("FundPatch") },
    required: ["book", "fund", "changes"],
    run: (ctx, { book, fund, changes }) => ctx.ledger.patch(`${funds(book)}/${seg(fund)}`, changes),
  },
  {
    name: "write_rename_fund",
    domain: "funds",
    description:
      "Rename a fund everywhere it's named: splits, moves, links, budgets, rules, schedules.",
    input: { book: BOOK, fund: FUND, to: str("Its new name."), updated_at: UPDATED_AT },
    required: ["book", "fund", "to", "updated_at"],
    run: (ctx, { book, fund, to, updated_at }) =>
      ctx.app.post(`/books/${seg(book)}/funds/${seg(fund)}/rename`, { to, updated_at }),
  },
  {
    name: "write_archive_fund",
    domain: "funds",
    description:
      "Archive a fund, moving what it holds to another (`to`) and ending a budget's refills; " +
      "refused while an account belongs to it. Or bring an archived one back.",
    input: {
      book: BOOK,
      fund: FUND,
      archived: bool("true to archive, false to unarchive."),
      to: str("Archiving: the fund (or Unallocated) what it holds moves to."),
      date: date("Archiving: when (default today)."),
      updated_at: UPDATED_AT,
    },
    required: ["book", "fund", "archived", "updated_at"],
    run: (ctx, { book, fund, archived, to, date, updated_at }) =>
      archived
        ? ctx.ledger.post(`${funds(book)}/${seg(fund)}/archive`, { to, date, updated_at })
        : ctx.ledger.post(`${funds(book)}/${seg(fund)}/unarchive`, { updated_at }),
  },
  {
    name: "delete_fund",
    domain: "funds",
    description:
      "Delete a fund and every mention of it: links, budget versions, its moves with Unallocated, " +
      "splits' `fund:`, budgets' leftovers, rules, schedules and stars (a move with another fund " +
      "keeps that fund's side). What it held is Unallocated's; transactions are otherwise untouched.",
    input: { book: BOOK, fund: FUND, updated_at: UPDATED_AT },
    required: ["book", "fund", "updated_at"],
    run: async (ctx, { book, fund, updated_at }) => {
      await ctx.app.delete(`/books/${seg(book)}/funds/${seg(fund)}`, {
        updated_at: updated_at as string,
      });
      return { deleted: fund };
    },
  },
  {
    name: "write_move_funds",
    domain: "funds",
    description:
      "Move money between funds (or to or from Unallocated) on a date: to replace a cover, set " +
      "money aside, or top a budget up.",
    input: { book: BOOK, move: ledgerSchema("FundMoveIn") },
    required: ["book", "move"],
    additive: true,
    run: (ctx, { book, move }) => ctx.ledger.post(`/books/${seg(book)}/fund-moves`, move),
  },
  {
    name: "write_edit_fund_move",
    domain: "funds",
    description: "Change a move between funds, against its `updated_at`.",
    input: { book: BOOK, id: str("The move's ID."), changes: ledgerSchema("FundMovePatch") },
    required: ["book", "id", "changes"],
    run: (ctx, { book, id, changes }) =>
      ctx.ledger.patch(`/books/${seg(book)}/fund-moves/${seg(id)}`, changes),
  },
  {
    name: "delete_fund_move",
    domain: "funds",
    description: "Delete a move between funds.",
    input: { book: BOOK, id: str("The move's ID."), updated_at: UPDATED_AT },
    required: ["book", "id", "updated_at"],
    run: async (ctx, { book, id, updated_at }) => {
      await ctx.ledger.delete(`/books/${seg(book)}/fund-moves/${seg(id)}`, {
        updated_at: updated_at as string,
      });
      return { deleted: id };
    },
  },
  {
    name: "read_fund_account_preview",
    domain: "funds",
    description:
      "What making (or changing, or deleting) an account's belongs-to would do to each fund " +
      "today, and why it can't be saved, if it can't.",
    input: { book: BOOK, change: ledgerSchema("FundAccountPreview") },
    required: ["book", "change"],
    run: (ctx, { book, change }) => ctx.ledger.post(`${links(book)}/preview`, change),
  },
  {
    name: "write_add_fund_account",
    domain: "funds",
    description:
      "From a date, an account (and what's under it) belongs to a fund: a budget for an expense " +
      "account (what's spent there is the budget's), a goal for any other (an IRA's is " +
      "Retirement), or Unallocated to keep a subtree out. An asset's balance joins the goal then.",
    input: { book: BOOK, link: ledgerSchema("FundAccountIn") },
    required: ["book", "link"],
    run: (ctx, { book, link }) => ctx.ledger.post(links(book), link),
  },
  {
    name: "write_edit_fund_account",
    domain: "funds",
    description: "Change an account's belongs-to (its fund or date), against its `updated_at`.",
    input: {
      book: BOOK,
      id: str("The belongs-to's ID."),
      changes: ledgerSchema("FundAccountPatch"),
    },
    required: ["book", "id", "changes"],
    run: (ctx, { book, id, changes }) => ctx.ledger.patch(`${links(book)}/${seg(id)}`, changes),
  },
  {
    name: "delete_fund_account",
    domain: "funds",
    description: "Delete an account's belongs-to.",
    input: { book: BOOK, id: str("The belongs-to's ID."), updated_at: UPDATED_AT },
    required: ["book", "id", "updated_at"],
    run: async (ctx, args) => {
      await ctx.ledger.delete(
        `${links(args.book)}/${seg(args.id)}`,
        without(args, "book", "id") as { updated_at: string }
      );
      return { deleted: args.id };
    },
  },
];

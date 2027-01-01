# Luminous Money: budgets

- A **budget** is a fund for spending that refills (the funds skill has funds). Make one with
  `write_add_fund` (`kind: "budget"`), give it an amount with `write_set_budget`, and say what it
  pays for with `write_add_fund_account` (an expense account and what's under it, from the
  period's start so this period's spending counts). A split can also name it.
- **Its amount** is a dated version: per period (every N days, weeks, months or years from the
  version's start), taken from Unallocated on each period's first day. A change is a new version
  from the period it starts in, so earlier periods keep theirs; an amount of 0 ends its refills.
- **What's left at a period's end** goes back to Unallocated by default, stays
  (`rollover: true`), or goes to a fund (`leftover`).
- A budget can have a **target** (`target`): a marker short of the whole amount, where its bar
  turns amber. It's only shown. It's part of the version, so setting the budget again without it
  clears it: send the one read to keep it.
- **Overspending:** when spending takes a budget below zero, Unallocated covers it that day
  (`covered` in its status, and the Covers queue); a move from another fund takes its place.
- **What counts** is what the budget paid for: its accounts' spending and splits naming it,
  refunds back. Unconfirmed transactions count, shown apart. When an account counts as spending
  (a loan's principal or escrow), spending is read as money out ("outflows").
- **The monthly total** (`write_set_spending_total`) is about what the household spends a
  month. **Other** is it less the budgets, measured as what Unallocated paid for. What goals pay
  for isn't on it (a roof paid from its goal is still an expense, but not the month's spending).
- `read_budget_status` measures every budget over its current period (or, with `basis:
  "month"`, all restated per month): spent, carried in, covered, left; and this month's total,
  budgets and Other.
- Stars (`write_star` with `kind: "fund"`) put a budget or goal on the user's home page.

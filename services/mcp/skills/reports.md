# Luminous Money: reports

`read_report` gives the Reports page's views; amounts are in the book's currency.

- `spending`: this month by day (what budgets and Unallocated paid for), against the monthly
  total and a typical month.
- `cash_flow`: income and expenses for each of the last `months`.
- `breakdown`: the largest categories (`side` expenses or income; or `funds`, spending by the
  fund that paid, muted funds as one "Muted" slice), at a `depth` of account
  levels, or the accounts just under `of`, from `from` through `through` (months, YYYY-MM; the
  last 6 through this one by default; `from: "start"` for all of it), each a month's average
  (`total: true` sums them). It stops at today, counting this month as the part of it gone.
- `largest`: this month's largest expenses (with tags, the largest of all time).
- `net_worth`: assets, liabilities and net worth at each month end.
- `typical`: what an expense or income account's week, month and year usually come to.

**Spending is read as money out** (`lens: "outflows"`, the default): a loan's principal and
escrow count as the expense accounts they're set to count as. `lens: "expenses"` reads the
expense accounts as booked. `no_goals: true` leaves out what goals paid for. `tag` keeps
only splits with every tag given.

For anything else (a payee's total this year, spending by tag), `read_query` with BQL, or
`read_daily_balances` for an account's balance over time.

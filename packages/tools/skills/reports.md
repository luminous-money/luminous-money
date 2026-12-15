# Luminous Money: reports

`read_report` gives the Reports page's views; amounts are in the book's currency.

- `spending`: this month by day (what budgets and Unallocated paid for), against the monthly
  total and a typical month.
- `cash_flow`: money in and out of the **cashflow accounts** (the spendable ones: checking,
  savings, cards, and any account set as one) for each of the last `months`. Pay landing in
  them is in, spending from them is out, and so is money moved to an account that isn't one (a
  401(k), a 529, escrow, a loan's principal); money back from one is in. Moves among them
  aren't, nor buying shares (a sale counts its gain or loss), nor what happens inside the
  others (a 401(k)'s dividends, escrow paying the tax bill). `write_edit_account`'s
  `cashflow` sets an account (and those under it) as one or not.
- `breakdown`: the largest categories (`side` expenses or income; or `funds`, spending by the
  fund that paid, muted funds as one "Muted" slice), at a `depth` of account
  levels, or the accounts just under `of`, from `from` through `through` (months, YYYY-MM; the
  last 6 through this one by default; `from: "start"` for all of it), each a month's average
  (`total: true` sums them). It stops at today, counting this month as the part of it gone.
  `slices` is how many categories it breaks out before "Other"; `exclude` leaves out accounts
  (and those under them) and `exclude_transaction` transactions by id, so the total is what's left.
- `largest`: this month's largest expenses (with tags, the largest of all time).
- `net_worth`: assets, liabilities and net worth at each month end.
- `typical`: what an expense or income account's week, month and year usually come to.

**The breakdown and the largest read the books as cash flow** (`lens: "cashflow"`, the
default): `cash_flow`'s in and out by category, so their totals match it. `side: "income"` is
what came in and `"expenses"` what went out: each transaction's flow shared over the splits it
came from or went to. So a paycheck counts its net pay as its income (what it paid straight
into a 401(k) or for premiums isn't anything), a loan's principal and escrow count as the
expense accounts they're set to count as, and money moved to or from another account is its own
slice, labeled "To …" or "From …" (`account` is the account itself, `Assets:Investments:529`);
an expense's money back is "… refunds". `of` can be any of those accounts. The largest is then
the largest out. `lens: "actual"` reads income and expenses as booked: plain double-entry.
`no_goals: true` leaves out what goals paid for. `tag` keeps only splits with every tag given
(cash flow too).

For anything else (a payee's total this year, spending by tag), `read_query` with BQL, or
`read_daily_balances` for an account's balance over time.

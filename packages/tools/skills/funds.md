# Luminous Money: funds

Funds say what money is **for**, beside the accounts that say where it is. A fund is a **budget**
(for spending: it refills every period; the budgets skill) or a **goal** (for saving: Emergency,
a Wedding, Retirement; an optional `target` is only shown as progress). **Unallocated** is net
worth less every fund: worked out, never written, and the slush fund.

- **Belongs to** (`write_add_fund_account`): from a date, an account (and what's under it) is a
  fund's, the nearest link up the tree winning. An expense account belongs to a budget (what's
  spent there is the budget's); any other to a goal (money in an IRA is Retirement's; what comes
  in is the goal's, and spending from it spends the goal). A link to `Unallocated` keeps a
  subtree out. An asset's balance joins its goal on the link's date.
  `read_fund_account_preview` says what one would do first.
- **A split's fund** (`fund` on a posting): on an expense or income split, the fund that pays or
  gets it ("this pharmacy charge is Healthcare's", even from the HSA); on an account's split,
  what that money is (setting money aside: a transfer to savings with a split per fund, each
  naming its goal). Blank, it's what its account belongs to. A split in an account that belongs
  to a fund is always its owner's: name another fund on what it pays for instead. A budget holds
  dollars only. `"Unallocated"` can be named.
- **What a transaction does** is worked out from its splits: money flows from what gives to what
  takes, each flow some fund's. Groceries on a card is Groceries' spending; a paycheck lands in
  Unallocated (and a 401(k) deduction in Retirement); a contribution to an IRA moves money from
  Unallocated to Retirement. Rows (`read_transactions`, ledgers) list each transaction's net
  effects (`funds`, Unallocated left out).
- **Moves** (`write_move_funds`) shift money between funds, or to and from Unallocated, on a date.
- **Covers:** when spending takes a budget below zero, Unallocated covers it at the day's end
  (`read_covers`, past ones too). Each waits in the Covers queue (one notification for all of
  them) until it's confirmed (`write_confirm_covers`) or a move from another fund on that day
  takes its place; changing or deleting that move changes it back. Goals aren't covered (but for what one spent before it was created: that was
  saved for first).
- **Overspending a goal:** a goal's dollars can go below zero while what else it holds (shares)
  is worth more: spending from it spends it, and that's normal. A transaction or move that
  leaves a goal (owning no accounts) worth less than nothing at that day's prices, while it still
  is at the day's end, **overspent** it (`read_overspent`; a notification each, though it was
  below zero already). Prices alone never overspend one. A move in from another fund (or
  Unallocated) that day brings it back.
- **Shares:** a goal can hold shares (`Retirement +10 VTI`) as well as dollars. No fund may go
  below zero in a share by hand; what came in by itself and took a share a fund didn't have is
  **short** (`read_short_transactions`) until its splits name whose shares they are.
- **Muted** funds work but are kept out of the way (escrow, a house): last in pickers, no cover
  or overspending notifications, one "Muted" slice in Reports.
- **Archiving** a fund moves what it holds to another fund (or Unallocated) and ends a budget's
  refills; it waits until no account belongs to it. Deleting takes every mention of it
  (links, its moves with Unallocated, splits' `fund:`, rules, schedules, stars; a move with another
  fund keeps that fund's side), and what it held is Unallocated's; transactions are otherwise
  untouched, reconciliation included.
  Renaming carries splits, moves, links, budgets, rules and schedules naming it.

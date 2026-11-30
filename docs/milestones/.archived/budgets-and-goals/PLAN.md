Budgets and goals: plan
==================================================================================================

> **Status: built 2026-11-30, released as `v1.12.0`** (all five steps; [RESUME.md](../../../../RESUME.md)
> has what was done, and design.md's "Budgets and goals" the calls made while building it).
> Funds became the one engine under two things people
> manage: **budgets** (for spending) and **goals** (for saving). Accounts tie into it: an account
> can *belong to* a fund. Decided with Kael over 2026-11-28 and 29 (below). This takes over what
> was left of [Funds B](../../funds-b/PLAN.md), step 2 of [split-level tags and
> funds](../../split-level-tags-and-funds/PLAN.md), M11's account budgets, and M15's divided accounts.
> Kael's funds before the change, with real figures and how to restore them, are in
> `funds-before.private.md` (git-ignored).

## The brief (Kael, 2026-11-28)

Funds work, but barely:

1. **You can't see what you're allocating.** Funds were decoupled from accounts on purpose, and
   that went too far: $300k of a $400k Unallocated sitting in retirement accounts mustn't be
   mistaken for grocery money. Accounts say *where* money is and funds *what it's for*, and the
   two overlap often, both ways: what comes into a retirement account is always retirement's;
   what's spent under `Expenses:Baby:*` is always the Baby fund's.
2. **Funds on transactions are too complicated** (lines with their own amounts, To/From/For,
   caps, the first line following).
3. **Funds overlap budgets.** A budget is a fund that refills, set as the default for some
   expense accounts. So: one implementation (funds), two faces: **Budgets** for spending,
   **Goals** for saving. Raw funds aren't offered.

Later (2026-11-29): no staged migration of old data (snapshot it privately, wipe, restore by
hand); funds can be **muted** (live, but functional: kept out of the way and out of reports),
**starred** (on home) and **archived** (what's left moves to another fund).

## Decided with Kael

- **Belongs to replaces default funds,** on any account. The nearest link up the tree wins
  (`Expenses:Healthcare` belongs to Healthcare, `…:Outpatient:Pediatrician` to Baby). A link can
  name Unallocated, to keep a subtree out. A split can override it.
- **Budgets own expense accounts; goals own asset, liability and income accounts** (enforced). A
  budget owning a card would tie the budget's balance to the card's debt.
- **An income account can belong to a goal:** Joint-WROS's dividends go to Emergency through
  `Income:Dividends:Other-Dividends`. Where several accounts share an income account, the answer
  is one income account per source (a chart choice, not a setting).
- **Money in an account that belongs to a fund is that fund's,** so spending from it spends that
  fund, unless the expense names another fund, which then pays and puts the owner back (an HSA
  charge is Retirement's until it's named Healthcare). Escrow's tax bill is Escrow's.
- **Funds per split:** a split's fund replaces the transaction's fund lines. Setting money aside on
  a transfer is several splits into the same account, each with its fund (the savings sweep).
- **Money moving into or out of an account that belongs to a fund** comes from or goes to
  Unallocated, unless a split names a fund. **Except an account that counts as spending**
  (principal, escrow): what's paid into it comes from the fund of the expense account it counts as
  (Housing).
- **One real record; lenses only label.** Fund balances are the same under Outflows and
  Expenses; a lens says whether a draw is *spent* or *moved* (principal is Housing's spending
  under Outflows, Housing's money moved to Home under Expenses; escrow's tax is Escrow's spending
  under Expenses, nothing under Outflows).
- **Refills and overspending, all computed (nothing written but your own moves):**
  1. income lands in Unallocated, unless its income account belongs to a fund or the split names
     one;
  2. on each period's first day a budget takes its amount from Unallocated; at the period's end
     what's left stays (rolls over) or goes to a fund, Unallocated by default;
  3. when spending takes a fund below zero, Unallocated covers it that day; you're told, and a
     move from another fund replaces the cover (goals too);
  4. only Unallocated goes below zero (a refill before payday, a budget spent on a card); the
     paycheck brings it back by rule 1. Funds that own accounts are what those accounts are worth
     (Home can be underwater); rule 3 is for money set aside.
- **Unallocated is the slush fund.** Unbudgeted spending draws on it directly.
- **Other is a line, not a fund:** Expenses gets one special attribute, a monthly total ("about
  $10,500"); Other is that total less the budgets, measured as what Unallocated paid for. Home's
  bar is the budgets' spending plus Other's against the total, read through Outflows as today.
- **What goals pay for stays off the bar** and the budgets; it's still an expense everywhere else.
  It's the one exclusion: **`budget: FALSE` goes**, and Reports' "leave out what's excluded from
  budgets" becomes "leave out what goals paid for".
- **Retirement, Ari College, Home and Escrow are goals,** the target optional.
- **New loan sets up Home (the house and the loan) and Escrow.**
- **Moves stay as they are** (`custom "fund-move"`), not transactions within one account.
- **Unconfirmed transactions count;** M11's income goals go.
- **Reports get a Funds mode** on the breakdown: spending by the fund that paid, under both lenses.
- **Divided accounts go** (funds supersede them; Kael doesn't use them).
- **Old data:** Kael's funds and budgets are snapshotted privately and restored by hand on the new
  version. The new version doesn't read default funds, transactions' fund lines, account budgets
  (but Expenses' total) or `budget: FALSE`.

## The model

### In the books

All Beancount, so exports, backups and restores carry it.

- **A fund** is `custom "fund" "<name>"`, as now, with metadata: `kind: "budget"` (no kind: a
  goal), `description`, `target` (a goal's: progress, nothing fills it), `muted: TRUE`,
  `archived: <date>`.
- **A budget's amount** is a dated version, as M11's budgets were, but a fund's:
  `2026-11-01 custom "fund-budget" "Baby" "monthly" 1000.00 USD`, with `every: N`, `target:
  600.00 USD` (the amber marker, 2026-11-28's), and what's left at a period's end: `rollover:
  TRUE` (it stays) or `leftover: "<fund>"` (it goes there; neither: Unallocated). Periods count
  from the version's date; 0 ends refills.
- **Belongs to** is a dated `custom "fund-account" <account> "<fund>"` (`""`: none of its own from
  then; `"Unallocated"`: kept out). Dated, so a change never rewrites history.
- **A split's fund** is posting metadata, `fund: "Baby"` (`"Unallocated"` allowed), as tags are
  (`tags:`). The ledger's API has it as `Posting.fund`.
- **Moves** are `custom "fund-move"`, unchanged.
- **The monthly total** is Fava's `custom "budget" "Expenses" "monthly" 10500 USD`, read only on
  `Expenses`.

### What a transaction does to funds

Every split weighs what booking weighs it (its units, or units at cost or price, in the operating
currency). Money flows from each split that gives (an account going down, income) to each that
takes (an account going up, an expense), in proportion. Each flow:

- **leaves** (when it comes out of an account): the expense's named fund; else the paying
  account's owner or named fund; else the expense's owner (its budget); else, paid into an account
  that counts as spending, the owner of the expense account it counts as; else Unallocated;
- **arrives** (when it goes into an account): the receiving account's owner or named fund; else
  the income's named fund or owner; else Unallocated;
- between an income and an expense in one transaction (a paycheck's deduction), it's produced into
  the income's fund and spent from the expense's.

A flow from an account the same fund owns back into it changes nothing. Each effect keeps its
**kind** for the lenses: *spent* (an expense, or a refund back), *earned*, *outflow* (paid into an
account that counts as spending, from its expense account's fund), *masked* (spent out of an
account that counts as spending), *moved*.

Worked through:

| Transaction | Effects |
|---|---|
| Groceries on a card | Groceries −100 (spent) |
| A refund | Groceries +30 (spent, back) |
| A receipt: groceries and a toy | Groceries −60, Baby −40 |
| The sweep: checking → savings, three splits named | Unallocated −2,200; Emergency +1,000, Wedding +1,000, Special Home Improvement +200 |
| Paycheck with a 401(k) deduction | Unallocated +1,000; Retirement +200 |
| Joint-WROS dividend (`Other-Dividends` belongs to Emergency) | Emergency +91.54 (earned) |
| IRA contribution from checking | Unallocated −500; Retirement +500 |
| Mortgage: interest, principal, escrow from checking | Housing −2,800 (1,000 spent, 1,800 outflow); Home +1,200, Escrow +600 (moved) |
| Escrow pays the property tax | Escrow −6,000 (masked) |
| HSA (Retirement's) pays a pharmacy charge | Retirement −50 |
| The same, the expense named Healthcare | Healthcare −50 (Retirement keeps its 50) |
| A buy in Joint-WROS, both splits named Emergency | Emergency −3,000 USD, +10 FSELX |

### Over time

Worked out on reading, day by day, never stored:

- **Effects** of every transaction, and **moves**.
- **Belonging changes:** on a balance-sheet account's link date, its balance moves from what held
  it (Unallocated, or the old owner) to the new owner.
- **Refills:** a budget's amount from Unallocated on each period's first day.
- **Covers:** at the end of a day, a fund with no accounts of its own that's below zero in the
  operating currency is brought back to zero from Unallocated.
- **Leftovers:** at a period's last day, after covers, what a budget has left stays, or goes to its
  leftover fund (Unallocated by default).
- **Shares:** as Funds B step 1: no fund below zero in a share by hand; what came in by itself is
  short. Budgets hold dollars only.

### Reading it

- **A fund:** what it holds (per commodity, valued), its kind, muted, archived, the accounts it
  owns today, its budget versions, and (a budget) this period: its amount, refill, carried in,
  spent (unconfirmed apart), covered, left.
- **Unallocated** is net worth less every fund, as now, and says **where it sits**: the accounts no
  fund owns, with their values, less what funds hold that isn't an account of theirs.
- **Budget status** (`/budgets/status`): every budget this period (or restated per month), spent
  read through Outflows when any account counts as spending; and the bar: the monthly total, each
  budget's spending, and Other (total less the budgets; what Unallocated paid for). Goals' spending
  isn't on it.
- **A fund's history:** every effect, move, refill, cover and leftover, with a running balance.
- **Covers** (`/funds/covers?since=`): for the notification queue.
- **The compact stream and the journal** give each expense or income split who paid or received it
  (`funds: [{fund, amount}]`), so Reports can group by fund and leave out what goals paid for.
- **Rows** (ledgers, the journal) give each transaction's net effects on funds, Unallocated left
  out, for the chips ("to Emergency", "from Wedding").

### Writing it

- **A split's fund is checked when it changes:** an active fund or Unallocated; not on a split in
  an account that belongs to a fund (that's the owner's, always); a budget only in the operating
  currency. Recategorizing, pairing or reconciling never fails because of a fund.
- **A whole transaction's fund** (a review card, Select mode's Fund…, a rule) goes on its expense
  and income splits, or with none, on the splits that went up (a transfer's receiving side), as
  tags' whole-transaction rule does. One shared rule (`shared/funds.ts`).
- **A trade** names a From fund (what it gives) and a To fund (what it gets); To follows From.
- **Belongs to** is set in an account's editor (managers; budgets for expense accounts, goals for
  the rest, or Unallocated), beside a linked bank account, and on a fund's page. It says what it
  will do before it's saved (the balance it takes in).
- **A budget** is set on its page: amount, period (every N days, weeks, months, years), what's
  left (stays, Unallocated, a fund), an optional target; a change is a new version from a date.
- **Mute, star, archive:** muting is a fund's (`muted: TRUE`, managers); a star is a person's (`app`'s
  `fund_star`, budgets and goals alike: `budget_star` goes); archiving moves what's left to
  another fund or Unallocated on a day, needs it to own no accounts, and ends a budget's refills.

### Muted funds

A fund that works but isn't interesting (Escrow, Home): listed under **Muted** at the foot of
Budgets or Goals, never suggested first in pickers, no cover notifications, and in Reports' Funds
mode grouped into one "Muted" slice so totals still add up. Muting doesn't unstar.

## The screens

- **Budgets** (the page M11's was): the monthly total and Other at the top (its bar, Set…); each
  budget with its period's bar (spent, the target tick, left, what rolled over, any cover), ☆, and
  muted and archived ones below; **New budget** (name, accounts it owns, amount, period, what's
  left).
- **Goals** (the Funds page, renamed): each goal (value, target, what it owns), ☆; Unallocated
  with where it sits; Move money; New goal; muted and archived below.
- **A fund's page** (a budget's or a goal's): what it holds, this period (budgets), its accounts
  (belongs to, with Add…), its history, and Settings: rename, describe, target or budget, mute,
  archive.
- **Home:** the Budgets card (starred budgets), the Goals card (starred goals), "Spent this month"
  (the bar with Other).
- **The split editor** has a Fund (what pays for it, or for a balance-sheet split what the money
  is): blank shows what it inherits ("Baby, from Expenses:Baby").
- **A transaction's Funds section** is a read-out, not an editor: what it does to each fund, from
  the splits. **A review card**'s fund select names the fund on the category's split. **Select
  mode's Fund…** uses the whole-transaction rule.
- **The Trade page:** From fund and To fund (as now), put on the splits.
- **An account's editor:** Belongs to (replacing Default fund). **Bank connections:** a link asks
  it too.
- **Notifications:** a cover ("Unallocated covered Groceries' $80 on the 24th. Take it from…"),
  dismissable; Take it from… writes a move.
- **Reports:** Expenses, Income, Funds across; "Leave out what goals paid for".

## Steps

Each leaves `pnpm test` and `pnpm e2e` passing.

1. **The model, end to end.**
   - *Ledger:* `engine` (posting `fund:`, the fund's `kind`/`muted`, `fund-budget` and
     `fund-account` directives; `funds:` lines and `budget:` no longer read); a new `fundbook`
     (ownership, effects, the timeline: refills, covers, leftovers, belonging changes, shares) in
     place of `fundlines`' lines and defaults; `funds` (listing with kinds, budgets and where
     Unallocated sits, history, covers, short, the guard, archive, rename through splits and
     links); `budgets` rewritten over funds (status, the monthly total); `models` and `api`
     (`Posting.fund`, `/fund-accounts` with a preview, `PUT /funds/{name}/budget`,
     `/spending-total`, `/funds/covers`, `/budgets/status`; `funds` lines, `/fund-defaults`,
     account budgets and `budgeted` gone); the compact stream and rows (who paid, net effects);
     trades (from and to funds); migration 16 (`posting_fund` in place of `fund_line`, the
     `budgeted` column dropped). Tests rewritten: `test_funds.py`, `test_funds_b.py`,
     `test_budgets.py`, a new `test_fundbook.py`.
   - *Client:* `pnpm generate`.
   - *app:* `shared/funds.ts` (a split's fund as the ledger reads it, the whole-transaction rule,
     effects for the PWA), writers passing a split's fund on as tags are (rules' fund on the
     category split, receipts and orders itemizing, pairing, schedules' templates, bulk), covers
     in notifications, stars (budget stars into fund stars; `budget_star` dropped), the routes.
   - *PWA:* Budgets, Goals, a fund's page, home's cards and bar, the split editor's Fund, the
     Funds read-out, review cards, Select mode, the Trade page, Belongs to (account editor, bank
     connections), notifications; DefaultFund, ExcludeFromBudget and the account Budget editor go.
   - *MCP:* funds and budgets tools and skills, transactions' split funds.
   - *Tests:* app units, `tests/e2e` (funds, budgets), `tests/ui` (budgets, goals, a split's fund).
2. **Reports' Funds mode** and "Leave out what goals paid for".
3. **New loan sets up Home and Escrow** (goals, muted, owning the asset and loan, and the escrow).
4. **Divided accounts go:** the ledger's `divided`/`main-part` and Divide, the app's parts (rules'
   part, PartChoice, Parts), reconciling and linking a divided account; `test_divided.py` and the
   M15 tests.
5. **Kael's book:** after the release, restore from `funds-before.private.md` with his OK.

## Calls to review

Made without asking; each is easy to change.

1. **Muted** means: at the foot of its page, not first in pickers, no cover notifications, one
   "Muted" slice in Reports. It doesn't unstar.
2. **Covers in the queue** are those of the last 45 days not dismissed; older ones stay in the
   fund's history only.
3. **Budgets hold dollars only:** naming a budget on a split in shares is refused.
4. **A split's fund can't be set on a split in an account that belongs to a fund** (the owner's,
   always); the expense split is where an override goes.
5. **A balance-sheet account joining a fund** brings its balance in on the link's date, from
   Unallocated (or the old owner); leaving, it goes back.
6. **Leftover defaults to Unallocated** (the same balances as topping up), `rollover: TRUE` to keep
   it, `leftover:` to send it to a fund.
7. **The monthly total stays Fava's `custom "budget"` on `Expenses`,** only monthly.
8. **Old data isn't migrated:** old directives and metadata are simply not read; Kael's book is
   restored by hand (step 5). Migration 16 changes only derived tables.
9. **Effects are worked out on reading** for the whole book (no derived table of effects): the
   ledger reads every posting once per request. Measured on the demo book before it ships;
   stored effects wait for scale readiness if it's slow.

Made while building it (2026-11-30):

10. **A fund's balance counts every transaction and move whatever its date** (as net worth does);
    refills, covers and leftovers only up to the day asked. Budget status counts up to its day.
11. **Writers leave a fund off where the ledger would refuse it** (a rule's fund, Select mode's
    Fund…, pairing, itemizing) rather than fail; Select mode's Fund… replaces what the splits
    named, and can clear them.
12. **Reports' Funds mode** relabels each expense by who paid it and breaks it down a level deep;
    a slice opens its fund.
13. **Take it from…** opens Move money from another fund (the first that isn't the covered one),
    the cover's amount and day filled in.
14. **A transaction's Funds read-out stays in More**, where funds were folded since 2026-11-14.
15. **New loan's goals:** Home for a home loan (the loan's name for a car or anything else),
    owning what it bought and the loan, and Escrow, both muted, from the borrowing (today when
    its history comes in as it stands); on by default, a checkbox on the confirm page.
16. **Budget amounts are written in cents** (`850.00 USD`).

## Open questions

None blocking. For later: goals' target dates; income autofilling goals (percentages); dividends
following the funds that hold the shares (Funds B's theme 5); funds proposed by history or the AI.

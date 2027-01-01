M99: Follow-ups
==================================================================================================

> **What this is:** unfinished work and open questions that have no milestone of their own, or
> whose milestone is done and [archived](../.archived/). Gathered 2026-11-07 from docs/PLAN.md
> (its notes, Deferred, Open questions, Later and Polish) and from every archived plan (their
> "Out of scope", questions, follow-ups and calls made without asking). Each item links to where
> it came from.
>
> **Keeping it:** add an item when a milestone closes with something left, or when something
> comes up that no milestone holds; strike it when it's built or answered (say when). When an
> item grows into real work, it becomes a milestone of its own and moves there. What belongs to
> an active milestone lives in that milestone instead: [Funds B](../funds-b/PLAN.md), [Tags,
> more](../tags-more/PLAN.md), [split-level tags and
> funds](../split-level-tags-and-funds/PLAN.md), [M20](../m20-design-polish/PLAN.md) and [scale
> readiness](../scale-readiness/PLAN.md).

## Open questions

1. **Should imports and bank feeds ask the AI by themselves?** Today they run rules, history
   and item history; the AI is asked by receipts and by Suggest categories (a selection, or a
   migration's last step). Asking on every sync costs a call per batch, every morning. (M19,
   [its note](../.archived/m19-ai-categorization/PLAN.md); design.md, "Split flags and
   categorizing splits (M16)".)
2. **Hydration** (deferred until the milestones that cover real use; Kael's live book on Emmer
   has been in use since 2026-10-27): the cutover date and the source of opening balances,
   running Migrate on the live book with GnuCash's two exports (RESUME's next steps), then
   retiring GnuCash to read-only.
3. **Loans' table imports:** a lender's CSV, a PDF read by the AI, and "already in the books"
   left the UI in step 3 with their code kept ([the loans
   plan](../.archived/loans/PLAN.md#calls-made-without-asking-to-review), call 10). Bring them
   back somewhere, or remove the code?
4. **Transactions filtered to accounts: their own amount?** A row shows what left where money
   is held (design.md, "A journal row's amount"), even with `?account=` chosen. Kael's "account
   context" is the account's ledger, which shows its own change; a filtered Transactions page
   could show the chosen accounts' sum instead (its sign as the account reads), so filtering
   to Groceries shows each receipt's groceries. (2026-11-17)

5. ~~**The breakdown as "Cash flow" or "Actual"**~~ Answered and built (2026-12-05): design.md's
   "The breakdown as Cash flow or Actual".

6. **Budgets and goals, for later** ([its plan](../.archived/budgets-and-goals/PLAN.md#open-questions)):
   goals' target dates; income filling goals by itself (percentages); dividends following the
   funds that hold the shares (Funds B's theme 5); funds proposed by history or the AI.

## Calls made without asking, still to review

Kael hasn't been recorded as going over these. Each is easy to change.

- **M17, tagging:** 5 ([its
  plan](../.archived/m17-transaction-tagging/PLAN.md#decisions-to-review)).
- **Loans, step 3 (the questionnaire):** 11
  ([its plan](../.archived/loans/PLAN.md#calls-made-without-asking-to-review)). Steps 1 and 2's
  21 were reviewed (2026-11-05).
- **Amazon orders:** 7 ([its
  plan](../.archived/amazon-orders/PLAN.md#steps-2-and-3-as-built-2026-11-07), "Calls made without
  asking").
- **Brokerage activity:** 5 ([its
  plan](../.archived/brokerage-activity/PLAN.md#as-built-2026-11-07-v0126), "Calls made without
  asking").
- **HSA tracking:** 7 ([its plan](../.archived/hsa-tracking/PLAN.md#calls-to-review)), built
  2026-11-19 with its plan at once, at Kael's asking.
- **Kael's changes, 2026-11-12:** the split editor's 5 ([split-level tags and
  funds](../split-level-tags-and-funds/PLAN.md#the-split-editor-2026-11-12)); and, in design.md,
  a match with a confirmed transaction that can't take the bank's amount left proposed,
  dismissals each person's own, a revoked connection (`gen.auth`) shown on its card and in the
  bell rather than on every account, and a fetched price's source shown beside a price that
  came otherwise.

- **Budgets and goals:** 16 ([its
  plan](../.archived/budgets-and-goals/PLAN.md#calls-to-review)): 9 made in planning, 7 while
  building it (2026-11-30, at Kael's asking).

- **The AI page's Lu and Costs (2026-12-15):** 2, in design.md's "The AI page: Lu on or off;
  one Costs": the provider and key stay shown while Lu is off (the toggle needs them), and Lu on
  by default for anyone with a key already.

- **Leaving out of the breakdown (2026-12-15):** 4, in design.md's "Leaving out of the
  breakdown": the page size kept per level (Kael wrote `breakdown[pg][size]`), so are the
  transactions left out (drilling starts them afresh too); the splits of an account left out
  aren't listed in the window (only transactions left out are, faded); "(itself)" can't be left
  out; "Leave out…" opens the list by hand.

- **A month in cash flow; Leave out's dropdown (2026-12-17):** 5, in design.md's "A month
  chosen in cash flow" and "Leaving out of the breakdown": Average a day in place of Average a
  month for a month chosen; the chosen month is the breakdown's when it covers one (no
  parameter of its own); choosing sets Read as back to Cash flow with goals counted too; tapping
  it again shows all months and the breakdown's default months; the dropdown lists the
  transactions above the accounts.

Funds A's and Funds B step 1's are in [Funds B](../funds-b/PLAN.md#the-rest-of-b); Tags, more's
are in [its plan](../tags-more/PLAN.md#decisions-to-review).

## Bugs

- [x] **`https://…/` redirected to `http://…/ui/`** (another agent's report, 2026-12-24): the
      gateway's `/` → `/ui/` named a URL with its own connection's scheme, plain HTTP behind
      Emmer's nginx, where port 80 is closed; a first visit, before HSTS, timed out. It's a
      path now (design.md, "Redirects name a path, never a URL").
- **A lot of no shares crashes the book's engine** (found in a live book, 2026-11-06): a posting
  like `0.00 VTI {0 # 0 USD, 2026-01-02}` makes Beancount's booking divide 0 by 0, so the
  ledger's `/problems` and `/query` answer 500 for the whole book (the PWA uses neither today).
  The ledger should refuse or drop a zero-unit posting with a cost, and a book that fails to
  load should be a problem rather than a 500. What wrote it: likely the bug brokerage activity
  fixed (2026-11-07, `v0.1.26`), a linked brokerage opening a zero-share core position as a
  zero-share lot. Read again has reopened Kael's links since, so his book may no longer hold one
  (his to check: his books aren't read without asking). The guard is still wanted.

## Polish

Smaller improvements to pick up between milestones (docs/PLAN.md's Polish, the open ones).
Mobile usability is [M20](../m20-design-polish/PLAN.md)'s.

- [ ] **Type-aware wording when creating accounts** (e.g. "amount owed" for a liability).
- [ ] **An empty leaf can take sub-accounts** (2026-11-14): New account always makes a leaf, and
      moving an account under one that has no transactions is refused with "holds transactions,
      so it can't have sub-accounts", which reads as "it has some" (`checkNewAccount`,
      `chart.rename`). Kael worked around it (deleted the leaf, then moved); offered, not asked
      for.
- [ ] **Order-aware match assignment:** assign an import's rows to candidates over the whole
      network of matches, weighting order, so two identical coffees entered on the 5th and 7th
      pair with CSV rows on the 7th and 8th in order (M2 pairs by proximity, and review swaps).
- [ ] **Import file format management:** see, edit, rename and delete an account's saved CSV
      formats directly, rather than only replacing or adding to them when a file doesn't match.
- [ ] **"Select uncategorized"** in Select mode (Select all is built).
- [ ] **Tapping a report's bar or slice opens its transactions** (that month's, or that
      category's; M12's answer 10: polish, at the end). The breakdown lists what's under where
      it is since 2026-11-14; a cash flow bar still opens nothing.
- [ ] **Editing lots in the transaction editor** (M5, "Out of scope").
- [ ] **An Assign button for a waiting Amazon charge:** the route is there
      (`…/orders/{shop}/{id}/assign`), the Amazon page has no button
      ([Amazon orders](../.archived/amazon-orders/PLAN.md#still-open), still open 4).
- [x] **A new card on Amazon is said in the bell** (Kael, 2026-12-18): a card neither included
      nor excluded, while some are, had its charges left out unseen (a card's
      replacement). Notifications says so until it's chosen about; the Amazon page marks it
      "left out" (design.md, "A new card is said, not guessed at"). `v1.28.0`.
- [x] **Receipt capture, a batch with a prompt** (Kael, 2026-12-18): several photos or files at
      once (numbered, each shown full size to remove), one optional prompt for the categorizer
      in place of the form's inputs (it may remake a transaction as told), the reader reading
      a file at a time in one conversation (several receipts to a photo, one carried on across
      files), a split tender's payments each a posting, each matched to its own bank copy, and
      capture going back at once with a toast (design.md, "Capture is a batch with a prompt,
      and it doesn't wait" and the four after). `v1.28.0`.
- [x] **A failed batch's files are kept** (Kael, 2026-12-18): the receipt queue keeps every
      batch until it's made, all or nothing, picking up where it stopped; one that fails twice
      waits in the bell with Try again and Discard (design.md, "The receipt queue"). `v1.28.0`.
- [x] **Attach invoice, on demand** (Kael, 2026-12-21: a medicine the AI tagged, Amazon
      unmarked, came with none): a transaction from an Amazon order, tagged eligible and holding
      no file, has Attach invoice on its review card (as the tag's added) and its page; the
      fetch runs in the background, "Fetching invoice…" across a reload, its error shown if it
      fails (design.md, "An invoice on demand where the book says eligible and Amazon didn't").
- [x] **The daily Amazon sweep reads two weeks back** (Kael, 2026-12-21): only a first sweep (a
      new sign-in, a changed start) reads back to the start; choosing cards no longer does.
- [x] **An order's link on its transaction** (Kael, 2026-12-21): its card in review and its
      page say "Order: Amazon 112-…", linked to Amazon's page for it.
- [x] **Rules match the payee and the description, either as a regular expression** (Kael,
      2026-12-21): the payee key is gone (migration 33 made each a description pattern).
- [x] **"View the rule" where a rule placed it** (Kael, 2026-12-21): a review card whose
      category is still a saved rule's links to that rule instead of "Remember as a rule…".
- [x] **Sharper photos, and a say in their size** (Kael, 2026-12-21): the camera asks for its
      most (it was 640×480), takes a still where it can, and offers High (4,000 px) or Standard
      (2,000) over the live view, kept per device.
- [x] **Attach one attaches from the review card** (Kael, 2026-12-21): it linked to the
      transaction's page; now it's Open camera or Upload, right there.

## By area

### Review, imports and categorization

- **A by-payee view in review:** categorize a payee's group at once (from the migration's
  proposal, not built; [its plan](../.archived/migrate-from-another-system/PLAN.md)).
- **Matching by description or fuzzy amounts** (fees, currency conversion), if needed (M2,
  "Out of scope").
- **Decimal commas in CSVs** ("1.234,56") aren't read (M1's decision 8).
- **Imports aren't one transaction across services:** the ledger's staging commits first, then
  `app` records the batch; a failure between them would leave staged transactions unrecorded,
  and a re-import would duplicate them. Rare, and acceptable until it isn't (M1's decision 10).

### Receipts, shops and the AI

- **Receipts, more** (M16): tuning the reading (prompts, evals), other providers, a cheaper
  model per book, ~~several receipts at once~~ (built 2026-12-18), receipts by email; OAuth for Claude when there is
  one for third-party apps.
- **Real Claude calls aren't exercised in tests** (no key in the repo); the only real ones are
  Kael's.
- **Amazon, more** ([its plan](../.archived/amazon-orders/PLAN.md#still-open)): the book's own
  payment cards as the default for which charges are the book's (still open 2); receipts by
  email, other shops, Jess's Amazon (more than one login per book); a browser test for the
  Amazon page, which needs a fake Amazon or a seeded `shops`.

### Bank feeds and investments

- **Brokerages other than Fidelity** are read as before (cash only); each needs a reader in
  `simplefin/activity.ts` ([brokerage activity](../.archived/brokerage-activity/PLAN.md)). Bank
  connections already invites an issue or a pull request.
- **Other aggregators** (Plaid, GoCardless, …): a client and a page each; the pipeline is
  source-agnostic (M9, "Out of scope").
- **Rotating the encryption key** for bank connections; the stored format allows it (M9).
- **SimpleFIN's protocol 2** (`version=2`): coded errors with a connection's id, and accounts
  naming their connection, would put a bank's error on its own accounts; today the Bridge's
  plain strings are the whole connection's (Kael, 2026-11-12: no string matching). Its accounts
  are shaped differently, so it wants trying against the real Bridge first.
- **A request kept for the daily sync** (Kael, 2026-12-05: "25 accounts linked, 20 requests a
  day?"): the daily sync is one request for all of a connection's accounts, however many, but
  linking fetches each account's history (a request per 45 days, until 180 quiet), and the
  daily job resumes those before it syncs. Linking 20 or more at once could take every request
  for a few days; nothing's lost (the next sync reaches back to 5 days before its newest), but
  holding one back for the sync would keep it daily.
- **Undoing a match with a confirmed transaction:** it's final at once (2026-11-12), so a
  wrong one has no "Not a match"; the row could be shown on the transaction's page with one.
- **Trades from brokerage CSVs:** cash rows import, trade rows don't (M5, "Out of scope").
- **Tax lots beyond the booking method** (specific identification, wash sales) and tax
  reporting (M5).
- **Performance reports:** time-weighted returns, allocation (M5; M12 built net worth).

### Tags, beyond Tags, more

- **Renaming or merging a tag everywhere, OR filters ("any of"), tag-only rules, and
  tag-filtered budgets or "Spent this month"** (M17's "Not in M17"; [Tags,
  more](../tags-more/PLAN.md) leaves them here, its decision 2 for tag-only rules).
- **HSA tracking, after** ([its plan](../.archived/hsa-tracking/PLAN.md), 2026-11-19): how a
  payback is recorded (Kael: when the first one comes; a second tag and a "without this tag"
  filter, or Funds B's restricted money); a mixed Amazon charge's tax split by Amazon's eligible
  amount (kept by `shops`, `totals.hsa_fsa_eligible`), if Reports' totals should match it; an
  in-app "find eligible spending" over past transactions, if the MCP server isn't enough;
  tuning what the AI is told is eligible, by what it proposes; and, from its documentation
  (2026-11-20), an invoice for every Amazon charge, not only eligible ones (Kael: only eligible
  for now). ~~Receipt in an account's ledger's filter~~ (built 2026-11-21, `v1.5.0`).

### Reports and budgets

- **Statements:** an income statement and a balance sheet (M12's answer 7: not yet). Reports'
  Expenses switch shows expenses as booked, not a whole income statement.
- **Budgets:** alerts, more than one set of budgets per book, past periods (M11, "Out of
  scope"). A budget spanning several expense accounts (Kael, 2026-11-28: most baby spending is
  under `Expenses:Baby`, not all of it), perhaps by tag (above); and, for a budget's target,
  saying what to move to savings each period (what's left under the target), if a schedule
  isn't enough. (What's left can go to a goal at each period's end, 2026-12-05: the fund side of
  saving it; the transfer itself is still the person's.)

### Accounts, books and reconciliation

- **Accounts:** reordering by hand (the tree is alphabetical), changing an account's type, notes
  and attachments per account (M10, "Out of scope"; accounts have descriptions since
  2026-10-26).
- **Books:** moving an account from one book to another, archiving a book (hidden, kept) (M6).
  Nothing spans books, by design.
- **Reconciliation:** a statement's PDF attached to it, and reconciling several accounts at once
  (M14, "Out of scope").

### Sharing, auth and email

- **Email, once there's an email system:** invitations sent by email (M13's answer 1), and
  accounts required to verify their email (M8's question 1).
- **Transferring a book's ownership** to a manager (M13's answer 3: not now).
- **Drop the AI key and Amazon sign-in kept on a book from before they were people's**
  ([shared connections](../shared-connections/PLAN.md)): once Emmer's have been taken by their
  book's owner, a migration in `ai` (`ai_setting.credential`, `credential_hint`) and in `shops`
  (`amazon_connection.email`, `password`, `otp_secret`), with the code that reads and adopts
  them.
- **Shared connections, not built:** a person's own page for their connections, keys and
  sign-ins across books (each lives on its book's page now); spending per key across books (the
  AI page has the book's).
- **Per-account permissions** (a role covers the whole book) and **activity history** (who
  changed what) (M13, "Out of scope").
- **Auth** (M8's other questions and "Out of scope"): session lifetime (proposed: 60 days
  unused, a year at most); passkeys and two-factor (a milestone of their own); which OIDC
  providers first (Google, Apple, GitHub, or any OIDC issuer); Luminous Money as an OIDC
  provider; scoped API tokens; CAPTCHA; terms and privacy pages for a public service.

- **An MCP answer that never came** (CI, 2027-01-01, once): the e2e suite's "through OAuth" test
  timed out after 60 s on a call to the MCP server. 40 runs of it locally under load passed, and
  so did CI's next. If it comes back, look at the gateway's and `mcp`'s logs for that request.

### Lu, the in-app assistant

Left over from [its milestone](../.archived/lu/PLAN.md) (2026-12-01):

- **The evals' first real run:** `pnpm eval smoke --baseline` (about $1 on Kael's key; it asks
  first), then commit `tests/evals/baseline.json`. Until then CI's notice says there's no
  baseline. More cases: the plan's 60 (14 so far).
- **Claude over MCP getting Lu's skills and memories** (Kael: nice, low priority): `load_skill`
  offering the person's and their books' skills, and a `read_memories` tool, through `lu`.
- **The site and its video** (the `update-marketing` skill): Lu isn't on them yet.
- **A report block** (`show_report`): Lu links to Reports instead of drawing a chart.
- **Resizing the docked panel** (the plan's 360 to 640 px): it's 26rem.
- **Pages saying more about themselves** (`usePageContext`: filters in words, a subject's label);
  each route's fallback says the page and its subject.
- **Review cards marking what Lu changed** (a small Lu mark).
- **The circle on Review's swipe stack** (open question 4): moved or hidden if it gets in the way.
- **Lu on the desktop app on a Mac:** in its services, not tried there.
- **The 17 calls** in [the plan](../.archived/lu/PLAN.md#calls-to-review).

### The MCP server

Left over from [its milestone](../.archived/mcp-server/PLAN.md) (2026-11-18):

- **Uploads** (Kael: later): a way to send a file through MCP (a receipt's photo, a bank's
  CSV, a lender's schedule). Proposed: a tool answering a short-lived, single-use upload link the
  client sends the file to (Claude Code with `curl`; claude.ai perhaps from its code sandbox, if
  its network allows the server; else the user taps it and picks the file), then `app`'s
  existing reading.
- **What real clients turn up:** it was released without trying claude.ai or the phone (Kael:
  fix what comes up). Watch the first connection (`docker compose logs auth mcp`).
- **The tool list's size:** 93 tools, about 21k tokens of definitions in a client without tool
  search. If it's a problem, merge tools (the reports' one `read_report` is the pattern) or
  slim the ledger's schemas further.
- **Client ID metadata documents** (Claude's preferred registration) aren't offered; Claude
  falls back to dynamic registration. Offering them means `auth` fetching a client's document.
- **Sessions are in memory:** a restart makes clients start new ones and load skills again
  (they're told to). Stored sessions, if that's ever a bother.
- **A receipt being read is polled** (`read_job`); MCP's progress notifications or tasks could
  say when it's done instead.

### Operating it

- **Attachments in a book's export:** an export is Beancount text, so receipts and other files
  stay behind. Whole-system backups carry them (M16, "Out of scope").
- **Encrypted backups in the desktop app** (2026-12-03): the server's `backup --encrypt-to` is
  built (design.md, "Operating it"); the desktop's Settings → Backups doesn't offer it yet.
- **A gateway reached through Docker's userland proxy believes the client** (2026-12-03): the
  default trusted proxies include Docker's own networks, so a client that reaches the gateway
  through `docker-proxy` (IPv6 to a network without it, or a port published on loopback with
  nothing in front) looks like Docker's address, and what it says in `X-Forwarded-For` is
  believed. Behind a proxy of one's own, as on Emmer, that's right; a gateway serving the
  internet itself over IPv6 should list only what's really in front of it.
- **Deploying to the Pi:** run `bench.py` on it, and `docker stack deploy` on a real Swarm
  (Swarm hasn't been exercised; `docker stack config` accepts the file).
- **Background validation in `ledger`,** once a screen needs Beancount's full booking (lots,
  balance assertions, BQL) and it's too slow on the target hardware; plain balances come from
  SQL. Likewise cached running balances, if a ledger page is slow on a Pi (M1's decision 4).
- **Jobs live in memory** (`server/jobs.ts`): a restart loses a receipt being read into a
  transaction (Read receipt) or a brokerage read again, and the PWA can only say the work may
  have finished. Capture's batches don't: they're in the receipt queue.
- **Richer synthetic data** as milestones need it.

### The desktop app

From [Desktop](../.archived/desktop/PLAN.md) (built 2026-12-01):

- **An internal key between the gateway and the services:** on a desktop they listen on loopback
  only, but another account on the same computer could reach their ports and send `X-User-Id`.
  Each service would check a key the gateway adds (and each other's calls would carry it). For
  when a shared computer matters. Remote access doesn't change it: remote requests reach the
  services through the gateway, as local ones do ([its plan](../remote-access/PLAN.md)).
- **Remote access** (Kael's decision 3): now a milestone of its own,
  [Remote access](../remote-access/PLAN.md) (planned 2026-12-01).
- **Signing, notarization and auto-update** (the plan's step 8), with Kael's keys.
- **Intel Macs and Linux arm64:** CI builds macOS arm64 and Linux x64 only.
- **Windows** (Kael has no machine to try it on).
- **Size:** the easy part, then Traefik, done 2026-12-03 (design.md's "size is for later"). One
  process for the TS services was tried and saves nothing (the `desktop-workers` branch). Left:
  Playwright's driver only when Amazon's connected; Electron itself.
- **Kael's macOS run:** sharp (now on the bundled Node), the tray, start at login.
- **A browser test of Settings and Setup** (they were checked by hand, under Xvfb, through the
  DevTools protocol).

### Deferred

- **Archiving closed periods,** only if the Pi benchmark calls for it.
- **A native mobile app.**
- **Holiday calendars** for schedules (M3, "Out of scope"; M3 answered no new recurrence rules).
- **M18: Suggested recurring transactions and matching rules** (parked here 2026-11-14; Kael:
  not sure it's worth doing). Bi-weekly or on demand (a button in the schedules section for
  recurring transactions; somewhere to decide for matching rules), analyze each account's last
  14 months of transactions, find ones that look recurring and aren't already captured by a
  schedule, and suggest them as schedules (M3) or as matching rules. Don't ask again about one
  that's been declined. It can reuse categorization's payee keys and context (the 14-month
  window; M4's plan, "Out of scope", which still called this M15).

## Early notes not built as written

Recorded before the milestones existed (docs/PLAN.md's "Notes collected so far"); everything
else in those notes is built.

- **A general ledger of every split:** the split as the unit, transactions demarcated, the most
  recent at the bottom with earlier pages loading on scrolling up, and an empty transaction as
  the bottom row, committed in place. Transactions (M12) is every account's journal by
  transaction, newest first; the ledgers' add line is at the top.

## Settled in the sweep

Found answered or built while gathering this list (2026-11-07), so not carried over:

- **The resolver contract** (docs/PLAN.md's open question: what confidence means, partial
  answers, auto-confirm) was settled by [M4's answers](../.archived/m4-categorization/PLAN.md):
  confidence is the chance the user accepts unchanged, comparable across categorizers and
  measured per categorizer; partial answers merge field by field; only an explicit rule with
  "confirm automatically" confirms.
- **M9's follow-ups** (linking in the background, 45-day windows, Bridge notices as notices) are
  built (`simplefin/attempts.ts`, `simplefin/client.ts`).
- **M4's fallback for new payees** is the AI categorizer at the chain's end (M16, M19).

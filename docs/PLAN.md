Plan
==================================================================================================

The roadmap, as milestones. The reasoning behind each piece lives in
[design.md](design.md); where work stands right now lives in [RESUME.md](../RESUME.md).

Two principles set the order:

- **Build and polish against test data first, and only then hydrate with real finances.**
  Importing real transactions commits us to the system.
- **Grow one real use case at a time, end to end.** Each milestone is elaborated when it starts,
  not before.

## How the docs are laid out

- **A milestone ahead** has its plan in `milestones/<milestone>/PLAN.md` next to this file,
  written in full when it starts (until then, its brief and what's been noted for it).
- **A milestone that's done** moves to `milestones/.archived/<milestone>/`, its plan kept as the
  record of what was built and why.
- **What's left over** (open questions, polish, follow-ups from done milestones, anything with no
  milestone of its own) is [M99: Follow-ups](milestones/m99-follow-ups/PLAN.md). Something that
  belongs to a milestone ahead goes in that milestone's plan instead.

## Ahead

Roughly in order; each is elaborated with Kael when it starts.

- [x] **Shared connections** (Kael, 2026-11-24; [its plan](milestones/shared-connections/PLAN.md)):
      SimpleFIN connections, AI keys and Amazon sign-ins are people's, shared with the books
      they're in (a connection's accounts all, new ones too, or those chosen), so one serves a
      household's book and a personal one without either seeing what isn't theirs. Built
      2026-11-24 with the headline copy change, released as `v1.9.0`, Emmer on it. Its nine
      calls await Kael's review.

- [x] **Desktop** (Kael, 2026-11-30; [its plan](milestones/.archived/desktop/PLAN.md)): an
      Electron app that runs the whole stack on one computer with no Docker: a host process
      runs the services (bundled Python, Traefik, Node), the app shows the PWA in its window,
      with a tray, Setup (the allowed users) and Settings (users, backups, restore, start at
      login). Linux (AppImage) and macOS (dmg, Apple silicon, unsigned). Spiked 2026-11-30, built
      2026-12-01, released as `v1.14.0` to `v1.14.3` (the installers); signing and auto-update
      wait for Kael's keys (M99). 2026-12-03, from Kael's first run on a Mac: the services run on
      a bundled Node there too (Electron's has no Argon2: signing up failed), and Setup makes
      the admin's account and signs the window in (step 1), then takes anyone else's email or
      Skip (step 2). Then size's easy part (Kael): the host as plain Node, Playwright on the
      bundled Node, one platform's native packages, echarts the PWA's alone; `v1.19.0`. Then
      the gateway the host's own (Traefik gone from the desktop: 64 MB off the AppImage, 77 MB
      off the running stack); the TS services in one process tried and dropped (it saves
      nothing: the `desktop-workers` branch).

- [x] **Lu, the in-app assistant** (Kael, 2026-11-28: "time to add";
      [its plan](milestones/.archived/lu/PLAN.md), with
      [an overview in pictures](milestones/.archived/lu/overview.html)): an AI assistant inside
      the app, opened from a magic circle in the corner (only with a key of yours chosen for it).
      It acts on selections (a chat's working set), shows the app's own data in the chat, knows
      the page you're on, reads files you send, and works on your books and config as you, across
      your books and never past your role. What it does is attributed ("Lu for Kael"), MCP's
      writes too. Routines, skills, memories, nightly learning, evals run by hand, and chats as
      their own AI cost bucket. Built 2026-12-01, released as `v1.15.0` (the dmg in `v1.15.1`). Its 17 calls await
      review; the evals' first real run (and baseline) waits for Kael's go-ahead.

- [x] **Budgets and goals** (Kael, 2026-11-28; [its plan](milestones/.archived/budgets-and-goals/PLAN.md)):
      funds became the one engine under budgets (spending, refilled each period) and goals
      (saving); accounts belong to funds; funds go on splits. Took over the rest of Funds B,
      split-level funds, M11's account budgets and divided accounts. Planned and decided
      2026-11-29, built 2026-11-30 (all five steps: the model end to end, Reports' Funds mode,
      New loan's Home and Escrow, divided accounts gone, Kael's book restored), released as
      `v1.12.0`. Its 16 calls await Kael's review.
  - [x] **Follow-ups** (Kael, 2026-11-30): a goal's Delete (every mention of it, marked
        dangerous, behind a confirmation), a fund page's cards spaced, and its Add… with the account search,
        held until the account shows. Released as `v1.13.0`; the
        confirmation as `v1.13.1`.

- [ ] **Remote access** (Kael, 2026-12-01: up next; [its plan](milestones/remote-access/PLAN.md)):
      an instance (the desktop app, or a server such as a Raspberry Pi at home) reached from a
      phone anywhere: directly when it can be (a WebRTC data channel, on the LAN or through the
      routers), through a relay when not (Kael runs a public one; anyone can run their own),
      switching by itself as Syncthing does. The relay is trusted to serve its loader honestly,
      not with the data: a service worker on the phone seals every request with a key per device,
      set up by scanning a QR code whose secret the relay never receives. The encryption is an
      endcap (a `remote` service on the instance, the relay's service worker on the phone): no
      service or PWA file changes, and a direct install never runs it. Planned 2026-12-01,
      revised with Kael 2026-12-02: thirteen steps in two releases (relayed, then direct), 22
      calls (Kael approved them).
  - [x] **Part one, relayed** (steps 1 to 6; Kael, 2026-12-03: "build it and publish the releases
        as you go"): the protocol, the `remote` endpoint, the relay (its own compose file), the
        e2e suite through a real relay, `luminous-money remote …`, and the desktop's Remote
        access. Released as `v1.17.0`.
  - [x] **Part two, direct** (steps 9 to 12): STUN on the relay, WebRTC data channels to the
        endpoint (node-datachannel), the connector, and switching both ways. Released as
        `v1.18.0`.
  - [ ] **The public relay on Emmer** (`relay.luminous.money`, with Kael), and Kael's runs
        (steps 8 and 13).
    - [x] **Hardened for staying public** (Kael, 2026-12-03, after a review of Emmer): a
          phone's address is the rightmost one the proxy vouches for (the first was forgeable,
          so per-address limits could be dodged), and limits on the whole relay (connections
          at once, bytes a second across every tunnel). Not released yet.

- [ ] **Funds B: Complex Fund Functionality** (Kael, 2026-11-02;
      [its plan](milestones/funds-b/PLAN.md)): everything else designed for funds, built in
      steps.
  - [x] **Step 1: shares in funds** (Kael, 2026-11-03; [built](milestones/funds-b/PLAN.md)
        2026-11-03, `v0.1.15`): a fund holds any commodity, so Kael's Fidelity accounts
        can be represented in funds. Funds read a transaction per commodity, moves take shares
        (typed in shares or dollars), the Funds pages list holdings, and an account can have a
        default fund (an IRA's is Retirement). A sale that says no fund is flagged: refused when
        typed by hand, queued in a new **Notifications** page (a bell beside the camera) when it
        came in by itself.
  - [x] **The rest:** taken over by Budgets and goals (2026-11-30), which settled budget funds,
        loans in funds (Home and Escrow), divided accounts and A's lines; what it leaves for later
        (goals' target dates, income autofilling goals, dividends following the funds that hold
        the shares) is in M99. What B's plan had ([what it takes in](milestones/funds-b/PLAN.md#the-rest-of-b)): spend and
        fill rules, groups (a house and its mortgage), loans in funds, budget funds for _why_
        money is spent, what becomes of divided accounts, and A's known gaps.
        [The design record](milestones/funds-b/design-record.md) holds the design so far, with
        an [example book](milestones/funds-b/example-book.md) and
        [71 scenarios](milestones/funds-b/scenarios.md) still to gut-check.
- [ ] **Tags, more** (after M17; Kael, 2026-10-29): tags everywhere M17 left them out. Rules
      that add tags, Capture receipt's Tags, the AI and history proposing the book's own tags.
      [Planned](milestones/tags-more/PLAN.md) 2026-10-29. **Its slice for HSA tracking is built**
      (2026-11-19: the chain, history, item history and the AI proposing tags, "Suggest tags",
      review saying where a tag came from; its decisions 3 and 7 to 11 settled by Kael). Left:
      rules' Tags, Capture receipt's Tags and schedules' save-time check, with decisions 1, 2
      and 4 to 6, which await Kael.
- [ ] **Split-level tags and funds** (Kael, 2026-11-07;
      [its plan](milestones/split-level-tags-and-funds/PLAN.md)): often only part of a
      transaction is a fund's (one item of a receipt from Emergency), and the same is true of tags
      (one item `#gift`).
  - [x] **Step 1, tags per split** (Kael, 2026-11-12: "moving tags from transaction level to
        split level"; the tags already used dropped, at his call). Built 2026-11-12: a split's
        `tags:` (`Posting.tags` in the ledger's API, ledger migration 14), Tags per split on the
        transaction page and schedules, a card's and Select mode's tags going on what the money
        was for, filters keeping a transaction with a split that has every tag, Reports counting
        only the tagged splits, and tags passed on when a split is itemized or a transfer
        paired. Eight calls to review in the plan. Released in `v0.1.27`.
  - [x] **The split editor** (Kael, 2026-11-12): with tags and memos, splits are shown as they
        are and edited one at a time in a dialog, several at once in Select mode (PLAN's Polish,
        "Kael's changes, 2026-11-12").
  - [x] **Step 2, funds per split:** built by Budgets and goals (2026-11-30): a split names its
        fund (`fund:`), and the split editor has a Fund.
- [ ] **M20: Design polish** ([its plan](milestones/m20-design-polish/PLAN.md); the first pass is
      built and released, 2026-11-14): mobile usability
      across the app, so far.
- [ ] **Scale readiness** (Kael, 2026-11-18; [assessed](milestones/scale-readiness/PLAN.md),
      not planned, not ordered): what running Luminous Money as a scalable public service
      would take. Four security fixes first (stored XSS through attachments, no security
      headers, containers trusting each other's `X-User-Id`, unbounded request bodies: all but
      the third done 2026-11-18, `v1.2.1`; the third deferred indefinitely, Kael, 2026-11-19),
      then
      the ledger's book cache and its one lock, state held in single processes, and the
      infrastructure (cells recommended over stateless replicas). Its open questions come
      first.
- [ ] **Empower (a 401(k)) over SimpleFIN** (Kael, 2026-12-04: not now: SimpleFIN gives its Roth
      and traditional sources as one account, and inferring them is unacceptable; its quarterly
      statement is reconciled by hand instead. Analyzed; see
      RESUME's 2026-12-04 entry): its rows are each one fund's dollars, named only by the
      fund (no action, shares or source), so no reader by words fits. What it would take: a
      reader by the day's shape (a paycheck's buys of every fund, two sources each; a
      quarter's fees as small sells; dividends reinvested as off-cycle buys), funds matched
      to the snapshot's symbols by name, each paycheck's buys matched to the payroll's
      401(k) splits (as transfers pair), the two sources as two linked accounts, and opening
      lots at market value (the snapshot's cost basis is 0).
- [ ] **M99: Follow-ups** ([the list](milestones/m99-follow-ups/PLAN.md)): open questions, polish,
      calls made without asking still to review, and what done milestones left over. **M18**
      (suggested recurring transactions and matching rules) is parked in its
      [Deferred](milestones/m99-follow-ups/PLAN.md#deferred) since 2026-11-14 (Kael: not sure
      it's worth doing).

## Done

Each with its plan in [milestones/.archived](milestones/.archived/).

- [x] **Before the milestones:**
  - **Foundations.**
    - The `ledger` service: a database as the system of record, Beancount as the engine, exact
      round trips, and incremental backups. Also a decades-scale benchmark.
    - Monorepo tooling: bake, the pnpm workspace, and a generated `ledger-client` with a drift
      check.
    - The Compose stack, with Traefik routing `/api/*` and `/ui/*`.
    - API and browser end-to-end suites against a throwaway stack.
  - **The ledger API:**
    - JSON writes for transactions and text writes for any directive
    - typed responses, versioned and partial edits (PATCH with `updated_at`, 409 on conflict)
    - snake_case JSON
  - **Migrations:** every table goes through `create_table` (created/updated timestamps), with a
    lint check.
  - **Accounts:**
    - Leaves hold transactions and nodes hold sub-accounts.
    - Create an account by its fully qualified name from any account picker, with autofill
      through node accounts; nodes on the way are created too.
  - **The review queue** (done for now):
    - skip, categorize, edit descriptions, confirm
    - swipe right to confirm and left to skip, with the stack sliding up
    - a detail view with a full split editor and a live balance check
    - TanStack Query underneath
  - **Demo data:** `pnpm seed`.
  - **Fava dropped:** reports will be our own.
- [x] **M1: One bank account end-to-end.** Built 2026-10-11, with [decisions to
      review](milestones/.archived/m1-one-account-e2e/PLAN.md#decisions-to-review)
      ([spec](milestones/.archived/m1-one-account-e2e/SPEC.md),
      [plan](milestones/.archived/m1-one-account-e2e/PLAN.md)).
  - the "brand new empty user" homepage
  - the add-an-account flow
  - the homepage with accounts
  - the simple account-anchored ledger view (click to see/edit details)
  - the "add transaction" flow
  - the import CSV flow (with transaction matching but not categorization yet, so an abridged
    version of the processing pipeline)
  - CSV profiling (storing the structure of each account's CSV file)
  - first-use fixes (2026-10-11): the import cutoff follows the opening balance, importing from an
    account's ledger, the add line at the top, the editor's actions pinned
  - decisions answered (2026-10-12): several file formats per account (asked about on a
    mismatch), any ledger path for a bank account, and exporting a book
- [x] **M2: Credit card account.** Much of the same as M1, plus some minor display decisions, and
      testing matching with two accounts that reflect two sides of the same transaction. Built
      2026-10-13 ([plan](milestones/.archived/m2-credit-card/PLAN.md)): starred accounts replace
      "money accounts" (no account kinds), liabilities and income display inverted, and imports that
      match transactions already in the account, every match reviewed (move, swap, undo).
- [x] **M3: Scheduled transactions.** The editor, storage, generator logic (when and how real
      transactions are created from a schedule template), and display considerations. Built
      2026-10-13 ([plan](milestones/.archived/m3-scheduled-transactions/PLAN.md)), with the answers
      to its questions: daily runs, per-split match tolerances, upcoming rows with projected
      balances, auto-confirm, book time zones, and "Not this time".
- [x] **M4: Categorization.** The categorization engine. Built 2026-10-13
      ([plan](milestones/.archived/m4-categorization/PLAN.md)): rules and history categorizers,
      external providers over our [categorizer API](categorizer-api.md), proposals in review with
      acceptance tracking, "Suggest categories", similar, "Remember", and Select mode.
- [x] **M5: Investment accounts.** Lean on what Beancount already provides. The main deliverable:
      storing non-currency holdings, with a currency representation of their value. Built 2026-10-14
      ([plan](milestones/.archived/m5-investment-accounts/PLAN.md)): holdings with cost basis and
      gains (account-scoped booking), values and staleness everywhere, prices fetched each morning
      (beanprice), trades with tax-aligned booking and split gains, revalued assets.
- [x] **M6: Multiple books.** A book switcher and a books manager (create, delete). The selected
      book is the context for everything, like switching profiles; nothing spans books. Built
      2026-10-14: book-prefixed pages, the masthead switcher, creating books (also from an
      export), deleting them (with backups carrying it), unique names, a second demo book.
- ~~**M7: Cross-book transactions.**~~ Dropped (2026-10-14): books are independent, and each
  records its own side of an event that touches two (design.md, "Books are independent").
- [x] **M8: Auth.** Account creation, log in, log out, book ownership and permissions. Built
      2026-10-15: open sign-up with no special accounts, Argon2id and breached-password checks,
      10-minute access tokens with rotating refresh, API tokens, email links (optional SMTP),
      account deletion, the operator's CLI, identities ready for OIDC.
- [x] **M9: SimpleFIN.** Bank feeds. Built 2026-10-16: connections (sealed), linking in the
      background (new, reconcile with the bank as the source of truth, start over, from a
      date), the daily sync, brokerages from holdings snapshots, "Reported …" balances, and
      `@wymp/config-simple` in auth and app.
- [x] **M10: Chart of accounts.** The account tree with collapsible nodes and aggregate
      balances; add accounts; open one to edit it, including archiving it; delete accounts (which
      needs a substitute to move their transactions to). Built 2026-10-16: the tree (one read),
      rename and move, display names, archive with a closing transfer, delete or merge into a
      substitute, protected accounts, and `app`'s references following.
- [x] **M11: Budgets.** A budget on any account, for any period: how much you're allowed to
      spend (or aim to earn or save). A node's budget can be split across the accounts under it,
      the rest its "Other"; none is higher than one above it. Shown on a Budgets page, an
      account's ledger and home, as filled lines. [Built](milestones/.archived/m11-budgets/PLAN.md)
      2026-10-17, with "Exclude from budget" on transactions and the book's week start.
- [x] **M12: Reports.** From basic to more complex: home's "Spent this month" (against the budget
      and a simulated month), cash flow, expense and income breakdowns, largest transactions, net
      worth, and account statistics, on our own `ledger-graphs` libraries with ECharts.
      [Built](milestones/.archived/m12-reports/PLAN.md) 2026-10-17, with home's recent transactions
      and a Transactions page (every account's). Statements (P&L, balance sheet) later. The
      libraries moved to
      [luminous-money/ledger-graphs](https://github.com/luminous-money/ledger-graphs) (2026-10-17),
      and the app depends on them from npm.
- [x] **M13: Sharing books with other users.** Any user can be added to a book with read, write or
      manage permissions. Every book has an owner.
      [Built](milestones/.archived/m13-sharing-books/PLAN.md) 2026-10-17: invitations by link, roles
      enforced by the ledger and `app`, leaving and removing, read-only in the PWA.
- [x] **M14: Reconciliation.** Agree an account with the bank's statement (or feed): tick off its
      transactions to the statement's balance, then keep it as a balance assertion and marks on the
      postings; bank-fed accounts checked daily, with where they went off.
      [Built](milestones/.archived/m14-reconciliation/PLAN.md) 2026-10-17: Reconcile (save for
      later, Finish once it balances, Undo), ✓ in ledgers and their filter (with Select all),
      divided accounts, bank-fed accounts reconciled automatically, imported files' balances
      checked.
- [x] **M15: Sub-accounts of linked accounts.** Split a bank-linked account's money into
      sub-accounts, e.g. the $10,000 in a PNC checking account as $5,000 of padding and $5,000 for
      general use, while the bank feed keeps it in step with the bank. Builds on M14's **divided
      accounts** (a node that's one real account, its sub-accounts dividing it): linking one to a
      bank, and where the feed's transactions land among its parts.
      [Built](milestones/.archived/m15-sub-accounts-of-linked-accounts/PLAN.md) 2026-10-18: a main
      part new money lands in, Divide for an account you already have (its link, statements and
      history kept), the parts on screen with Move money, choosing a transaction's part, and rules
      that land what they match in a part.
- [x] **M16: Receipt capture.** Take a picture of a receipt, and AI makes a transaction from it.
      [Built](milestones/.archived/m16-receipt-capture/PLAN.md) 2026-10-18: the `ai` service
      (per-book AI settings and a sealed key; Claude, and a fake for tests), Capture receipt (camera
      or upload, hints, itemizing) into review and back, attachments on any transaction, and a
      capture that always makes a transaction, read or not. Its second pass (2026-10-19): reading in
      two narrow steps (extract with Sonnet 5, categorize with Opus 5), payment cards on accounts
      naming the paying account, and categorizing by **split**: posting flags mark what's
      unconfirmed, fallbacks and item history in the chain, and review's split pickers.
- [x] **Production readiness** (before M17; Kael, 2026-10-19): ready for production, and simple to
      deploy from GitHub to a laptop or a public server: upgrades and migrations, whole-system
      backups, logs, health; releases on GitHub; admins (by email, in config) with a system page,
      and upgrades on the admin's terms. [Its
      plan](milestones/.archived/production-readiness/PLAN.md). Phase 1 built 2026-10-21: versions
      and health everywhere, the gateway image (with optional HTTPS), whole-system backups, the
      `luminous-money` command, the release workflow, [docs/deploying.md](deploying.md). Questions
      answered 2026-10-23 (host-only upgrades, GitHub as luminous-money/luminous-money,
      GPL-2.0-or-later, HTTPS kept with its certificate watched, open sign-ups). Phase 2 built
      2026-10-23: admins by email (once confirmed), the system page, update checks, `auto-upgrade`.
      Upgrades made safe to stop (2026-11-05, `v0.1.18`, after Emmer's hung): images pulled one at a
      time and before anything changes, and `upgrade` finishing one stopped after pinning.
- [x] **Chart of accounts import** (before M17; Kael, 2026-10-26): Accounts → Import, a CSV of full
      names and the fields an account can start with, every name title-cased by the one normalizer.
      [Built](milestones/.archived/chart-of-accounts-import/PLAN.md) 2026-10-26: a preview of what's
      added, already here or refused (and why), then one atomic write (`POST /accounts/batch`);
      descriptions on accounts; typing and suggestions title-case too.
- [x] **Migrate from another system** (before M17; Kael, 2026-10-26): from the setup flow or
      Accounts, until it's been done once: another system's chart and history (GnuCash first), bank
      feeds and the AI if wanted, then a reference of the history by payee for the AI, rules from
      history, and suggestions for everything uncategorized.
      [Built](milestones/.archived/migrate-from-another-system/PLAN.md) 2026-10-26, with
      descriptions going to the AI and a fix: making an account in a transaction's picker no longer
      submits the transaction too.
- [x] **M17: Transaction tagging.** Tag transactions with one or more tags. Remove tags. Per-
      transaction or via bulk actions. Filter reports by one or more tags (AND for now).
      [Built](milestones/.archived/m17-transaction-tagging/PLAN.md) 2026-10-29: Beancount's `#tag`s,
      a Tags field on a transaction's page, Add tag… and Remove tag… in Select mode, tags on rows, a
      tag filter on ledgers, Transactions and Reports (whose breakdown gains All time). Tags
      moved to splits on 2026-11-12 (split-level tags, step 1).
- [x] **Funds A: Basic Funds** (Kael, 2026-11-02): what money is _for_, as a ledger of its
      own beside the accounts (where it is), with no rules: a fund fills or drains only when a
      transaction says so ("for Emergency", "from Emergency"), or by a move between funds.
      Funds hold dollars; Unallocated is net worth less every fund.
      [Built](milestones/.archived/funds-a/PLAN.md) 2026-11-02 (`v0.1.13`): a Funds section on a
      transaction's page, New transaction and schedules, a fund on review cards, Select mode's
      Fund…, a rule's fund, chips on rows, the Funds page, each fund's page, Move money and a
      home card.
- [x] **Loans** (Kael, 2026-10-30; planned with Kael and built 2026-11-05: [its
      plan](milestones/.archived/loans/PLAN.md)): big loans managed from an amortization table
      (worked out, a CSV, or a PDF read by the AI), with dated changes, history when one's already
      under way, and escrow dovetailing with schedules; and their payments seen as monthly spending.
      In funds, a loan is grouped (Funds B's open question 4), which is the rest of Funds B.
  - [x] **Step 1: loans** ([built](milestones/.archived/loans/PLAN.md#step-1-as-built-2026-11-05)
        2026-11-05): principal, interest and others (escrow, PMI) from dated versions; the books
        win and the table is where they start; the payment an M3 schedule the loan keeps; from
        the start (backfilled, Opening Balances before the paying account's books), from today,
        or already in the books; extra payments, the lender's statement, a new table; escrow's
        schedules linked from the loan.
  - [x] **Step 2: outflows** (Kael, 2026-11-05;
        [built](milestones/.archived/loans/PLAN.md#step-2-as-built-2026-11-05) 2026-11-05): an asset
        or liability can count as spending (what's paid into it, as an expense account), with the
        expenses paid out of it masked; budgets, home and Reports count outflows (the ledger's
        lens), and Reports switches to Expenses, the traditional P&L view.
  - [x] **Its decisions reviewed** (Kael, 2026-11-05; `v0.1.18`): all 21 kept but number 6, so
        a matched payment's different amount now goes to escrow (principal, without escrow).
  - [x] **Step 3: setting a loan up as a questionnaire** (Kael, 2026-11-06; [planned with
        Kael](milestones/.archived/loans/PLAN.md#step-3-setting-a-loan-up-a-questionnaire) and
        [built](milestones/.archived/loans/PLAN.md#step-3-as-built-2026-11-06) 2026-11-06, released
        as `v0.1.19`): New loan becomes a step-by-step questionnaire (what it's for, terms, extras,
        history, payment, then a confirmation page showing where the money flows) that creates
        nothing until Confirm. Default accounts are named from what the loan is for; the CSV and PDF
        imports and "already in the books" leave the UI; due dates no longer show a month early.
  - [x] **Backfilled payments carry escrow** (Kael, 2026-11-06): a payment due before the paying
        account's books begin is the whole payment (escrow, PMI and the rest), still from
        Opening Balances, rather than principal and interest only (the plan's decision 7, changed);
        and New loan stages escrow's bills before setting escrow's balance, so one already paid
        counts.
- [x] **Amazon orders** (Kael, 2026-11-06; [planned with
      Kael](milestones/.archived/amazon-orders/PLAN.md) and built 2026-11-06 to 2026-11-07,
      `v0.1.20` to `v0.1.24`): Amazon's charges pulled in with the items behind each, matched to the
      bank's and cards' rows by date and amount, and read into them as splits the categorize chain
      places (item history, then the AI). The server logs in to Amazon as Kael (his choice), through
      one shop-agnostic orders API in `app`.
  - [x] **Step 1: the spike** (2026-11-06, `v0.1.20`): the `shops` service logs in to Amazon
        and reads charges and their orders; the PWA's Amazon page sets it up, syncs, and shows
        what it read. Nothing written to the books. For Kael to try on Emmer. **`v0.1.21`**:
        a challenged home page is passed over (Kael's first sync timed out on it), and which
        charges are the book's is chosen by card. **`v0.1.22`: proven on Emmer**: the sign-in
        is done in a browser (and Amazon's "I am human" box ticked); a sync read 112 charges
        and their 92 orders.
  - [x] **Step 2: orders in `app`** (2026-11-07): each charge itemized into the book as a
        receipt (Kael): the card's account, the bank's copy or one made for it, back in review;
        tests for both services.
  - [x] **Step 3: the connection** (2026-11-07): the morning sync (09:00, after the bank
        feeds), and "Amazon wants you to log in again" in Notifications. **`v0.1.24`**
        (Kael): after the first, a sync reads back 15 days before the last; refunds name
        their items when the order says.
  - **Left over,** in [M99](milestones/m99-follow-ups/PLAN.md): an Assign button for a waiting
    charge; the book's own cards as the default; receipts by email, other shops, Jess's
    Amazon; its calls made without asking, to review.
- [x] **Brokerage activity** (Kael, 2026-11-07; [the
      plan](milestones/.archived/brokerage-activity/PLAN.md), `v0.1.26`): each brokerage row read by
      its description (Fidelity first): sweeps left out, dividends confirmed to a per-link income
      account, trades booked with their shares, transfers of assets as shares; the snapshot settles
      what's left; a linked history opens positions as they were; "Read again" is the cleanup, run
      on Kael's three Fidelity links on Emmer (2026-11-07): each matches the bank, in cash and in
      every position's shares.
- [x] **M19: AI categorization.** Users set up an AI provider (one of those supported, with
      their API key) and standing instructions for categorizing, e.g. "I like highly detailed,
      deeply nested expense accounts. Accounts should always say WHAT, not WHY (tags say why, if
      anything)". A new bulk action in review: "Categorize with AI". **Built within M16**
      (2026-10-18 and its second pass, 2026-10-19; found unchecked here 2026-10-26): the book's
      AI page (Claude, its key sealed, guidance, account creation and how eagerly), the AI
      categorizer at the end of the chain, and Select mode's Suggest categories asking it (the
      bulk action), live since the first release. The migration's reference (2026-10-26) gives
      it the book's history by payee. Still open: whether imports and bank feeds ask the AI by
      themselves (they don't; [M99](milestones/m99-follow-ups/PLAN.md#open-questions)'s open
      questions).

- [x] **MCP Server** (Kael, 2026-11-14; planned with Kael 2026-11-17 and 18, built 2026-11-18:
      [its plan](milestones/.archived/mcp-server/PLAN.md), `v1.2.0`): an AI assistant (Claude,
      or any MCP client) works with a book as the user. A service in the stack (`/api/mcp/v1`),
      OAuth from the start (`auth` the authorization server; the PWA's consent; Connected apps),
      93 tools named `read_`/`write_`/`delete_`, and twelve skills loaded with `load_skill`,
      each tool refusing until its domain's is. **Left over:** uploads (sending a receipt or a
      file through MCP), in [M99](milestones/m99-follow-ups/PLAN.md). Tried with a real client
      (Kael, 2026-11-19, Claude on the phone: "worked great"); nothing turned up to fix.
- [x] **HSA tracking** (Kael, 2026-11-07; his answers and the plan 2026-11-19, built the same day:
      [its plan](milestones/.archived/hsa-tracking/PLAN.md), `v1.3.0`): every split that
      pays for something an HSA or FSA can pay for gets `#hsa-fsa-eligible`. Amazon's "FSA or HSA
      eligible" mark (read from Kael's real orders on Emmer) tags an item outright, and its orders
      kept before are read again once; history, item history and the AI propose it for the rest
      (Tags, more's slice: proposals carrying tags, every proposal's tags counting, "Suggest
      tags"), and review says where a tag came from. **Documentation** (Kael, 2026-11-20,
      `v1.4.0`): an eligible Amazon charge gets its order's invoice attached (a PDF `shops`
      prints from Amazon's), and eligible spending without a file shows as needing a receipt
      (worked out, not stored: the journal's `attached`, a Receipt filter, a note in review).
      **Left over:** recording a payback, a mixed charge's tax, an in-app search of past
      spending, every charge's invoice, and its 7 calls to review, in
      [M99](milestones/m99-follow-ups/PLAN.md).

### Polish, built

Smaller improvements picked up between milestones. Those still open are in
[M99](milestones/m99-follow-ups/PLAN.md#polish).

- [x] **Bulk actions** (2026-10-23): one Actions menu in Select mode everywhere (Confirm,
      Categorize as…, Suggest categories with the book's AI).
- [x] **Delete an account with its transactions** (2026-10-23), after a red notice of every
      other account that changes.
- [x] **Receipts meet the bank's copy** (2026-10-24): a capture reads itself into a clear
      match already in the paying account (5 days either side), and **Read receipt** on a
      transaction's page reads one it holds into it; either goes back to review.
- [x] **HEIC on the server** (2026-10-24): every image is kept as browsers show it (an
      iPhone's HEIC becomes a JPEG), for receipts and attachments alike.
- [x] **Suggest categories only in Select mode** (2026-10-24), where it asks the book's AI.
- [x] **A private instance** (2026-10-24): `LUMINOUS_MONEY_SERVICE_MODE=private` lets only
      `LUMINOUS_MONEY_ALLOWED_EMAILS` sign up, and the login page says it's private once they all
      have accounts.
- [x] **What the AI costs** (2026-10-26): every call logged with its estimated cost, each
      operation's shown after it runs (Suggest categories, a receipt, a migration's
      suggestions), and the month so far on the AI page.
- [x] **Bank feeds on demand** (2026-10-24): `LUMINOUS_MONEY_SIMPLEFIN_MODE=on-demand` stops the
      morning sync (only Sync now), for the dev stack.
- [x] **Review newest first** (2026-10-17), the latest entered of a day first too.
- [x] **Pair transfers in review** (2026-10-17): money out of one account and the same into
      another within 7 days, both imported, become one transfer, with "Reject" to restore the
      two.
  - [x] **A side already categorized as the transfer pairs too** (2026-12-04): history
        stages a card payment's bank side as going to the card, which pairing passed over.
- [x] **Delete a transaction from its page** (Kael, 2026-11-06), asking first.
- [x] **Kael's nits, 2026-11-07** (`v0.1.25`):
  - **Review:** Back or Confirm on a transaction opened from the queue comes back to the same
    place (it was the top, or with skipped ones the bottom); an account picker opens with the
    chosen account's name to edit into a new one (Tab fills in the highlighted one); the fund
    choice is quieter and as wide as the card; tags on each card; a search (payee,
    description, items) and a filter by accounts (any of them, and tags), which Back keeps.
  - **Transactions:** the same search, and a filter by accounts beside reconciliation and tags
    (the ledger's `/journal` takes `q` and `account`).
  - **Bank connections:** each connection is "SimpleFIN" and its id's first 8 characters, with
    a rule between its accounts.
  - **Home:** funds are starred (★ on a fund's page; a new fund is starred for whoever made
    it), and home's Funds card lists only those, its heading inside it, and only when there
    are any; "+ Add an account" is a short rule. The spending chart was checked against the
    live book: it reads real data (see RESUME).
- [x] **Go to a date in an account's ledger:** a partial view from that date back, loading
      newer pages above ("Load more") and older ones as you scroll.
- [x] **Kael's changes, 2026-11-12** (`v0.1.27`):
  - **The split editor:** a transaction's (and a schedule's) splits are shown as they are (memo
    and tags, then account and amount), each opened in a dialog with its memo (now editable),
    account, amount, tags and tolerance; "+ Add split" opens a blank one. A long press or a
    modifier click starts Select mode for splits (Add tag…, Delete). No fund per split yet
    (split-level tags and funds' step 2).
  - **Bank feed errors where they're about:** one bank's login showed on every linked account;
    now an account's page shows only an error naming it, and the rest (the Bridge's plain
    strings) are the connection's: on its card and in the bell, dismissable per person (the
    first notification that can be).
  - **Confirmed stays confirmed:** a bank row matched to a transaction already confirmed (a
    receipt, typed by hand) is final at once, out of review.
  - **Where a price came from:** a bank feed's prices said "entered by hand"; each price now
    keeps its source (bank, fetched, by hand) and Commodities says it.
- [x] **"Repeat…" doesn't copy where a transaction came from** (2026-11-13): a schedule made
      from a bank row carried its import ID into every occurrence; the template now keeps only
      the transaction's `budget` choice (`fromTransaction` in `ScheduleEditor.tsx`).
- [x] **Kael's changes, 2026-11-14:**
  - **An opening is never spending:** what escrow held when a loan came into the books counted
    as that month's spending under Outflows. Balances stated (opening balances, a loan's
    "Borrowed" or "What's owed", "What escrow holds") are marked `opening: TRUE`, and the lens
    leaves them be (ledger migration 15).
  - **"Counted as spending here":** an expense account that a loan or escrow counts as shows
    what's counted there (this month, the 6-month average) and links to it, rather than only
    its balance of $0.
  - **The breakdown's transactions:** Reports' breakdown lists every transaction under where
    it is, in a small scrolling window, as Transactions lists them; the drill is in the
    address.
  - **Leave out what's excluded from budgets** (Reports, `?budgeted=only`): cash flow, the
    breakdown and its transactions, and the largest without what `budget: FALSE` keeps out of
    budgets. Off by default.
  - **A tag filter lists its tags on focus,** narrows as you type, and says when nothing
    matches (Reports, ledgers).
- [x] **Errors, loading, connection and new versions** (Kael's design pass, 2026-11-14;
      design.md has the decisions): every refusal says what it means, a stale edit's 409 is
      told from the others (`code: "stale"`); a spinner wherever something loads, and review's
      cards come in at once; offline and an unanswering server said at the top; a new version
      reloads itself when nobody's working, else a banner asks. Review shows the book's name,
      not its ID, and "‹ Home" back.
- [x] **The design pass** (M20, 2026-11-14, `v0.1.31`): Geist, depth and buttons, the grouped
      menu (a sidebar on wide screens), (i) notes, More for funds, ⋯ for occasional actions,
      Bank connections by bank, breadcrumbs for Back, one-row list headers with filter pills,
      subaccounts on a node's page, find on page. [M20's plan](milestones/m20-design-polish/PLAN.md)
      has the list.
- [x] **Starred budgets on home, and Kael's nits** (2026-11-15, `v0.1.32`; design.md has the
      decisions): ☆ a budget on the Budgets page (a new one is starred for whoever set it) and
      it's on home in a Budgets card, as starred funds are; none starred, no card. An account's
      "+ Add transaction" is a quiet link under its search, its ⋮ beside its name; a long
      account in a picker loses its start, not its leaf, and review's splits stay on the card.
- [x] **Reload takes a new version in** (Kael, 2026-11-16, `v1.0.0`; design.md has the decision): the
      banner's Reload did nothing in a page no service worker controlled; it now waits for the
      new worker to be active, then reloads, whatever happens.
- [x] **Kael's nits, 2026-11-16** (`v1.0.0`; design.md has the decisions): an itemized transaction's
      splits stay picks in review, memo and all, after one's placed; a long memo wraps on the
      transaction's page. The site's headline, lede and loans title are Kael's new words.
- [x] **Journal amounts, Share page, budgets higher on home** (Kael, 2026-11-17, `v1.1.0`;
      design.md has the decisions): a row in Transactions (and home's recent ones) shows what left the
      accounts money is held in, so a discount or coupon split no longer adds to a charge; the
      installed app's menu shares or copies the page's address; starred budgets are under the
      month's spending, above recent transactions.
- [x] **The site and its demo video** (Kael, 2026-11-14; design.md has the decisions): a landing
      page on GitHub Pages (https://luminous-money.github.io/luminous-money/) with an 83-second
      video of the features, both made from nine Stageshow scenes in the app's look
      ([site/README.md](../site/README.md)).
- [x] **Bulk actions in one request, Edit tags…, toasts, a bar that stays** (Kael, 2026-11-22,
      `v1.6.0`; design.md has the decisions): every Select mode action is one request and one
      write (`POST …/transactions/bulk`), not two requests per transaction; Add tag… and Remove
      tag… are one Edit tags… checklist with `–` for a tag on only some; what an action is doing,
      then did, is a toast; and the bar stays at the top of review, and of every list, while
      selecting.
- [x] **The breakdown over 3 to 12 months, as a donut or bars; its splits; budgets open it**
      (Kael, 2026-11-23, `v1.7.0`; design.md has the decisions): Show is This month or 3, 6, 9
      or 12 months; Pie or Bars (a bar a month, stacked by category: ledger-graphs 0.1.3's
      `byMonth` and `BreakdownBarsChart`); the transactions under it are the splits there, each
      with its own amount, read through the outflows lens as the report is; and a starred budget
      on home opens Reports drilled into its account.
- [x] **The breakdown over any range of months; tapping a bar narrows to it; its controls**
      (Kael, 2026-11-23, `v1.8.0`; design.md has the decisions): its months are a range picked
      from a year of months (any years, stopping at today, today's month counted as the part
      gone), "Jun 2026 – Nov 2026" or "Nov 2026"; a tap on a bar narrows to its month, and at one
      month opens the category tapped; Expenses or Income, then the months beside Pie or Bars,
      then Level across; tags average like the rest. ledger-graphs is 1.0.0.
- [x] **The site and video brought up to date, and a skill for it** (Kael, 2026-11-24;
      design.md's "The site and its demo video"): a tenth scene, "Your books, in Claude" (the MCP
      server), and the copy for everything since 2026-11-15 (HSA and FSA tagging, shared
      connections, the breakdown's months, bulk tagging, starred budgets); the video recorded
      again (95 seconds, the current intro card and loans title). How to do it next time is
      `.agents/skills/update-marketing/SKILL.md`, with `site/scripts/since-published.sh`
      saying what changed since the page and the video were each published.
- [x] **Save or cancel a new receipt's transaction** (Kael, 2026-11-25): the review card a
      capture lands on is Cancel (deletes it and its receipt, asking first), Split… or Open,
      Save (keeps it unconfirmed) and Confirm, still the primary. A receipt read into the bank's
      copy keeps Skip.
- [x] **Share a photo to the installed app as a receipt** (Kael, 2026-11-25; design.md has
      the decisions): the manifest's share target, the service worker keeping the file, and
      Capture receipt opening with it and a Book choice. Android only, installed from Chrome,
      Edge or Samsung Internet (not Brave).
- [x] **A budget's target** (Kael, 2026-11-28; design.md's "Budgets (M11)"): a spending budget
      can have an optional target, a marker short of the whole amount (the Baby budget's $1,000
      with $600 to spend and the rest to save). It's a tick on the bar and where the bar turns
      amber; without one, budgets are as before. It came out of the budgets-and-funds question,
      which is still open ([Funds B](milestones/funds-b/PLAN.md#the-rest-of-b), "Budget funds").
- [x] **A schedule's occurrence takes in the bank's row that came first, and Merge** (Kael,
      2026-12-01; design.md's "Merging"): paid on the 27th, the payroll occurrence due on the
      30th sat beside it. The generator now runs the matcher for each occurrence against the
      bank rows that came in before it: an unconfirmed one is merged into it, a confirmed one
      stands for it. Select mode's **Merge** (and `write_merge_transactions`) does the same by
      hand: the one that didn't come from an import stays, at the bank's date and amount, and
      the bank's rows hold it.
- [x] **The site, the video and the README brought up to date** (Kael, 2026-12-04; design.md's
      "The site and its demo video"): two new scenes, "Lu, right in the app" and "On your
      computer, and your phone" (the desktop app pairing a phone through the relay); the funds
      scene reworked on the Goals page (budgets and goals); the server's scene retitled "Or run it
      as a server"; Get started as the two ways to run it; the copy since 2026-11-24 (Merge,
      shared receipts, budgets and goals); the outro with both ways; the README's opening, "What
      it does", "Run it" (the desktop app and a server) and layout.
- [x] **Review's count in the menu** (Kael, 2026-12-04; design.md's "Navigation is grouped and
      shared"): a red badge on the menu's Review with how many wait there (99+ past 99).
- [x] **Bank connections: Linked and Unlinked** (Kael, 2026-12-04; design.md's "Bank feeds:
      SimpleFIN"): linked accounts folded under Linked, the rest open under Unlinked; one
      linked in another book not shown.
- [x] **The breakdown's transactions in its months; no Level** (Kael, 2026-12-04; design.md's
      "Its controls" and "The breakdown's transactions").
- [x] **Amazon: a re-dated charge at the read's edge isn't itemized again** (Kael, 2026-12-05;
      design.md's "A charge Amazon dates anew is the same charge").
- [x] **A budget's period end: to a fund, or rolled over and topped up or added to** (Kael,
      2026-12-05; design.md's "A period's end, chosen").
- [x] **Cash flow as money in and out of the cashflow accounts** (Kael, 2026-12-04/05;
      design.md's "Cash flow is money in and out of the cashflow accounts"): a cashflow account
      setting on each asset or liability, In and Out, the lens and goals moved to the
      breakdown; released as `v1.23.0`, and Kael's books' cashflow accounts set.
- [x] **A brokerage's dividends account with sub-accounts asks for a choice** (Kael's sync,
      2026-12-05; design.md, beside "Dividends go to one income account per brokerage link"):
      a 422 saying where to choose, not a 500, and one link's problem doesn't stop the rest.
- [x] **The breakdown says it's loading while a change loads** (Kael, 2026-12-05; design.md's
      "A change to the breakdown says it's loading").
- [x] **The site's titles say what each feature is** (Kael, 2026-12-05; design.md's "The
      pitch"; the `update-marketing` skill's Voice).
- [x] **The breakdown as Cash flow or Actual** (Kael, 2026-12-05; design.md's "The breakdown as
      Cash flow or Actual"): the cash flow card's In and Out by category, or the books as booked.
- [x] **Goals aren't covered; overspending one is told** (Kael, 2026-12-14; design.md's "Goals
      aren't covered; a goal worth less than nothing is overspent"): only budgets are covered by
      Unallocated (and goals for what they spent before they were created); a goal's dollars go
      below zero quietly while its shares are worth more; a transaction or move leaving it worth
      less than nothing that day is a notification, with Move money in….
- [x] **The AI page: Lu on or off; one Costs** (Kael, 2026-12-15; design.md's "The AI page: Lu
      on or off; one Costs"): "Lu" with an Enabled toggle (off and disabled without a key; its
      model and limit shown while on), and Costs at the bottom, the book's and Lu's together,
      chats counted per chat.
- [x] **Leaving out of the breakdown** (Kael, 2026-12-15; design.md's "Leaving out of the
      breakdown"): Cmd- or Ctrl-click (a long press on a phone) a category, Other or a
      transaction to break the rest down without it; Other's tap pages 6 more; a Leave out list
      above the chart; each level's choices in the address, kept by its breadcrumb; the
      window's transactions are links. ledger-graphs 1.1.0 and 1.2.0 for the charts' keys.
- [x] **A month chosen in cash flow; Leave out as a dropdown** (Kael, 2026-12-17; design.md's
      "A month chosen in cash flow" and "Leaving out of the breakdown"): a month tapped dims the
      others, the totals are its own, and the breakdown is that month's, set back otherwise;
      Leave out is a dropdown, each transaction left out a line a tap brings back.
- [x] **Reports read faster** (Kael, 2026-12-15; design.md's "What reports read, kept per book
      version"): measured, the SQL was already indexed and a small part; `compact`'s fund
      reading and the account tree kept per book version, net worth's prices in one call.
- [x] **Covers, a queue of their own** (Kael, 2027-01-01; design.md's "Covers are a queue of
      their own"): the Covers page confirms Unallocated's covers or takes them from another fund,
      and shows and changes past ones; one notification while any waits.
- [x] **Notifications are independent** (Kael, 2027-01-01): each card dismisses on its own, with
      a spinner, several at once.
- [x] **Enter is a new line to Lu** (Kael, 2027-01-01): Ctrl+Enter or ⌘+Enter sends, as Send says
      on a desktop.

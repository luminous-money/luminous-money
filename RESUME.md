Where We Left Off
==================================================================================================

_Updated 2027-01-01._ Keep this current: every finalized change set updates it (see
[CLAUDE.md](CLAUDE.md)).

## Latest (2027-01-01): Covers, a queue of their own; independent notifications; Enter to Lu

Three asks of Kael's:

- **Covers** (design.md, "Covers are a queue of their own"): a page beside Budgets and Goals
  (`pages/Covers.tsx`, `/books/:book/covers`, its count in the menu): those to confirm (Confirm,
  Confirm all, Take it from…), then every past one, its moves changed or deleted there. One
  notification (`kind: "covers"`) while any waits, in place of one each. The ledger's
  `/funds/covers` gives `short`, `unallocated` and the `moves` that took its place, worked out
  (`Covering` in `fundbook.py`), so covers replaced long ago are there too. `app` keeps what's
  confirmed (`server/covers.ts`, migration 34: dismissed ones come over as confirmed, and ones
  over 45 days old don't wait); `GET …/covers`, `PUT …/covers/confirmed`. Tools: `read_covers`
  (through `app` now) and `write_confirm_covers`.
- **Notifications** each dismiss on their own, several at once, a spinner in the button
  (`BusyButton` in `components/Loading.tsx`).
- **Lu:** Enter is a new line; Ctrl+Enter or ⌘+Enter sends, said on the button on a desktop.
- **Tests:** ledger `test_budgets.py` (covers by moves, in part, deleted; not where nothing was
  short); app `covers.test.ts` (what waits, the notification, migration 34); e2e
  `budgets-and-goals.test.ts`; browser `budgets.spec.ts` (the page end to end; dismissals
  answered out of order), `lu.spec.ts` (the keys). `migrate.spec.ts` expected
  dates without a year, which the new year broke: either now passes. `m16.spec.ts`'s failing batch
  failed 1 run in 20 (`fails-<uuid>` read as "fails-1" when the ID began with a lone 0 or 1):
  renamed. `remote.spec.ts`'s removed device could go to the loader before the test's own
  reload, cutting it off: allowed. `pnpm test` passed; the
  e2e suites passed whole: API 124, browser 182 (in three shards, each on its own stack, which
  took under 2 minutes with none of the known flakes), and the command.
- **`v1.30.0` is released:** CI on `d52d0c1` passed, and the Release workflow (the
  images, the command, the AppImage; the dmg on a retry, as no macOS runner was free at first).
  Emmer takes it nightly.

**Next:** once Emmer has `v1.30.0` (nightly), Kael looks over the covers waiting in the live
books. Then, as before, Attach invoice on the transaction that started it, a photo at High, and
Special Home Maintenance and Repair.

## Before that (2026-12-24): the bare origin's redirect keeps HTTPS

Another agent reported that `https://luminous.money` redirected to plain `http://luminous.money/ui/`,
and Emmer's port 80 is closed, so a first visit (before HSTS) could time out. It was the
gateway, not `app`: Traefik's `redirectRegex` (`to-ui`, `deploy/gateway/routes.yml`) wrote a
URL with the scheme of its own connection, which is HTTP from nginx. It now redirects to the
path `/ui/`, as `app`'s own redirects already did (design.md, "Redirects name a path, never a
URL"). `routing.test.ts` now requires a `Location` of exactly `/ui/`. Checked against the built
gateway with `X-Forwarded-Proto: https`: `302 /ui/`. The desktop app's gateway reads the same
routes, so its test expects `/ui/` too. `pnpm test` passed; `pnpm e2e`: API and the command
passed, browser 177 of 180 (the known "going to a date", brokerage, and m16's "several receipts
at once"; brokerage and m16 then passed 14 of 14 on the same stack).

**Released in `v1.30.0`**, with the change above.

## Before that (2026-12-21): Attach invoice on demand; a two-week Amazon sweep; regex rules; an order's link; View the rule; sharper photos; Attach one on the card

Kael's asks from the live book (an Amazon order with an eligible medicine, in review with no
invoice; and rules), then their push on the first build:

- **Why it had no invoice:** Amazon didn't mark the medicine FSA or HSA eligible (the order was
  "Arriving tomorrow"; every earlier eligible one was marked), so `shops` kept none; the tag was
  the categorizers'. A first build had `shops` ask `app` at each sync which invoices it wanted;
  Kael preferred on demand, `shops` never calling `app` (design.md, "An invoice on demand where
  the book says eligible and Amazon didn't"). **Attach invoice** (`components/InvoiceButton.tsx`)
  is on the review card ("without a receipt", as soon as the tag's added there) and the
  transaction page, for one from an Amazon order (`amazonOrders`) with an eligible split and no
  file. It's a background job in `app` (`server/invoices.ts`; `POST
…/transactions/:id/invoice`, `GET …/invoice-fetches`; app migration 32's `invoice_fetch`):
  "Fetching invoice…" across a reload, resumed after a restart, the error shown and the button
  back if it fails. `app` calls `shops`' new `POST …/amazon/orders/:number/invoice`
  (`fetch_invoice`: the kept one, else logged in under the sign-in's lock, read, printed, kept;
  `logged_in` lifted out of `sync`). Kael can use it on that transaction once Emmer has this.
- **A two-week daily sweep** (design.md, "It reads gently"): `BACK_READ_DAYS` 15 → 14 (still from
  the last sync, so missed days aren't lost); including or excluding a card no longer clears
  `read_back_to` (that's what reached back months on 2026-12-18); a new sign-in or a changed
  `sync_from` still does. The two re-dated duplicates were within the short
  window, so this doesn't touch `redated`.
- **An order's link:** the transaction had its `order-url:` all along, but no page showed it.
  `OrderNote` (beside `ReceiptNote`) says "Order: Amazon 112-…", linked, on the review card and
  the transaction page.
- **View the rule:** a rule's proposal keeps its rule (`proposal.rule_id`, app migration 31;
  `ProposalSummary.rule_id`, only while the rule exists); a review card whose category is still
  the rule's says "View the rule" (its editor) in place of "Remember as a rule…".
- **Rules match the payee and the description, with regular expressions** (design.md, the
  `rules` categorizer): Kael found "Has the payee key" confusing (it was the *description* made
  plain, `payeeKey`), so it's gone: "Its payee is" (the bank's payee, whole) and "Its description
  contains" (anywhere), each with "Interpret … as a regular expression" (`payee_regex`,
  `contains_regex`; `textMatches`, `patternProblem`, `keyPattern` in `shared/rules.ts`). App
  migration 33 turned each live rule's key into a description pattern of its words
  (all but one of the live rules). "Remember as a rule…" fills in the payee, or with none the
  description's words as a pattern; the rule's own payee is "Give it the payee". The tools' rule
  schema and the review skill say so.
- **Sharper photos** (design.md, "A photo is the camera's most"): the camera asked for no
  resolution, so browsers gave 640×480 video and a photo was a frame of it. Now it asks for the
  camera's most, takes a still (`ImageCapture`) where it can, and shrinks to the **Photo size**
  chosen over the live view: High (4,000 px, the default) or Standard (2,000), kept per device.
  The server (`images.ts`) keeps up to 4,000 px, stepping down to 3,000 and 2,000 only to stay
  under 5 MB.
- **Attach one on the card** (Kael: the tap "enters the transaction editor without triggering
  the action"): it wasn't the card. "Attach one" on an HSA card's "without a receipt" note was a
  link to the transaction's page. It's now `AddAttachment` with a label (Open camera or Upload),
  attaching from the card (`useAttach` refreshes the queue too); the camera is portalled to
  `body` with its pointer events stopped, so the swiped card neither holds nor drags it.
- **A rule needs a real condition:** `specificity` counted a left-out `payee` (`undefined`) as a
  condition, so a rule sent with no conditions but no `payee` field was saved, matching
  everything (the API suite's old `key` bodies found it). Fixed and tested.
- **Fidelity (no code):** reviewed a fund's long-term capital gain distribution and its
  reinvestment (2026-12-17) for Kael; both right. Kael categorized the gain.
- **Tests:** shops `test_logins.py` (an invoice on demand: kept, a writer's, the book's own
  orders; cards don't reset the window), `test_lines.py` (two weeks); app `invoices.test.ts`
  (fetching then attached and gone, failed with why then tried again, a restart), `categorize.test.ts`
  (a rule's proposal names it, until it's deleted; regular expressions and literal text;
  migration 33; a left-out payee isn't a condition), `images.test.ts` (4,000 px kept; stepped down to fit 5 MB);
  browser `m4.spec.ts` (View the rule; a regex rule), `camera.spec.ts` (Chromium's fake
  camera, a canvas's stream faked in, since the stack's origin isn't a secure one and
  Chromium's flags didn't make it one: asked for 4096×3072, kept 3,000 px; Standard chosen,
  kept across a reload, 2,000), API tests' rule bodies (`payee`, not `key`),
  `hsa.spec.ts` (the order's link; Attach one uploads from the card, which stays in review;
  tagged in review, Attach invoice there: "Fetching invoice…"
  across a reload, then the real failure, as the stack runs no `shops`). `pnpm test` passed; `pnpm e2e`:
  API and the command passed, browser 178 of 180: the known "going to a date", and brokerage
  under load (it, camera, hsa and m4 then passed 14 of 14 alone).
- **`v1.29.0` is released:** CI on `feb8738` passed, and the Release workflow passed whole:
  the images, the command, the AppImage and the dmg. Emmer takes it nightly.

**Next:** once Emmer has `v1.29.0`, Kael tries Attach invoice on the transaction that started
it, and a photo at High. Then, as
before, Special Home Maintenance and Repair.

## Before that (2026-12-18): receipt capture as a batch with a prompt, through a queue

Kael's asks for capture, then their corrections to the first build ("we're doing too much with
the reader"); built on top of the new-card change below, both released together as `v1.28.0`.

- **It doesn't wait** (design.md, "Capture is a batch with a prompt, and it doesn't wait"):
  Send goes back where capture was opened from, with a toast ("Receipt received… it'll be in
  Review when it's ready").
- **A batch, one prompt:** the camera stays live, each photo or upload (up to 10, 18 MB in all)
  joins a numbered strip of thumbnails; a thumbnail opens full size (× top left back, red trash
  top right removes it). The form's inputs (itemize, account, what you know) are gone: one
  optional Prompt, for the **categorizer only** (`instructions`, with `from`: which receipt
  and file each is), which then goes AI first, is told it beats history, and may **remake** a
  transaction as told (`transactions` on its proposal: the chain checks and applies them). The
  share target takes several files too. Itemizing is the book's setting.
- **The reader** (design.md, "The reader finds every receipt, a file at a time in one
  conversation"): no prompt, no accounts; `extract` is one file a step, in the conversation of
  the earlier files and what each said (cached), answering the receipts the file begins or
  carries on (`continues`), so several in a photo and one across photos (an invoice's pages)
  both work. Its one other change: a list of payments with amounts, since the old reader
  reported one card for a split tender.
- **Split tender** (design.md, "Split tender is the payments; the categorizer does the rest"):
  a posting per payment, on its card's account or `Assets:Unknown`, memo the card. No logic
  for what a split means; with a prompt, the categorizer decides. **Each payment is matched to
  its own bank copy**: the first is read into, the others merged into it (rows relinked,
  `relink` from merge.ts); bank rows arriving later match by their account's part (tested).
- **The receipt queue** (design.md, "The receipt queue"; `server/receipt-queue.ts`, migration
  30's `receipt_batch` and `receipt_batch_file`): every batch kept until made; files read in
  order, each answer kept; nothing written until all are read; one change, then attachments
  counted; a failure retried once at once, then `failed` in the sender's bell with Try again
  (from where it stopped) and Discard. Restarts resume queued batches. The capture route waits
  without `Prefer: respond-async` (Lu), 502 with the batch's ID on failure; `POST
…/receipts/batches/:id/retry`, `DELETE …/receipts/batches/:id`.
- The fake provider reads by file name ("two", "split", "continued", "blank", "fails-N",
  "fails"), and remakes a transaction told "only". Lu's `write_capture_receipt` takes `files`
  and `prompt`. A zero amount reads "Paid from".
- **Tests:** ai `api.test.ts` (steps, the conversation, checking, remade transactions); app
  `receipts.test.ts` (through the queue: a file at a time, failure and resume, categorizing
  failure, restart and discard, split tender drafts, remade by the AI, each payment's bank
  copy, a later bank row), `notifications.test.ts`; e2e m16 (the queue's failure, retry and
  discard; a batch carried across files; remade); browser m16 (several at once carried on and
  remade; a failed batch tried again and discarded), `share.spec.ts`. `pnpm test` passed; `pnpm e2e`: API and the command passed, browser 175 of
  177: the known "going to a date", and brokerage's link preview (a timeout; then brokerage,
  m16 and m17 passed 3 of 3 alone, where m17's tag filter had failed once the run before).

- **`v1.28.0` is released:** CI on `c5cd249` passed, and the Release workflow passed whole:
  the images, the command, the AppImage and the dmg. Emmer takes it nightly.

**Next:** Kael tries capture on the live books once Emmer has `v1.28.0` (a split receipt with a
prompt; a multi-page invoice). Then, as before, Special Home Maintenance and Repair.

## Before that (2026-12-18): a new Amazon card said in the bell

Two Amazon charges in the shared book had no order: Amazon was charging a card's replacement,
which the book's Amazon connection neither included nor excluded, so a sync left its charges
out, said only in passing in the status ("3 on other cards left out"). Fixed on the live book:
the new card included in the connection and added to its card account's cards; a sync and a
reread itemized both (they wait in review).

- **A new card is said in the bell** (design.md, "A new card is said, not guessed at"): with
  some cards included, each card Amazon shows that's on neither list is a `shop-card`
  notification (not dismissable; it goes once the card is included or excluded), linking to the
  Amazon page, which marks such a card "left out". Worked out from the connection on each read,
  like `shop-login` (`shopNotifications` in `services/app/src/server/shops.ts`); shops' card
  list now says when a sync first saw each card (`first_seen`), the notification's place in the
  queue. Not the card's account guessed from the bank's charges (Kael: too much).
- **Tests:** shops `test_charges.py` (`first_seen`); app `orders.test.ts` (which cards, alongside
  the login one); browser `amazon-cards.spec.ts` (the bell to the Amazon page's mark, served
  since the stack runs no shops; 3 of 3 alone). `pnpm test` passed; `pnpm e2e`: API and the
  command passed, browser 173 of 175: the known "going to a date", and this new test's first
  version (the page needed shops' health served too; fixed, then passing).

Released with the capture change above, in `v1.28.0`.

## Before that (2026-12-17): a month chosen in cash flow; Leave out as a dropdown; `v1.27.0`

Kael's two asks, in the same vein as the breakdown's leaving out:

- **A month chosen in cash flow** (design.md, "A month chosen in cash flow"): tap a month (its
  bars, its point or its name) and the others dim, the four totals are its own (In, Out, Net,
  Average a day), and the breakdown is that month's with its other choices back to the start;
  tap it again, or "All 6 months", for all of them. The chosen month is the breakdown's when it
  covers one of cash flow's months: one state, already in the address. No reload is needed
  for the totals (the report has every month already); the breakdown reads again under its
  usual "updating" state. `components/CashFlowChart.tsx` (the app's own chart) takes `selected`
  and `onMonth`; no ledger-graphs release needed.
- **Leave out is a dropdown** (design.md, "Leaving out of the breakdown"): closed, "Left out:
  Insurance, Jewelry +1 · 1 transaction"; open, each transaction left out as a line (`date |
payee | amount`) a tap brings back, then the level's accounts to tick. The server returns
  the lines (`left_out` on `/reports/breakdown`: date, payee, what it would have added there).
- **Tests:** app `reports.test.ts` (`left_out`, both lenses, income positive); browser m12's
  "a month tapped in cash flow is chosen…", and `breakdown-leave-out.spec.ts` through the
  dropdown (its summary, ticking, a transaction's line bringing it back). `pnpm test` passed;
  `pnpm e2e`: API and the command passed,
  browser 173 of 174, the known "going to a date" (failing in every run since 2026-12-15).
- **`v1.27.0` is released:** CI on `3f1fd7f` passed, and the Release workflow passed whole: the
  images, the command, the AppImage and the dmg (its macOS job waited about 10 minutes for a
  runner, then ran). `v1.26.0` never got its dmg; this one supersedes it. Emmer takes it
  nightly.

**Next:** Kael tries both on the live books once Emmer has `v1.27.0`. Then, as before, Special
Home Maintenance and Repair.

## Before that (2026-12-15, later): leaving out of the breakdown; reports read faster; `v1.26.0`

Kael's two asks, released together with the AI page's change below (`v1.26.0`):

- **Leaving out of the breakdown** (design.md, "Leaving out of the breakdown"): Cmd- or
  Ctrl-click a category (chart or list) to break the rest down without it and what's under it;
  the same on a transaction in the window leaves it out, faded, and a plain tap brings it back
  (one not left out opens as before; the rows are links, for the browser's "Open in new tab").
  Other's Cmd-click leaves out what's in it; its tap shows 6 more. "Leave out" above the chart:
  the level's every account to tick, and the transactions to bring back. A long press does what
  Cmd-click does on a phone (Kael, mid-way), on the chart and the rows. Each level's choices in
  the address (`breakdown[<level>][pg][size]`, `…[exclude][accounts][]`,
  `…[exclude][transactions][]`; `lib/breakdownLevels.ts`); drilling in starts a level afresh,
  a breadcrumb finds it as it was. The server leaves them out (`exclude`,
  `exclude_transaction`) and returns the level's accounts (`level`); `slices` goes past 12.
  Lu and the MCP's `read_report` take `exclude` and `exclude_transaction` too (the reports skill
  says so).
  - **ledger-graphs 1.1.0 and 1.2.0** (published to npm from its repo, `pnpm release`): the
    charts' clicks carry the keys held (`keys.toggle`), `onOther` for Other, and a touch's long
    press (`keys.long`), since ECharts gives no click for a touch held past 300 ms.
- **Reports read faster** (design.md, "What reports read, kept per book version"). Measured on a
  copy of the live book in a throwaway local stack (deleted after) and the live instance
  read-only: the SQL was already indexed and ~7% of the time, so no index changes; Emmer (a Pi 4) is ~15–20× slower than a laptop. The ledger keeps `compact`'s fund reading per book version
  and the account tree per version and day; net worth reads every price in one call
  (`GET /prices` without `commodity`; it was 47 calls). Results unchanged
  (`test_report_reads.py`). Warm, on the copy here: home's graph 190 → 60 ms, the breakdown
  90–180 → 50–60, net worth 230–400 → 65–105.
- **Tests:** ledger `test_report_reads.py`; app `reports.test.ts` (leaving out, paging, one
  price call), `breakdownLevels.test.ts`; browser `breakdown-leave-out.spec.ts` (Cmd-click in
  the list and on the donut, Other's paging and Cmd-click, the breadcrumb and the address
  keeping a level, a transaction's link, left out and back, a long press on a phone); m12's
  window rows are links now. `pnpm test` passed; `pnpm e2e`: API and the command passed,
  browser 172 of 173, the known "going to a date" (it failed in every run today, before this change
  too, and 2 of 5 alone). Earlier runs also lost brokerage's "reads again" to load (5 of 5 alone);
  the long-press test's own race (the row leaves the list mid-press) is fixed, 24 of 24 repeated.
- **`v1.26.0` is released:** CI on `e7908db` passed; the Release workflow's tests, images and
  Linux desktop passed (the images, the command and the AppImage are on the release). Its macOS
  desktop job never got a runner: queued 15 minutes, cancelled, twice (the rerun too), no step
  run, GitHub's status all green. So no dmg on `v1.26.0` yet; once macOS runners pick up
  (v1.25.0's ran fine): `gh run rerun 49636905354 --failed`. Emmer takes the images nightly.
  The claude.ai connector may need reconnecting to see `read_report`'s new parameters.

**Next:** Kael tries leaving out on the live books once Emmer has `v1.26.0`, and says whether
reports feel quick enough on the Pi; if not, the app's own part (flow shares, a second breakdown
for `level`) and the first read after each write are what's left. Then, as before, Special
Home Maintenance and Repair.

## Before that (2026-12-15): the AI page's Lu on or off, and one Costs

Kael's small requests for the AI page (design.md, "The AI page: Lu on or off; one Costs"):

- **"Lu"** (was "Your key for Lu"), with an **Enabled** toggle: off and disabled without a key
  (the fake provider counts as one); on, the model and monthly limit show. The provider and key
  stay shown either way, since the toggle needs a key first. Stored as `ai_person.enabled`
  (ai migration 6, default on, so Kael's Lu keeps running after the upgrade); off, `/status`
  says `off`, chat steps and messages are refused (409 `off`), routines fail saying so and the
  look back skips.
- **Costs** replaces "This month", at the bottom under Lu: a table of the book's costs (reading
  receipts, categorizing, loan schedules), then Lu's (yours, every book: chats, routines' runs,
  looks back), then the total. Lu's rows count chats, not their steps (`/me/usage`'s `count`).
- **Tests:** ai's `lu.test.ts` (off refused and back on; two steps of one chat and one of
  another are 2 chats); browser m16's cost test reads the Costs table, and lu.spec's new "the
  AI page's Lu…" test (no key: off and disabled; fake: on, settings shown; off: hidden, no
  circle; two messages are 1 chat under Costs); e2e's lu test now expects one chat for its two
  steps. `pnpm test` passed; `pnpm e2e`: API passed, browser 168 of 170, the known "going to a
  date" flake and m12's "the breakdown covers a range of months" (a bar's tap; it passed in
  the run before), both passing in a rerun of their specs with lu's and m16's (32 of 32).
- **Not changed:** the site's AI scene still mocks a "This month" card (a stylized picture,
  not the page); change it if the video is re-recorded.

Released in `v1.26.0` (above).

## Before that (2026-12-14): goals aren't covered; overspending one is told; `v1.25.0`

Kael, looking at Special Home Maintenance and Repair on the live books: the goal holds FSELX
(and NVDA), not dollars; $1,434 of basement work from Shared Checking, named to it, took it to
−$1,434 in dollars, and Unallocated covered that, so the goal looked untouched and the spending
landed in Unallocated. His calls (design.md, "Goals aren't covered; a goal worth less than
nothing is overspent"): by kind, not a setting; the dollar shortfall quiet; only the goal worth
less than nothing is loud, as a notification per transaction (even when already below zero),
never the review queue and never from prices moving (a goal in shares could flap across zero);
red on the fund's page and home's starred goals (both already red when a value is negative).
The $14,077.60 Exteriors charge (2026-10-13, before the goal was created 2026-11-03) stays
covered: "spending from this goal from before we started tracking it… saved up for it first".

- **The ledger** (`fundbook.py`): `covered(book, fund, day)` (a budget, or a goal before its
  declaration's date) decides covers; the Timeline records `overspends` (a day a goal owning no
  accounts ends below zero in something it holds, with what only took from it that day:
  spending, a move out, not a sale inside it, each with what the goal held right after it).
  `funds.overspent` values them at that day's prices and keeps each that left the goal worth
  less than nothing while it still was at the day's end (the first browser run flagged a
  same-day earlier spend that left it at $5,000: judging only the day's end was wrong); `GET /funds/overspent?since=` (`Overspent`:
  the fund, the day, the transaction or move, what it took, the value). The client regenerated.
- **The app:** an `overspent` notification ("Repairs is overspent", "Roofer took $5,500.00 from
  it and left it at −$500.00 on Nov 24…"), dismissable, 45 days as covers, muted goals' left out;
  Notifications' Move money in… (from Unallocated, the amount that brings it to zero), See the
  goal, and open what spent it. A goal's negative cash row on its page isn't red any more (a
  share's still is).
- **MCP:** `read_overspent`; the funds and review skills say covers are budgets' and what
  overspending is.
- **On Kael's books, nothing to write:** covers are worked out on reading, so once Emmer has
  the release the $1,434 cover is gone and the goal reads $1,434 less (about $7,380 at the 12/13
  prices); the 10/13 cover stays. No overspend there (it's worth ~$8,700 less $1,434 on 11/19).
- **Tests:** `test_goal_overspending.py` (Kael's case: quiet below zero in dollars, before
  creation covered, budgets still covered, each spend overspending it said, prices alone never,
  a move in the same day takes it back, a move out, HTTP); the notification's in
  `notifications.test.ts`; browser funds-b, "a goal in shares spends its dollars quietly;
  overspent, it's red and told in Notifications". Existing tests' goals are created today with
  spending dated before, so their covers stand (as spent before creation; two comments say so).
  `pnpm test` passed. `pnpm e2e`: API passed, browser 168 of 169, the one failing the known
  "going to a date" flake (its book has no funds), passing alone with all of funds-b.

- **Covers stay computed** (Kael asked whether to store them as deletable transactions; design.md,
  "Covers stay worked out, never written"): no, overrides (moves) are the control; a "leave it
  below zero" budget setting is the way if ever wanted. Kael: no specific case, content.

- **`v1.25.0` is released:** CI on `b3ff182` passed; the Release workflow's publish failed once
  on a registry timeout pushing `shops` (`DeadlineExceeded`, nothing of ours), and its rerun
  passed whole, the AppImage and the dmg attached. Emmer takes it nightly. The claude.ai
  connector may need reconnecting to see `read_overspent`.

**Next:** Kael checks Special Home Maintenance and Repair once Emmer has `v1.25.0` (it should
read $1,434 less, the 10/13 cover still there).

## Before that (2026-12-05, night): the breakdown as Cash flow or Actual; its loader; the site's titles

Kael: changing the breakdown's parameters showed no loader; rename Outflows/Expenses to "Cash
flow"/"Actual", income read by it too; the site's titles in Kael's words (and the marketing
skill to stop the "Your bank, synced" construct); the video after; then release.

- **The loader** (design.md, "A change to the breakdown says it's loading"): the chart and its
  transactions stay on screen while a change of months, lens, side or level loads, dimmed,
  untappable and under a spinner (`Updating` in `components/Loading.tsx`). Browser m12, "the
  breakdown says it's loading while a change loads".
- **Cash flow / Actual, built as one commit** (`c597306`; design.md, "The breakdown as Cash flow
  or Actual"). Kael, after asking back twice: Cash flow is "a direct breakdown of the cash flow"
  card, where liquid cash came from and went, totals matching it; Actual plain double-entry.
  Kael's worry, an HSA contribution reading as Out looks like spending, weighed and taken
  ("you asked for inflows and outflows… they always have Actual"). **To roll it back:**
  `git revert c597306` and a new release (Kael asked for it that way: the titles before it,
  the video and release after).
  - `flowShares` (shared/cashflow.ts) shares each transaction's flow (the card's own `flowOf`)
    over the splits outside the cashflow accounts on its side, in proportion, in cents: a
    paycheck's net pay is its income's (Kael's paycheck is one income split paying checking,
    both 401(k)s, the HSA and premiums), a receipt's charge its items', a refund In as
    "… refunds", what counts as spending (Loans) as its expense, money moved "To …"/"From …".
  - `reports.ts`: `lens: "cashflow" | "actual"` (default cashflow) for the breakdown and the
    largest; Cash flow's stream is `In:`/`Out:` before each account, given back as the books'
    names; the top level is a level under each root; `of` any account; spending by fund reads
    the outflows lens under Cash flow. `reports/breakdown/splits` lists the shares (the
    window's transactions under Cash flow); Actual's window is the journal as booked.
  - The PWA: Cash flow | Actual (`?lens=actual`), the sides In and Out under Cash flow, the
    helper text explaining Cash flow (Kael asked: "a tough concept"): In is pay as it landed
    plus refunds and money back; Out is spending, a loan's whole payment and money moved to a
    401(k), an HSA or a 529, "it left your cash, though it isn't an expense".
  - MCP: `read_report`'s `lens` and the reports skill.
  - **Checked against Kael's books** (read locally, nothing kept): October's and November's
    In and Out equal the live card's to the cent. What shows there: October's Out has Housing
    $19,157.76 (a large payment into an account counting as Housing), In has "Housing refunds"
    $2,463.72, Out has "To Accounts-Receivable", and one "Jess-Contribution paid back".
- **Tests:** `shared/cashflow.test.ts` (shares: the paycheck, a receipt with a reward, the
  mortgage, refunds and withdrawals, a sale's gain, tags, cents), `reports.test.ts` (the
  breakdown's totals are the card's, labels, drilling, the splits, the largest, Actual); API
  loans (Cash flow before and after principal and escrow count, Actual); browser m12 (a new
  test: Out's "To College-529", In's net pay and its window, Actual's gross), loans (the
  switch). `pnpm test` passed. `pnpm e2e`: API passed; browser 162 of 168 at first: four m12
  tests on the window's new name ("Transactions under Out"), fixed, and two flakes ("going to a
  date"; loans' car loan timing out before Reports, passing after). m12 and loans then passed
  whole, m12 three times over (42), one m12 failure under load once before that, not seen
  again.
- **The site's titles** (Kael: "I hate the 'Your bank, synced', 'Receipts, itemized'
  construct"), in Kael's words (`site/src/scenes/index.ts`): "Live sync from your financial
  institutions", "Attach and itemize receipts", "Amazon integration", "In-app AI Assistant"
  (its line opening "A rich, integrated AI assistant that knows your money."; "Ask about your
  money" after it became "Ask it anything", not to say money twice), "Full MCP server", "Rich
  drill-down reports", "Budgets and Goals", "Easily manage mortgages and loans", then (Kael's
  yes) "Desktop app with phone pairing" and the tiles "Shared books" and "Tags and HSA
  tracking"; "Made for your phone", "Bring your own AI" and "Or run it as a server" kept. The
  capitals are Kael's ("AI Assistant", "Goals"). The `update-marketing` skill's Voice says
  titles say what the feature is, never a noun with a twist after a comma; its fixed words list
  them; design.md's "The pitch" too. Checked at 1440 and 390.
- **Published:** the page with the first titles (`gh-pages` "The site, from 7cb3554"); the
  video was held (Kael) until Cash flow was settled, then re-recorded whole with every title
  (115.9 s; the contact sheet looked over: every title, no blank cards or cut-off copy), the
  poster again at 99.6 s ("Desktop app with phone pairing", its payoff held), and the page with
  both ("The site, from 0f4ab38"), checked live (the video's size, the new titles).
- **`v1.24.0` is released** (Cash flow/Actual, the loader): CI on `0f4ab38` and the Release
  workflow passed whole, the AppImage and the dmg attached. Emmer takes it nightly. The
  claude.ai connector may need reconnecting to see `read_report`'s new `lens` values.

**Next:** Kael tries Cash flow on the real books once Emmer has `v1.24.0`; if it reads wrong,
`git revert c597306` and a patch release bring Outflows/Expenses back.

## Before that (2026-12-05, afternoon): a brokerage sync's 500, when the dividends account has sub-accounts

Kael's sync of a bank connection returned a 500 ("If it's a simple fix, just fix it and push a
patch").

- **The cause** (Emmer's app log): a brokerage link with no dividends account chosen sends
  dividends to the default, `Income:Dividends`; in a book that keeps dividends by brokerage it
  has sub-accounts, so the ledger refused the batch (a 422 the route didn't know: a 500), and
  one link's failure stopped the whole connection's sync, its other links included.
- **The fix** (design.md, under "Dividends go to one income account per brokerage link"): the
  import refuses a dividends account with sub-accounts before writing its brokerage rows,
  saying to choose one under Bank connections (a 422), and `syncConnection` imports every link
  before telling the first one's problem. Kael's link got its dividends account chosen, so its
  syncs pass before the release.
- **Tests:** brokerage.test.ts (asks for the account; the connection's other link still comes
  in; the dividend after the choice). `pnpm test` passed; `pnpm e2e`: 164 of 166 in the
  browser, the two the known flakes ("going to a date", m17's tag filter), which passed alone.
- **Kael's question, 25 accounts on 20 requests a day:** the daily sync is one request for all
  of a connection's accounts; only linking (each account's history) spends per account. M99
  has the one weakness: resumed history fetches can crowd out the daily sync for a few days.

- **m12's cash flow toggle test was flaky in CI** (3 of the last 4 CI runs, and `v1.23.1`'s
  first release run): the toggle showed the choice only once the mutation was pending, which
  comes a tick after the click, so Playwright's `uncheck` could see it unchanged. It keeps the
  choice from the click on now (`components/Cashflow.tsx`); after `v1.23.1`, on main for the
  next release. m12 passed 5 times repeated; `pnpm test` passed; `pnpm e2e`: 163 of 166, the
  three the known flakes ("going to a date", m1's other layout, brokerage's "says whether its
  activity is read"), each passing alone.

- **`v1.23.1` is released:** its first release run failed on that m12 flake (nothing
  published); `gh run rerun --failed` passed whole, both installers attached. Emmer takes it
  nightly.
- **An Optum HSA reader** (Kael: only if there's enough real data): **not built.** Optum's
  SimpleFIN accounts are its cash, its investments, and a third whose balance is the two
  together (don't link it: it counts both). The investments account sends no rows at all,
  just a snapshot of one fund, with no cost basis or purchase price; the cash rows are
  interest, payroll contributions and "BROKERAGE DEBIT" (the cash's move to investments), which
  are ordinary rows for the pipeline and rules, not brokerage activity. A brokerage link with
  no reader still follows its holdings (`holdingChanges`), so a reader would have nothing to
  read. The bare cash account's rows have no descriptions (a placeholder payee); the total's
  copies of them do.

**Next:** Kael links Optum (cash to the HSA's cash account, investments to its investment
account); Kael's HSA statement for the opening split and the fund's cost.

## Before that (2026-12-05, morning): `v1.23.0` released; the books' cashflow accounts set

**`v1.23.0` is released** (cash flow as money in and out of the cashflow accounts): CI and the
Release workflow passed whole, the AppImage and the dmg attached. Emmer took it with its nightly
auto-upgrade (every service on `1.23.0`).

- **Kael's books** (Kael confirmed the writes): `cashflow: true` on the three accounts chosen
  with Kael (gift cards and a taxable brokerage in the shared book, a taxable brokerage in
  Personal), through the ledger's PATCH. Everything else stays on the defaults (`Assets:Bank`,
  `Liabilities:Credit-Cards`, accounts with payment cards); the HSA and retirement aren't
  cashflow accounts. Both books' cash flow reports answer.
- **The claude.ai connector** still showed v1.22.0's tool list after the upgrade (no `cashflow`
  in `write_edit_account`): its tool list is cached. Reconnecting it should pick up the new one.

**Next:** (superseded above.)

## Before that (2026-12-05, evening): cash flow as money in and out of the cashflow accounts

**`v1.22.0` is released** (the badge, bank connections, the breakdown's months, Amazon's re-dated
charges, budgets' period ends, the upgrade's image pruning): CI whole, both desktop builds.
Emmer takes it with its nightly auto-upgrade (not upgraded by hand).

Then Kael settled cash flow: the inside/outside proposal with three answers (saving into the
529 or retirement is out; the HSA's cash is a cashflow account, its move to investments out;
the 529 paying tuition isn't a flow), reinvested dividends in, "In" and "Out", and accounts
marked as "cashflow accounts" or not, with an (i). Kael: build it, then release.

- **Built** (design.md, "Cash flow is money in and out of the cashflow accounts"):
  - The ledger: `cashflow:` on an account's `open` (`Account.cashflow`, `AccountPatch.cashflow`:
    true, false, or null for its parent's or the default; assets and liabilities only), and
    each compact posting's `weight` in the book's currency for one in shares (the posting
    table's own column). `pnpm generate` run.
  - `shared/cashflow.ts`: which accounts are (`cashflowAccounts`: own setting, nearest parent's,
    else `Assets:Bank`, `Assets:Cash`, `Liabilities:Credit-Cards` or a payment card), a
    transaction's flow (`flowOf`), and months of it (`cashFlow`). `reports.ts`'s
    `cashFlowReport` uses it: no lens, no funds (the route takes `months` and `tag` only).
  - The PWA: the cash flow card says In, Out, Net, with an (i); its chart is the app's own
    (`components/CashFlowChart.tsx`, `ledger-graphs-ui`'s with In and Out); Outflows/Expenses
    and "Leave out what goals paid for" are on the Breakdown card (`SpendingAs`); an asset's or
    liability's page has a "Cashflow account" toggle with an (i) and where its answer comes
    from (`components/Cashflow.tsx`). MCP: `read_report`'s and the skills' words.
- **Tests:** ledger `test_cashflow.py` (the setting; a share posting's weight), app
  `shared/cashflow.test.ts` (Kael's cases, numbered as in chat), `reports.test.ts` (cash flow
  counts what goals paid; no lens), browser m12 (Out, the toggle and what it does to cash flow).
- **Tests changed:** the API suite's m12 (In, Out; its `Liabilities:Card` set as a cashflow
  account in the seed, since it isn't under `Credit-Cards` and has no card), and loans' (it read
  the outflows lens through cash flow: now through the breakdown, plus cash flow's own check:
  the whole payment out, escrow's tax bill not). The toggle shows what's chosen while it saves.
- **Checked:** `pnpm test` passed. `pnpm e2e`'s full run: those two API tests (then fixed) and
  seven browser tests (the new one, fixed; m1's two CSV imports, whose import took 3.8 s, and
  the known brokerage, "going to a date" and m17 flakes); rebuilt, the API suite passed whole
  (123) and those specs together passed (m12, m1, m17, ledger, brokerage: 34).
- **Kael's books** (not yet: Emmer runs v1.22.0 until this release, so the setting isn't there):
  the defaults cover `Assets:Bank` and `Liabilities:Credit-Cards`; to set once Emmer runs it,
  the gift cards and the taxable brokerage (the shared book), and Personal's taxable brokerage
  (its payable to the shared book stays off, so what it's charged counts when it's paid). The
  HSA stays off: it's one account, cash and investments together, so a contribution into it
  nets to nothing (as in-then-out would); split into cash and investments, its cash would be a
  cashflow account.

**Next:** (done above: released, the books' cashflow accounts set.)

## Before that (2026-12-05, later): a budget's period end, chosen; cash flow's inside and outside

Kael: refill a budget only by the difference from Unallocated, rather than sending what's left
back and the whole amount in; then, more generally, period-transition options: what's left
moves to a fund (Unallocated by default; a goal is the auto-save, "Move to Ari Future
Expenses") or rolls over, and rolling over, the refill tops up or is the flat amount.

- **Built** (design.md, "A period's end, chosen"; funds-b's Baby case and M99 noted):
  `FundBudget.top_up` (`refill: "top-up"` on its `custom "fund-budget"`, kept only with
  `rollover`), `top_up` on the API (`pnpm generate`), the refill in `fundbook` (topping up, what
  brings it to its amount, nothing when what's left is that much). What's left now goes on the
  new period's first day, beside the refill (it went the day before: past month-ends showed each
  budget emptied, Unallocated holding all of it). "Carried" is a rolling-over budget's balance as
  the period began (`budgets.status`), and the bar's "had to spend" is the amount when topping
  up (`available`). The editor: "Top up to the amount" or "Add the whole amount" under "Stays
  (rolls over)", in the budget form and New budget.
- **Briefly built, then undone:** netting what's left with the refill as one entry with
  Unallocated (Kael's first ask), before Kael framed it as the options.
- **Tests:** ledger `test_budgets.py` (both on the first day; topping up or adding it all;
  nothing topped up when it's full; top-up kept only rolling over), browser budgets.spec (the
  choice only rolling over, saved, shown again). `pnpm test` passed; `pnpm e2e` passed whole
  (165 in the browser).
- **Cash flow, revised with Kael** (not built; Kael will say when): accounts are **inside**
  (checking, savings, cards, gift cards, the taxable brokerage and its holdings, the HSA's cash
  account) or **outside** (retirement, the HSA's investment account, the 529, escrow, A/R, the
  house, a car, loans but cards). Income or spending touching an inside account flows; within an
  outside one, or straight from gross pay, it doesn't; inside to outside is out and back is in,
  at face value; outside to outside and inside to inside don't (but a sale's gain or loss);
  equity never. Loans as outside accounts count a financed purchase as it's paid, with no
  liability rules. Open for Kael: saving into the 529 or retirement reads as out (the
  brokerage doesn't); HSA payroll contributions are in if they land in its cash account; the
  529 paying tuition directly isn't a flow (counted when it went in).

**Next:** (superseded above.)

## Before that (2026-12-05): Amazon's re-dated charges at the read's edge; cash flow designed

Kael: "Amazon will sometimes change the date of a charge, causing it to show up again as an
unconfirmed duplicate. This just happened with two transactions and I deleted the duplicates",
suggesting an invoice ID on the transaction. And, on cash flow, Kael's rulings case by case
(below). Then: commit each change on its own, and release when all of the day's requests are
done (Emmer not upgraded by hand).

- **The cause** (read-only on Emmer's `shops.sqlite`): both of the day's duplicates, and two
  earlier (11-14, 11-09), were made the day a sync read back to exactly their date. A charge
  dated anew keeps its first date's ID with its new date; `redated` skipped kept charges on or
  before where the read starts, and Amazon lists that day, under the new date's ID.
- **The fix** (`amazon.redated`, its caller; design.md): a kept charge on or before that day is
  the listed one only on its very date (same order, amount, card); kept charges are read from
  `REDATED_DAYS` before. Not an invoice ID: a charge has none of Amazon's, and an order can be
  charged per shipment. The two duplicates Kael deleted stay in `shops.sqlite` (past the read
  window now: nothing reads them again).
- **Tests:** shops' `test_charges.py` (on its date at the read's start; two of one amount
  there are two). `pnpm test` passed; `pnpm e2e`: 163 of 164, m17's tag-filter note the known
  flake.
- **Cash flow, designed with Kael** (not built; PLAN has it). Kael's rulings: paycheck cash in
  is in; gross pay covering deductions, the deductions, 401(k) and HSA deferrals (gross income
  still, just not in), an employer match, reinvested dividends (brokerage or retirement), price
  changes are out of it; dinner, the HSA paying a bill, the 529 paying tuition are out; a lamp
  on the shared card for one of us (A/R) is out; extra principal, escrow and principal are out;
  checking to the brokerage, buying a fund, savings back to checking aren't flows; a sale's gain
  is in, its loss out; a cash dividend left in the brokerage is in (spendable); a tax refund is
  in, reducing `Expenses:Taxes`; opening balances and `Equity:External` aren't flows. A car or
  house is spent into: buying is out, selling is in at its full proceeds (so it's counted once).
  The rules that do all of it: each balance account is Cash (spendable), Saved (yours, set
  aside: its cash isn't spendable, which is what's special about retirement, the HSA, the 529)
  or Spent (gone once paid in); income into Cash is in; any expense from Cash or Saved is out
  (not one paid from gross pay or from Spent); Spent counts at face value both ways; Cash and
  Saved trade with no flow; equity never flows. Two of Kael's accepted cases change to fit:
  fees inside the 401(k) are out (as the HSA's spending is), and a loan's money landing in
  checking is in (it nets against the purchase). Kael to confirm before it's built.

**Next:** (superseded above.)

## Before that (2026-12-04, latest): the breakdown's transactions in its months; no Level; cash flow analyzed

Kael: "When viewing expense reports for a past date range, the transactions list isn't filtered
for that date range. Also, let's get rid of the Levels selector in the expense breakdown." And:
"I don't trust the cashflow numbers ... Cashflow is always and simply how much liquid value
entered the system against how much liquid value left the system", with escrow and principal as
cash leaving; consider the corner cases and say what to do. Before this, at Kael's asking,
Empower's Q3 statement went into the shared book (opening balances on 6/30, the fee to a new
`Expenses:Financial-Services:Fund-Fees`, the 6/30 and 7/15 contributions against opening
balances, Q3's dividends and change in value to a new `Income:Retirement:Change-in-Value`), and
both Empower accounts were reconciled to 9/30. Still no release, Emmer not upgraded by this.

- **The breakdown's transactions** (`Reports.tsx`'s `BreakdownJournal`, `lastDay` in
  `lib/months.ts`; design.md): the journal from the range's last day, rows before its first
  day dropped, and no older page once past it.
- **No Level** (design.md, "Its controls"): the breakdown is always the top level; drilling in
  is how deep. Its styles are gone.
- **Tests:** m12 (the list's counts are the default six months now: 11, Food's 6; a past
  month's list; no Level), `months.test.ts` (`lastDay`).
- **Checked:** `pnpm test` passed; `pnpm e2e`: API and command passed, the browser 162 of 164,
  ledger's "going to a date" and m17's tag filter (its note, above the breakdown) the known
  flakes, both passing twice run alone.
- **Cash flow, analyzed** (not changed; PLAN has it). Today it's `ledger-graphs-api`'s
  `cashFlow`: income less expenses, the outflows lens by default. In the shared book, Sept
  2026's income less expenses (as booked) was about +$11,200 while bank, cards and gift cards
  grew $1,190. What it counts that never was cash: gross pay's 401(k) and HSA deferrals (and the
  premiums withheld, as expenses), dividends and gains inside brokerages and retirement
  accounts, fees and value changes inside them. What it misses: money that leaves cash without
  being an expense (an IRA, the 529, a brokerage buy, a loan to someone), and money that comes
  in without being income (a sale, a repayment). The outflows lens already counts escrow and
  principal as they're paid, as Kael wants. Proposed: cash flow as the change in liquid
  accounts (a per-account setting, defaulted from type: banks, cash, cards), each flow named by
  its other side (income, spending, debt and escrow, saved and invested), so its net is the
  liquid balance's change and can be checked; the lens and "Leave out what goals paid for" stay
  with the breakdown. Kael decides.
- **Empower:** Kael decided against linking it (SimpleFIN gives its Roth and traditional sources
  as one account; inferring them is unacceptable). Its quarterly statement is reconciled by hand.

**Next:** (superseded above.)

## Before that (2026-12-04, late night): upgrades remove older releases' images (Emmer's slow boot)

Kael rebooted Emmer and Luminous Money didn't come back: containerd needed more than systemd's 90
seconds to start under the boot's disk load (Syncthing and media-triage on the encrypted USB
drive), twice, and Docker failed with it, so everything was down 8 minutes; by then it had come
up by itself. Emmer had kept 41 releases' images, 263 in all, 91 GB (80 unused): the `upgrade`
command never removed any. Kael: yes to all three fixes.

- **On Emmer:** `docker image prune -a` (263 images to 13, 84 GB). ~/Setup's `30_software.sh`
  gives containerd 10 minutes to start (a drop-in; Docker already waits for it), applied with
  `setup.sh emmer`.
- **`upgrade` removes older releases' images once it's up** (`prune_images` in
  scripts/luminous-money; design.md, "Operating it"; deploying.md, "Upgrading"), keeping the one
  it left, for going back. Only the repositories of the images the stack runs (so not the
  relay's beside it on Emmer), only version tags, never images built here, and best effort.
- **Checked:** the function against real Docker with throwaway tags under a made-up registry
  (it removed the two older versions, kept the current and previous ones, `latest`, the relay's
  and a look-alike repository; a second run removed nothing); `pnpm test:cli` passed (its
  upgrades go through it, skipped for images built here).

**Next:** it ships with the next release, with the work below (Kael: no release of its own).
Emmer's other half is ~/Setup's: Kael runs `30_software.sh` (or `setup.sh emmer`) there.

## Before that (2026-12-04, night): bank connections Linked and Unlinked; Empower analyzed

Kael, after the badge: "group all connections that are linked to accounts into a section at the
top called 'Linked' that's collapsed by default. The rest should be in an 'Unlinked' section
below that's expanded by default. When you link a connection, it shouldn't move into the linked
section until it's fully linked and set up. For any account that's linked in another book, just
don't show it." Then: analyze the Empower data and say what handling it as a linked account
would take. Still no release (Kael: more to come), and Emmer not upgraded.

- **The sections** (`BankConnections.tsx`'s `BankGroup`, `details.bank-group` in styles.css;
  design.md, "Bank feeds: SimpleFIN"): in each connection's card, under its Sync now and
  problems, Linked (folded) and Unlinked (open), each by bank as before, with its count. One
  linked in another book is left out, and the share editor doesn't offer it either. One seen
  unlinked during the visit stays under Unlinked once linked (`seenUnlinked`, a ref, since a
  new connection's accounts appear only once shared), and is under Linked next time.
- **Test:** m9.spec, "linked accounts fold away under Linked, …" (and the first m9 test checks
  a just-linked one stays under Unlinked).
- **Checked:** `pnpm test` passed. `pnpm e2e`: API and command passed, the browser 159 of 163;
  the four (hsa's review card, ledger's "going to a date", m1's other layout, m17's Reports by
  tag) passed run alone, with m9 and brokerage. Four load flakes is more than the usual two or
  three: the badge's two requests on every page may be part of it.
- **Empower, analyzed** (read-only: the rows and snapshot already in Emmer's `app.sqlite`, no
  SimpleFIN requests; nothing written there). PLAN has the item. What its data is:
  - Each row is one fund's dollars, its description only the fund's name: no action, shares,
    price or source. A paycheck is 16 rows (8 funds × 2 sources, in a fixed 1:4 split per fund,
    so the smaller is Roth and the larger traditional, as Kael's own accounts have it).
    Dividends reinvested come as small off-cycle buys; a quarter's fees as 4 small negatives
    per fund; tiny credits the day after. Gains never come as rows.
  - The snapshot lists each fund twice (the two sources; `positions` already adds them), with
    cost basis 0, and two symbols that aren't tickers (Empower's own units; the snapshot's
    price is the only one). History: about 3.5 months of rows.
  - Kael's payroll is entered gross, with the 401(k) splits to two USD accounts
    (`Assets:Investments:Empower:TRAD-401k`, `ROTH-401k`); each paycheck's total there equals
    Empower's day of buys, posted 4–6 days later.
  - Linked today (no reader), every row would come in as cash, for review (16 a paycheck), as
    well as the shares settling from the snapshot: the money counted twice, opening lots at 0.
  - What it would take: an Empower reader by the day's shape (the Reader reads one
    description; this needs the day's rows, grouped by `transacted_at`, since one paycheck's
    rows posted over two days); funds matched to symbols by name; a paycheck's buys booked as
    one trade per source against the payroll's 401(k) split (paired like transfers, not new
    income); fees as sells to an expense, dividends as reinvested buys; two links from one
    bank account (a source each) or one account with both; opening lots at market value.
    Kael's answer decides which.

**Next:** Kael's call on Empower (below, and in chat); what Kael asks next, then release
(`v1.22.0`); then what was next before.

## Before that (2026-12-04, evening): Review's count in the menu

Kael: "add a red number badge to the 'Review' menu item with how many items there are to
review." Then: commit it, but don't release yet (more to come), and don't upgrade Emmer.

- **The badge** (`Nav.tsx`, `.nav-count` in styles.css; design.md, "Navigation is grouped and
  shared"): red (`--bad`, the card's color for its number so it reads in both themes), at the
  item's end, none at 0, "99+" past 99; its accessible label "N waiting".
- **The count** (`useReviewCount` in `lib/queries.ts`): the queue plus the transactions up for
  a proposed match that aren't in it (`matchedOnly`, shared with `useReviewQueue`), so it's the
  same number as Review's "N left" and refreshes with it. It doesn't fetch the matched ones.
- **Review fetches its queue on arrival** (`fresh`, i.e. `refetchOnMount: "always"`): the
  sidebar's Nav is always mounted, so the queue stays cached, and Review showed it as it was
  before rules or the AI changed it (`migrate.spec`'s café uncategorized, every time). Before the
  badge nothing else held it, so Review always fetched. It may show the cached queue for a moment
  before the fresh one.
- **Test:** `tests/ui` review.spec.ts, "the menu's Review shows how many wait, and a confirm
  counts down" (3, then 2).
- **Checked:** `pnpm test` passed; `pnpm e2e`: API and command passed, the browser 159 of 162,
  the three the known load flakes (brokerage's "reads again", ledger's "going to a date", m17's
  Reports by tag), all passing run alone with review.spec. "Going to a date" failed in both full
  runs with the badge: every page now also asks for the queue and the matches, so watch it.
- **Not released** (Kael's asking): the next release takes it in.

**Next:** (superseded above.)

## Before that (2026-12-04, later): the site, the video and the README up to date

Kael: bring the promo video, the GitHub page and the README up to date, noting the two ways to
deploy (the desktop app for local use, with a phone paired for remote use; or a server). Done
with the `update-marketing` skill. Since the page and video were published (from `3eb2b30`,
2026-11-24), what changed and what was decided:

- **The desktop app and remote access:** a new scene, "On your computer, and your phone"
  (`site/src/scenes/desktop.tsx`): the desktop app's Settings, Remote access, Pair a device, a QR
  code; the phone, on the relay's "This browser isn't paired yet", taps Scan the code, pairs and
  opens the books. The install scene is now "Or run it as a server" (its printed version 1.21.1).
  Get started is two cards (the desktop app's Download; the server's command) over the shared
  steps; the macOS build's unsigned note links apps/desktop's one command. The outro keeps "Run it
  yourself, today." over both ways.
- **Lu:** a new scene, "Lu, right in the app" (`lu.tsx`): the circle on Restaurants' page opens
  Lu; it tags both Kin Soy dinners (the page shows the tags arrive) and answers with the budget
  glance. Placed between "Bring your own AI" and "Your books, in Claude".
- **Budgets and goals:** the funds scene showed a "Budgets and funds" page that's gone; it's the
  Goals page now, with the real Move money dialog. Its copy says budgets refill and goals save.
- **Copy:** Merge in Select mode (review), shared receipts from Android (receipts), scheduled bills
  merged whichever comes first (a tile), "per server" dropped; `index.html`'s description names
  Lu, goals and both ways to run it.
- **Left out:** fixes, the desktop's size work, the gateway, security and backups' encryption
  (README only), attribution beyond Lu's scene.
- **README:** the opening says both ways; "What it does" has budgets and goals, Merge, shared
  receipts, "Your phone, anywhere" and running it both ways; "Run it" has the desktop app and a
  server; Lu's path in the table; apps/desktop, compose.relay.yaml, the relay's env, services
  remote and relay, packages remote and forwarded in the layout.
- **Unchanged:** Kael's fixed words (headline, subtext, eyebrow, footer), so the app's pitch and
  the repository's description stay as they are. The skill's fixed words now include the two ways.
- **Checked:** the new and reworked scenes filmed wide and at 390 with the gate, each `rehearsal
passed` (site/REHEARSAL.md has the beats, the first tries and the lines judged intentional);
  `npx tsc --noEmit`; the built page's Get started at 1440 and 390. The video, recorded whole: 1:56 (was 1:35), 7.2 MB,
  watched as a contact sheet every 3 s. **The poster** (every link preview, the app's too) is the
  desktop scene's payoff at 99.6 s: Settings with the phone paired beside it, the phone on the
  books (Lu's payoff at 53.2 s is the other candidate).
  No `pnpm test`: nothing outside `site/` and the docs changed.
- **Published:** the page, the video and the poster on `gh-pages` ("The site, from d5ecfca"),
  checked live (the video's 7,236,299 bytes, the new scenes' titles and the description in the
  served files). The app's own link preview takes the new poster at once (it's the site's).

**Next:** what was next before (below).

## Before that (2026-12-04): a card payment's two sides pair again

Kael: two transfers in the shared book didn't pair (card payments: Capital One $520.23 and the
Fidelity Visa's, each in review twice). Pairing took only sides still uncategorized, and
history, having learned the first such payment, now stages the checking side as going to the
card. So every card payment after the first stayed in review twice, and confirming both counts
the card paid twice.

- **The fix** (`transfers.ts`; design.md, "Transfers paired in review"): a side pairs while it's
  uncategorized **or categorized as this very transfer** (its other side the other's account);
  categorized as anything else, it still doesn't. Test: a history-categorized bank side pairs
  with the card's, one categorized as a transfer to another account doesn't.
- **The live book:** nothing written yet. Once Emmer runs this release (its nightly
  auto-upgrade), the next sync (the morning's, or Sync now) pairs the two by itself.
- **Checked:** the app's transfer tests 7 of 7 (the new one fails without the fix);
  `pnpm test` passed (the app's 408). `pnpm e2e` not run: no API, UI or routing change.
- **Released:** `v1.21.1` passed whole (CI included; the macOS job waited out a run with no
  arm64 runner to be had, and passed re-run). The dmg 247 MB, the AppImage 283 MB.

**Next:** after Emmer's upgrade (nightly, or `luminous-money upgrade`) and a PNC sync, check
the shared book's two payments paired; then what was next before (below).

## Before that (2026-12-03, late): Emmer's review: the client's address behind proxies, the relay's whole, encrypted backups

A security review of Emmer (Kael asked for one) found, among things outside this repo: auth's
limits on guessing passwords counted every client as one behind nginx, the relay's per-address
limits could be dodged with a header, and the weekly backups (`.env` and all) travel unencrypted
to every machine holding the hierarchy. Kael: "Fix the proxy lockout issue. Fix the relay issues.
And yes, I want to keep it public for now. Offer the option to encrypt backups for luminous money
with a key you supply at runtime." Released as `v1.21.0`.

- **The client's address** (`packages/forwarded`, new; design.md, "Routing and auth"): the
  rightmost in `X-Forwarded-For` (after the connection's own) that isn't a trusted proxy's.
  auth took the last entry, Docker's own address for every client behind nginx, so 20 wrong
  passwords from anyone made everyone wait up to 15 minutes (shown with Traefik 3.7.14 and a
  whoami: `…, 203.0.113.9, 172.21.0.1`); the relay took the first, which the client writes (shown
  on Emmer: claims past the limit still 404 with a new header each time). auth now reads
  `LUMINOUS_MONEY_TRUSTED_PROXIES` (the gateway's; passed in compose.yaml), and an IPv6 client
  counts by its /64 there too.
- **The relay's whole** (design.md, "Remote access"): `LUMINOUS_MONEY_RELAY_MAX_TUNNELS` (1,000:
  WebSockets at once, handshakes included) and `LUMINOUS_MONEY_RELAY_TOTAL_BYTES_PER_SECOND`
  (off: one bucket every tunnel also draws from, `Bucket` in tunnels.ts). Emmer's will be 200 and
  2 MB/s (~/Setup).
- **Encrypted backups** (design.md, "Operating it"; deploying.md, "Encrypted backups"):
  `luminous-money backup --encrypt-to KEY` (age: an `age1…` or SSH public key, or a file of them;
  repeatable), sealed as it's compressed; `restore FILE --identity KEYFILE`, opened once before
  anything stops. Upgrades' own backups stay unencrypted. Needs age on the host, only for this.
- **~/Setup (not this repo):** Emmer's weekly hook encrypts to `LM_BACKUP_RECIPIENTS` once set
  (empty for now: Kael makes the key), and copies only encrypted archives off the machine; nginx
  passes only `$remote_addr` as `X-Forwarded-For` to both, which fixes the relay's half before
  the release; the relay's two caps; plus Kael's OS asks (Raspberry Pi and Docker updates,
  a Sunday 04:00 reboot, no desktop, no Bluetooth). Emmer picks it all up with `setup.sh emmer`.
- **Checked:** `pnpm test` passed (forwarded's 7, auth's 35 with one new, the relay's 16 with
  three new). `pnpm e2e`: the API suite and the command passed (its new step: an encrypted
  backup, refused without its key, restored with it); the browser 159 of 161, the two that timed
  out the known flakes (brokerage linking, "going to a date"), both passing alone on a fresh
  stack. ~/Setup: the scripts' syntax, the units by `systemd-analyze verify`, the apt file by
  `apt-config`; nothing run on Emmer.

- **Released:** `v1.21.0` passed whole (CI's e2e included; the images, the bundle, both
  installers). Emmer not upgraded yet: auth's fix comes with its nightly auto-upgrade, the
  relay's with its Sunday pull (or `sudo systemctl start compose-update@luminous-relay`).

**Next:** Kael runs `setup.sh emmer` (the steps are in ~/Setup/docs/emmer.md's sections 5 and 6),
makes the backup key and sets `LM_BACKUP_RECIPIENTS`; then the Mac run of `v1.20.0`/`v1.21.0`.

## Before that (2026-12-03, night): the desktop's gateway is its own; one process for the TS services tried

Kael: try running the desktop's Node services in one process (commit it if it works, else leave
it on a branch), then "give the Traefik idea a shot … fine to just write our own gateway if
we're not getting any real value out of Traefik". Not released.

- **Measured in PSS first** (RSS counts shared pages in every process, and overstated it): the
  stack was 444 MB, Traefik the biggest at 86; the host 54; app 56, ai 36, mcp 35, lu 32, auth 29;
  ledger 52, shops 60. v1.19's host change saved about 100 MB, not the 300 RSS said
  (design.md's "size is for later" has it corrected).
- **One process for the TS services: no.** As worker threads in one runtime/node (each its own
  environment, `.env` files merged beneath as dotenv would, its own log, restarted with
  back-off), all five worked, and took 184 MB PSS against 186 as processes: each service's cost
  is its V8 isolate and modules, which a worker has too; Node's binary was shared already.
  Committed on the local branch `desktop-workers` (not pushed), not wired in.
- **The gateway is the host's own** (`src/gateway.ts`, in the host process): what routes.yml
  uses (Path/PathPrefix, longest first; forwardAuth, headers' six options, redirectRegex), read
  from routes.yml as staged JSON (`stage/gateway/routes.json`, js-yaml at staging); anything
  else in the file stops it at start. Access log in `logs/gateway.log`. Traefik is gone from
  `runtimes.mjs`; the host removes the old `gateway/` (and `host-profile/`) folders.
  - **Against Traefik** (a throwaway harness: both on the same routes, every service an echo
    that also plays auth's verify, 22 kinds of request): differences found and fixed (the
    security headers duplicated instead of replacing the service's, by case; 404's nosniff;
    forwardAuth's Host; the redirect's body), then none. SSE streams through at once.
  - **Results:** the stack 444 → 367 MB PSS (the host 55 with the gateway); the AppImage 335 →
    271 MB here (CI's came out 16 MB smaller last time), 990 → 815 MB unpacked.
- **Checked:** desktop tests 18 of 18 (gateway.test.ts: the released routes all understood,
  anything else refused, auth asked first and only its identity passed on, its refusal passed
  back, a write's body, the headers over the service's and the PWA's policy on its pages, the
  redirect, 404, 502). The dev build's Setup run again under Xvfb, into the app (a book made
  through the session check, the PWA's headers). `pnpm test` passed (the desktop's 18 in it). Not `pnpm e2e`: the
  server's stack is unchanged.

- **Released:** `v1.20.0` passed whole (CI's e2e included; the images, the bundle, both
  installers): the dmg 279 → 235 MB, the AppImage 319 → 270 MB. Emmer not upgraded. Kael
  decided against starting or downloading shops only on Amazon's first use (about 60 MB
  running, 30 MB of the download).

**Next:** Kael's Mac run of `v1.20.0` (Setup, Activity Monitor). Then the relay on Emmer.

## Before that (2026-12-03, evening): the desktop's size and memory, the easy part; `v1.19.0`

Kael: "Both Electron apps are absolutely gigantic … Is there any low-hanging fruit that doesn't
require a total re-architecture?", then: commit the Argon2 work (below), release the whole as
1.19. Measured on Linux first: 1.2 GB unpacked; running, the stack took 1,050 MB, 440 MB of it
the host's Chromium processes (GPU, network, zygotes) though it only runs processes.

- **The host runs as plain Node** (`ELECTRON_RUN_AS_NODE`, `src/host-main.ts`): one process of
  120 MB. Nothing it imports touches Electron (`paths.ts` works out the app's folders itself;
  `hostCommand` moved to `client.ts`). From an AppImage it's started through the AppImage with
  its entry under `APPDIR`, and `--no-sandbox` after `--` (AppRun adds it otherwise, and Node
  refuses it). The control socket is its lock; a jump in its clock (waking) reconnects remote
  access, as `powerMonitor` did. Its old Chromium profile (`host-profile/`) is removed.
- **Disk:** Playwright's driver on runtime/node (`PLAYWRIGHT_NODEJS_PATH`; its own Node, 122 MB,
  not staged); only this platform's native packages staged (`dropOtherPlatforms`); echarts and
  ledger-graphs-ui are the app's dev dependencies (the PWA's, bundled; the app's image loses
  them too); Chromium's strings in English only.
- **Fixed on the way:** a service whose program is missing crashed the host (an unhandled
  `error` on spawn): it's logged and the service is down.
- **Results (Linux):** unpacked 1.2 GB → 990 MB, the AppImage 390 → 335 MB, running 1,050 →
  750 MB. macOS should save much the same, less the Node it now ships (the Argon2 fix):
  measure the 1.19 dmg.
- **Checked:** the dev build's Setup run again (Playwright's Electron driver) with the host in
  Node mode; the AppImage (extract-and-run: FUSE isn't allowed in this sandbox) starting its
  host through itself (its entry under `APPDIR`, `--no-sandbox` after `--` and AppRun adding
  none, on this machine's restricted user namespaces), 111 MB, answering after the app was
  killed; Playwright's driver on runtime/node. Desktop tests 13 of 13 (one new: nothing the host
  imports is Electron's). `pnpm test` passed; `pnpm e2e`: API and the command passed, the browser
  156 of 161: five timed out at 5 s on server-side work (brokerage linking, "going to a date",
  the ledger's paging, two CSV imports), and all 19 of their three files passed alone on a fresh
  stack. More flakes in one run than before: watch the release's own e2e.

- **Released:** `v1.19.0` passed whole (CI's e2e included; the images, the bundle, both
  installers). The installers: the dmg 358 → 279 MB (with the Node it now ships), the AppImage
  390 → 319 MB. Emmer not upgraded.

**Next:** Kael's Mac run of `v1.19.0` (Setup, the size, memory in Activity Monitor). Then the
relay on Emmer (below). The rest of size is M99's: Traefik, one Node for the TS services.

## Before that (2026-12-03, later still): the desktop on a Mac: Argon2, and Setup makes the account

Kael installed the dmg on his Mac and couldn't make an account: auth's sign-up threw
`ERR_CRYPTO_ARGON2_NOT_SUPPORTED`. And: "let's have the setup wizard fully create the admin
account", in two steps (his wording kept on the cards).

- **The cause:** on macOS the TypeScript services ran on Electron's own Node (to save another
  Node's size), and Electron's Node is built on BoringSSL, with no `crypto.argon2` (seen here on
  Linux too: `ELECTRON_RUN_AS_NODE=1 electron -e …` throws it; runtime/node's 24.23 hashes).
  **The fix:** `scripts/runtimes.mjs` fetches Node 24 for macOS (darwin-arm64, darwin-x64) as
  for Linux, and `paths.node()` is the only runtime (`nodeRuntime()` and its Electron fallback
  are gone). Untried on a Mac: the release's dmg is the test.
- **Setup, step 1 (Admin account):** name, email, password. It saves the email (allowed, and the
  admin), then the app's `create-account` waits for the stack and signs up in a hidden page at
  the stack's origin, in the window's session, so the window opens signed in (an existing
  account signs in instead: Setup run again). auth's refusals (a weak or breached password) show
  on the form. **Step 2 (Additional accounts):** the emails, one a line, or Skip; it says the
  instance is private and that Settings in the tray adds more.
- **Fixed on the way:** a settings change saved while the stack was still starting left the
  services already launched with the old settings (auth kept "no one can create an account"):
  the host now waits for the start and restarts them. A settings save may take that long, so
  the app gives `PATCH /settings` five minutes.
- **Checked** under Xvfb with Playwright's Electron driver on the dev build (fresh home each):
  the weak password refused on the form; the account made and the extra emails saved; the window
  on the PWA's onboarding, signed in (`/me`). Then Skip; and Setup again over the same account
  (settings' emails cleared), a wrong password refused, the right one signing in. Desktop tests
  12 of 12; `pnpm test` passed. Not `pnpm e2e`: the server stack is unchanged.

Committed; released with the size work as `v1.19.0` (Kael: not on its own).

## Before that (2026-12-03, later): Remote access, part two (direct), built; `v1.18.0`

Part two of [the plan](docs/milestones/remote-access/PLAN.md), the same day: the phone goes
straight to its instance when it can (the same Wi-Fi, or through both routers), and back through
the relay when that goes. The plan's "As built, part two" has the details.

- **The relay:** a STUN server (`src/stun.ts`, binding requests only, limited per address; UDP
  3478, `LUMINOUS_MONEY_RELAY_STUN`), named in `/_relay/v1/info`; `compose.relay.yaml` publishes
  it.
- **The endpoint:** `src/direct.ts`.
  - `/_remote/direct` answers a phone's sealed offer, on node-datachannel's W3C polyfill, every
    channel on one UDP port (`LUMINOUS_MONEY_REMOTE_DIRECT_PORT`, 7391;
    `LUMINOUS_MONEY_REMOTE_DIRECT=off` for none).
  - Each channel carries the tunnel's streams, for the device that set it up; one per device,
    closed when idle 5 minutes or the device is removed.
  - `DELETE /direct` on the control API closes them all; `remote status` shows them.
- **The phone:** `web/connector.ts` (`/_relay/connector.js`), added to the app's page by the
  service worker (the endcap's one edit in flight).
  - It holds the channel (a Web Lock), signals through the worker, and acknowledges each request
    at once.
  - It tries again on network changes, when shown, and every minute (backing off to five).
  - The worker sends non-page requests direct when it can; with no acknowledgement, or the
    channel gone before the answer began, it resends through the relay (writes as the same
    sealed bytes, reads sealed afresh).
- **Fixes found on the way** (the endpoint's replay window):
  - a resend's unread body was cancelled, which reset its answer (now read to its end);
  - two copies arriving together could both run (an ID is now noted as soon as it's read);
  - the relay ends a stream answered before its request was all sent.
- **Servers and the desktop:**
  - `luminous-money remote on --no-direct`;
  - compose.yaml and env.example's direct keys;
  - Settings → Remote access → More: "Connect directly…";
  - the release checks node-datachannel loads on amd64 and arm64.
- **Tests:** endpoint 17 (a Node phone on node-datachannel over a real channel; a resend, and a
  copy arriving meanwhile, done once), relay 13 (STUN), and the browser suite's remote spec, 5:
  direct by itself, then the channel closed and the page carrying on through the relay. That spec
  passed four runs in a row. `pnpm test` passed; `pnpm e2e`: API 123 of 123, browser 160 of 161
  (`review.spec`'s "a chosen account's name can be edited into a new account's" failed once and
  passed alone on the rerun, with the remote spec again: a flake not seen before), and the
  command's test.

**Next:** with Kael, the relay on Emmer (below), then Kael's runs: relayed away from home, and
direct at home. Emmer's own Luminous Money stays as it is.

## Before that (2026-12-03): Remote access, part one (relayed), built; `v1.17.0`

Kael: "Go ahead and build it and publish the releases as you go. Remember we need to build the
actual relay server as well. When you've tested it, we can stand it up on emmer." Part one, the
relayed path, is built and released. [The plan](docs/milestones/remote-access/PLAN.md)'s "As
built, part one" has what building changed and what's untried; design.md's "Remote access" has
the reasons.

- **`packages/remote`** (`@luminous-money/remote-protocol`): WebCrypto and web streams only, run
  in the phone's service worker and in Node alike.
  - **Pairing:** an X25519 exchange authenticated by the QR code's fragment secret.
  - **Sealing:** chunked AES-GCM, keys per request by HKDF, chunks bound to request, direction,
    number and end.
  - **The tunnel's multiplexer,** with credit flow control.
  - **The cookie jar.**
- **`services/remote`, the endpoint:**
  - the instance's Ed25519 key and ID, the tunnel (reconnecting, backing off);
  - pairing, devices (`devices.json`, versioned edits);
  - each request opened, checked (device, clock, replay window), sent to the gateway's plain
    HTTP port with the phone's address, and its answer sealed as it streams;
  - writes' answers kept by request ID, so a resent write is done once;
  - a control API on `control.sock` (and its command, `dist/cli.js`), and the daily relay watch.
    It passes no `Origin` on (auth with email compares it with its public URL). Off, it idles.
- **`services/relay`:** Hono and `ws`, stateless.
  - **What it does:** tunnels by key, pairing IDs spent once, sealed requests piped both ways and
    paced, limits.
  - **What it serves phones** (`web/`, built with esbuild, hashed into `relay-web.sha256`): the
    loader (pair from the link, Scan, Paste link), and the service worker (seals everything,
    cookie jar, offline shell, share target). The worker is also served at `/ui/sw.js` with the
    paired instance's version, so the PWA's own update flow takes in an instance's upgrade.
  - **How it runs:** `compose.relay.yaml` and `deploy/relay.env.example`, with HTTPS from the
    release's gateway image (the `https` profile) or behind a proxy.
- **Servers:**
  - compose.yaml's `remote` (the `remote` profile, host networking, `data:/data`);
  - `luminous-money remote on [--relay URL] | off | pair | devices | rename | remove | status |
identity --new`;
  - `status` shows it, `backup` adds `data/remote`;
  - env.example's keys; docs/deploying.md's "Remote access" and "Running a relay".
- **The desktop:**
  - the supervisor's optional services (`remote` runs only while it's on);
  - the host's `POST /remote` (to the endpoint's socket), `remote` in its status;
  - reconnecting on resume, a tray line;
  - Settings → Remote access (on/off, the relay, devices with Rename and Remove, Pair a device
    with the endpoint's QR SVG, More: another relay, new identity, off);
  - backups add `data/remote`; `remote` staged with the services.
- **Releases:** bake's default and release groups have `remote` and `relay`; the workflow tags
  their `latest` and attaches `compose.relay.yaml`, `relay.env.example` and `relay-web.sha256`
  (read from the published relay image).
- **The PWA and the app's services: unchanged.** A check in `pnpm test` keeps the protocol out of
  them and the relay's code out of the PWA's build.
- **Tests:** protocol 28, endpoint 13 (relay, endpoint, gateway and phone in one process), relay
  12, desktop 12. A browser suite through a real relay (`tests/ui/src/remote.spec.ts`, 4: the
  e2e stack's `relay` and `remote`, which pairs through the endpoint's control socket on a shared
  volume). `cli-test.sh`'s remote step. The Settings card checked in Chromium with a stand-in host,
  light and dark. `pnpm test` passed; `pnpm e2e`: API 123 of 123, browser 159 of 160
  (`ledger.spec`'s "going to a date" timed out, the known flake: it passed alone on the rerun,
  with the remote spec again), and the command's test (its remote step too).

**Next:** with Kael, stand the relay up on Emmer.

- The `remote` and `relay` images were public from the start (anonymous pulls work).
- Add DNS for `relay.luminous.money`, and an nginx server block (docs/deploying.md has one).
- Install `compose.relay.yaml` with `LUMINOUS_MONEY_RELAY_URL=https://relay.luminous.money`.
- Kael's run: the desktop or a server, `remote on`, pair a phone.

Then part two (direct: STUN, WebRTC, switching). Emmer's own Luminous Money stays on its version
(it has a domain; it doesn't need remote access).

## Before that (2026-12-02): Remote access, planned and revised with Kael

Kael (2026-12-01): remote access for a desktop, modelled on Syncthing, through a public proxy
(anyone's own too, from the release), with Pair Device, a phrase and a QR code, and calls
encrypted with a shared key. Kael asked two questions (typing the phrase into the proxy's page is
insecure; can the proxy "install the UI"?), then for a detailed plan in a new milestone, up next.
Claude's first draft passed TLS through to a subdomain per desktop. Kael (2026-12-02) set that
aside, and then decided:

- no per-instance subdomains;
- the relay is trusted to serve the UI honestly, not with the data;
- cookies kept by the service worker are fine;
- several instances per browser only if easy (they aren't);
- the encryption is an endcap that doesn't change the app, and a direct install never runs it;
- servers support it too (a Pi at home: direct at home, relayed away), switching between direct
  and relayed by itself as Syncthing does;
- the QR code's fragment secret over a typed phrase (approved).

Kael said "continue" without picking among Claude's options for the direct path, so the plan
takes Claude's defaults as calls 15 to 19. No code changed.

- **The plan:** [docs/milestones/remote-access/PLAN.md](docs/milestones/remote-access/PLAN.md):
  the brief, Kael's revision and decisions, the trust model, the endcap, both paths, the relay,
  the endpoint, desktops and servers, updates, security, risks, tests, 13 steps, 22 calls
  (approved by Kael) and 3 open questions; the first draft is summed up at its end.
  **[The overview](docs/milestones/remote-access/overview.html)** explains it in pictures (open it
  in a browser). design.md's "Remote access" has the reasons in short; PLAN.md has it next in
  Ahead; M99's Remote access line points to it.
- **The shape:**
  - The relay serves a loader and a service worker on its one origin. The service worker seals
    every request (pages, files, API, downloads, Lu's stream, the share target) with the device's
    key and keeps the instance's cookies in a jar of its own.
  - Relayed: down the WebSocket the instance's `remote` endpoint holds open to the relay.
  - Direct (Claude's defaults):
    - a WebRTC data channel, held by a connector script the service worker adds to the app's
      HTML (the endcap's one in-flight edit), set up by a sealed request through the relay;
    - the LAN, or through the routers with the relay's optional STUN;
    - requests move to it when it opens and are resent relayed when it fails; kept answers keep
      writes from running twice.
  - The endpoint opens requests and sends them to the gateway's plain HTTP entry point. The PWA
    and the services don't change, and the relay answers the PWA's own `/ui/sw.js` with its
    service worker.
- **The pieces:**
  - `packages/remote` (sealing, pairing, streams, cookie jar);
  - `services/remote`, the endpoint: a container under compose's `remote` profile on a server,
    with host networking, managed by `luminous-money remote …`; a child of the host on a
    desktop, managed in Settings;
  - `services/relay` (stateless, plain HTTP behind a TLS front, optional STUN; its image,
    bundle and the hashes of what it serves in every release, checked daily by each instance);
  - no change to the PWA or the app's services.
- **Nothing to test:** docs only.

**Next:** Kael approved the calls (2026-12-02), and asked three things answered in the plan:
the app and services don't change; the phone gets the app by scanning the computer's QR code and
installing the PWA from the browser; updates come through the PWA's own flow (call 22). Step 1
(`packages/remote`) can start. The open questions (where the public relay runs, who may use it,
its limits) wait for step 7.

## Before that (2026-12-01, evening): an occurrence takes in the bank's row that came first; Merge, `v1.16.0`

Kael: paid on the 27th, the payroll occurrence (due the 30th) sat beside it as a duplicate (he
has since deleted it); run the matcher when occurrences are posted, and add a **Merge** bulk
action that links the selection the way the matcher does. Commit and release; don't upgrade
Emmer. design.md's "Merging" has the calls and their reasons.

- **`server/merge.ts`:** one primitive. The transaction that didn't come from an import stays
  (among imports alone, the confirmed one, else the earliest); the others go and their rows hold
  it (`matched`); it takes the bank's amount (blank split, or a two-split's other side) and
  date; confirmed if any was, the rows' matches final then, proposed otherwise. Refused: two
  that didn't come from imports, attachments on one going, a kept one with no split in a row's
  account. `db.setRows` takes candidates now (the kept one is put first); `matcher.ts`'s
  `candidate` is shared.
- **The generator** (`schedules.ts`, `stageOccurrences` and `bankMatches`): each occurrence is
  matched against transactions staged from bank rows in its accounts (`db.bankRows`); an
  unconfirmed one is merged into the staged occurrence, a confirmed one stands for it (nothing
  staged, recorded as the occurrence). Loans keep their own fill-in. A backfilling new schedule
  gets it too.
- **Merge:** `op: "merge"` on `…/transactions/bulk`; "Merge N into one" in Select mode's
  Actions (asks first; disabled under two); `write_merge_transactions` in the tools (review's
  skill), so Lu and MCP can.
- **Tests:** app's bulk 5 (merge) and schedules 3 (occurrences meeting the bank's rows); browser
  `merge.spec.ts`. `pnpm test` passes; `pnpm e2e` passes (156 in the browser; a first run's
  ledger "go to a date" test timed out loading under load, and passed on the rerun).
- **Released:** `v1.16.0` passed whole (the server's images and bundle, both installers), and
  CI passed. Emmer not upgraded (Kael's call).

**Next:** Kael upgrades Emmer when he chooses (`./luminous-money upgrade 1.16.0`; still on
`v1.12.0`) and the next end-of-month paycheck shows whether it takes in the bank's row. Then
what was next before (Lu's key and its evals; docs/PLAN.md's Ahead).

## Before that (2026-12-01, later): Lu, the in-app assistant, built, `v1.15.0` and `v1.15.1`

Kael: implement the plan and release; learning nightly, never a chat twice, its learnings as
alerts with no confirmation (deletable); MCP getting Lu's things is low priority; files early;
and (mid-build) every way into Lu hidden without a key. Built whole, in one change set.
[The plan](docs/milestones/.archived/lu/PLAN.md) (archived: done) has "As built" and the 17
calls; design.md's "Lu, the in-app assistant" has the reasons; M99's "Lu" has what's left.

- **Attribution** (step 1): `auth`'s `/verify` answers `X-Acting-Via` (`app`, `token;name=…`,
  `mcp;client=…;name=…`), which Traefik puts on every request (routes.yml's
  `authResponseHeaders`), replacing a forged one. The ledger records it on each `change` row
  (`actor.py`: a context variable set by ASGI middleware; migration 18) and answers
  `GET …/directives/{id}/history`; `app` passes it on (`acting.ts`, `AsyncLocalStorage`), keeps
  its own changes in `activity` (migration 29, `activity.ts`), and names who
  (`…/transactions/:id/history`, `…/activity`). MCP forwards it. Shown on a transaction's page,
  rules', schedules' and loans' (`components/Attribution.tsx`).
- **`@luminous-money/tools`** (step 2): MCP's tools, schemas, skills and upstream client, moved;
  `surfaces` (the new `settings` tools are Lu's), `done` (what a write did), gating and `explain`
  shared. MCP unchanged but for listing only its surface.
- **`ai`** (step 3): `POST /me/chat` (one model step on the person's key, streamed as JSON
  lines; prompt caching, compaction, the refusal fallback; system messages folded into the
  person's turn for models without them), `/me/lu` (key, model, monthly limit: `ai_person`),
  `/me/usage` (the Chats bucket: `ai_person_usage`); the fake provider plays scripts (`/tool`,
  `/text`, `/fail`, echo). Categorizing reads the book's memories from `lu` (its guidance adopted
  once); `LU_URL`, `AI_CLAUDE_CHAT_MODEL`.
- **`services/lu`** (step 4): chats as append-only events, the turn runner (`runner.ts`), one
  context system message per turn (`context.ts`), Lu's tools (`lutools.ts`: blocks, ask, working
  set, memories, skills, routines, title, files), SSE with heartbeats, files (`files.ts`),
  routines (`routines.ts`: schedules, gathered events, review and budget checks, ceilings),
  learning (`reflect.ts`), `/internal/events` from `app` (`lu.ts` there: syncs, imports,
  receipts) and `/internal/books/:book/memories` for `ai`. In compose, bake, routes, the release,
  the CLI's health, the e2e stack and the desktop app's services.
- **The PWA** (steps 5 to 7): `components/Lu.tsx` (the circle, rising above action bars; the
  docked panel or the phone's modal; chats, the tray, blocks, Markdown with `lu://` chips, the
  composer with files and the page chip), `lib/lu.ts` (API, the live chat, the provider),
  `lib/luText.ts` (links, Markdown, pages), `pages/LuSettings.tsx` (`/lu`: memories, skills,
  routines, notices), "Your key for Lu" on the AI page (guidance points to memories), Ask Lu… and
  Add to chat in Select mode (`useBulkActions`), Ask Lu about this on a transaction's, an
  account's and a fund's page.
- **Evals** (step 8): `tests/evals` (`pnpm eval [smoke|full|plumbing]`): its own stack, synthetic
  books, 14 cases, graders (the book after, the path, the answer, a judged rubric), the
  fingerprint (`fingerprint.ts`, CI's non-blocking `lu-fingerprint` job), `eval.yml` (by hand,
  `ANTHROPIC_API_KEY` secret). Plumbing passes; **the real suites haven't run** (Kael's key and
  go-ahead first), so there's no baseline yet.
- **Tests:** lu 18, ai 33 (Lu's 10), app 399 (attribution's 5, Lu's text 5), auth 34, mcp 10,
  tools 4, the ledger's attribution 3; e2e `lu.test.ts` (6) and browser `lu.spec.ts` (5).
  `pnpm test` passes; `pnpm e2e` passes (123 API, 155 in the browser, the command). Its first
  run failed 9 AI-page tests: "Your key for Lu"'s Provider matched theirs (Playwright matches
  names by substring), so it's "Lu runs on" now; and the phone's overlap check raced the
  circle's first measurement under load, so it polls.
  Screenshotted at 1280 and 390, light and dark: found and fixed the composer pushing Send out of
  the panel, the circle over a bar that wasn't stuck to the bottom, a clipped title, ratings on
  every step, and a phone's modal reopening over the page.

- **Released:** `v1.15.0` published the server (images, bundle) and the AppImage, and CI passed
  (`test`, `lu-fingerprint`), but its macOS job ran out of open files again, this time signing:
  `@electron/osx-sign` reads every file in the app at once, and `stat`s through pnpm's links, so
  it opens the same packages many times over (57,000 files for 1.14's bundle, counted on the
  stage). The job's `ulimit -n 65536` never helped past the runner's kernel, which caps a
  process at 10,240 (`kern.maxfilesperproc`): 1.14.3 squeaked under it, Lu's bundle didn't. The
  job raises `kern.maxfiles` and `kern.maxfilesperproc`, then the limit, to 524,288, and prints
  it. **`v1.15.1`** is that fix alone: its release passed whole, with both installers
  (`luminous-money-1.15.1-linux-x86_64.AppImage`, `luminous-money-1.15.1-mac-arm64.dmg`), and
  CI passed.

**Next:** Kael sets his key for Lu (the AI page) on Emmer after upgrading (`./luminous-money
upgrade 1.15.1`; Emmer is on `v1.12.0`, his call), tries it, and says what comes up; runs
`pnpm eval smoke --baseline` (or the Eval workflow, after adding the secret) when he's happy to
spend about $1; reviews the 17 calls. Then M99's "Lu", or the order in docs/PLAN.md's Ahead.

## Before that (2026-12-01): the desktop app, built whole, `v1.14.0` to `v1.14.3`

Kael: the spike is a success; asked whether there's a better way than Electron, chose to keep it
for the window and tray and split the host from it, ahead of the services' changes; write the
milestone's detailed plan, build all of it, commit once (the milestone, not the spike alone) and
release, but don't upgrade Emmer. [The plan](docs/milestones/.archived/desktop/PLAN.md) (archived:
done) has the shape, Kael's nine decisions, the calls made and the findings; design.md's "The
desktop app" has the reasons; [apps/desktop/README.md](apps/desktop/README.md) says how to use and
build it.

- **The shape:** one executable, two processes. The host (`--host`: Electron with no window,
  headless on Linux) runs the services (`supervisor.ts`), the settings, backups and restore, behind
  a control API on `host.sock` (`control.ts`). The app (`gui.ts`, `client.ts`) finds or starts the
  host, takes over one of another version, shows the PWA, the tray, Setup and Settings
  (`ui/settings.*`, `preload.cts`). Start at login opens the app hidden.
- **The services' changes:** `HOST` (auth, app, ai, mcp; the desktop says 127.0.0.1); auth's
  `LUMINOUS_MONEY_CONFIRMED_EMAILS` (emails vouched for, confirmed at sign-up or login; in
  compose.yaml, env.example and deploying.md too); app's `LUMINOUS_MONEY_DEPLOYMENT` (the System
  page's advice); shops' `ensure_browser` (Amazon's Chromium downloaded the first time).
- **Releases:** the release workflow's `desktop` job builds the AppImage (ubuntu-latest) and the
  dmg (macos-latest, arm64, ad-hoc signed) and attaches them to the release
  (`luminous-money-<version>-<os>-<arch>.<ext>`). **`v1.14.0`** published the server (images,
  bundle) but no installers: the job ran `pnpm stage`, which is pnpm 11's own command (staged
  publishing), not the script. The script is `pnpm services` now (the job's steps were then run
  locally, through to the AppImage), each platform's build no longer cancels the other's
  (`fail-fast: false`). **`v1.14.1`** attached the AppImage, but macOS's packaging refused the
  staged services' dangling links (pnpm hoists each service's link to its own source; `stage.mjs`
  drops links that don't resolve inside the service now), and the Mac app was named
  `luminous-money.app` (`executableName` is Linux's alone now). Running the AppImage again found
  two more, fixed: the app's status loop could overlap itself while a host started, starting two
  (one look at a time, one start at a time; the host takes Electron's lock on its own profile),
  and a stopped host could stall in `app.exit` (it exits after 3 s regardless). **`v1.14.2`**
  attached the AppImage; macOS ran out of open files packaging (its default is 256: the job
  raises it). **`v1.14.3`** is the release with both installers
  (`luminous-money-1.14.3-linux-x86_64.AppImage`, `luminous-money-1.14.3-mac-arm64.dmg`); its
  macOS job first waited 15 minutes for a runner GitHub didn't have (macOS arm64 capacity) and
  was cancelled, then passed rerun (`gh run rerun <id> --failed`).
- **Checked on Linux** (dev build and AppImage, under Xvfb through the DevTools protocol): Setup;
  sign-up with the admin confirmed and the System page's desktop advice; Settings (backup, reset
  link, save, restore, start at login); Stop leaving nothing; the backup before a new version's
  first start; a new version opened while the old runs taking over; the host outliving the app.
  Fixed on the way: a second copy broke the first's network (an `await` before the lock), and the
  version is read once.
- **Tests:** the desktop's 9 (`apps/desktop/test/stack.test.ts`), auth's 2 (vouched emails), app's
  1 (deployment) and a browser test (`system.spec.ts`, the desktop's advice, the facts routed),
  shops' 2 (`test_browser.py`). `pnpm test` and `pnpm e2e` pass (150 in the browser, the API
  suite, the command). This machine's Node is 22 (no `crypto.argon2`): run the TS tests
  on `apps/desktop/runtime/node` (Node 24) outside Docker.
- **Left over** (M99's "The desktop app"): signing, notarization and auto-update (Kael's keys);
  the internal key; remote access; Intel Macs, Linux arm64, Windows; size; Kael's macOS run
  (sharp, the tray, start at login); a browser test of Settings.

**Next:** Kael tries the dmg on his Mac (the README's "On a Mac, unsigned"). Emmer stays on
`v1.12.0` (Kael: don't upgrade it); `./luminous-money upgrade 1.14.3` there when he says. Then Lu.

## Before that (2026-11-30, later still): the desktop app's spike, working on Linux

Kael: an Electron app people download and run as a self-contained local service (the web UI
unchanged, a [Lu] tray to manage it); build the spike, which he runs on Linux and macOS (no
Windows). [Its plan](docs/milestones/desktop/PLAN.md) has the shape, Kael's seven decisions, the
spike's findings and steps 2 to 7; design.md's "The desktop app" has the calls with their reasons.

- **Built:** `apps/desktop/` ([its README](apps/desktop/README.md)). `scripts/runtimes.mjs` fetches
  Python 3.12 (python-build-standalone), the gateway's Traefik (the version
  `deploy/gateway/Dockerfile` pins), uv, and on Linux Node 24; `scripts/stage.mjs` builds the
  services into `stage/` (TS ones by `pnpm deploy`, Python ones by `uv pip install --target`).
  `src/`: `services.ts` (one entry per service), `supervisor.ts` (start, health, restart with
  back-off, stop, leftovers after a crash), `gateway.ts` (Traefik's static config, and
  routes.yml's URLs pointed at local ports), `settings.ts` (a `.env` with a server's keys, first
  run's keys and kept port), `main.ts` (the window, the tray, the lifecycle).
  `electron-builder.yml` packages an AppImage, and an ad-hoc signed dmg on a Mac.
- **No service changed.** Repo changes around it: `apps/*` in the workspace (and in `test:unit`
  and prettier's globs), `allowBuilds` for Electron's install script, `ELECTRON_SKIP_BINARY_DOWNLOAD`
  in node.Dockerfile, and its dockerignore leaving out the desktop's builds but taking in
  `deploy/gateway/routes.yml` (the desktop's test reads it).
- **Proven on Linux, from the AppImage:** up in about 20 s; the PWA in the window with its service
  worker in control; sign-up through the UI; a book through the gateway; data and the port kept
  across restarts; a killed service restarted; Quit stops every child; a start after a crash stops
  what the last run left. sharp under Electron's Node on Linux logged GLib-CRITICAL on every
  image, so Linux bundles Node 24 (macOS stays on Electron's, unless Kael's run says otherwise).
  The AppImage is 400 MB (1.2 GB unpacked).
- **Tests:** `apps/desktop/test/stack.test.ts` (it runs every compose.yaml service; routes.yml's
  URLs all become local; settings made once, mode 600). `pnpm test` passes (the desktop's 4 in
  the workspace check with the rest: app 388, auth 32, ai 24, mcp 10, and the ledger's). `pnpm e2e`
  wasn't run: no service, route or UI changed.
- **No real data in it yet:** auth, app, ai and mcp listen on every interface and trust
  `X-User-Id`, which Docker's network hides on a server but nothing hides on a desktop. Step 2's
  `HOST` (and the internal key) closes it; the README says so.
- **Not committed** (Kael didn't ask yet), so the Mac needs it committed and pulled first.

**Next:** Kael builds and tries it on his Mac (`apps/desktop/README.md`'s "On a Mac, unsigned"
has the steps and the five things to check); then step 2, the services' changes (`HOST`, routes'
services in their own file, the system page by deployment, snapshot's extra file, an internal key).

## Before that (2026-11-30, later): a goal's Delete, a fund page's Add…, `v1.13.0`

Kael: fix a fund page's spacing; hold its Add… form (with a loading indicator) until the account
shows, and make its account choice the searchable picker, read-only; finish what the last
session left (the restore, the project files, a commit, a release, but no upgrade of Emmer); add
a Delete to goals (dangerous, no confirmation, every mention of it); and replace his Property
goal, which owned `Assets:Property` (the house's whole value) and overdrew Unallocated.

- **Delete** (design.md's "Budgets and goals", Kael's calls): the ledger's `funds.delete` takes
  a fund and every mention of it in one write (links, budget versions, moves with Unallocated;
  a move with another fund keeps that side; splits' `fund:`; budgets' leftovers), and `app`'s
  `DELETE /books/:book/funds/:fund` then forgets its rules, schedules and stars
  (`db.forgetFund`, sharing `followFund` with renaming). The PWA and MCP's `delete_fund` go
  through `app`. A goal's page has Delete…, a dialog that says what goes (Cancel focused);
  a budget's shows only with no history, through the same dialog. Kael first asked for no
  confirmation, then (the same day, after `v1.13.0`) for one: released as `v1.13.1`.
- **A fund's page:** its cards in a `.stack` (they touched); Add… uses `PickerField` (the
  account search, no "Create account"), and its fieldset freezes with "Adding …" until the page
  has read the account in (`useCreateLink` settles: its invalidation is awaited).
- **Tests:** `test_funds.py`'s deleting test (balances, moves, splits, reconciliation marks),
  `funds.test.ts`'s forgetting, `goals.spec.ts`'s Add… and Delete… (Cancel keeps it, Delete takes it).
- **Kael's book on Emmer** (still `v1.12.0`, by its API; the figures are in the private
  snapshot, `funds-before.private.md`): Kael had restored the belongs-to links by hand (and put
  the HSA in Retirement); the restore's step 3 made the Groceries and Baby budgets owning their
  expense accounts, starred. Property was deleted (its link first, so v1.12.0 allowed it) and
  made again, muted, owning the house and its mortgage (the two leaves) from the purchase: it
  holds the equity the snapshot has, to the cent, and Unallocated is above zero again. The
  restore's scripts were kept outside the repo (they name real accounts).
- **Step 5's rest, as Kael settled it** (done on Emmer the same evening): a muted Escrow goal
  owning the escrow account from its opening (kept apart from Property, so Property is the
  equity alone, as New loan sets loans up); the other-dividends account renamed (through `app`)
  to `Income:Dividends:Fidelity:Joint-WROS` and belonging to Wedding from 2026-11-03, the
  day Wedding got its shares (from its opening would have given Wedding the dividends before);
  and the two house repairs named Special Home Maintenance and Repair on their expense splits
  (Select mode's Fund…, reconciliation kept). That goal holds shares, not cash, so Unallocated
  covered both, and the newer one is a cover in Notifications (Take it from… if he wants another
  fund to bear it); both are off the monthly bar.
- **Checked:** `pnpm test` passes (app 388, MCP 10, the ledger's). `pnpm e2e`: the API suite
  and the command pass; the browser suite passed but for the 200-row ledger and a brokerage's
  Read again, which timed out under load and passed run alone (with goals, budgets and loans
  run again too). The release's first run failed in loans: the tests took this month in UTC
  while the app dates by the book's zone, and it was just past midnight UTC on Dec 1 (still
  Nov 30 in Chicago). `monthFrom` in `loans.test.ts` and `loans.spec.ts` now takes America/Chicago's
  month, as their books do. A fund page was screenshotted at phone size (spaced cards, the
  picker, Add held with its spinner).
- **The confirmation** (after `v1.13.0`): `pnpm test` passes; `pnpm e2e`'s API suite and command
  pass, and its browser suite but for m17's tag filter, which passed run alone. The dialog was
  screenshotted at phone size.
- **Released** as `v1.13.0`. Emmer stays on `v1.12.0` (Kael: don't upgrade it):
  `./luminous-money upgrade 1.13.0` there when he says.

**Next:** Emmer's upgrade to `v1.13.1` (the delete confirmation, released) when Kael wants it; then Lu.

## Before that (2026-11-30): Budgets and goals, built, `v1.12.0`

Kael: pick up where the other agent left off, implement the whole milestone, commit, publish the
release, upgrade Emmer and restore his funds as the milestone's docs say. All five steps of
[the plan](docs/milestones/.archived/budgets-and-goals/PLAN.md) are done; design.md's "Budgets and goals"
has the decisions and the calls made while building it.

- **The model** (step 1): funds are budgets (`kind: "budget"`, refilled each period from
  Unallocated, `custom "fund-budget"` versions with rollover or a leftover fund and a target) or
  goals; accounts **belong to** funds (`custom "fund-account"`, nearest up the tree, budgets for
  expense accounts and goals for the rest); a split names its fund (`fund:`). What a
  transaction does, refills, covers and leftovers are worked out on every read (ledger
  `fundbook.py`, ported to `services/app/src/shared/funds.ts` for the PWA's read-out). The
  monthly total is Expenses' Fava budget; Other is it less the budgets. Old `funds:` lines,
  `budget: FALSE`, default funds, account budgets and an open's `divided:`/`main-part:` aren't
  read and drop out of a directive's text when it's next saved.
- **Ledger:** `fundbook.py` (new), `funds.py`, `budgets.py`, `engine.py`, `models.py`,
  `service.py`, `investments.py` (a trade's `from_fund`/`to_fund` on its splits), `api.py`
  (`/budgets/status`, `/spending-total`, `/funds/{name}/budget`, `/fund-accounts*`,
  `/funds/covers`), migration 16. Tests: `test_fundbook.py`, `test_funds.py`, `test_funds_b.py`
  (shares), `test_budgets.py` rewritten; 275 pass.
- **app:** `shared/funds.ts` (the flow rule, the whole-transaction rule, belongs-to),
  `server/funds.ts` (a rule's fund on the category split, left off where the ledger would refuse
  it), bulk Fund…, pairing, itemizing and schedules carrying split funds, covers in
  Notifications (`kind: "cover"`, 45 days, not muted funds), reports' `side=funds` and
  `goals=without`, the spending report against the monthly total, budget stars gone (migration
  28 drops `budget_star` and a rule's `part`).
- **PWA:** Budgets (the monthly total and Other with Set…, each budget's card and ☆, muted and
  archived below, New budget), Goals (the Funds page renamed; where Unallocated sits), a fund's
  page (`/funds/<name>`: a budget's period and Budget…, its accounts with Add…, Settings with
  Muted, history with refills, covers, leftovers and accounts joining), home's Budgets and Goals
  cards, the split editor's Fund, the transaction's Funds read-out (in More), a review card's
  Fund (From and To on a trade), Select mode's Fund…, the Trade page's From and To fund, Belongs
  to (account editor, bank connections), Take it from… on a cover. DefaultFund,
  ExcludeFromBudget, the account budget editor, PartChoice, Parts and Divide are gone.
- **Step 2, Reports:** Expenses, Income, Funds across the breakdown; "Leave out what goals paid
  for". **Step 3:** New loan's confirm page gives what it bought and the loan a Home goal (the
  loan's name for a car), and escrow an Escrow one, muted (`setup.funds`). **Step 4:** divided
  accounts are gone everywhere (ledger, app, PWA, MCP, tests).
- **MCP:** funds and budgets tools rewritten (`read_covers`, `write_add_fund_account` and its
  kin, `write_set_budget` by fund, `read_spending_total`, `write_set_spending_total`;
  `read_budgets`, budget stars, default funds and dividing gone), reports' `no_goals` and
  `side: "funds"`, schedules' split funds; the funds, budgets, base, accounts, reconciling,
  review, reports, schedules and investments skills.
- **Measured** (call 9): on a 3-year demo book (3,540 postings), the funds listing takes 0.10 s
  and budget status 0.08 s.
- **Checked:** `pnpm test` and `pnpm e2e` pass (117 API, 148 in the browser, the command).
  Two runs before that failed in the browser under load (200-row ledgers, a loan's Confirm, a
  settings save raced by a reload): more pages read funds, and each worked the whole book out.
  The ledger now keeps what it works out per book version (`fundbook.loaded`/`timeline_of`,
  migration 17's index) and rows skip it for a book with no funds; the browser suite went from
  1.8 to 1.1 minutes. The loan test waits 15 s for Confirm, and m10 waits for the save.
- **Released** as `v1.12.0`; Emmer upgraded to it (2026-11-30).
- **Kael's book** (step 5, from `docs/milestones/.archived/budgets-and-goals/funds-before.private.md`):
  restored on Emmer; see the section above.

## Before that (2026-11-28, later): Lu, the in-app assistant, planned

Kael: time for an in-app AI assistant, deeply integrated, named Lu (the brief is in
[its plan](docs/milestones/.archived/lu/PLAN.md)). Kael asked for a new milestone with a detailed plan,
questions as needed, and a visual explanation for a technical product manager. No code changed.

- **The plan:** `docs/milestones/.archived/lu/PLAN.md`. **The overview:** `docs/milestones/.archived/lu/overview.html`
  (self-contained, light and dark; open it in a browser). It was rendered at 1280 and 390 wide
  under Playwright and fixed until nothing overlapped or overflowed.
- **Kael's eight decisions** (asked 2026-11-28):
  - a chat is the person's, across their books;
  - Lu acts freely, as MCP does (no confirmations, no Undo);
  - chats are private, and memories are yours or a book's (absorbing the AI page's guidance);
  - routines are saved prompts with triggers (by hand, a schedule, an event);
  - a key of yours, chosen for Lu, pays, and chats are their own cost bucket;
  - Lu reaches all config but sharing, keys, connections, deleting books and the account;
  - one attribution for every write, MCP's too (reversing the MCP server's "nothing marks its
    writes");
  - evals run locally or by a workflow started by hand, and CI only annotates when the
    fingerprint of what the model sees changed.
- **The shape:**
  - a new `lu` service (chats, working sets, memories, skills, routines, the turn runner);
  - model calls through `ai` (keys stay there; a new "chat step" operation);
  - MCP's tools moved into a shared `@luminous-money/tools` package;
  - attribution through `X-Acting-Via`, stamped by `/verify` and kept in the ledger's change rows
    and an `app` activity table.

  Eleven steps: attribution first and released alone; Lu's first release with step 7.

- **design.md** has Kael's decisions with their reasons ("Lu, the in-app assistant"), and the MCP
  section notes the reversal. docs/PLAN.md has it first in Ahead (Kael: "time to add"); move it if
  Funds B's budget funds should come first.
- **Nothing to test:** docs only.

**Next:** Kael looks over the plan's 17 calls and 4 open questions, and the overview; then step 1,
attribution. Still pending from before: releasing the budget target and upgrading Emmer if Kael
wants it, and budgets against funds (Funds B).

## Before that (2026-11-28): a budget's target, and budgets against funds

Kael's case: a $1,000 a month Baby budget (`Expenses:Baby`), $400 of which goes each month to a
Baby Future Expenses fund (preschool later), as one line of a monthly checking-to-savings
transfer that carries other funds' deposits too. Claude proposed letting a fund count as
spending (the outflows lens, as escrow does); Kael turned it down. The $400 isn't an expense,
it may go to any number of things, and spending mustn't be hidden from reports (within a lens
it's fine: Outflows hides what escrow paid, Expenses hides what went into escrow). Kael: the
difference between budgets and funds is murky, and it needs hammering out. Funds B's plan
("Budget funds") has his words. For now: **a target on a budget.**

- **What it is:** an optional amount on a spending budget's version, more than 0 and no more
  than the budget (`target: 600.00 USD` on the `custom "budget"`, restated per month as the
  budget is). It's a tick on the bar and where the bar turns amber (90% without one). Only
  shown: what's left is still against the whole budget. Without one, budgets are exactly as
  before. Only limits (expense accounts) take one; the ledger refuses it on others.
- **Where:** the ledger's `budgets.py` (`Version.target`, `put`'s checks, status's
  `BudgetLine.target`), `models.py` (`BudgetIn.target`, `Budget.target`), the client
  regenerated; the PWA's `lib/budgets.ts` (`targetShare`, `standing` with a target),
  `components/Budget.tsx` (`BudgetBar`'s tick, `BudgetForm`'s Target field with what it's
  for), the Budgets page, home's card and an account's glance; `.budget-fill` and
  `.budget-tick` in styles.css; the MCP budgets skill.
- **Tests:** the ledger (written and read, restated per month, cleared by a version without it,
  refused over the budget, at 0 or on income, carried by a rename), `lib/budgets.test.ts`, and
  `m11.spec.ts` (the tick, amber at the target, cleared; no Target on an income budget).
  `pnpm test` and `pnpm e2e` pass (163 in the browser).
- **Released** as `v1.11.0` (2026-11-29). Kael was to set the Baby budget's target ($600); it
  wasn't set when Budgets and goals replaced account budgets, so the restore left it out.

**Next:** release and upgrade Emmer if Kael wants it; then budgets against funds, with Kael
(Funds B's "Budget funds"), and the order in docs/PLAN.md's Ahead.

## Before that (2026-11-25, later): a photo shared to the installed app is a receipt, `v1.10.0`

Kael: can the PWA accept shares, so a photo taken with the phone's camera can be shared to
Luminous Money and uploaded as a receipt? Then: publish the next release, but don't upgrade
Emmer, since tonight's upgrade takes care of it.

- **Where it works:** Android only, and only if the app is installed from **Chrome, Edge or
  Samsung Internet**, which install it as a WebAPK; that's what puts it in the share sheet.
  **Brave** (Kael's install) and Firefox only add a home-screen shortcut, which can't receive
  shares. Safari has no share target, so iPhones can't either. Kael needs to install it from
  Chrome; Brave can stay the default browser.
- **How:** the manifest's `share_target` (`vite.config.ts`) posts the file to
  `/ui/share-receipt`. `public/share-target.js` (Workbox's `importScripts`, ahead of its
  routes) answers in the service worker: it keeps the file in the `shared-receipt` cache and
  opens `/ui/receipt?shared=1`. `App.tsx` sends that to Capture receipt in the book you'd start
  in (or the first you can change). Capture receipt (`lib/shared.ts`) opens with the file and
  a **Book** choice, and lets the file go once the transaction is made. A share that reaches
  the server (no service worker yet) is redirected there, and the page says the file didn't
  arrive. design.md has the decisions.
- **Checked:** `pnpm test` and `pnpm e2e` pass (161 in the browser). The new
  `tests/ui/share.spec.ts` posts a file the way Android does, under full Chromium with the
  stack's origin treated as secure (as `updates.spec.ts`; the headless shell has no service
  workers on plain http). It covers changing the book, the cache emptied after creating, and
  the server's fallback. The test JPEG is `support.ts`'s now. A run before that hit an m17 flake
  ("Only splits tagged #kitchen." not shown within 5 s, on a slow 1.7-minute run); it passed
  on every run after. **Not tried on a phone yet:** that waits for Kael to install from Chrome.

**Released** as `v1.10.0` (the Release workflow and CI green; all seven images read
anonymously from ghcr.io), with the receipt card's Save and Cancel (below). **Emmer not
upgraded** (Kael: tonight's upgrade takes care of it).
**Next:** Kael installs the app from Chrome on Android and tries a share; say if it doesn't
show up. Then unchanged: Kael creates Personal and shares the connection with it, reviews
shared connections' nine calls, then HSA tracking's 7 calls (M99); docs/PLAN.md's Ahead.

## Before that (2026-11-25): save or cancel a new receipt's transaction

Kael: confirming a receipt's transaction on save is usual, not universal; keep Confirm primary,
add a secondary Save to its left and a Cancel link in the left corner.

- **The card a capture lands on** (`Review.tsx`, `?only=<id>&new=1`) is Cancel (a plain button
  in the left corner, `.actions.cornered`), Split… or Open, Save, Confirm. **Save** keeps it
  unconfirmed (the description too, even if its field wasn't left) and goes back. **Cancel**
  asks ("Delete this new transaction and its receipt?"), deletes it (the ledger deletes its
  attachments with it), and its leaving the queue goes back, as confirming does.
- **Only when the capture made it:** `CaptureReceipt` adds `&new=1` unless `matched`. A receipt
  read into the bank's copy, Read receipt on a transaction's page, and a notification's link keep
  Skip, since cancelling would delete a transaction that was already there. design.md has it.
- **Checked:** `pnpm test` passes. `pnpm e2e` passes; its first run hit the brokerage "reads again"
  flake (noted under 2026-11-18's S1, S2 and S4: a slow machine, 1.6 minutes), and the run again
  passed all 160. A new browser test
  in `m16.spec.ts` covers Save and Cancel, and the bank-copy test now checks that it keeps Skip.

**Released** with the share target, as `v1.10.0` (above).

## Before that (2026-11-24, later): the site and video brought up to date, and the `update-marketing` skill

Kael: the product has changed a lot since the site and the video were published, so (1) write a
skill, `.agents/skills/update-marketing`, saying where the marketing assets are, how to find what
changed since they were published, how to regenerate them, and the voice and the words that
don't change; and (2) use it to bring them up to date. No app code changed, so there's no
release.

- **The skill** (`.agents/skills/update-marketing/SKILL.md`) covers every asset: the page, the
  scenes and their copy, the video, the poster (which is also the **app's** `og:image`), the
  app's pitch, the README and the repository's description. It covers finding what changed with
  **`site/scripts/since-published.sh`** (new: the page's and the video's baselines from the
  `gh-pages` commits' "The site, from <commit>", then main's commits since); rehearsing, recording,
  the poster and publishing; the voice; and Kael's fixed words. It's in `.agents/skills/`, as
  asked, so Claude Code doesn't pick it up by itself (that needs `.claude/skills/`). Ask for it
  by path. site/README.md and design.md point to it.
- **What had changed** (the baselines: the page from `392a6c9`, the video from `13bc37a`, recorded
  2026-11-14 and never since, so it still had the old intro card and loans title) and where each
  change went:
  - **The MCP server** got a new scene, **"Your books, in Claude"** (`site/src/scenes/claude.tsx`,
    tenth, after Bring your own AI). In claude.ai, "How did we do on restaurants in October?" is
    answered through `read_budget_status` and `read_report`; then "Tag that one #date-night" goes
    through `write_edit_transaction`. Its figures are the reports scene's October. It also went
    in the meta description.
  - **HSA tracking** went in Amazon's points and the Tags tile ("Tags, and HSA spending").
  - **Shared connections** went in SimpleFIN's points (in place of the CSV point, which its line
    already has), the "Many books, shared" tile, and Get started's third step (which also links
    to "Connecting Claude").
  - **The breakdown's months, pie or bars** went in Reports' points. **Bulk tagging** went in
    Review's. **Starred budgets** went in Funds'.
  - Fixes, security headers, the laptop's daily jobs and the icon: nothing to change.
  - **The README's "What it does":** shared connections, HSA and FSA, the breakdown's months, bulk
    actions in one go.
- **Checked:** the new scene passes the rehearsal gate wide and at 390. Before passing, it had an
  empty band at the start, a hard edge on filler leaving, and the kit's titled window failed
  `uneven inset`, so it's claude.ai in the browser frame now (`site/REHEARSAL.md`). The whole
  video was checked as a contact sheet every 3 s. The built page has ten features, and the
  Claude feature plays in place at 1440 and 390. A full-page capture leaves every scene blank,
  so viewport shots are used there. `npx tsc --noEmit` passes in `site/`. `pnpm test` was not
  run: nothing in the workspace changed.
- **The video:** re-recorded in full, 95.4 s (was 82.7), 1920 × 1080, 5.8 MB, with the current
  intro card and loans title. **The poster** is the same frame as before (24 s, Receipts,
  itemized, at its payoff), taken from the new video: it now shows ten progress dots.

**Published:** main pushed first, then `site/scripts/publish.sh` (page, video and poster). Checked
live afterwards.
**Next:** unchanged: Kael creates Personal and shares the connection with it, reviews shared
connections' nine calls, then HSA tracking's 7 calls (M99); docs/PLAN.md's Ahead.

## Before that (2026-11-24): shared connections, and the headlines' copy, `v1.9.0`

Kael is starting a "Personal" book on the household's SimpleFIN connection, and asked for
connections to be people's, shared with each book they're in, "even when [one deployment serving
one household] is not the case": which accounts go to each book, with an explicit "all accounts"
that takes new ones too. Then the same for the AI key and Amazon (his personal cards filtered into
Personal; a no-card purchase goes to both, deleted by hand where it doesn't belong), writers
allowed to sync, and "write up the detailed plan, then implement, publish and upgrade. BE
CAREFUL." [The plan](docs/milestones/shared-connections/PLAN.md) has the brief, the model, and
nine calls to review; design.md's "Shared connections" has the decisions.

- **The copy** (Kael's, the site's subtext changed a little): "Household accounting for modern
  life." / "Double-entry accounting to manage your assets, expenses, goals, budgets and loans on
  mobile or desktop. Open source and self-hostable." On the login page, the app's description
  and manifest, new `og:` link previews (the site's poster), the site's hero and
  `og:description`, the README's opening and the repository's description. Kael typed "Double-entry
  account to manage": read as "accounting" (say if not).
- **Bank feeds** (`app`): `simplefin_share` (migration 27: each connection shared with the books
  it was linked in, only the linked accounts). `GET /books/:book/simplefin/connections` (the
  caller's and those shared with the book, only what's shared), `PUT`/`DELETE
…/connections/:id/share` (owner; what's linked here can't be unshared), `POST
…/connections/:id/sync` (any writer). Links, attempts, dividends and Read again: any writer of
  the book, shared accounts only. Problems go where they're about (`errorsIn`), and the bell says
  "New at SimpleFIN: …" for a new account under All accounts. A member leaving takes their
  shares and every link on them (`leaveBook`). The page asks what to share right after
  connecting; the MCP's two bank tools read the book's.
- **AI keys** (`ai` migration 4): `ai_credential`, a book's `credential_id`; `GET`/`POST
/credentials`, `DELETE /credentials/:id`, `DELETE /me`; a manager puts one of theirs in the
  book (or pastes one, theirs); its owner can take it out; it isn't used once they've left. The AI
  page says whose key it is and lists "Your keys".
- **Amazon** (`shops` migration 4): `amazon_login` with Amazon's session
  (`amazon/logins/<id>/`), a book's `login_id`; `/amazon/logins` routes and `DELETE /me`; one sync
  at a time per sign-in. The Amazon page's "Amazon account" card (whose, the owner's edits, a
  manager's choice) apart from "This book's Amazon" (dates, cards, accounts).
- **Keys and sign-ins from before** become the book owner's on the owner's first request to `ai`
  or `shops` (`adopt`): neither knew who set them. Kael owns the household book (checked: its
  other member writes). M99 has dropping the old columns once taken.
- **Deleting an account:** `app`'s `DELETE /me` (moved to api.ts) tells `ai` and `shops` too.
- **Tests:** app `shares.test.ts` (versions, leaving, the migration's backfill),
  `notifications.test.ts` (who's told what; new accounts); ai `api.test.ts` (keys are people's,
  adoption); shops `test_logins.py` (over ASGI); e2e `m9.test.ts` (two people, two books: what's
  shared, who links and syncs, leaving), `m16.test.ts`; browser `m9.spec.ts` (connecting asks;
  only these; changed; unshared). The others share before linking. `pnpm test` passed; `pnpm
e2e`: API 126 of 126 and the command test both runs; browser 158 of 159 in the first (the new
  share editor's "Only these:" started unticked: fixed) and 158 of 159 in the second
  (brokerage.spec's Read again took over 5 seconds under load; it passed 5 times on its own, at
  about 8 seconds). Looked at in screenshots (Bank connections, Amazon, AI, the login page; light
  and dark), on the e2e stack with `shops` added. CI then failed once on the new-account test
  (the share and the account stamped in the same millisecond on a fast machine): fixed with a
  fake clock (`2731c76`); the release's own run had passed.

**Released** as `v1.9.0` (the Release workflow green; all seven images read anonymously from
ghcr.io); the site republished to GitHub Pages; the repository's description changed. **Emmer
upgraded over SSH** to 1.9.0, every service healthy, schemas app 27, ai 4, shops 4 (its backup
is `backups/luminous-money-20261124T111711Z-1.8.0.tar.gz`). Checked there, by counts only: the
household book's connection is shared with exactly its 8 linked accounts (4 more not shared
anywhere: Kael shares them with Personal), the 8 links report as before; the AI key and the
Amazon sign-in are Kael's (`adopt`, on his first request), the book's AI still ready, Amazon's
status "ok", its cards kept, its session moved to `amazon/logins/<id>/` and the invoices left
with the book. No sync was run by hand (it would write to the books): tomorrow morning's are
the first on the new code.
**Next:** Kael creates Personal, shares the connection with it (All accounts, or his own),
puts his AI key and Amazon sign-in in it (Amazon: his personal cards included there, excluded
from the household's), and reviews the plan's nine calls. Then unchanged: HSA tracking's 7
calls (M99); docs/PLAN.md's Ahead.

## Before that (2026-11-23, evening): the breakdown over any range of months; bars narrow to a month; its controls, `v1.8.0`

Kael asked for three things, the month range first with screenshots for approval, then "publish
and update": the breakdown's months as an unlimited range ("From Jan 2026 through Dec 2027",
clamped silently to today, from the 1st of its month, a single month as just "Nov 2026", 6 months
by default); a tap on a bar narrowing to its month (and, at one month, opening the category
tapped); and its scattered options cleaned up. Over three rounds of screenshots he settled the
label ("Jun 2026 – Nov 2026"), the hint ("Choose a start and end month (can be the same)"), the
donut's "per month", the layout, partial-month averaging, and no special case for tags.

- **ledger-graphs `1.0.0`** (Kael: "stable enough"; its own repo, `pnpm release 1.0.0`, published
  by its CI): `breakdown` takes `from` and `through` (months) and `average` in place of `window`
  and `months`; it stops at today, today's month counting as the part of it gone (alone, it's
  what it came to so far), and returns `from`, `through` and `months` (the divisor).
  `BreakdownBarsChart` takes `onMonth`; either chart opens a leaf too. The app depends on
  `^1.0.0`.
- **`app`, server:** `/reports/breakdown` takes `from` (YYYY-MM, or `start`), `through` and
  `total=true` (summed: only the MCP uses it now); 422 for a bad month or `from` after
  `through`. The MCP's `read_report` and its reports skill say so.
- **`app`, PWA:** `MonthRange` (`components/MonthRange.tsx`, helpers in `lib/months.ts`): a
  button reading the range, opening quick spans and a year of months; `?from=`/`?through=` in the
  address. The card: Expenses or Income; the months beside Pie or Bars (icons); Level 1–4 across
  (drilled in, the trail). A tap on a bar narrows to its month. Tags average like the rest, and
  still start on All time. The loan account's "Counted as spending here" asks for its months
  explicitly (this month; the six complete months before it).
- **Tests:** ledger-graphs `reports.test.ts`; app `reports.test.ts`, `months.test.ts`; e2e
  `m12.test.ts`, `m17.test.ts`; browser `m12.spec.ts` (the range, the bars' taps, the picker
  across years and ahead, Level), `m17.spec.ts`. Looked at in screenshots, light and dark.
  `pnpm test` and `pnpm e2e` passed (API 125 of 125, browser 158 of 158; `ledger.spec`'s "going
  to a date" timed out once, in a run that also had a test of mine to fix, and passed on the
  rerun).

**Released** as `v1.8.0` (the workflow and CI green; all seven images read anonymously from
ghcr.io). **Emmer upgraded over SSH** to 1.8.0, every service healthy (its backup is
`backups/luminous-money-20261124T013807Z-1.7.0.tar.gz`).
**Next:** unchanged: Kael reviews HSA tracking's 7 calls (M99); then docs/PLAN.md's Ahead.

## Before that (2026-11-23): the breakdown over 3 to 12 months, as a donut or bars; its splits; budgets open it, `v1.7.0`

Kael asked for three things, then "publish the release when you're done and update the app via
SSH": the breakdown's Show as This month, 3, 6, 9 and 12 months (no "average" in it), and a
Pie/Bars switch where the bars are a bar a month stacked by category, as amounts, not averages;
the breakdown's transactions as each **split** under the account, not the transaction's total;
and a budget on home opening Reports filtered to its account.

- **ledger-graphs `0.1.3`** (its own repo, released with its `pnpm release`, published to npm by
  its CI): `breakdown` has `byMonth`, each month of the window with every slice's and Other's
  amount (not averaged); `BreakdownBarsChart` draws it, stacked in the donut's colors, a month
  still going lighter, a tooltip per month. The app depends on `^0.1.3`.
- **The ledger:** `GET …/journal` takes `lens=outflows`: each page's splits through the outflows
  lens, as reports read them (what filters them, and reconciled, stay as booked). Its splits
  now carry their `memo` and `flag`. `pnpm generate` run.
- **`app`, server:** `/reports/breakdown` takes `months` (1–24, 6 by default) for the average;
  the MCP's `read_report` says so.
- **`app`, PWA:** Reports' breakdown: Show (`?period=`: `month`, `3`…`12`, `total` with tags),
  Pie or Bars (`?chart=bars`), both in the address; with Bars, a "$X over the last N months"
  line and the list summed over the months. The transactions under it (`BreakdownJournal`) are
  one row per split under `of` (with the tags chosen), its account below `of`, memo, "paid into
  …" for a counted outflow, its own amount (income positive), the journal read with the lens
  unless the lens is Expenses. Home's Budgets card opens `reports?of=` (`side=income` for an
  income budget); an asset's or liability's budget still opens its account.
- **Tests:** ledger-graphs `reports.test.ts`; ledger `test_outflows.py` (the lensed journal); app
  `reports.test.ts` (months, `byMonth`); browser `m12.spec.ts` (periods and bars; splits, not
  totals; the mortgage's counted split) and `m11.spec.ts` (a budget opens Reports). Looked at in
  screenshots, light and dark. `pnpm test` and `pnpm e2e` passed (API 125 of 125, browser 157 of
  157).

**Released** as `v1.7.0` (the workflow and CI green; all seven images public on ghcr.io, read
anonymously). **Emmer upgraded over SSH** to 1.7.0, every service healthy (the first try's pull
was reset by the network partway; nothing had changed, and the second went through; its backup
is `backups/luminous-money-20261123T152129Z-1.6.0.tar.gz`).
**Next:** unchanged: Kael reviews HSA tracking's 7 calls (M99); then docs/PLAN.md's Ahead.

## Before that (2026-11-22, evening): bulk actions in one request, Edit tags…, toasts, `v1.6.0`

Kael: tagging 46 in review "took forever". Each bulk action read and PATCHed one transaction at a
time (two requests each, through the gateway), and confirmed review's matches one at a time
after that. He asked for real bulk actions, Sonner toasts for them, Edit tags… as a tri-state
checklist sending `add` and `remove`, and the bar to stay at the top of review. "Publish the
release when you're done."

- **The ledger:** `GET …/transactions` (and `…/directives`) take `id`, repeated, for a read by
  ID (`Store.find(ids=…)`); `pnpm generate` run.
- **`app`, server:** `POST /books/:book/transactions/bulk` (`server/bulk.ts`, types in
  `shared/bulk.ts`): the selection with its versions, and `confirm` (with review's matches, the
  bank's amount taken as `confirmRow` does: `withBankAmount`), `categorize` (`own` for a
  ledger), `tags` (`add`, `remove`) or `fund`. It reads them in one go
  (`LedgerPort.transactionsById`), works out each change, and makes one `applyChanges` write.
  A version that's moved on refuses all of it (409 `stale`). The rules it uses moved to `shared/`:
  `split.ts` (`web/lib/split.ts` re-exports it), and `shapesFor` and `sameLines` in `funds.ts`
  (`sameDecimal` in `decimal.ts`).
- **`app`, PWA:** `lib/bulk.ts` makes every action one `useBulk` request, run as a Sonner toast
  (`useBulkRun`: loading, then done or failed); the `<Toaster>` is in `App.tsx`, in the app's
  colors. Review's "categorize N similar" uses it too. **Edit tags…** (`TagChecklist` in
  `Tags.tsx`) replaces Add tag… and Remove tag…, in the splits editor too. Selecting, the whole
  `ListTools` is sticky (`.list-tools.selecting`): the bar inside it couldn't stick past its box.
  The note line under the bar is gone. design.md (the resolver pipeline's "Each bulk action is one request",
  Tags' "Edit tags… is a checklist", ListTools) has the reasons.
- **Measured:** in the ledger alone, on a 7,800-transaction book, 46 tag writes one at a time
  took 0.88 s, one batch 0.08 s. The browser's 92 round trips through forwardAuth were most of
  Kael's wait.
- **Tests:** app `bulk.test.ts`; ledger `test_transactions_listed_by_id`; e2e `m17.test.ts` (the
  endpoint against the real ledger, `id` reads, a stale refusal); browser `m17.spec.ts` (the
  checklist: `–`, its cycle, adding, a tap outside saving, Cancel) and `review.spec.ts` (the bar
  in view at the bottom of 23, tagging them all), the others reading toasts (`toasts()` in
  `support.ts`). `pnpm test` and `pnpm e2e` passed (API 125 of 125, browser 155 of 155).

**Released** as `v1.6.0` (the workflow and CI green; all seven images public on ghcr.io, read anonymously). **Kael, on Emmer:** `./luminous-money upgrade`.
**Next:** unchanged: Kael reviews HSA tracking's 7 calls (M99); then docs/PLAN.md's Ahead.

## Before that (2026-11-22, later): daily jobs on time on a laptop that sleeps, `v1.5.4`

Kael asked whether the daily syncs work on a laptop, including one brought up and down to save
power. Up and down was already fine: every job runs at startup and checks whether it's due.
Sleep wasn't. The timer slept until the next job's time, and timers count only the time the
machine is awake, so a laptop closed overnight ran the morning's syncs hours late. Also, the
startup run could come before `ledger` and `shops` answered.

- **`app`:** `startDaily` (`daily.ts`) wakes every 10 minutes (`TICK`) and runs each job one of
  whose times has passed, by the wall clock, since its last run (`nextRun`). The timer tracks
  this, not the job: the update check asks GitHub on every run, and a failed sync would be retried
  every tick. The first run waits up to 2 minutes for `ledger` and `shops` (`healthy`, in
  `main.ts`). design.md ("Operating it") has why.
- **Tests:** app `daily.test.ts` (startup, on time, a sleep through a job's time, only what's
  due, waiting for the services, no retry every tick). `pnpm test` and `pnpm e2e` passed
  (API 124 of 124, browser 154 of 154). The ledger's API didn't change.

**Released** as `v1.5.4` (the workflow and CI green; all seven images public on ghcr.io, read anonymously). **Kael, on Emmer:** `./luminous-money upgrade`.
**Next:** unchanged: Kael reviews HSA tracking's 7 calls (M99); then docs/PLAN.md's Ahead.

## Before that (2026-11-22): the installed app's icon fits Android's circle

Kael, with a screenshot: on Android the installed app's "Lu" was cut off at the corners. The
maskable icon kept "Lu" inside the spec's safe zone (a radius of 40%), but Android's launcher
shows only an adaptive icon's middle 72dp of 108dp (a radius of a third).

- **`app`:** `scripts/icons.mjs` sizes "Lu" in `maskable-512.png` to fit that circle, with a
  margin; `pnpm icons` re-rendered it (the other icons came out unchanged, and the logo in the
  app is untouched). design.md ("The Lu logo") has why.
- **Tests:** `pnpm test` passed; there's nothing new to test in a browser.

**Released** as `v1.5.3` (see below for its state). **Kael, on Emmer:** `./luminous-money upgrade`;
then, on the phone, an icon already on the home screen keeps the old one: remove it and install
the app again from Brave. **Next:** unchanged: Kael reviews HSA tracking's 7
calls (M99); then docs/PLAN.md's Ahead.

## Before that (2026-11-21, night): a candidate deleted since isn't offered, `v1.5.2`

Kael: "Just fix that now and publish a new release": M99's bug from `v1.5.1` below. A row's
candidates are kept as its import found them, so one deleted later was still offered as "Match
with this instead", and taking it pointed the row at nothing.

- **`app`:** `proposedMatches` (now async, with the ledger) leaves out a candidate the ledger
  answers 404 for; `assignRow` refuses one (`not-a-candidate`, 422). design.md (Matching, "As
  built in M2") has why it's checked on read. The fake ledger's `transaction` throws a
  `LedgerError` 404, as the real one does.
- **Tests:** app `matches.test.ts`; browser `m2.spec.ts` ("a candidate deleted since isn't
  offered"). `pnpm test` and `pnpm e2e` passed (API 124 of 124, browser 154 of 154). The
  ledger's API didn't change.
- **M99:** the bug is gone from its list.

**Released** as `v1.5.2` (the workflow and CI green; all seven images pulled anonymously from
ghcr.io). **Kael, on Emmer:** `./luminous-money upgrade`
(straight from `v1.5.0` takes `v1.5.1`'s fix too). **Next:** unchanged: Kael reviews HSA
tracking's 7 calls (M99); then docs/PLAN.md's Ahead.

## Before that (2026-11-21, evening): an Amazon charge Amazon dates anew is one charge, `v1.5.1`

Kael, from review: "Match with this instead" on an Amazon charge, which he took for an order
charged in two parts, both fighting over the order. It wasn't: read on Emmer (`shops.sqlite`, read
only) and through the API, **Amazon dates a charge a day later after the first day**, and a
charge's ID is made from its date (Amazon has none), so the next sync read it as a new charge of
the same order. `app` made a second transaction ("Part of Amazon order …", the order seeming
charged twice), and the bank's one row had two candidates. Four of Kael's orders in two weeks.
design.md ("Shops: reading Amazon") has the decision.

- **`shops`:** `amazon.redated`: a kept charge the sync should have listed and didn't is the
  listed one of the same order, amount and card nearest it, within 3 days; it keeps its ID and
  takes the new date (`Db.put_charges(merged=…)`). Ones already kept under both dates fold into
  the first, at the next sync after the upgrade.
- **`app`:** `POST /orders` takes `all_of` (a shop): what's sent is all that shop's, and the book
  forgets any other of its charges (`OrdersStore.receive`); transactions stay. `shops` sends it.
- **Tests:** shops `test_charges.py`; app `orders.test.ts`; e2e `orders.test.ts`. `pnpm test`
  and `pnpm e2e` passed (API 124 of 124, browser 153 of 153). The ledger's API didn't change.
- **Kael's book, cleaned at his OK** (through the API): the later "Part of …" copy of each of the
  three orders still doubled deleted (one more he'd deleted himself), the first, itemized one
  kept; one bank row moved onto it and confirmed, another's match confirmed (its transaction
  still `!`, for Kael), so review offers no "Match with this instead" for them. The folded
  charges' app records go at the next sync after the upgrade.
- **M99, a bug noted:** a proposed match keeps a candidate deleted since, and offers it (fixed
  in `v1.5.2`, above).

**Released** as `v1.5.1` (the workflow and CI green; all seven images pulled anonymously from
ghcr.io). **Kael, on Emmer:** `./luminous-money upgrade`.
**Next:** unchanged: Kael reviews HSA tracking's 7 calls (M99); then docs/PLAN.md's Ahead.

## Before that (2026-11-21, later): a Receipt filter on every list, released as `v1.5.0`

Kael: "If there's not already a has attachments filter [in] transaction views, let's add one.
Publish when you're done." Transactions and review had it (Receipt, `v1.4.0`); an account's
ledger didn't. Now it does:

- **The ledger:** `GET …/accounts/{account}/ledger` takes `attached`, applied after the running
  balances (`Store.holding_files`), so they stay the account's; `pnpm generate` run.
- **The PWA:** an account's ledger has Receipt in its filter (`?receipt=yes|no`);
  `api.accountLedger` and `useAccountLedger` take a `JournalFilter` now, as the journal's do.
- **MCP:** `attached` is in the page filters both `read_transactions` and `read_account_ledger`
  take.
- **Tests:** ledger (an account's ledger by file, balances kept), browser (`hsa.spec.ts`: Has one
  on an account's ledger). `m14.spec.ts` scoped its Reconciliation clicks to their group: a
  ledger's filter now has two "All"s. `pnpm test` and `pnpm e2e` passed (API 124 of 124,
  browser 153 of 153).

**Released** (the workflow and CI green; all seven images pulled anonymously from ghcr.io).
**Kael, on Emmer:** `./luminous-money upgrade`. **Next:** Kael reviews HSA tracking's 7 calls
(M99); then docs/PLAN.md's Ahead (Funds B first).

## Before that (2026-11-21): HSA tracking, live on Emmer and checked

Kael asked to finish whatever was left of the HSA work. On Emmer, read through the API and the
logs (nothing of it written here but counts):

- **`v1.3.0`'s first sync** (2026-11-20, Kael upgraded) re-read the 69 kept orders and tagged the
  eligible items of 7 Amazon transactions (6 orders), confirmed ones staying confirmed.
- **`v1.4.0`'s first sync** (2026-11-21, Kael upgraded; the morning sync, not an extra one)
  saved the 6 eligible orders' invoices (1.1 MB in all) and attached them: each of the 7
  transactions holds one PDF (an order charged twice has it on both).
- **Past spending outside Amazon, tagged at Kael's OK** (through the ledger's API, a dry run
  first): 36 splits in 31 transactions, in the health expense accounts he chose, supplements left
  out; refund and discount lines tagged too, so totals net. That's M99's "the past beyond Amazon"
  done once, by Claude rather than a button.
- **The book now:** 38 transactions with `#hsa-fsa-eligible`, 9 holding a file, 29 without
  (`/transactions?tag=hsa-fsa-eligible&receipt=no`): Kael's to attach (statements, superbills).

**Next:** Kael reviews the 7 calls (M99); then docs/PLAN.md's Ahead (Funds B first).

## Before that (2026-11-20): HSA tracking's documentation, released as `v1.4.0`

Kael saw the 7 calls (no changes yet) and added: HSA and FSA purchases need documentation. Amazon's
should have a hard copy of the invoice on the transaction; others mostly come from a read
receipt, and for the rest he suggested a `needs-receipt` tag. His answers: invoices for eligible
charges only; needing a receipt **worked out, not stored** (an `#hsa-fsa-eligible` split and no
file); only eligible spending flagged; release once green. [The
plan](docs/milestones/.archived/hsa-tracking/PLAN.md#documentation-kael-2026-11-20-built-v140) has
it as built; design.md ("Where tags come from: HSA tracking") the reasons.

- **Proven on Emmer first** (the kept session, no sign-in; nothing of it kept here or locally):
  Amazon's printable invoice, read with the session and printed in headless Chromium (no
  scripts; only pictures and styles from Amazon's image hosts) is a one-page PDF, about 85 KB,
  with the items' "FSA or HSA eligible" marks and Amazon's eligible amount.
- **`shops`:** `save_invoices` after each sync for every kept order with an eligible item and no
  invoice yet (`/data/shops/amazon/<book>/invoices/<order>.pdf`); `GET
/books/{book}/amazon/orders/{number}/invoice`; charges say `invoice: true` on their order.
- **`app`:** `ShopsPort.invoice`, `attachInvoices` (a charge with an eligible line, into a
  transaction holding no file yet) on read, and `refresh` for one already read whose lines or
  invoice are new.
- **No receipt:** the ledger's journal takes `attached` (`pnpm generate` run); Transactions' and
  review's filter have Receipt (`?receipt=no`); a review card on eligible spending without a
  file says so, linking to the transaction and to all without one
  (`/transactions?tag=hsa-fsa-eligible&receipt=no`); MCP's `read_transactions` has `attached`.
- **Tests:** `pnpm test` passed (app 368, ledger 275, shops 23, ai 19, mcp 10); `pnpm e2e`
  passed (API 124 of 124, browser 152 of 152; the new checks are in `hsa.test.ts` and
  `hsa.spec.ts`).

**Released** as `v1.4.0` (the workflow and CI green; all seven images pulled anonymously from
ghcr.io). **Kael, on Emmer:** `./luminous-money upgrade` (straight to `v1.4.0`). The next sync
re-reads the 69 kept orders (from `v1.3.0`), saves the invoices of those with an eligible item,
and the book's eligible charges get their tag and invoice; `docker logs -t
luminous-money-shops-1` shows it, and the sync's status counts "invoices saved".

**Next:** Kael reviews the 7 calls (M99); then docs/PLAN.md's Ahead (Funds B first).

## Before that (2026-11-19, later): HSA tracking, released as `v1.3.0` (2026-11-20)

Kael skipped the pharmacy receipt check (none to look at) and asked to explore his Amazon orders
on Emmer, then write the detailed plan and build it. [The
plan](docs/milestones/.archived/hsa-tracking/PLAN.md) (archived: built) has it all, with 7 calls
made without asking ("Calls to review", listed in M99); design.md, "Where tags come from: HSA
tracking", the reasons.

- **Amazon's mark, read on Emmer** with the session `shops` keeps (no sign-in; four of Kael's
  orders, nothing of them kept here): every item on an order's page has a
  `data-component="healthBenefitAccountInformation"` block, "FSA or HSA eligible" when it is,
  empty when not, inside the element amazon-orders keeps as `Item.parsed`, so no extra request;
  the summary has the eligible amount, tax and shipping included.
- **`shops`:** `marked_eligible` and `eligible_amount` (`amazon.py`); each item's
  `hsa_fsa_eligible`; **orders kept before marks are read again once** at the next sync
  (`Db.unmarked_orders`: 69 for Kael's book, at a second apart); `lines` marks an item's line,
  and tax, shipping and gift wrap when every item of the charge is.
- **`app`, orders:** `OrderLine.hsa_fsa_eligible` tags the split `hsa-fsa-eligible`
  (`HSA_FSA_ELIGIBLE`, `shared/tags.ts`) outright; a charge already read whose lines come newly
  marked is **re-tagged** (`OrdersStore.receive` returns it, `retag` adds the tag to the split
  with that memo and amount, staying confirmed if it was).
- **`app`, the chain (Tags, more's slice):** `Proposal.tags` and `splits[].tags`;
  `Decision.tags` (`{index, tag, by}`) from **every** proposal; `placed()` adds them;
  `history` (a tag all of 3+ past transactions have), `items` (the latest confirmed split's
  tags); the context's tags (`contextTags`); the proposal record's `tags` (**app migration
  26**), shown in review ("#hsa-fsa-eligible on … from Amazon's order", `TagSources` in
  `Review.tsx`).
- **The AI:** offered the book's tags plus `hsa-fsa-eligible`, keeps only those
  (`categorize/ai.ts`, and `offeredTags` in the ai service); the schema's `tags`; instructions
  (`TAGS_INSTRUCTIONS`); **"Suggest tags"** on the AI page (`suggest_tags`, **ai migration 3**,
  on by default; off, no tags offered or kept). The fake provider tags a memo with bandage,
  thermometer or first aid.
- **The MCP server's base skill** names the tag, for tagging past spending through Claude (the
  past beyond Amazon is the MCP server's, not a button).
- **Tests:** `pnpm test` passed (app 364, ai 19, shops 21); `pnpm e2e` passed (API 124 of 124,
  browser 152 of 152), with the new `tests/e2e/src/hsa.test.ts` and `tests/ui/src/hsa.spec.ts`.
  The ledger's API didn't change.

**Released** as `v1.3.0` (2026-11-20, at Kael's "continue": the workflow and CI green; all
seven images pulled anonymously from ghcr.io). Committed as one change set with the morning's
docs (S3, MCP, the decisions), since they share files. Before committing, details of Kael's real
orders written into the plan, RESUME and a test were taken out (the repo is public).
**Kael, on Emmer:** `./luminous-money upgrade`. Then the next morning sync (or Sync now on the
Amazon page) reads the 69 kept orders again and tags the marked items' splits in the book;
`docker logs -t luminous-money-shops-1` shows it.

**Next:** Kael reviews the 7 calls (M99); then the order in docs/PLAN.md's Ahead (Funds B, the
rest of Tags, more, funds per split, M20).

## Before that (2026-11-19): MCP tried, S3 deferred, HSA tracking's questions and Tags, more's decisions

Docs only: no code changed, no release.

- **The MCP server works with a real client:** Kael used it from Claude on the phone ("worked
  great"); nothing turned up to fix. Checked off in docs/PLAN.md and the
  [archived plan](docs/milestones/.archived/mcp-server/PLAN.md).
- **S3 deferred indefinitely** (Kael): containers trusting each other's `X-User-Id` stays open
  in [scale readiness](docs/milestones/scale-readiness/PLAN.md); design.md ("Routing and auth")
  now says the network is flat, and that this is deferred.
- **[HSA tracking](docs/milestones/.archived/hsa-tracking/PLAN.md)'s six questions answered**, in its
  plan: one fixed tag, `#hsa-fsa-eligible`, for HSA and FSA both; Amazon's mark tags it
  outright; the AI (wherever "Suggest tags" is on) and history propose it, the AI even in a book
  without it yet (the one exception to Tags, more's decision 7); Tags, more's slice comes with
  it, as Tags, more planned it; paying one back isn't in this milestone.
- **[Tags, more](docs/milestones/tags-more/PLAN.md)'s decisions for that slice settled** (its
  Decisions to review, 3 and 7 to 11): **every proposal's tags count**, whether or not its
  account won (3, changed from "only those used"); the AI proposes only the book's tags (7);
  tags don't count toward acceptance (8); "Suggest tags" on by default (9); history's payee rule
  as planned (10); and, new, **item history carries the tags of the item's most recent
  confirmed split** (11), since the chain never asks the AI about a split item history already
  settled. 1, 2 and 4 to 6 (rules, schedules, receipts) still await Kael.

**Next:** HSA tracking's plan, written with Kael. Before it: where Amazon shows its mark, read
from a real order on Emmer; and whether pharmacy receipts mark eligible items.

## Before that (2026-11-18, evening): scale readiness's S1, S2 and S4, released as `v1.2.1`

Kael asked for S1, S2 and S4 of [scale readiness](docs/milestones/scale-readiness/PLAN.md),
one commit each, then a release.

- **S1, attachments can't run as the app** (design.md, "Attachments (M16)"): the ledger
  (`file_headers` in `api.py`) shows in place only JPEG, PNG, GIF, WebP, AVIF and PDF, and
  downloads anything else; every file goes with `nosniff`, and every one but a PDF with a
  sandboxing CSP. Any file is still accepted; its type is kept lowercased.
- **S2, the gateway sets the security headers** (design.md, "Routing and auth";
  `deploy/gateway/routes.yml`'s `security-headers` and `ui-policy`): `nosniff`,
  `X-Frame-Options: DENY`, `Referrer-Policy: same-origin` and HSTS (HTTPS only, a trusted
  proxy's `X-Forwarded-Proto` counting) on everything; a Content Security Policy on `/ui`.
- **Every browser test checks the CSP:** specs take `test` from `tests/ui/src/fixtures.ts`
  (Playwright's, with a page that fails its test on any refusal the console logs). A new spec
  does the same.
- **S4, every service limits request bodies** (design.md, "Routing and auth", with the
  table): `ledger` 25 MB (attachments 5 MB) and `shops` 64 KB through `bodies.BodyLimit` (ASGI;
  `shops` has a copy); `app` 26 MB, `ai` 25 MB, `mcp` 4 MB and `auth` 64 KB through Hono's
  `bodyLimit`. In the services, not Traefik: its buffering would hold up streamed responses.
- **Tests:** ledger (`test_attachments.py`: each type's disposition and headers;
  `test_bodies.py`), shops (`test_bodies.py`), auth, app (`images.test.ts`), ai and mcp (each
  a limit), browser (m16: an attached web page is downloaded, not opened; the CSP,
  throughout), e2e (`routing.test.ts`: the headers, HSTS only over HTTPS, two limits). The
  ledger's API document changed (a docstring): the client is regenerated.
- **To run auth's tests outside Docker** you need Node 24 (Argon2 is new in its `crypto`);
  this machine's is 22, so they ran in `node:24-slim` with the repo mounted.
- **A flake seen twice** (again 2026-11-25): brokerage's "reads again" (`brokerage.spec.ts`) waits 5 seconds for the
  reread's job; on a loaded machine (the browser suite at 1.4 minutes, not its usual 40
  seconds) it was still running. It passed on the run again, and on every other run.

**Released** (the workflow and CI green; all seven images pulled anonymously from ghcr.io).
**Kael, on Emmer:** `./luminous-money upgrade`. Behind its nginx, HSTS (a year) starts once
nginx passes `X-Forwarded-Proto: https`, as it does; if nginx sets security headers of its own,
both reach the browser, which is harmless.

**Next:** unchanged: what real MCP clients turn up; then HSA tracking. S3 (containers trusting
each other's `X-User-Id`) is still open in scale readiness.

## Before that (2026-11-18, later): scale readiness, assessed

Kael asked what running Luminous Money as a scalable public service would take. The
assessment is [its own milestone](docs/milestones/scale-readiness/PLAN.md) (assessed, not
planned or ordered), listed in docs/PLAN.md's Ahead. Docs only: no code changed, no release.

- **Four vulnerabilities today** (S1 to S4): attachments served `inline` with the uploader's
  `Content-Type` (stored XSS to a shared book's members, so worth fixing for a household's
  server too); no security headers, so the OAuth consent page can be framed; every container
  on one network, any of them able to call the ledger as anyone with `X-User-Id`; no limit on
  request bodies.
- **Scaling:** every service is one process with state in memory (the ledger's booked books,
  `auth`'s rate limits, `app`'s jobs and daily scheduler, MCP sessions) on SQLite on one
  volume. The ledger's book cache never evicts, and one lock serializes every book's load.
- **Infrastructure:** cells (many copies of today's stack behind a control plane) recommended
  over stateless replicas; backups, deploys without downtime, observability, secrets, quotas;
  and the business side (policies, terms, incident response).
- **Its open questions come first**, including whether S1 and S2 should be done now, apart
  from the milestone.

**Next:** unchanged (what real MCP clients turn up; then HSA tracking), unless Kael takes up
S1 and S2.

## Before that (2026-11-18): the MCP server, released as `v1.2.0`

Claude (claude.ai, its apps, Claude Code), or any MCP client, can work with a book as the user.
[The plan](docs/milestones/.archived/mcp-server/PLAN.md) (archived: done) has the tools by
domain, Kael's decisions and the spike's numbers; design.md, "The MCP server", the reasons;
docs/deploying.md, "Connecting Claude", how.

- **`services/mcp`** (TypeScript, Hono, the MCP SDK's low-level `Server`; no database), at
  `/api/mcp/v1` behind Traefik's session check. 93 tools in twelve domains
  (`src/tools/<domain>.ts`), named `read_`/`write_`/`delete_` with annotations to match, calling
  the ledger and `app` as the user (`src/upstream.ts`). Ledger tools take the OpenAPI document's
  schemas (`src/schemas.ts`, `@luminous-money/ledger-client/openapi.json`, now exported).
- **Skills** (`services/mcp/skills/<domain>.md`): `load_skill(domain)`; every tool refuses until
  its domain's (and the base) is loaded in the session. Every tool is listed from the start: a
  list that changes would re-read the conversation in most clients (the spike).
- **OAuth in `auth`** (`src/oauth.ts`, migration 3): metadata at the root's `/.well-known/`
  (routed by the gateway), dynamic registration, the consent at the PWA's `/ui/authorize`
  (`pages/Authorize.tsx`), codes with S256 PKCE, `/oauth/token` and `/oauth/revoke`. A grant is
  a session with `client_id` and `audience`; its tokens reach `/api/mcp/` only (`/verify`), and
  a refusal there points to the metadata. The Account page has **Connected apps**.
- **The stack:** compose, bake (`mcp`, `mcp-release`), the gateway's routes, the release
  workflow, the CLI's health and image lists, the e2e stack.
- **Tests:** `auth` (30, 6 of them OAuth's), `services/mcp` (9), e2e `mcp.test.ts` (3; API
  suite 118 of 118), browser `mcp.spec.ts` (2; 149 of 149). `pnpm test` and `pnpm e2e` passed.
  An MCP client in a `node --test` file must be closed (`client.close()`), or its open stream
  keeps the file's process running and the suite hangs without a word.
- **Not tried with claude.ai or the phone** (Kael: release, then fix what comes up). Uploads
  (sending a receipt or a file through MCP) are for later; M99's "The MCP server" has those and
  the rest left over.

**Released** (the workflow and CI green; the new `mcp` image is public on ghcr.io already,
pulled anonymously). **Kael, to use it on Emmer:** upgrade, then add
`https://luminous.money/api/mcp/v1` as a custom connector in claude.ai. Emmer's nginx must pass the forwarded host (or set `LUMINOUS_MONEY_PUBLIC_URL`).

**Next:** what real clients turn up; then HSA tracking.

## Before that (2026-11-17): `v1.1.0`: journal amounts, Share page, budgets higher on home

Three things from Kael. **Committed, pushed and released as `v1.1.0`** (a minor: Share page
is new). design.md has the decisions
(Reports (M12): "A journal row's amount is what left where money is held"; the design pass:
"Share page", "Kael's nits, 2026-11-17"; Budgets (M11): the card's place).

- **A journal row's amount** (Transactions, home's recent ones, Reports' lists:
  `lib/journal.ts`'s `movement`): what left the `Assets:`/`Liabilities:` accounts, else what
  reached them, else the larger side; each account's splits are summed first, so from → to
  counts an account once. It was the larger of all money in and out: Kael's Costco receipts
  read as the charge plus an `Income:Discounts` split, or the gross before per-item coupons.
  A paycheck now reads as its deposit, not its gross. An account's ledger was already right.
  Kael's open point (a filtered Transactions page showing the chosen accounts' sum) is M99's
  open question 4.
- **Share page** in the menu, under Find on page, in the installed app only
  (`lib/installed.ts`'s `installedApp`, now Find's test too): the system share sheet, or the
  address copied ("Link copied") where there's none.
- **Home:** starred budgets (`BudgetsCard`) under "Spent this month", above recent
  transactions; the short rule is only for Funds now.
- **Tests:** `journal.test.ts` (a coupon on a line, gift cards with a discount, a refund, a move
  between categories, the paycheck's deposit); browser m1 (Share page: absent in a browser;
  shares, or copies, in the installed app, its `navigator.standalone` faked), m11 (the card's
  place), m12 (a discount's charge in Transactions). `pnpm test` and `pnpm e2e` passed (browser
  147 of 147).

**Next:** MCP Server, elaborated with Kael (its plan's questions first).

## Before that (2026-11-16): `v1.0.0`: Reload works, review keeps itemized picks, memos wrap, the site's words

Four things from Kael, one change set. **Committed, pushed and released as `v1.0.0`** (Kael's
call: the first 1.x), **and the site published** (with the old video: see below). design.md
has the decisions (Errors, loading, connection and new versions: "Reload waits for the new
worker to be active"; the design pass: "Kael's nits, 2026-11-16"; the site: "The pitch").

- **The new-version banner's Reload did nothing** (the installed app, Brave on Android).
  vite-plugin-pwa reloads only when the new worker takes control of the page, and a page no
  worker controls is never taken over: the new worker activates at once, the banner still
  shows, and Reload sent its message to no one. That's the case the browser test reproduces
  (it failed before the fix). Which way Kael's phone got there isn't known; the fix also covers
  a worker that's slow to take over. `reloadNow` (`lib/updates.ts`) posts `SKIP_WAITING` to the
  waiting worker itself, waits for it to be `activated` (at most 10 seconds), then always
  reloads; the button says "Reloading…" meanwhile.
- **Review keeps an itemized transaction's splits as picks** (`pages/Review.tsx`'s `itemized`):
  any split but the first with a memo makes every one a pick with its memo, placed or not.
  Placing one used to turn it into a bare line without its memo.
- **A long memo wraps on the transaction's page** (`.split-top .split-memo`): the split row is
  a button, and the stylesheet's buttons don't wrap.
- **The site** (`site/`): headline "Household accounting / for modern life." (the glow kept on
  the second line), the new lede, "Managing loans, made easy"; the reel's intro card, `<title>`
  and `og:description` follow. **The published video still has the old intro card and loans
  title** until it's recorded again (`site/README.md`); then `./scripts/publish.sh`. Kael
  doesn't mind it stale (2026-11-16): re-record only when he asks.
- **Tests:** `tests/ui/src/updates.spec.ts`, the suite's first with a service worker (full
  Chromium with `http://traefik` treated as secure, which the default headless shell ignores;
  its route stays in place, since taking it away mid-load left a request hanging, 2 in 285 runs).
  m16: a placed item stays a pick with its memo and can be changed again; a long memo wraps at
  1376 wide. Both new m16 checks and the uncontrolled-page update test failed before the fixes.
  `pnpm test` and `pnpm e2e` passed (browser 145 of 145).

## Before that (2026-11-15, evening): starred budgets on home, and Kael's nits, released as `v0.1.32`

Kael expected a budget to show on home once started; it never had (home only ever summed the
top-level expense budgets, now "Spent this month"). He asked for budget stars that work as fund
stars do, and three nits, all released. **Committed, pushed and released as `v0.1.32`.**
design.md has the decisions (Budgets (M11): "Starred budgets are home's Budgets card"; the
design pass: "Kael's nits, 2026-11-15"); M20's plan and PLAN.md's Done list them.

- **Budget stars:** `app` migration 25 (`budget_star`: user, book, account), followed by
  `followAccounts` (renamed with the account, dropped when it's deleted or merged);
  `GET/PUT/DELETE /books/:book/budget-stars[/:account]`; `useBudgetStars`,
  `useSetBudgetStar`, `useStarredBudgets` (the starred ones' status lines, in starred order).
  ☆ on each budgeted row of the Budgets page; `BudgetForm` stars a budget it sets where there
  was none. Home's `BudgetsCard` (components/Budget.tsx) sits between the accounts and Funds,
  under the same rule, only when something starred has a budget in force. `forgetBook` now
  also clears `fund_star`, `budget_star` and `notification_dismissal` (the first and last were
  missed before).
- **Shared pieces:** `components/Star.tsx` (`StarButton`, for accounts, funds and budgets);
  home's card rows are `.home-card` / `.home-list` / `.home-row` (were `.fund-*`).
- **An account's ledger:** ⋮ (`Overflow`'s new `vertical`) on the title's row; "+ Add
  transaction" is a dim italic link (`.add-line`) under the list's search.
- **Account pickers:** the closed field (`.picker-text`) cuts a long name at its start, keeping
  the leaf, on one line (the split editor still wraps it). Review's `.splits` grid is
  `minmax(0, 1fr)`, which is what let a long account (or memo) push a card off a phone.
- **Tests:** app (`funds.test.ts`: budget stars; `accounts.test.ts`: renamed and dropped with
  their account), browser (m11: a new budget is starred, home's card comes and goes with
  stars; m1: the add link's place and style, ⋮ beside the title; m16: a long account at 390px
  stays on the card, cut at its start; m5 reads the value from the page's header, not the
  title's parent). `pnpm test` and `pnpm e2e` passed (browser 142 of 142).
- **Not decided, defaulted:** short names in a picker stay left-aligned (as the split list's
  are); only too-long ones are cut, from the left. Kael said "right-justified"; if he meant
  short names too, it's `.picker-text`'s `text-align`.

**Next:** MCP Server, elaborated with Kael (its plan's questions first).

## Before that (2026-11-15): the demo video and the landing page, published

Kael asked for a video of Luminous Money's features made with the stageshow skill
(`~/.agents/skills/stageshow`), published with a landing page on GitHub Pages. **Published:**
https://luminous-money.github.io/luminous-money/ (Pages serves the `gh-pages` branch, root,
HTTPS enforced; the README links it). All of it is in `site/` (read
[site/README.md](site/README.md) and [site/REHEARSAL.md](site/REHEARSAL.md)): a standalone npm
project, outside the pnpm workspace and left out of the Docker builds (`site` in
`node.Dockerfile.dockerignore`). design.md has "The site and its demo video"; PLAN.md's Done
lists it. No code changes, so no release.

- **Nine scenes** (`site/src/scenes/`): review swipe, SimpleFIN, receipts, Amazon, bring-your-own
  AI, reports, budgets and funds, loans, install. Every one passes the kit's rehearsal gate wide
  and at 390.
- **The video:** 82.7s, 1920 × 1080, 30 fps, about 5 MB, recorded by `site/scripts/record.mjs`,
  with a poster. Both live on gh-pages only (gitignored on main); `publish.sh` takes them from
  there unless new ones were recorded.
- **The landing page:** `site/index.html` / `src/landing.tsx`: hero with the video, the nine
  features with their live scenes, the rest of the system, Get started (install commands), footer.
- **To change it:** edit, re-record if a scene changed (`site/README.md`), then
  `site/scripts/publish.sh` (builds, commits `dist/` to gh-pages, pushes; Pages rebuilds in about
  a minute).
- The preview stack and the site's Vite servers are down.

**Next:** MCP Server, elaborated with Kael (its plan's questions first).

## Before that (2026-11-14, late night): the roadmap reordered

Kael reordered what's ahead in [docs/PLAN.md](docs/PLAN.md): **MCP Server** is new and next
([noted](docs/milestones/.archived/mcp-server/PLAN.md), with questions for when it starts), **HSA
tracking** second, then the rest of Funds B, Tags more, split-level tags and funds, M20 and
M99. **M18 is parked in [M99's Deferred](docs/milestones/m99-follow-ups/PLAN.md#deferred)**
(Kael isn't sure it's worth doing): its brief moved there, and its folder is gone. HSA
tracking built on Tags, more's chain proposing tags; ahead of it now, it brings the part it
needs (its plan says so). Docs only.

**Next:** MCP Server, elaborated with Kael (its plan's questions first).

## Before that (2026-11-14, night): the design pass (M20), with Kael's round, released as `v0.1.31`

Kael tried the design pass on the dev server, chose Geist, sent a round of nits, and asked for it
all to be committed and released. **Committed, pushed and released as `v0.1.31`.** Everything is
listed in [M20's plan](docs/milestones/m20-design-polish/PLAN.md); design.md has "The design
pass: how it looks and moves".

- **New pieces:** `components/Nav.tsx` (the grouped menu: the phone's full-screen drawer in
  `Menu.tsx`, and the wide screen's sidebar), `Crumbs.tsx` and `lib/crumbs.ts` (breadcrumbs;
  pure, unit-tested), `Info.tsx` ((i) notes), `More.tsx` (funds and Exclude from budget folded
  away), `Overflow.tsx` (⋯), `FindBar.tsx` (find on page), `ChartTree.tsx` (the chart's tree,
  also a node's Subaccounts), `ListTools` in `LedgerFilter.tsx` (lists' one-row header and its
  pills). New devDependencies of `app`: `lucide-react`, `@fontsource-variable/geist`.
- **Ledger API:** an account's ledger takes `q` (search, as the journal's); client
  regenerated.
- **Every "‹ Back" is breadcrumbs now.** A page that sends you somewhere and expects you back
  still passes `?back=` (`withBack`); the crumb is built from it.
- **Tests:** ledger (`test_journal_filters.py`: the ledger's search), app (`crumbs.test.ts`;
  `accounts.test.ts`'s message), browser (updated throughout: `openMore` and `crumb` in
  `tests/ui/src/support.ts`; ⋯ "More actions" and "Account actions"; filter pills; the date in
  the filter; adding an account lands on its page; m12: a leaf in the breakdown opens).
  `pnpm test` and `pnpm e2e` passed (API, browser 140 of 140, the command). A ledger's ⋯ is
  opened and used as one retried step in tests (`accountAction`): under a full run the header
  can still be filling in when it's first tapped.
- **Preview stack for screenshots** (not the dev stack, which holds real data): the e2e stack
  under project `luminous-money-preview`, Traefik on 127.0.0.1:8091, `LUMINOUS_MONEY_PUBLIC_URL`
  set to the Vite server's origin (else auth refuses writes), seeded with `pnpm seed`
  (`LUMINOUS_MONEY_URL=http://localhost:8091`), Vite on 5174 proxying to it
  (`LUMINOUS_MONEY_URL=http://localhost:8091 npx vite --port 5174` in `services/app`). Log in
  as `preview@example.test` / `preview-luminous-2026`. Don't use project `luminous-money-e2e`
  for this: `pnpm e2e` takes it down.

## Before that (2026-11-14, evening): errors, loading, offline and new versions (design pass, part 1)

Kael asked for a design pass over the whole app ("it feels like open source software"; reports,
home and the split editor stay as they are). This was the functional half, committed
first; the design half is the entry above, released with it as `v0.1.31`.

- **Errors:** every refusal reads as a sentence (`sentence`, `explain`), and a response with no
  detail gets words for its status (`statusMessage`). A stale edit's 409 carries `code:
"stale"` (ledger's `StaleVersion` handler; `errorBody` in `app`'s `api.ts`, which also passes
  the ledger's code through `LedgerError`), so only that one says "changed somewhere else… has
  been reloaded" (and every one reloads); "already exists" and the like say their own reason.
- **Loading:** `components/Loading.tsx` everywhere a page waited with "Loading…"; placeholder
  boxes (`.chart-placeholder`) spin; the app's start isn't blank; review's cards wait for the
  chart, funds and tags and come in together.
- **Offline / unreachable:** `components/Banners.tsx` at the top of the shell; `session.ts`
  tracks whether the server answered (`serverReachable`).
- **New versions:** `lib/updates.ts` (the decision is `lib/activity.ts`, unit-tested): the
  service worker is `registerType: "prompt"` now (needs `workbox-window`, added); it reloads by
  itself when nobody's working, else a banner with Reload. Dev (Vite) has no service worker, so
  this only shows in a built app.
- **Review** shows the book's name (M99 polish item) and "‹ Home".
- **Tests:** `pnpm test` passed; app (`errors.test.ts`: stale 409's code; `activity.test.ts`;
  `format.test.ts`), ledger (`test_versions.py`: the code). `pnpm e2e`: API and command passed,
  browser 139 of 140: `loans.spec.ts` waited 5 seconds for the new loan's page with the whole
  suite running, and passed 3 of 3 alone; it waits 15 now.

## Before that (2026-11-14, later): leave out what's excluded from budgets; tag filters list their tags

Two more from Kael, on Reports (PLAN.md's Polish, under "Kael's changes, 2026-11-14"; design.md
has the decisions). **Committed, pushed and released as `v0.1.30`** at his asking.

- **"Leave out what's excluded from budgets"** (a checkbox with the Outflows/Expenses switch,
  `?budgeted=only`): he'd read Housing's average as a double count of the mortgage; it isn't
  (principal and escrow under Housing, interest under Financing, adding to the payment), and
  what made it look high was a repair kept out of budgets. Reports still count those by
  default; checked, cash flow, the breakdown, its transactions and the largest leave them out.
  `reports.ts`' `stream` drops `budgeted: false` transactions (the API's `budgeted=only`); the
  ledger's journal takes `budgeted` (true or false) for the breakdown's list. Client
  regenerated. On the web, Reports' filters are one `ReportReading` (tags, lens, budgeted), and
  the page's state one `Where` in the address.
- **A tag filter lists its tags on focus** (`TagInput` with `allowNew={false}`: Reports and the
  ledgers' funnel): it already searched as you typed, but opened only once something was typed
  and stayed shut when nothing matched; his book has one tag (0.1.27 dropped the old ones), so
  it looked like no search. Now it opens with every tag, narrows, and says "No tags match"; Tab
  and comma take a choice only for what's typed. Adding tags is unchanged.
- **Tests:** ledger (the journal's `budgeted`), app (reports leave out what's excluded, asked),
  browser (m12: the checkbox, in the address, the breakdown, its list and the largest; m17: the
  filter's list on focus and "No tags match"). `pnpm test` passes (ledger 264, app 344);
  `pnpm e2e` passes (API, browser 140, the command).

**Next:** Kael upgrades Emmer (`upgrade 0.1.30`: brings 0.1.29's ledger migration 15, and
0.1.27's if not yet).

## Before that (2026-11-14): openings aren't spending, counted-as accounts say so, the breakdown's transactions

Kael asked for three changes (PLAN.md's Polish, "Kael's changes, 2026-11-14"; design.md has the
decisions). **Committed, pushed and released as `v0.1.29`** at his asking.

- **An opening is never spending** (`outflows.py`): under Outflows, "What escrow holds" (escrow's
  balance when a loan came into the books, booked against Opening Balances) counted as that
  month's Rent-and-Mortgage. A transaction marked `opening: TRUE` states a balance, and the lens
  leaves it be. The ledger marks an account's opening balance; New loan marks "Borrowed",
  "What's owed" and "What escrow holds". Ledger migration 15 adds `directive.opening` (from the
  text, as `budgeted` is); `CompactTransaction.opening` says it. Client regenerated. Payments
  before the bank's history, also against Opening Balances, aren't marked and still count.
  What was written before isn't marked: Kael's escrow figure and "Borrowed" were marked through
  the API (their meta), so the migration's backfill reads them on the upgrade.
- **"Counted as spending here"** (`CountedHere` in `components/Outflow.tsx`, on an account's
  page): an expense account that an asset or liability counts as shows which (linked), this
  month's spending there and the 6-month average as outflows read it (the breakdown report of
  that account), and a link to what's paid into them. Its $0 balance read as if the payments
  were missing.
- **The breakdown's transactions** (`BreakdownTransactions` in `pages/Reports.tsx`): under the
  donut, a scrolling window lists every transaction under the root or the account drilled into
  (`JournalList` over the journal filtered by account, paged as it scrolls), with the tag
  filter; under Outflows, what's paid into accounts that count there too. The drill is in the
  address now (`?side=income`, `?of=`), so coming back from a transaction keeps it.
- **Tests:** ledger (an opening isn't spending, a payment from Opening Balances is; an opening
  balance is marked), app (New loan marks its balances), browser (`m12.spec.ts`: the breakdown's
  list follows the drill and keeps its place coming back; a counted account's card and the
  breakdown's list under Outflows and Expenses). `pnpm test` passes (ledger 263, app 343);
  `pnpm e2e` passes (API, browser 139, the command). Not yet looked at on a phone.

**Not built (offered, Kael moved the accounts himself):** New account always makes a leaf, and a
leaf can't take sub-accounts even when it has no transactions ("holds transactions, so it can't
have sub-accounts", `checkNewAccount`, read as "it has some"). An empty leaf could take them
(in `checkNewAccount` and `chart.rename`), with clearer words; in M99 if he wants it.

## Before that (2026-11-13): "Repeat…" no longer copies where a transaction came from

While setting up Kael's paychecks as schedules on his live book (done through the API, not in
the repo), the schedule he'd made with "Repeat…" from a bank row turned out to carry that row's
`source`, `import-batch` and `import-id` in its template, so every paycheck it staged claimed the
same bank row. The matcher goes by `app`'s import records, not this meta, so nothing mis-matched;
it was wrong provenance. `fromTransaction` (`web/pages/ScheduleEditor.tsx`) now keeps only the
transaction's `budget` choice (design.md's "Scheduled transactions"). m3's "Repeat…" browser test
repeats a bank row with `budget: false` and checks the template's meta is just that.
`pnpm test` and `pnpm e2e` pass (browser 137). **Committed, pushed and released as `v0.1.28`**
at Kael's asking; no migrations in it.

## Before that (2026-11-12, later): the split editor, and three fixes, released as `v0.1.27`

Kael asked for four changes; all are built, on top of the split tags below, then adjusted after
his comments (a faint "Memo" on a split without one; no string matching of SimpleFIN errors).
design.md has each decision; PLAN.md's Polish has the list ("Kael's changes, 2026-11-12").
**Committed with the split tags and the docs reorganization below (one commit), pushed, and
released as `v0.1.27`** at Kael's asking (the tag on that commit). Emmer isn't upgraded (Kael's
to run): on the upgrade, ledger migration 14 drops his book's old tags (his call), and `app`
migration 24 adds the dismissals.

- **The split editor** (`web/components/Splits.tsx`): the transaction page (and a schedule's)
  shows each split as it is, its memo (a faint "Memo" without one) and tags above its account
  (a long name loses its start) and amount. Clicking one opens a dialog with its memo (editable
  now: a posting's `memo:`), account, amount, tags and a schedule's tolerance; Enter or Save
  puts it back, Escape or Cancel doesn't, Delete removes it; the transaction is saved as before.
  "+ Add split" opens a blank one. A long press (`useLongPress` in `lib/selection.ts`) or a click with Shift, Ctrl, ⌘
  or Option starts Select mode, with only Add tag… and Delete. **No fund in it:** funds per
  split are split-level tags and funds' step 2, unplanned, so the transaction's Funds section
  stays (the plan's "The split editor" has this and 5 calls made without asking).
- **Bank feed errors where they're about** (`simplefin/client.ts`' `concerns`): the Bridge sends
  "Connection to Example 529 Plan may need attention. Auth required" as
  a plain string with no account, which showed on every linked account. At Kael's word (no
  string matching), an error is an account's only when it has its `account_id`; anything else
  is the connection's: on its card on Bank connections, and in **the bell**, as a dismissable
  "bank-feed" notification ("SimpleFIN 1a2b3c4d needs attention", the Bridge's words, links to
  the connection's card via `?connection=<id>` and to SimpleFIN Bridge; `bankNotifications` in
  `server/notifications.ts`). Dismissing is per person: `app` migration 24,
  `notification_dismissal`, and `PUT /books/:book/notifications/:id/dismissed`. An error keeps
  `since` (in the connection's stored errors), which is in the notification's ID, so one that
  goes and comes back is new. So the 529's login shows on no account's page, only on the card
  and in the bell.
- **Confirmed stays confirmed** (`importRows`): a bank row matched to a transaction already
  confirmed (a receipt confirmed in review, one typed by hand) is final at once (`match:
"confirmed"`), out of review, taking the bank's amount within a schedule's tolerance
  (`takeBankAmount`, shared with `confirmRow`). Reverses M2's "no match is final until
  confirmed" for confirmed ones; unconfirmed ones are as before.
- **Where a price came from:** the "entered by hand" commodities are priced by the bank feed
  (a linked brokerage's holdings record a price each sync). A price directive now has
  `source: "bank"` or `"fetched"` (`PriceIn.source`, written by `recordPrices`, the morning's
  fetch and `prices/on`); `CommodityOut.price_from` is the latest one's (bank, fetched, hand),
  and Commodities says it. Kael's existing prices say "entered by hand" until the next sync
  writes the day's again (it replaces the same day's). Client regenerated.
- **Tests:** unit (the confirmed match final, a schedule's tolerance at once, whose error it is,
  the bell's bank notifications and dismissals, a price's origin) and browser
  (`tests/ui/src/splits.spec.ts`: the editor, Escape and Enter, Shift-click and long-press
  Select mode, Add tag… and Delete; m9: a plain-string error on no account's page, on the
  connection and in the bell, dismissed there; one naming an account on its page only). The tests that typed into the old inline splits use `editSplit` (`tests/ui/src/
support.ts`); the coffee examples (m2, matches) use unconfirmed coffees, since confirmed ones
  now never reach review. `pnpm test` passes (ledger 261, app 344, the rest); `pnpm e2e` passes
  (API 115, browser 137, the command). Once, under the full run's load, brokerage.spec's "Read
  again" was still reading at its 5-second wait; it passed alone and in the next full run.
  Screens looked at on a phone and a desktop, light and dark (a long account name wrapped past a
  phone's screen in the editor, fixed).
  **Next:** Kael upgrades Emmer (`upgrade 0.1.27`) and tries the split editor and says whether the fund belongs in it now (that's step
  2's questions 3 and 4 first). The rest as below.

## Before that (2026-11-12): tags are splits' now

Kael asked for "a detailed plan for moving tags from transaction level to split level", built if
nothing in it was controversial. While it was being planned he settled the one question that
was: tags move, the transaction keeps none, and the tags already used can go ("no one else is
using this... we don't need to bend over backwards to preserve any old behavior or accommodate
old tags"). The plan is [split-level tags and funds](docs/milestones/split-level-tags-and-funds/PLAN.md)'s
"Step 1: tags per split", with eight **calls to review** and "As built"; design.md's "Tags
(M17; a split's since 2026-11-12)" has the decisions.

- **In the books:** a posting's `tags: "#gift #hsa-eligible"`; in the ledger's API
  `Posting.tags` (`TransactionIn.tags` and `TransactionPatch.tags` are gone, and a PATCH with
  them is a 422). Ledger migration 14: `posting_tag` in place of `transaction_tag`. A
  transaction's own `#tag`s aren't read. Client regenerated.
- **Filters** keep a transaction with a split that has every tag; rows' `tags` are their
  splits' together, and the compact stream's and journal's postings have their own.
  **Reports count only the tagged splits** (a receipt's `#gift`, not the groceries beside it).
- **Setting them:** each split on the transaction page (and a schedule's) has its own Tags, its
  memo shown above. A card's Tags and Select mode's Add tag… put a tag on what the money was for
  (not the bank's side; both sides of a transfer); removing one takes it off every split.
  An itemized card shows each split's tags.
- **Kept:** every edit spreads the split it had; a receipt's, an order's or a multi-split
  category's items take the tags of the split they replace; pairing a transfer keeps each
  side's.
- **Tests:** `pnpm test` passes (ledger 260, app 338, the rest); `pnpm e2e` passes (API 114,
  browser 135, the command).
- **Committed and released with the change set above** (`v0.1.27`); on the upgrade, Kael's book
  loses its tags (his call).

**Next:** Kael looks over the eight calls in the plan. Then, as before: the rest of Funds B,
Tags, more (to be read through split tags first; its plan says what changed), or HSA tracking
(which can tag the eligible item's split from the start).

## Before that (2026-11-07): the docs reorganized

Kael asked for a cleanup: the README brought up to date, then docs/ reorganized. No code changed
but three comments' paths to the migration's plan.

- **Done milestones are archived** in `docs/milestones/.archived/`: M1 to M17 (M7 was dropped),
  M19, production readiness, the chart of accounts import, migrating from another system, Funds
  A (`funds-a`), Loans, Amazon orders and brokerage activity. Every link in the repo follows
  them. A milestone moves there when it's done (docs/PLAN.md, "How the docs are laid out").
- **Funds B is `docs/milestones/funds-b/`** (it was `funds/B`; `funds/PLAN.md`, the split's
  index, is folded into its head). Its [The rest of B](docs/milestones/funds-b/PLAN.md#the-rest-of-b)
  now lists what's left, A's known gaps and the calls still to review included. The git-ignored
  `discussion.private.md` moved with it (on this machine only).
- **New milestones:** [M99: Follow-ups](docs/milestones/m99-follow-ups/PLAN.md) (open questions,
  calls made without asking still to review, a bug, polish, and every archived plan's leftovers,
  by area; docs/PLAN.md's notes, Deferred, Open questions, Later and Polish moved there), [HSA
  tracking](docs/milestones/.archived/hsa-tracking/PLAN.md) (Kael's brief, what's here, six questions),
  and [split-level tags and funds](docs/milestones/split-level-tags-and-funds/PLAN.md) (from
  PLAN.md's "Funds and tags per split"). M18 and M20 have their briefs.
- **docs/PLAN.md** is the milestones ahead, then those done (with the polish built), and how
  the docs are laid out. CLAUDE.md now sends open questions to their milestone or M99.
- **README** says what it does today (`v0.1.26`), with the `shops` service and its route.
- **Found on the way:** Amazon's "FSA or HSA eligible" mark isn't read today (`shops` keeps an
  item's title, quantity, price, ASIN and link); HSA tracking's step 1 reads it.

**Next:** Kael looks over HSA tracking's and split-level tags' questions, and picks what's next
(the rest of Funds B, Tags more, or HSA tracking, which builds on Tags more). What came before
(confirming the brokerage's rows in review, below) still stands.

## Before that (2026-11-07, night): brokerage activity, released as `v0.1.26`

Kael answered [the brokerage activity plan](docs/milestones/.archived/brokerage-activity/PLAN.md)'s
questions and asked for all of it, the cleanup included, released, on Emmer and run on his
book. Before deciding, the proposal was checked against his Fidelity ledgers and Emmer's
snapshot (read only): sweeps are no-ops one by one but don't pair neatly; transfers of assets
are three kinds of row; linking had hidden the double count in a negative opening cash
balance; and three more bugs (below). The plan has "Checked against the live book", "Decided
with Kael", and "As built" with five calls made without asking.

- **A brokerage's rows are read** (Fidelity's, `simplefin/activity.ts`): sweeps left out (an
  import row `left-out`), dividends confirmed to the link's dividend account (default
  `Income:Dividends`, or `Income:Retirement:Dividends` for an IRA and the like, changeable on
  Bank connections), trades booked with their shares (lots and gains in the books, Kael's
  choice), transfers of assets as shares at the bank's average cost, cash from another broker
  to `Equity:Opening-Balances`. Another brokerage is as before, and Bank connections says so,
  with a link to open an issue or send a pull request.
- **The snapshot settles shares** (`settle`): estimates trued up, a difference nothing explains
  staged after three days. A read brokerage's cash is compared with the bank's (not written).
- **A history opens positions as they were** (linking, and **Read again**, which is the
  cleanup: Bank connections → beside a brokerage link, previewed; no SimpleFIN requests).
  Prices on past days come from the ledger's new `POST /prices/on` (beanprice; Yahoo by
  default, `LUMINOUS_MONEY_PRICE_SOURCE`).
- **Bugs fixed on the way:** every Fidelity lot opened at $0.00 (its cost basis is always
  `0.00`; `purchase_price` is the average cost, now used); a zero-share core position opened as
  a zero-share lot (the ROTH's holdings page 500'd); a position without a symbol (the ROTH's
  unit trust) was counted as cash; and a balances-only fetch wiped the saved holdings.
- **Tests:** `pnpm test` and `pnpm e2e` pass (unit, ledger, API against the real ledger,
  browser).

**Emmer is on `v0.1.26`** (2026-11-08 00:46 UTC, from 0.1.25; its backup is
`/srv/luminous-money/backups/luminous-money-20261108T004608Z-0.1.25.tar.gz`), every service
healthy, and **Read again has run on Kael's three Fidelity links** (Joint WROS, ROTH IRA,
Traditional IRA; previewed first, nothing made by hand deleted). Checked after: each account's
cash matches the bank's ("Matches the bank"; all three were off before), every position's
shares match the snapshot (a single-letter ticker is held under its description's name), no
lot is at $0.00, and nothing waits to be settled. What's in review from them is as planned: the
brokerage's trades (with their gains), the transfers of assets and cash from the old broker
(against `Equity:Opening-Balances`), and the rows read as anything else, kept as they were.

**Next:** Kael confirms those in review (most are the Traditional IRA's transfers of assets).
One Fidelity account on the connection (an individual account) isn't linked to the book;
linking it now reads its history the new way.

## Before that (2026-11-07, late): Kael's nits, released as `v0.1.25`

Kael sent a list of nits (review, bank connections, home) and one bigger question. All the nits
are built, tested and **released as `v0.1.25`** (at Kael's asking), for him to upgrade Emmer.
What changed (design.md has each with its reason; PLAN.md's Polish has the list):

- **Review:** Back or Confirm on a transaction opened from a card comes back to the same place
  (`lib/place.ts`; before, the list kept the transaction page's scroll: the top, or the bottom
  with skipped cards), and a transaction's page opens at its top. **Every account picker** opens
  on its account's name, selected, so it can be edited into a new account (`…:Tools` →
  `…:Organizers`, then "Create account"); Tab fills in the highlighted one. The **fund choice**
  is on the card's color and as wide as the card. **Tags** on each card. A **search** (payee,
  description, split memos) and the funnel's **Accounts** (any of them, under them too) and
  Tags, all in the URL, so Back keeps them (`lib/filters.ts`, filtering the queue in memory).
- **Transactions:** the same search and an Accounts filter, at the ledger: `/journal` takes `q`
  and `account` (`store.searched`, `store.touching`; client regenerated).
- **Bank connections:** each is "SimpleFIN <the id's first 8>", with a rule between accounts.
- **Home:** **starred funds** (`fund_star` in `app`, migration 22; `GET/PUT/DELETE
/books/:book/fund-stars[/:fund]`; ★ on a fund's page; New fund stars it for its maker;
  renames follow). Home's Funds card lists only those, its heading inside, and isn't there
  without any. **Kael's funds start unstarred** after the upgrade, so his home card disappears
  until he stars some. "+ Add an account" is a short centered rule (shown only above the funds).
- **The spending chart is real** (checked against the live book, read only): its line matched
  November's journal day by day. It hugs the dotted line because a large payment on the 1st
  (the mortgage, through the outflows lens) sets both lines' start, and the rest of the week is
  a sliver on an axis scaled to the dotted line's month-end.
- **Per-split funds and tags** aren't built: noted in PLAN.md ("Funds and tags per split"; a
  milestone of its own since, [split-level tags and
  funds](docs/milestones/split-level-tags-and-funds/PLAN.md)).
- **Fidelity's cash rows** (Kael's bigger question): [a proposal](docs/milestones/.archived/brokerage-activity/PLAN.md)
  from what the live book shows (sweeps into the core money market beside every event, trades
  without their shares, transfers of shares as cash), with five questions for Kael. PLAN.md
  has it as "Brokerage activity", to settle before we're done.

**Emmer is on `v0.1.25`** (upgraded at Kael's asking, 2026-11-07 10:26 UTC, from 0.1.24; its
backup is `/srv/luminous-money/backups/luminous-money-20261107T102611Z-0.1.24.tar.gz`), every
service healthy. **Next:** Kael stars the funds he wants on home (none are, after the upgrade).
Then the brokerage questions (he'll come back to them).

## Before that (2026-11-07): `v0.1.24`, after Kael's first sync

Kael synced on `v0.1.23` with his cards chosen: 39 charges to the book (73 on other cards left
out), 24 read into their bank transactions, 9 made as their own, 6 waiting (paid without a
card). **The 9 made aren't duplicates** (looked at, with Kael's leave): all are on
`Liabilities:Credit-Cards:Capital-One-Baby-Card` (cards 6062 and 2113), which isn't linked to
the bank feed (none of SimpleFIN's accounts is that card; its only feed row is a payment's other
side), so no bank row ever comes to match them: they're the only record of those purchases, to
confirm in review. Kael's to decide whether that card should be on the feed. Then, at his asking, `v0.1.24`: **a sync reads back only
15 days before the last** after its first full read (`shops.amazon.read_window`; changing the
date, cards or account owes a full read again), and **a refund names its items** when the
order says (`shops.lines._refund`: the only item; the item in the shipment marked returned; the
items whose share it is). A charge already in the book isn't read again, so his one refund
stays a single line there (one transaction to fix by hand).

## Hand-off (2026-11-07): Amazon orders built, `v0.1.23`, for Kael to try on Emmer

**Read this first.** Kael asked for the Amazon login and order reading to be proven on Emmer
before the rest was built. **It was** (`v0.1.22`, below), and then the rest was built (`v0.1.23`,
[the plan](docs/milestones/.archived/amazon-orders/PLAN.md#steps-2-and-3-as-built-2026-11-07); design.md,
"Shops' orders in the book"):

- **Each Amazon charge is itemized into the book as a receipt** (Kael: "look at these Amazon
  charges as simple receipts"): paid from the account holding its card; always itemized (each
  item a split with its memo, then tax, shipping, and a gift card or points from their
  accounts), even into a transaction already categorized; read into the bank's copy if it's
  here, else made as its own, which the bank's copy is matched to when it comes in; back in
  review. One on a card no account holds waits, shown on the Amazon page with why.
- **`shops` hands its charges to `app` after every sync** (`POST /books/:book/orders`, the one
  door for any shop), with lines from `shops.lines` (discounts spread by price, split shipments
  matched by their sums). `app` keeps them (`server/orders/`, `shop_charge`).
- **The morning sync** (09:00 in the book's zone, after the bank feeds) and **"Amazon wants you
  to log in again"** in Notifications (`server/shops.ts`, `server/orders/sync.ts`).
- **Tests:** `server/orders/orders.test.ts`, `services/shops/tests/test_lines.py` (pytest, now
  in `pnpm test`), `tests/e2e/src/orders.test.ts`.

**What Kael's first Sync now on `v0.1.23` will do to his book:** hand over the 112 charges read
since 2026-07-25; those on cards his accounts hold are itemized, and the bank's copies found are
sent back to review, even ones he categorized (his call); a charge whose bank copy isn't found
(a different amount, more than 5 days apart) is made as its own transaction, which could
duplicate a bank row that's there. The categorize chain asks the book's AI once per charge.
Worth choosing the book's cards (Include) on the Amazon page first. **Next:** Kael tries it;
then the plan's calls made without asking and its "Still open" (an Assign button, the book's
own cards as the default).

## Before that (2026-11-07): Amazon's spike proven on Emmer, `v0.1.22`

Kael asked for the Amazon login and order reading to be proven on Emmer
before anything else is built. **It is:** the server signed in to his Amazon and a sync read 112
charges and the 92 orders behind them, none failing ([the
plan](docs/milestones/.archived/amazon-orders/PLAN.md#proven-on-emmer-2026-11-07-v0122) has how, and what
the data holds). `v0.1.21` (released, and on Emmer) still met Amazon's bot check, now in the
sign-in itself, so **the sign-in moved into a full headless Chromium** that answers each page as
a person would (`shops.amazon.browser_sign_in`), sending a form Amazon's own script holds back as
a plain form, and ticking Amazon's "I am human" checkpoint, there and whenever reading meets it.
That was tried on Emmer by running the new code in its `shops` container (`docker exec` with
`PYTHONPATH`), three sign-ins in all; the session it signed in is kept there, so the next sync
needn't sign in. Released as `v0.1.22` and on Emmer. Don't sign in to Amazon from Emmer more
than needed: every try counts toward its bot score.

- **To see a sync on Emmer:** `ssh kael@emmer.local`, then `docker logs -t
luminous-money-shops-1` (each step of the sign-in, and the page it stopped on is kept as
  `/data/shops/amazon/<book>/output/signin-failed.png` and `.html`, in the container).

## Before that (2026-11-07): `v0.1.21` after Kael's first try

Kael set his Amazon account up on Emmer (`v0.1.20`) and the first sync
timed out on Amazon's bot check, on its very first page. Probed from Emmer without his account
(see [the plan](docs/milestones/.archived/amazon-orders/PLAN.md#after-the-first-try-on-emmer-2026-11-07-v0121)):
Amazon challenges its home page but not its sign-in page, and amazon-orders' browser can't clear
a challenge it's handed the challenged session's cookies for. So `v0.1.21` passes over a
challenged home page (`shops.amazon.Session`), and adds Kael's other ask: **which charges are
the book's, by card** (include, exclude; no card at all is always kept).

The rest of this section is from the night before.

## The Amazon spike, released as `v0.1.20` (2026-11-06, night)

**Read this first.** Kael asked for Amazon's charges, and the items behind them, in his books
([the plan](docs/milestones/.archived/amazon-orders/PLAN.md): his brief, ten answers, and step 1 "as
built"). He chose the server logging in to Amazon as him, and asked for a spike: build it as if
it works, check it reaches Amazon from here, release it, upgrade Emmer, and he sets it up
there. **That's where it stands: `v0.1.20` is released and on Emmer, waiting for Kael to set
up his Amazon account** (Menu → Amazon). If it reads his orders, step 2 (orders in `app`,
matched and itemized) and tests for both come next; if Amazon won't let Emmer in, the plan's
other ways in (a browser extension, the data export) are the fallback.

- **`services/shops`** (new, Python): the book's Amazon connection (sealed with
  `SHOPS_ENCRYPTION_KEY`, else `AI_ENCRYPTION_KEY`), syncing in the background, the charges
  and orders read. Its README has the routes; design.md has "Shops: reading Amazon". It uses
  `amazon-orders[browser]`, so its image carries a headless Chromium (about 1.6 GB; the arm64
  build was tried here before release).
- **The PWA's Amazon page**: the account, Sync now with its step, the charges read. Writes
  nothing to the books.
- **Checked from here** with a made-up email: Amazon's real sign-in answer reaches the page.
  No tests (Kael's call, for the spike); `pnpm test` and `pnpm e2e` still pass.
- **To see what happened on Emmer:** `ssh kael@emmer.local`, then `docker logs -t
luminous-money-shops-1` (it logs each step, never a secret).

`v0.1.20` also carries the change set below (it was committed first, on its own).

## Before that (2026-11-06, evening): backfilled escrow, Delete, the footer

Kael set his mortgage up with New loan (from the start) and found that the
backfilled payments, the ones before the paying account's books, carried no escrow, though
escrow's bills were backfilled. Changes followed (and a fix for System), released in
`v0.1.20`.

- **Backfilled payments carry escrow** (the loans plan's decision 7, changed by Kael): one due
  before the paying account's books begin is the whole payment, still from Opening Balances
  (`server/loan-payments.ts`: `beforeBooks` is gone). And New loan now stages escrow's bills
  _before_ setting escrow to the lender's figure, so a bill already paid counts (it left escrow
  short by those bills, since the figure defaults to today). Tests: `server/loans.test.ts` (the
  early payment's escrow, the figure after a backfill, and a new one for a past bill) and
  `tests/e2e/src/loans.test.ts`.
- **Delete on a transaction's page** (Kael): for writers, asking first (the browser's confirm,
  saying so when a schedule wrote it or it's reconciled), against the version last read or
  saved (`useDeleteTransaction`). What `app` kept about its import stays, so a bank feed doesn't
  bring it back. Browser test in `tests/ui/src/m1.spec.ts`. design.md, under "The review app".
- **The footer is the brand** (Kael): the Lu logo and "Luminous Money", replacing "Early build ·
  nothing here touches real money yet".
- **Kael's own book was put right through the API** (at his request): the backfilled payments
  given their escrow and the escrow deposits he'd added by hand deleted, in one atomic change
  (no balance moved), and the bank's duplicate copies of the payments since checking took over
  deleted (each the same amount as its payment).
- **System crashed once a backup existed** (Kael, on Emmer): the ledger writes the backup's
  time as `…+00:00`, and `formatWhen` cut any stamp over 24 characters to 23 and added `Z` (for
  Python's microseconds), making `…+00:0Z`, which `Intl` refused with a `RangeError`. It now
  trims only the fraction, reads `Z` or an offset, takes a stamp without a zone as UTC, and
  shows one it can't read as it is (`web/lib/format.test.ts`).
- **Found on the way:** a book holding a lot of no shares with a cost (`0.00 X {0 # 0 USD}`)
  makes the ledger's `/problems` and `/query` 500 for the whole book (now in
  [M99](docs/milestones/m99-follow-ups/PLAN.md#bugs), Bugs).
  The PWA uses neither, so nothing in the UI shows it. Not fixed.

**Also next:** the zero-share lot (refuse it, and turn a
book that fails to load into a problem rather than a 500).

## Before that (2026-11-06): New loan is a questionnaire (Loans step 3)

Kael tried New loan and found it hard to follow, so it's been rebuilt as a
step-by-step questionnaire that makes nothing until Confirm ([the loans plan's step
3](docs/milestones/.archived/loans/PLAN.md#step-3-setting-a-loan-up-a-questionnaire): his brief, nine
answers, eleven calls made without asking, and "as built"). It's built, tested (`pnpm test`,
`pnpm e2e`, screens looked at) and **released as `v0.1.19`** (the tag on its commit), for Kael
to try on Emmer, where he does all his testing. Nothing is half done.

### What was done (2026-11-06)

- **Planned with Kael:** his brief (what was confusing, and the questionnaire he wanted), then
  nine questions answered: a home, a car or something else is asked with "what is this loan
  for?"; history is two choices (record each payment, or start from what's owed now) and a loan
  account that already owes is noticed; a new asset asks what it cost; counting as spending is
  opt-in, on the last page; escrow asks what it holds now; the escrow bills can be set up here,
  optionally; paid from defaults to a bank-linked account; the loan's page is only aligned; one
  step a screen.
- **New loan (Menu → Loans → New loan)** is now: what it's for → terms (and the table, to check)
  → extras (escrow, what it holds, its tax and insurance bills; PMI; anything else) → payments
  so far (only when some are due) → payment → check it over (where each part of the payment
  goes, every account changeable and marked new or in the books, what Confirm writes, what
  happens as payments come in, what to do later). Accounts are named from what it's for
  (`Liabilities:Loans:Mortgages:123-Main-St`, `Expenses:Financing:Interest:123-Main-St`,
  `Assets:Property:123-Main-St`, …). The answers are kept for the browser's session.
- **Confirm is one request:** `POST loans` takes a `setup` (accounts to open, the asset at its
  cost, escrow's balance, the bills, spending), all checked before anything is written.
- **The "month early" bug** was display only: due dates were formatted at UTC midnight in the
  browser's zone, so the 1st showed as the month before in Chicago. The payments were always
  right. Tables now show full dates.
- **The CSV and PDF imports and "already in the books" are off the UI,** their code kept.
- **The loan's page:** fixed dates, a "What to do when…" card, "Create account" for what it
  bought, and As spending suggesting `Expenses:Financing:Principal:<…>` with pickers.

### Done before (2026-11-05): Loans is out (both steps)

Loans is built and released: step 1 as **`v0.1.16`**, step 2 (outflows) as **`v0.1.17`**, and
**`v0.1.18`** (the tag on its commit) after Kael reviewed its 21 decisions: all kept but one, a
matched payment's difference now going to escrow rather than principal. 0.1.18 also makes
upgrades safe to stop (below). Emmer still runs 0.1.15 until Kael upgrades it.

- **Loans planned with Kael** ([the plan](docs/milestones/.archived/loans/PLAN.md): his brief, the model,
  "Decided with Kael"). Four answers: the books win and the table is where they start; the
  opening is against Opening Balances with the asset offered; step 1's dated changes are others'
  amounts, extra principal, the lender's statement and a new table; outflows are built now, as
  step 2.
- **Step 1, loans, built:** Menu → **Loans** → New loan: the accounts (what's owed, paid from,
  interest, optionally what it bought), the table (worked out from terms, a lender's CSV with its
  columns guessed, or a PDF or image read by the book's AI), what's paid with it (escrow, PMI,
  other), and its history (from the start, backfilled; from today; already in the books). A
  loan's page: what's owed and the next payment's parts, Pay extra, the lender's statement,
  dated changes, Escrow (its balance and the schedules paid from it, "+ A payment from escrow"),
  the payments ahead, Settings. The payment is an M3 schedule the loan keeps.
- **Step 2, outflows, built:** an asset or liability can **count as spending** (its editor's
  card, a loan's "As spending", or New loan's checkbox, on by default): what's paid into it is
  spending, as an expense account, and what it pays for (escrow's tax bill) isn't counted again.
  Budgets, home's "Spent this month" and Reports count outflows (the ledger's lens, one
  implementation); Reports has an **Outflows | Expenses** switch for the books as booked.
- **The 21 calls made without asking** (the plan's "Decisions to review") were put to Kael and
  all kept but number 6: with a match tolerance, the bank's different amount now goes to escrow
  (principal for a loan without escrow).

- **Emmer's upgrade to 0.1.17 hung** (Kael, 2026-11-05 20:19 to 20:39 Chicago time), and
  looked done after: `docker compose pull` sat for 17 minutes (dockerd: app, ai and auth, one
  Node base, all unpacking the same layer at once under Docker 29's containerd image store),
  Kael stopped it, and `upgrade` again said "Already on 0.1.17", since `.env` had been pinned
  before the pull while 0.1.15 still ran. Pulled one at a time, the same images took under a
  minute. Fixed in `scripts/luminous-money` (design.md, "Operating it"): images are pulled one
  at a time, before anything changes, and `upgrade` to the pinned version finishes one stopped
  after pinning (`behind`: running images against compose.yaml's). `cli-test.sh` covers the
  second. On Emmer, `.env`'s version was put back to 0.1.15 (what runs) and 0.1.18's images
  pulled one at a time, so its own 0.1.17 command (which still pulls all at once) finds them
  there. Its auto-upgrade (03:30) would otherwise have taken 0.1.18 that night.

### Done before (2026-11-03): Funds B step 1 (shares in funds), `v0.1.15`

- **Funds B is planned in steps, and step 1 is built** (Kael): [B's
  plan](docs/milestones/funds-b/PLAN.md) holds only step 1, now with "As built"; the rest of B is
  "to be continued after we've shipped non-USD assets in funds". B's old plan is now [the design
  record](docs/milestones/funds-b/design-record.md). design.md has "Funds B, step 1".
- **Shares in funds:** funds read a transaction **per commodity** (A's kind and cap for each
  commodity's balance-sheet units), so a trade is one fund's two lines (`Emergency -3000.00 USD;
Emergency +10 VTI`), the same as A for every USD-only transaction. Move money takes several
  amounts, each in shares or dollars (turned into shares at the move's date's price). The Funds
  page and a fund's page list holdings with prices and values; Unallocated is worked out per
  commodity.
- **Default funds** (Kael's earlier idea, checked against its ten goals): a dated `custom
"fund-default"` says what changes in an account with no line saying otherwise is a fund's; a
  line takes over its side. Kael's Roth and traditional IRAs are to be Retirement's this way. Set
  in an account's editor or beside a linked bank account, with a preview.
- **No fund goes below zero in a share by hand** (Kael): the ledger refuses it; what `app` writes
  by itself (`?staging=true`) is kept and, if it takes shares no fund has, listed as **short**:
  marked and first in Review (the only fund that holds enough suggested, Confirm waiting for a
  fund) and in the new **Notifications** page behind a bell beside the camera. A notification
  that waits on a condition is read from it, so a fix anywhere clears it.
- **The questions:** 30 answers from Kael are in the plan ("Decided with Kael"); 13 technical
  calls, and 7 places the build departed from the plan, are there for Kael to look over.

### Done before that (2026-11-02)

- **Funds A** ([its plan](docs/milestones/.archived/funds-a/PLAN.md), which now describes what was built;
  design.md, "Funds A"): a second ledger of funds beside the accounts, with no rules. A fund fills
  or drains only when a transaction says so (`funds:` lines: `+` into a fund, `-` out), or by a
  move between funds. Unallocated is net worth less every fund, never written. Funds hold
  dollars, kept with their commodity so shares can follow. Built over two sessions: the ledger
  and app server first, then the PWA, its tests, and a look at every screen on a phone and a
  desktop, light and dark.
- **A receipt that 504'd on Emmer** (Kael, 2026-11-03 00:53 UTC): reading it took about 76
  seconds (two Sonnet calls to read it, then an Opus call to categorize it) in one request, and
  Emmer's nginx gives up at 60, so the PWA showed a bare "504 Gateway Time-out". Now reading runs
  as a job (`Prefer: respond-async`, `server/jobs.ts`) the PWA asks after, showing its step; and
  failed responses are put in words (design.md, "Receipts and AI (M16)"). That receipt's
  transaction was most likely made anyway, after nginx gave up: it should be in Review.
- **Account lists are A–Z** in every selector (Kael), within their groups (design.md, under
  "Pickers offer only leaves…").

### What to do next

1. **Kael upgrades Emmer to 0.1.19** (`upgrade 0.1.19`), tries New loan, and looks over step
   3's "Calls made without asking" in the loans plan. Then he declares his mortgage through it: "record each payment" for the interest history (payments
   before checking's books began come from Opening Balances), or "start from what I owe now";
   what's in escrow from his latest statement; the tax and insurance bills there or later.
   Counting principal and escrow as spending is now off unless chosen on the last page.
2. **Kael sets his Fidelity accounts up in funds on Emmer** (0.1.15 is installed there): both
   IRAs' default fund Retirement, from their opening (the account editor, or beside each link on
   Bank connections); the brokerage divided among Wedding, Emergency, Special Home Maintenance
   and Repair, and Special Home Improvement with Move money from Unallocated; then whatever the
   bell has. Watch the first bank sync after: a sale or transfer out of shares that every fund
   holds should land in the bell, not fail.
3. **Kael looks over Funds B step 1's calls** ([B's plan](docs/milestones/funds-b/PLAN.md),
   "Decisions to review" and "Where the build departed from the plan"), and Funds A's (A's plan,
   "Decisions to review"), whenever suits.
4. Then the rest of Funds B (the [design record](docs/milestones/funds-b/design-record.md), and
   the 71 [scenarios](docs/milestones/funds-b/scenarios.md) with Kael; splits and corporate
   actions are waiting there, with how the bank feed books a split), or M18 (suggested
   recurring transactions and matching rules); see "Next steps" below.

### Working on it

- **New loan's code:** `services/app/src/web/lib/loan-setup.ts` holds the questionnaire but its
  screens (the draft, default names, each step's checks, what Confirm sends); the screens are
  `pages/LoanSetup.tsx`, `components/LoanSetupSteps.tsx` and `components/LoanConfirm.tsx`;
  the server's half is `setup` in `createLoan` (`server/loans.ts`).
- **Loans' code:** the engine is `services/app/src/shared/loans.ts` (shared with the PWA, so the
  form previews what the server stages); staging a loan's payments is
  `server/loan-payments.ts`, which `server/schedules.ts` hands a loan's occurrences to; the rest
  is `server/loans.ts` and `server/loan-read.ts`. The loans plan's "as built" sections map the
  screens and the API. A terms table sent without rows gets them worked out, which keeps API
  tests short. **Outflows** live in the ledger (`outflows.py`, `compact(lens="outflows")`, read
  by `budgets.status`); `app`'s reports pass the lens; the PWA's pieces are
  `web/components/Outflow.tsx` and Reports' switch.
- **Funds' code:** the rules live twice, `services/ledger/src/ledger/fundlines.py` and
  `services/app/src/shared/funds.ts` (same wording: per commodity, with default funds), so the
  PWA says what the ledger would; the PWA's rows and the line that follows the transaction are
  `web/lib/funds.ts`; the screens are `web/components/Funds.tsx`, `DefaultFund.tsx`,
  `NotificationsBell.tsx`, `web/pages/Funds.tsx`, `FundPage.tsx` and `Notifications.tsx`. A's
  plan and B's, "As built", map the rest.
- **Screenshots' results:** the `ui` container's `--rm` takes Playwright's `test-results` with
  it; mount a host folder at `/repo/tests/ui/test-results` to keep a failure's page snapshot.
- **Ledger tests without uv:** `cd services/ledger && docker run --rm -v "$PWD/src:/srv/src" -v
"$PWD/tests:/srv/tests" -w /srv luminous-money/ledger:test pytest -q -p no:cacheprovider`.
  App units: `cd services/app && npx vitest run`; typechecks: `npx tsc -p tsconfig.web.json
--noEmit` and `tsconfig.server.json`.
- **One end-to-end file at a time,** against the e2e stack (after `docker buildx bake default
e2e ui-tests simplefin-fake`, and `docker compose -p luminous-money-e2e -f compose.yaml -f
compose.e2e.yaml up -d --wait traefik auth ledger app ai mailpit simplefin-fake`), with the
  test sources mounted so edits need no rebuild: API, `… run --rm -v
"$PWD/tests/e2e/src:/repo/tests/e2e/src" -w /repo/tests/e2e e2e node --test
--experimental-strip-types --no-warnings=ExperimentalWarning src/funds.test.ts`; browser,
  `… run --rm -v "$PWD/tests/ui/src:/repo/tests/ui/src" -w /repo/tests/ui ui npx playwright
test src/funds.spec.ts --reporter=line`. A change to the app itself needs `docker buildx
bake app` and `… up -d --wait app`. Take the stack down (`… down --volumes`) before `pnpm
e2e`, which wants it fresh.
- **Looking at screens:** a throwaway Playwright spec kept outside the repo and mounted into the
  same `ui` container (say at `/repo/tests/ui/src/shots`), which seeds a book through the API,
  then for each surface sets the viewport (390×844, 1280×900) and `page.emulateMedia({
colorScheme })` and takes a full-page screenshot. In that image's fonts **bold renders as
  regular**, so screenshots don't show weights; a dialog's page shows below it in full-page
  shots.
- **Emmer** (the live server): `ssh kael@emmer.local` from the home network (no `emmer` alias
  here). The services are `luminous-money-<service>-1` (`docker logs -t …`); Traefik's access
  log is in the `traefik` container's output, and nginx sits in front of it (60-second read
  timeout). Reading logs is fine when Kael asks; the books there are his real data: don't read
  them.

### Also

- **M17 (tagging) is built and released as `v0.1.12`** (2026-10-29; see "Releases" below for
  its Release run): its [plan](docs/milestones/.archived/m17-transaction-tagging/PLAN.md) has the calls
  made without asking, design.md has "Tags (M17)". It needed ledger-graphs **0.1.2**
  (breakdown's `total` window), published from its own repository first.
- **The live server is at `https://luminous.money`** (Emmer, on 0.1.14; moved 2026-10-27).
  `luminous.money` is an ANAME for `emmer.kaelshipman.me` (an apex can't be a CNAME; name.com
  answers with Emmer's address, so it follows Emmer's dynamic DNS); `www`, `app` (the original
  system's) and `luminous.kaelshipman.me` redirect to it, and an app installed from the old
  address gets a service worker that removes itself, so it follows. The original system's
  other names were removed. ~/Setup has it all (`docs/emmer.md`, section 6). Upgrading it:
  `/srv/luminous-money/luminous-money upgrade` (it backs up first; a version is given without
  its `v`, `upgrade 0.1.14`, or left out for the latest). Kael's to run unless he asks: he asked
  for 0.1.14's, run 2026-11-03 02:57 UTC from 0.1.12 (its backups are in
  `/srv/luminous-money/backups`), all healthy after.
- **Fixed (2026-11-07, `v0.1.26`):** a linked brokerage opened with its lots at a $0.00 cost
  basis (Fidelity's `cost_basis` is always `0.00`); its `purchase_price` (the average cost) is
  used now, and Read again reopens a brokerage's lots with it.
- **Tags in rules, schedules, receipts and the AI are planned, not started:**
  [docs/milestones/tags-more/PLAN.md](docs/milestones/tags-more/PLAN.md) (2026-10-29). M17
  left them out on purpose. Schedules already carry a template's tags but have no field for
  them, and pairing a transfer drops its sides' tags. The plan's decisions await Kael.
- **Still open, not started:** a by-payee grouping in review, and whether imports and bank
  feeds ask the AI by themselves ([M99](docs/milestones/m99-follow-ups/PLAN.md)'s open
  questions).
- **Committing:** `git add -A -- . ':!docs/milestones/.archived/m16-receipt-capture/notes.md'` (never
  commit changes to that file; the private files are ignored), ending the message with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

### Standing rules for this repo (from Kael)

- The repo is public: no real financial data, personal emails, names or card digits.
- The dev stack holds Kael's real data: don't read it. Don't read `secrets.*.local.sh`. List the
  root `.env`'s key names only, never its values.
- Don't delete or move pushed tags.
- Releases: a `v*.*.*` tag runs the Release workflow; the CLI's `upgrade` installs it.

## State

**This is Luminous Money** (renamed from fava-beans on 2026-10-23, when it became the Luminous
Money product). The original Luminous Money attempt (`luminous-money/system` and its service
repositories) is archived on GitHub and kept locally in `../.archive/system`. Everything says
`luminous-money` now: packages (`@luminous-money/*`), images, the `luminous-money` command,
`LUMINOUS_MONEY_*` settings, the `lm_` token and cookie prefix, and the tombstone type
(`custom "luminous-money" "deleted"`). The dev databases were wiped for the rename. License:
GPL-2.0-or-later (Beancount is GPL-2.0-only). It wears the original app's look: its palette
(light gray and blue; deep blue and cyan in dark mode) and its Lu logo (design.md, "Its look").

**M1 through M17, Funds A, Funds B's step 1, Loans, Amazon orders and brokerage activity are
built** (M7, cross-book transactions, was dropped: books are independent).
M2 (credit cards, really "any account, and matching"), M3 (scheduled transactions), M4
(categorization), M5 (investments), M6 (multiple books), M8 (auth), M9 (SimpleFIN), M10 (chart of
accounts), M11 (budgets), M12 (reports), M13 (sharing books), M14 (reconciliation), M15 (divided
accounts), M16 (receipt capture) and M17 (tagging) are described in their plans, and so are the **chart of
accounts import** and **migrating from another system**, slipped in before M17 (2026-10-26).
**M19 (AI categorization) was built within M16** and is live; its PLAN.md entry was found
unchecked and corrected on 2026-10-26 (what's left is a question: whether imports and bank feeds
ask the AI by themselves). Their plans are in `docs/milestones/.archived/`. The milestones ahead
(MCP Server, next; HSA tracking; the rest of Funds B, Tags more, split-level tags and funds, M20,
and M99's follow-ups, where M18 is parked) are in [docs/PLAN.md](docs/PLAN.md).

What an operator can do now (production readiness, phase 1; [docs/deploying.md](docs/deploying.md)):
`luminous-money install` sets a deployment up (a laptop, or a public server with built-in HTTPS),
then `status`, `upgrade` (backing up first), `backup` / `restore` (every database, the
attachments and the keys, online), `logs`, `report` (for bug reports, secrets hidden) and
`config`, and `auto-upgrade on|off` (a crontab line). Every service has `/health` and an image
healthcheck; `/api/health` is public for uptime monitors (with a domain, the certificate too).
A **private instance** (`LUMINOUS_MONEY_SERVICE_MODE=private`) lets only the emails in
`LUMINOUS_MONEY_ALLOWED_EMAILS` sign up; once they all have accounts, the login page says it's a
private instance instead of offering sign-up. Admins (`LUMINOUS_MONEY_ADMINS`, once their email is confirmed) see **System** in the menu:
versions, health, data, the last backup, and whether a newer release is out. **Published**
(2026-10-24) at [luminous-money/luminous-money](https://github.com/luminous-money/luminous-money):
a `v*.*.*` tag runs the Release workflow (the tests, then both architectures' images on
ghcr.io/luminous-money/luminous-money/<service>, then the release with its bundle). The first
release is **`v0.1.1`** (the `v0.1.0` tag was pushed before CI could build on GitHub: its runner's
builder didn't load images for e2e, and it has no release); **`v0.1.2`** finds the latest release
from github.com's redirect, not the API, whose 60-an-hour limit for an address had run out;
**`v0.1.3`** adds private instances (`LUMINOUS_MONEY_SERVICE_MODE`, `LUMINOUS_MONEY_ALLOWED_EMAILS`), and **`v0.1.4`**
`LUMINOUS_MONEY_SIMPLEFIN_MODE`; **`v0.1.5`** names them all `LUMINOUS_MONEY_*` (they were `LM_*`);
**`v0.1.10`** (2026-10-27) brings the chart of accounts import and migrating from another
system, **`v0.1.11`** what the AI costs, **`v0.1.12`** (2026-10-29) tags (M17) and the
migration's clearer word on what's kept, **`v0.1.13`** (2026-11-02) Funds A, and **`v0.1.14`**
(2026-11-02) receipts read in the background, plainer errors, and account lists A–Z, and
**`v0.1.15`** (2026-11-03) Funds B's step 1: shares in funds, default funds and Notifications, and
**`v0.1.16`** (2026-11-05) Loans' step 1, **`v0.1.17`** (2026-11-05) Loans' step 2,
outflows, and **`v0.1.18`** (2026-11-05) escrow taking up a matched payment's difference, and
upgrades that are safe to stop. The history was rewritten once before
the first push (an email taken out of RESUME), so commit IDs from before then are gone.

What a user can do now:

- **Loans (step 1):** Menu → **Loans** → **New loan**: name and lender; what's owed, what pays
  it, where interest goes, what it bought; the amortization table (**Work it out** from what was
  borrowed, the rate, the number of payments and the first payment's date; **Import a CSV**, its
  columns guessed and changeable; **Read a PDF or image** with the book's AI), previewed with
  any row that doesn't add up named; **Paid with it** (+ Escrow, + PMI, + Other: an amount to an
  account); and **Its history** when payments were due already: from the start (borrowed, then
  every payment, confirmed or not), from today (what's owed now), or already in the books. Its
  payments are staged as they come due (a schedule the loan keeps: review, matching the bank,
  auto-confirm), each the table's row while the books agree with it, else worked out from what
  the books say is owed. A loan's page: owed today, the next payment and its parts, when it's
  paid off and the interest still to pay; **Pay extra…** (toward principal); **Lender's
  statement** (what was owed on a day: the difference written so the books agree); **Changes**
  (an amount paid with it from a date, extra principal with each payment, a new table);
  **Escrow** (its balance, the schedules paid from it, + A payment from escrow); the payments
  ahead; **As spending**; **Settings** (accounts, tolerance, auto-confirm, pause, delete).
- **Outflows (Loans step 2):** an asset or liability's editor has **Counts as spending** (as an
  expense account): what's paid into it is spending, and the expenses paid out of it aren't
  counted again. A loan's page has **As spending** ("Count the payments as spending"), and New
  loan does it by default (principal as `<interest's parent>:<Loan>-Principal`, escrow as
  `-Escrow`). Budgets, home's "Spent this month" and Reports count outflows; Reports has an
  **Outflows | Expenses** switch (Expenses: the expense accounts as booked).
- **Shares in funds (Funds B step 1):** a fund holds cash and shares: Move money takes several
  amounts, each in shares or dollars; the Funds page and a fund's page list holdings with prices
  and values; a trade's Funds section (its page, review, the Trade page) has From fund and To
  fund. An asset or liability account can have a **default fund** from a day (its editor, or
  beside a linked bank account): what changes there with no fund chosen is that fund's. Nothing
  done by hand leaves a fund short of a share; a sale that came in by itself and takes shares no
  fund has waits, marked, first in Review and in **Notifications** (the bell beside the camera).
- **Funds (Funds A):** Menu → **Funds**: net worth, what's in funds, and Unallocated
  (everything that isn't in a fund, the house and retirement included); each fund's balance (red
  below zero), description and progress toward its target; **Move money** between funds
  (either can be Unallocated) and, for managers, **New fund**; archived funds folded below. A
  fund's page has its history (newest first, with a running balance; a move opens to change or
  delete it), Move money, and for managers Settings (name, description, target), Archive… (what's
  left goes to Unallocated or another fund, on a day) or Unarchive, and Delete (with no
  history). A transaction's page (and New transaction, and a schedule) has a **Funds** section:
  what it is ("$1,000.00 coming in"), a line per fund (To on money in, From on spending, For on
  a transfer, whose **More options** takes from funds too), "+ Another fund", and what it does
  to each fund, Unallocated included; more than the transaction is refused, and a fund taken
  below zero is noted. Review cards have a fund select (the whole amount), Select mode has
  **Fund…**, a rule's **Fund** puts what it imports toward (or takes it from) a fund, rows show
  chips ("to Emergency"), and home has a Funds card of the funds you starred (★ on a fund's
  page). Writers choose funds and move money;
  managers set funds up.
- **Tags (M17):** a transaction's page has **Tags** (type to add: suggestions from the book's
  tags, or a new one, made lowercase and dashed: "Trip to Italy" is `#trip-to-italy`; × removes
  one). Select mode (review, ledgers, Transactions) adds a tag to the selection (**Add tag…**) or
  removes one it has (**Remove tag…**). Rows and review cards show tags. The funnel on ledgers
  and Transactions filters by tags (every one chosen; `?tag=` in the URL); Reports has a tag
  filter at the top: cash flow, the breakdown (starting on **All time**) and the largest count
  only what's tagged, net worth is set aside, and "See them" opens Transactions filtered the
  same.
- **Receipts (M16):** Menu → AI turns a book's AI on (Claude, with an API key kept encrypted;
  itemize by default; whether the AI may open accounts, how eagerly, with what guidance). Once
  it's ready, the masthead's **camera** opens Capture receipt: the live camera (or Upload
  instead), the account it was paid from (the page you came from), Itemize?, and anything you
  know (total, date, payee, note). **Create transaction** reads it (what it says, then where its
  splits belong: rules, history, items bought before, then the AI; in the background, the button
  saying which step it's on, since it can take a minute or two) and lands on it in review;
  itemized, each line is a split with its own account to pick. Confirming or skipping goes back
  to where you were. The account that paid is the one holding the receipt's **card** (an asset
  or liability's editor lists its **Payment cards**: brand and last four), else the page you
  came from, else `Assets:Unknown`, which review asks to replace ("Paid from"). If it can't be
  read (AI off, down, or it failed), the transaction is made from what you typed, saying why
  (the review card and the transaction's page show its **Receipt:** note). **A receipt for a
  purchase already here** (the bank's copy: the paying account, exactly its amount, within 5
  days) is read into that instead of making a second, which goes back to review even if it was
  confirmed. **Read receipt** on a transaction's page reads a photo or PDF it holds into it
  (its amount kept as the total). **Attachments:** any transaction's page has them (Open
  camera, or Upload), new transactions too. The server keeps every image as browsers show it:
  an iPhone's HEIC becomes a JPEG (at most 2,000 px a side), as does any image over 5 MB.
- **Split flags (M16):** what's proposed and not yet confirmed is marked on the split (`!` on
  the posting): imports stage their categorized side that way, choosing an account yourself or
  confirming clears it, and Suggest categories and rules act on what's still flagged.
- **Divided accounts (M15):** an asset or liability account's editor has **Divide…**: name the
  main part (where new money lands, and what's left) and the others with what they start with;
  the account keeps its name, bank link, statements and history (now its main part's). Its page
  shows the **Parts** (balances, shares, any below zero, **Move money**), its ledger says which
  part each transaction touched ("General → Padding" for a move), and its home card shows the
  parts as a stacked line. Bank feeds and files land in the main part (a rule's **Lands in** can
  send what it matches to another), matching looks across all the parts, and the whole still
  reconciles with the bank. "Paid from: General ▾" in review and on a transaction's page moves
  it to another part.
- **Reconciliation (M14):** an asset or liability account's page has **Reconcile**: the
  statement's date and ending balance (prefilled from the bank, or the last imported file's
  balance column), its unreconciled transactions to tick (imported ones and the opening balance
  start ticked), and the difference pinned below. **Finish** once it's zero (ticked unconfirmed
  ones are confirmed; nothing's date changes, and what isn't ticked stays outstanding); **Save for later** keeps it for
  any device; past statements with **Undo** on the latest. Ledgers mark reconciled transactions
  ✓ and say "Reconciled through …" or "Off by … since …"; every ledger (and Transactions) has a
  **filter** (Reconciliation: all, reconciled, not), and Select mode's **Select all** takes
  what's shown. Editing a reconciled transaction asks first. A **divided account** (the editor:
  an asset or liability node that's one real account its sub-accounts divide) reconciles as one.
  Bank-fed accounts say "Matches the bank ✓" or "Off from the bank by … since …", and reconcile
  themselves after a sync once everything's confirmed and agrees. An imported file with a
  balance column says whether the books agree with it.
- **Sharing (M13):** Manage books → Share: invite someone by link (can view, edit or manage;
  copy or share it), see who has the book, change roles, remove people, withdraw invitations.
  Whoever opens the link and accepts gets the book (a shared one says "Shared with you · Can
  edit"); anyone can Leave. A book you can only view says so, and its editing is hidden.
- **Reports (M12):** home's "Spent this month" (the month's spending by day against the budget,
  and what 85% of months stay under), then recent transactions (every account's), whose title
  opens **Transactions** (the whole journal, paged, "Go to date", searched, and filtered by
  accounts, tags and reconciliation). **Reports** (menu): cash flow,
  a breakdown to drill into, this month's largest, net worth. An expense or income account's
  page shows what its weeks, months and years typically come to.
- **Budgets (M11):** Menu → Budgets: one card by type, each budgeted account (and those above
  it) with a filled line, "$88 left · 12 days left", and what's unconfirmed; a budgeted node
  with budgets under it shows its Other. Tap a row to set or change its budget (amount, period:
  weekly to yearly or every N of a unit, applies from); "+ Add" for any account; "Per month"
  restates them all. The account's ledger shows its budget line; its editor has a Budget card;
  home shows this month against the top-level expense budgets. "Exclude from budget" on a
  transaction (review, or its page) keeps it out of budgets only. Manage books sets the day
  weeks start.
- **Transfers in review:** money out of one account and the same into another within 7 days,
  both imported, are paired into one transfer (after every import or sync), shown with what it
  was made of; "Reject" brings the two back and they're not paired again.
- **What the AI costs** (2026-10-26): each operation says what its AI calls cost after it
  runs (Select mode's Suggest categories note, review after a receipt is read, a migration's
  suggestions), the AI page shows **This month** (about $… so far, by operation), and the `ai`
  service logs every call's tokens and estimated cost (`luminous-money logs ai`). Estimates at
  list prices (`services/ai/src/pricing.ts`); the Claude Console has the bill.
- **Migrating from another system** (2026-10-26): setup's second step and Accounts offer
  **Migrate** (to managers, until it's done once; existing books too). From GnuCash's two
  exports: the **accounts** (the import below, with an old bank or card account "Same as" one
  here, or left out), the **history** (kept for categorizing, never added: GnuCash's
  transactions, accounts mapped), **bank feeds** (the Bank connections panel; it waits if
  SimpleFIN needs another day), the **AI** (its panel), the **reference** (the history by payee
  for the AI: shown, then Use it), **rules** (payees 90% one account, tick and Add), and
  **suggestions** for everything uncategorized (in the background, with progress), then Review.
  Progress is kept: leave and come back from Accounts. The history categorizer learns from the
  imported history (after the book's own), and the AI gets the reference from then on.
- **Importing a chart of accounts** (2026-10-26): Accounts → **Import**: a CSV with an Account
  column (full names) and any of Display name, Description, Opening balance with As of, Currency,
  Opened, Booking and Revalue every. The preview shows each name as it will be (title-cased,
  spaces as dashes: `expenses:dining out` is `Expenses:Dining-Out`), which rows hold others
  (nodes), what's already here (left alone) and which rows can't be added and why; **Add N
  accounts** opens them in one write. Accounts have a **Description** now (the editor's Name
  card, shown under the name). Every name the app makes from words is title-cased the same way,
  typing in the name field included (`Coffee-Shops`, `Gifts-and-Giving`). GnuCash's account tree
  export works as it comes (types, placeholders, hidden accounts, its own accounts left out).
- **Accounts (M10):** Menu → Accounts: one card, the tree by type, tap a node to open or close
  it, balances rolled up (one figure each), Find, "Show archived". A node's › opens its editor
  (with "Add an account under it"); a leaf opens its ledger, whose Edit opens the same editor:
  names (display and full: rename or move), an asset's settings (lots, revaluing), archive (with an optional closing
  transfer), delete or merge into another account, or delete it with all its transactions (a red
  notice first lists every other account that changes). System accounts are protected.
- **Bank feeds (M9):** Menu → Bank connections: paste a SimpleFIN Bridge setup token, then link
  each bank account (new, or an existing one reconciled with the bank as the source of truth;
  also "start over" and "from a date"). The history comes in the background; confirm from the
  preview. New transactions arrive each morning (or "Sync now") into review. Synced accounts
  show "Reported today 6:00am: $…"; yours the bank doesn't have are "Not at the bank" in
  review. Brokerages (Fidelity) bring holdings, prices and position changes.
- **Accounts (M8):** anyone creates one (name, email, a 15+ character password not known from
  breaches) and logs in on any number of devices; "Forgot password?" emails a reset link when
  the server has mail. **Your account:** name and email (confirmed by emailed link), password,
  devices (log any out, or everywhere else), API tokens for scripts, and deleting it all.
- **Set up:** name a book, then add an account by its full name (autofill, Tab to complete),
  optionally with its balance on a date from a statement.
- **Home** shows the user's **starred** accounts as cards: balance (a card's shown as what's
  owed) and when each was last updated by an import, plus "Import transactions" and "Add an
  account" (added accounts are starred).
- **Books (M6):** the selected book is the context for everything, and it's in the URL
  (`/books/:book/…`); `/` opens the last book used on this device.
  - The masthead's **book switcher** lists your books and Manage books.
  - **Manage books:** create a book (empty, or from a Beancount file such as an export), open,
    rename, export, set the time zone, and delete (type the name; Export offered). Names are
    unique per user.
- **Menu:** the book's Home, Review, Transactions, Accounts, Budgets, Funds, Reports, Schedules,
  Rules, Commodities, Bank connections and AI; Manage books; Your account; Log out. Every list of
  accounts to choose from is A–Z (within its groups).
- **Schedules:** a transaction plus a rule (every N days/weeks/months/years, days of the month,
  weekends moved or kept, an optional end), made new or with "Repeat…" on any transaction.
  - Due occurrences are staged (at startup, after saves, and daily after midnight in the book's
    time zone) as unconfirmed transactions, or confirmed if the schedule confirms automatically;
    marked ↻ in ledgers, and matched by imports like any transaction.
  - Each split can have a match tolerance: the bank's amount within it matches, and wins on
    confirm.
  - "Not this time" in review drops an occurrence for good; editing a schedule restages its
    unconfirmed occurrences from today.
  - The Schedules page lists them and what's coming in 16 days; ledgers show what's coming as
    grayed rows with a projected balance.
- **Manage books** also sets each book's time zone (new books take the browser's).
- **An account's ledger:**
  - newest first, 200 a page, with infinite scroll; "Go to date" for a partial view from that
    date back, with "Load more" above for newer pages; running balances, and the other account or
    `<multiple>`; liabilities and income shown inverted, colored by their effect on net worth
  - a star toggle (home page), "Import transactions", and the add line above the transactions
  - tapping a transaction opens the editor, whose Back and Save stay pinned on screen
- **Import a CSV** into any open leaf account (starred listed first):
  - the first file is profiled (columns mapped, guessed and confirmed), and later files just
    import; a file that fits none of the saved formats asks first, then replaces them or adds one
  - duplicates, rows up to the opening balance's date, and unreadable rows are skipped
  - **rows that are the same event as a transaction already in the account match it** (same
    amount, ±5 days, not already held by this account's imports): nothing is added. So a
    payment categorized to the card on checking's import is recognized by the card's import, and
    hand-entered transactions are reconciled
  - the rest are staged for review, uncategorized
- **Review:** unconfirmed transactions (skip, categorize, confirm, swipe, create accounts, tag)
  and proposed matches: confirm, "Match with this instead", "Swap" (with the row holding a
  candidate), or "Not a match" (stages the row on its own). A search (payees, descriptions,
  items) and a filter by accounts and tags narrow it; Back from a transaction comes back to
  the same place.
- **Categorization (M4):** imported rows are staged with a proposed category and clean payee:
  from the user's **rules** (Rules page; can confirm automatically), from **history** (what the
  same payee was confirmed as), or from **external providers** (`CATEGORIZERS`, speaking
  [our API](docs/categorizer-api.md)). Review shows where each came from; "Also categorize N
  similar", "Remember as a rule…" and Select mode (Suggest categories) speed it up. Acceptance
  per categorizer shows on the Rules page.
- **Select mode** (review, account ledgers and Transactions): a sticky bar with **Actions ▾**
  (Confirm, Categorize as…, Add tag…, Remove tag…, Fund…, Suggest categories: rules, history and
  the book's AI), Select all
  and Done; tap anywhere on a card or row to select. Suggest categories is only a bulk action
  now (the old button, rules and history alone, seemed to do nothing).
- **Investments (M5):** starred brokerages and holdings show **value, unrealized gain** and how
  fresh their prices are; account pages list **holdings** (lots, Update price) and **Trade**
  (buy, sell with a lot preview and short/long-term gains, dividends); houses and cars are
  **revalued** (Update value, every 350 days); **Commodities** shows prices and their sources.
  Prices are fetched each morning (beanprice). Accounts can open with holdings.

How it's put together:

- **`services/auth`** (TypeScript): users and identities (passwords now, OIDC later), Argon2id,
  10-minute Ed25519 access tokens with rotating refresh tokens (HttpOnly cookies in the browser),
  API tokens, email links, the operator's CLI (`dist/cli.js`), and `/verify` for Traefik's
  forwardAuth, which guards every other API and sets `X-User-Id`.
- **`services/ledger`** (Python): the system of record.
  - Books are owned by users and named by their `option "title"`.
  - Accounts with optional opening balances and holdings; summaries (balances, `as_of`,
    value, gain) and account ledgers computed with SQL; subtrees for brokerages.
  - Investments (`investments.py`): prices, valuation, account-scoped booking for cost basis,
    holdings, trades, revaluation, beanprice fetching.
  - Funds (`funds.py`, `fundlines.py`, Funds A): the funds list with net worth and
    Unallocated, setup, renames, archiving, history, moves, and the checks on a transaction's
    lines (only when they change).
  - Versioned PATCH edits, batch writes, atomic create-and-delete (`/transactions/changes`),
    migrations, backups and export.
- **`services/app`** (TypeScript): the PWA, plus stars, CSV profiles, imports, the pipeline
  (`src/server/pipeline`: matcher, then assignment), match review (`src/server/matches.ts`) and
  schedules (`src/shared/schedule.ts` for rules, `src/server/schedules.ts` for the generator), and
  categorization (`src/server/categorize`: the chain, context, `rules`, `history`, external
  providers; the external API's types in `src/shared/categorizer-api.ts`), funds (the rules in
  `src/shared/funds.ts`, a rule's fund on what it stages in `src/server/funds.ts`), and loans
  (the engine in `src/shared/loans.ts`, `src/server/loans.ts` and `loan-payments.ts`), in
  `app.sqlite`.
- **`services/ai`** (TypeScript, M16): each book's AI settings and sealed credential
  (`ai.sqlite`), the providers (`src/providers`: `claude`, and `fake` for test stacks, chosen
  by `AI_PROVIDERS`), and three operations: `receipts/extract` (a receipt's facts; Claude Sonnet
  5), `categorize` (where splits belong; Claude Opus 5) and `loans/extract` (a lender's
  amortization schedule's rows; the extract model, Loans). It answers; `app` composes and stages
  (`src/server/receipts.ts`, the chain in `src/server/categorize`, its AI step `ai.ts`; reading
  runs as a background job when asked, `src/server/jobs.ts`), and the ledger keeps the files
  (attachments, migration 10). Their shared types are `packages/ai-api`.
- **Migrating** (`services/app/src/server/migrate`): `store.ts` (progress, imported history),
  `gnucash.ts` (the transactions export), `reference.ts` (the derived reference, its entries for
  a batch, rule suggestions), `suggest.ts` (the background suggestions), `routes.ts`; the chart
  planner is `src/shared/chart.ts`, names `src/shared/names.ts`; the page is
  `src/web/pages/Migrate.tsx`.
- **Deploying:** `deploy/gateway` (the gateway image: Traefik pinned, the routes, its static
  config written at start by `entrypoint.sh`), `deploy/env.example`, `scripts/luminous-money` (the
  operator's command; its test is `scripts/cli-test.sh`), `ledger.snapshot` (whole-system
  backup and restore), and `.github/workflows` (CI; a release on a `v*` tag).
- **`packages/db`** (TypeScript migrations and timestamps, the sealer, `health`, with a lint check) and
  **`packages/csv-import`** (parsing, guessing profiles, reading rows; shared by the browser and
  the server).
- **Tests, all passing:**
  - `pnpm test`:
    - ledger: 258 tests, including the table lint
    - auth: 24; app: 329; ai: 15; db: 10; csv-import: 22
    - plus the client drift check, typechecks and Prettier
  - `pnpm e2e`: 114 API tests and 135 browser tests (with Mailpit, a fake SimpleFIN server and
    the fake AI provider), then the `luminous-money` command's test (`pnpm test:cli` alone)
- **The local dev stack** (`docker compose up -d`) runs on `http://localhost:8080`, without
  mail. Its `.env` (not committed: its keys) sets `LUMINOUS_MONEY_SIMPLEFIN_MODE=on-demand`, so it never
  syncs bank feeds by itself: Kael's live server holds the same SimpleFIN connection, and its
  requests are limited. Kael's account claimed the old stub user, so it owns the "Demo"
  book (checking, card and ETrade brokerage starred) and "Demo Household" (joint checking).

## Next steps

1. **The live deployment, on Emmer,** is up at `https://luminous.money` (since 2026-10-27;
   see "Also" above), with Kael's real bank feed; the latest release is `v1.5.0`. Kael's ~/Setup has it (`scripts/emmer/65_luminous-money.sh`, with
   `LM_SOURCE=release`: the installer on 127.0.0.1:8080 behind Emmer's nginx, which has the
   certificate; then `70_dns.sh` and `80_web.sh`). The release's five images must be public on
   ghcr.io (a package's settings, once each) for an install to pull them.
2. **Kael migrates the live book on Emmer** (once released): Accounts → Migrate, with GnuCash's
   two exports. Real Claude calls run there now (receipts, 2026-11-03: reading one and
   categorizing it took about 76 seconds, hence background jobs), but none with a reference
   yet; watch the first suggestions' quality and `docker compose logs ai`. Not built from the
   proposal: a by-payee view in review (categorize a payee's group at once).
3. **Loans is out** (`v0.1.16` to `v0.1.18`, [its plan](docs/milestones/.archived/loans/PLAN.md)); Kael
   declares his mortgage on Emmer. **Funds B's step 1 is out** (`v0.1.15`); Kael sets his
   Fidelity accounts up in funds.
4. **MCP Server is out** (`v1.2.0`, [its plan](docs/milestones/.archived/mcp-server/PLAN.md)),
   and works from Claude on the phone (Kael, 2026-11-19). **HSA tracking is out**
   ([its plan](docs/milestones/.archived/hsa-tracking/PLAN.md), `v1.3.0`, its documentation
   `v1.4.0`); Kael upgrades Emmer.
   **Next to build:** the order in [docs/PLAN.md](docs/PLAN.md)'s "Ahead" (Funds B first).
5. Later, not pressing: [M99: Follow-ups](docs/milestones/m99-follow-ups/PLAN.md) (email,
   ownership transfer, the rest of M8's auth questions, and the rest of what's left over).

## The ledger-graphs libraries

- **The app depends on them from npm** (`@luminous-money/ledger-graphs-api` and `-ui`, `^1.0.0`).
  Their home is [luminous-money/ledger-graphs](https://github.com/luminous-money/ledger-graphs)
  (public, ISC; `libs/api`, `libs/ui`; CI on every push). Local clone:
  `~/Repos/luminous-money/ledger-graphs`.
- **Changing them:** change and test them there, then `pnpm release <version>` there. The `v*`
  tag runs its Publish workflow, which publishes by npm's trusted publishing (OIDC: no token,
  with provenance). Then bump the version here.
- **`minimumReleaseAgeExclude: '@luminous-money/*'`** (pnpm-workspace.yaml) lets a fresh
  release install here at once.

## Gotchas

- **After `pnpm generate`, rebuild the client before a local typecheck** (`pnpm --filter
@luminous-money/ledger-client build`): the services read its built `dist` types, so they see
  the old API until then. (`pnpm test` builds it in Docker.)
- **Tags live in the transaction's text; `transaction_tag` is derived** (written by
  `store.put`, like `posting`). Change tags through the transaction, never the table. Fund
  lines are the same: `funds:` in the text, `fund_line` derived.
- **A fund's lines are checked only when they change** (`fundlines.checked` compares with the
  stored ones), so recategorizing, pairing or matching can't fail on a fund; the transaction
  page says when saved lines no longer fit, and saves the rest. Fund names match ignoring case,
  are kept as their fund is named, can't hold `; " \ /`, and are never Unallocated.
- **Links are accent-colored by one rule** (`main a:not(.button):not(.card)…` in `styles.css`):
  a link styled as a row (budget rows, the largest, home's fund rows) has to be added to its
  `:not()` list, or it comes out blue whatever its own rule says.

- **Behind a TLS proxy, session cookies are `__Host-lm_access` / `__Secure-lm_refresh`;** on
  plain HTTP, `lm_access` / `lm_refresh`. auth reads either (prefixed first), because a request
  may not say it came over HTTPS: until 0.1.9, Traefik's forwardAuth asked `/verify` with
  `X-Forwarded-Proto: http`, so every session-checked call was 401 behind nginx (log in, then
  the login form again). forwardAuth now has `trustForwardHeader` too, and the API suite logs
  in behind a stand-in proxy (`X-Forwarded-Proto: https`) with cookies.

- **Release images get one `node_modules`, installed on the amd64 runner,** for both
  architectures (the shared `workspace` stage isn't built per platform). So native packages
  need every platform's binaries: `supportedArchitectures` in pnpm-workspace.yaml (linux x64 and
  arm64, glibc). Without it, 0.1.7's arm64 `app` had only x64's sharp and crash-looped on a Pi.
  The release checks `require('sharp')` on both before it tags `latest`.

- **A dialog is a portal, and React carries a portal's events up the React tree:** a form in one
  (Create account) submitted the form its picker sat in (a transaction's editor) as well, until
  2026-10-26. A form in a portal stops its submit's propagation.
- **Anything that can take more than ~30 seconds runs as a job** (`Prefer: respond-async`,
  `server/jobs.ts`; the PWA's `awaited` in `web/lib/appApi.ts` asks after it): a proxy in front
  of the app may cut a request off (Emmer's nginx at 60 seconds). Receipts do; jobs are in
  memory, so a restart loses them, and the PWA says the work may have finished.
- **AI prices are a table** (`services/ai/src/pricing.ts`, from platform.claude.com's pricing
  page, 2026-10-26): a new model, or a price change, needs a line there. Without one, its calls
  show as "an unknown amount" (and the month's total too) rather than a wrong figure.
- **The reference isn't stored:** `migrate/reference.ts` works it out from the imported history
  and the book's own each time (Suggest categories, receipts, the migration's pages). Don't add
  a table for it; it would go stale.

- **Reconciliation's marks belong to reconciling:** the ledger keeps a posting's `reconciled:`
  through JSON edits and strips it from new transactions (`service._marked`). Write marks only
  through `reconcile.py`.
- **Statements hold by marks, not dates:** a statement is a `custom "statement"` directive, not
  a `balance` assertion, so Beancount doesn't check it; `reconcile._history` does (what's
  reconciled with it and before). Don't turn statements back into `balance` directives: a
  transfer two banks date apart can't satisfy both sides by date.
- **Loans and withheld taxes:** how to record them is in [docs/loans-and-taxes.md](docs/loans-and-taxes.md).
- **The command's test failed once at sign-up** (2026-10-29: a 422 from `/signup` in
  `scripts/cli-test.sh`) and passed on the rerun with nothing changed: rerun it before digging.
- **The first browser tests of a cold e2e stack** can time out waiting for review to load (seen
  once, 2026-10-17: three of accounts.spec, passing on a rerun). m1.spec's "a file in another
  layout" failed now and then (no import results) until 2026-10-23: a file chosen before the
  account's CSV layouts had loaded was profiled as if it had none. Import now offers the file
  picker only once they have. m3.spec's time zone raced
  the PWA giving a new book the browser's zone in the background; the test now waits for it.

- **Fetching prices needs the network** (beanprice's sources: Yahoo and friends, which change
  now and then). A commodity's source is its `commodity` directive's `price:` metadata;
  `ledger.price_sources.fixed` is a no-network source for tests and demos.
- **The morning price run only covers books with a time zone,** since that records who it acts
  as. Every book gets one: on creation, by `pnpm seed`, or (older books) the browser's the first
  time the PWA loads them.

- **`pnpm up` is pnpm's own `update` command,** not the `up` script: it bumps dependencies. Use
  `pnpm run up` (foreground), or `docker buildx bake && docker compose up -d`.
- **Account names are what `app` keys its data by.** Rename, archive and delete accounts through
  `app` (`/api/app/v1/books/:book/accounts/:account/...`), not the ledger directly, or stars,
  profiles, rules, schedules and bank links are left pointing at the old name.
- **SimpleFIN's budget:** about 24 requests a day per connection at the Bridge; the app stops at
  20 (UTC days). Linking a long history takes several; "Sync now" takes one or two.
- **The dev stack needs `SIMPLEFIN_ENCRYPTION_KEY` and `AI_ENCRYPTION_KEY`** (app and ai won't
  start without them): they're in the repo root's `.env` (gitignored), which Compose reads. Keep
  them: stored SimpleFIN connections and AI keys can't be opened without them.
- **A form waits for the data its pickers need** (Import's file picker for the account's CSV
  layouts, the transaction editor for the chart): offered too early, a file is profiled as if the
  account had none, and a typed account name finds nothing, so Enter offers to create it. Both
  were the e2e suite's occasional failures under load. So was a third (m1's "The blank amount
  will be $4.50", until 2026-10-26): New transaction made its draft on every render, and the
  splits editor starts over when its postings change, so any refetch (the chart's, after making
  an account on the way, or on returning to the app) wiped what had been typed. Give an editor
  a draft that's made once.
- **`pnpm e2e` keeps the browser failures' traces and page snapshots** in `tests/ui/test-results`
  (`pnpm exec playwright show-trace <trace.zip>` there).
- **Colors are variables** (`--accent`, `--accent-soft`, `--on-accent`, `--paper`, `--card`,
  `--ink`, `--muted`, `--line`, `--good`, `--bad` in `styles.css`, light and dark): use them, not
  hex values, and put text on the accent in `--on-accent` (it's dark on the dark mode's cyan).
- **The PNG icons come from `services/app/public/icon.svg`:** after changing it, `pnpm icons`.
- **The gateway's routes are inside its image** (`deploy/gateway/routes.yml`): after changing
  them, `docker buildx bake gateway` (or `pnpm build`) and `docker compose up -d`. Its static
  config is written at start from the environment, so edit `entrypoint.sh`, not a YAML file.
- **The HTTPS port is random without a domain** (`LUMINOUS_MONEY_HTTPS_PORT` unset): nothing
  listens on it then, and two stacks on one machine don't collide.
- **A confirmed transaction has no split flags:** the ledger drops them on any `*` write
  (`engine.confirmed`), and `FakeLedger` does the same, so tests see what production does.
  Don't confirm by editing text if the flags matter: text keeps what it says.
- **The AI never breaks a flow; it says why it didn't help.** A failed call (no credit, a bad
  key, an unknown model) becomes the reason in a receipt's note (shown on its review card and its transaction page,
  `ReceiptNote`) or Suggest categories' note, and
  a line in `docker compose logs ai`. Real Claude calls haven't been exercised in tests (no key
  in the repo): the first real ones are Kael's.
- **Claude's models are set per operation:** `AI_CLAUDE_EXTRACT_MODEL` (default
  `claude-sonnet-5`) and `AI_CLAUDE_CATEGORIZE_MODEL` (default `claude-opus-5`); the old
  `AI_CLAUDE_MODEL` is gone. The server-side refusal fallback is only sent for Opus 5 and Fable
  5 models.
- **Receipts need the `ai` service:** without it (or a book that isn't ready) the camera isn't
  offered, and `app`'s receipt route still makes the transaction from the hints. Test stacks
  offer the `fake` provider (`AI_PROVIDERS=claude,fake`); production only `claude`.
- **`auth` and `app` read settings through `@wymp/config-simple`** (`src/config.ts`, plus
  `.env/<APP_ENV>` files in each service). Its `configValue` reads a third argument that's an
  array as validators, not a default: give list defaults as a string and split them.
- **Auth keeps its signing keys in `auth.sqlite`;** `AUTH_JWT_SECRET` is gone (auth warns if
  it's still set). Wiping the volume logs everyone out, as well as deleting them.
- **`LUMINOUS_MONEY_PUBLIC_URL` must be the address users reach,** when set: `auth` refuses writes
  from any other origin (so a LAN IP and a hostname can't both be used).
- **The host's Node may be older than the images' (24).** `auth`'s unit tests need Node 24
  (built-in Argon2id); `pnpm test` runs them in Docker, or run
  `docker run --rm -v "$PWD":"$PWD" -w "$PWD/services/auth" node:24-slim npx vitest run`.
- **The dev stack has no test logins:** compose doesn't pass `AUTH_TEST_USERS` through, and
  only `APP_ENV=test` turns it on. To poke at the UI (or take screenshots) without touching the
  dev stack's data, start the e2e stack under its own project, `docker compose -p
luminous-money-e2e -f compose.yaml -f compose.e2e.yaml up -d traefik auth ledger app ai mailpit
simplefin-fake`, and run Playwright (the `mcr.microsoft.com/playwright:v1.63.0-noble` image)
  on its network, `luminous-money-e2e_default`, at `http://traefik`. `pnpm e2e` tears it down.
- **A mutation's per-call `onSuccess` doesn't run if its component unmounted first,** and a
  hook-level `onSuccess` that returns an invalidation is awaited before it: a form keyed on
  what that refetch changes is gone by then. Await `mutateAsync` instead (Reconcile's Finish,
  the account editor's names).
- **The PWA's URLs keep account names' colons** (`/accounts/Assets:Bank:Checking`): browser
  tests compare decoded paths, not `encodeURIComponent`'s.
- **An effect must return a function or nothing:** `useEffect(() => cond && set(x))` returns
  `false`, which React later calls as a cleanup ("l is not a function" in production). So does
  `useLayoutEffect(() => window.scrollTo(0, 0))` in current Chromium, whose `scrollTo` returns a
  promise: the whole app went blank on leaving the page (2026-11-07). Give effects a block body.
- **`pnpm seed` skips a book that already exists,** because the demo gets new IDs on every run
  and importing twice would duplicate everything. Pass another book ID for a fresh one.
- **Databases from before a service's migrations are refused** with a message to recreate them
  (`docker compose down -v`). No real data exists yet, so there's no backfill.
- **All services share the data volume as UID 1000.** A volume created by an older, root-owned
  image needs `docker compose down -v` once.
- **Playwright is pinned to 1.63.0** in `tests/ui/package.json` and in `node.Dockerfile`'s `ui`
  stage. They must match, because the image's preinstalled browsers belong to that version.
- **Beancount 3.2's `extra_validations` leaks:** each load appends them to a global list. Run
  extra checks after loading instead (see `engine.load`).
- **`openapi-typescript` treats fields with defaults as required,** so the generated request
  types ask for `flag` and `narration` even though the API defaults them.
- **TypeScript is pinned to 5.x.** `openapi-typescript` needs the TypeScript 5 compiler API.
- **`node:sqlite` is still experimental in Node 24;** its warning is silenced in the service images.
- **pnpm 11 checks the lockfile against a supply-chain policy, which needs registry access.**
  That's why `node.Dockerfile` installs with `--prefer-offline`, not `--offline`.
- **Swarm hasn't been exercised for real.** `docker stack config -c compose.yaml` accepts the
  file.
- **Text endpoints need `beancount()` with openapi-fetch.** The app should prefer the JSON
  endpoints.

## Verify

```sh
pnpm test                 # unit tests, contract drift, typechecks, formatting, lint
pnpm e2e                  # whole stack, end to end (API, browser, the luminous-money command)
docker compose up -d      # then open http://localhost:8080/ and log in
```

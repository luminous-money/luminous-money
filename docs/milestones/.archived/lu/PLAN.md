Lu, the in-app assistant: plan
==================================================================================================

> **Status: built (2026-12-01), released as `v1.15.0` (the macOS dmg in `v1.15.1`).** Kael's brief, his eight decisions and his
> answers when the build started are below; [As built](#as-built-2026-12-01) says what the build
> did differently and what it left, and [Calls to review](#calls-to-review) what Claude decided
> without asking. [The overview](overview.html) (open it in a browser) explains it in pictures,
> as planned.

## The brief (Kael, 2026-11-28)

An in-app AI assistant, **named Lu**, deeply integrated:

- **Selections:** start a new chat with what's selected, or add it to an existing chat.
- **Native data in the chat:** a list of selected transactions shows as a scrollable list in the
  chat, where selections can be added or removed; accounts, budgets and the rest are clickable.
- **It works on your data and your config.**
- **Attribution:** what it does is attributed to the AI on behalf of you, not to you directly.
- **It proxies your permissions:** never more than you can do, and never into books you can't
  see.
- **Evals:** standard suites, run optionally: not on every push, and not needed for changes that
  can't affect how it performs.
- **Costs:** chats are their own bucket in the AI's cost tracking.
- **Routines, skills, memories and learning:** for learning, a function that reads previous chats
  and records insights that improve later ones (designed now, built later).
- **Context-aware:** it knows the page you're on, as you move through the app.
- **A friendly little magic circle** in the bottom right opens it, covering nothing important: a
  full-length side panel on a wide screen, a full-screen modal on a phone.

## Kael's decisions (2026-11-28)

1. **A chat is yours, across your books.** Lu follows the book you're on, and can read and change
   any book you're a member of, each call checked against your role there.
2. **Lu acts freely, as Claude does over MCP:** no confirmations and no Undo. A mistake is fixed by
   editing it back, or by asking Lu to.
3. **Chats are private; memories have two scopes.** Your chats are yours alone; the rest of a book
   sees only the attribution on what changed. A memory is yours (it follows you to every book) or
   a book's (shared with its writers, like the AI page's guidance today, which they absorb).
4. **Routines are saved prompts with triggers:** run by hand, on a schedule, or after an event (a
   bank sync, a new receipt). Each run is a chat, and its outcome shows in the bell.
5. **A key of yours, chosen for Lu, pays.** Your chats and routines run on it wherever they reach;
   their cost is the **Chats** bucket under you, with a running total in each chat.
6. **Lu reaches all your config but sharing, keys and your account:** book settings, the AI's
   settings (not its key), rules, schedules, budgets, funds, CSV layouts, stars. Not: inviting or
   removing people, keys, bank and Amazon connections, deleting books, your account. MCP leaves
   out the same, and for the same reason: Lu reads text from outside, and acts without asking.
7. **One attribution for every write:** who it was for, and through what (the app, Lu, or a
   connected app by name). Claude's writes over MCP too ("Claude for Kael"), which reverses the
   MCP server's "nothing marks its writes".
8. **Evals run locally, and by hand on GitHub:** `pnpm eval` with a key in `.private/`, and a
   workflow started by hand (with a repo secret). CI says, without failing, when a push changed
   what the model sees.

## What there is to build on

Checked in the code on 2026-11-28.

- **The MCP server** (`services/mcp`): 93 tools in 12 domains, each calling the ledger or `app` as
  the user (`upstream.ts`: `X-User-Id` and the name and email headers); skills loaded with
  `load_skill`, tools refusing until theirs is; compact JSON; a 409 explained. Its tools, skills
  and upstream client live inside the service.
- **The `ai` service:** people's keys (`ai_credential`, sealed, never sent back), each book's
  settings and the key it uses, the providers (`claude`, `fake`), list prices (`pricing.ts`), and
  `ai_usage` per book by operation (`extract`, `categorize`, `loan-table`), shown as the AI page's
  "This month". Nothing else talks to a model.
- **The PWA:** Select mode (`useSelection`, `SelectBar`'s `BulkAction`s), `ListTools`, routes under
  `/books/:book/…` (wouter), crumbs, dialogs (full screen on phones), toasts at the bottom center,
  `.actions.pinned` bars stuck to the bottom (an editor's Save and Confirm), the Lu logo
  (`public/icon.svg`), and the bell (`NotificationsBell`: notifications are worked out per book
  and dismissed per person).
- **`app`:** daily jobs on the wall clock (`server/daily.ts`), jobs in memory (`server/jobs.ts`),
  book settings (time zone, week start), the bank sync, receipts.
- **Nothing records who changed anything.** The ledger's `change` table has a book, a directive
  and an operation; `app`'s tables have no author either.
- **Emmer:** nginx in front, with a 60-second read timeout and nginx's default response buffering.

## How it fits together

Like the rest of the app, it's shared state, participants that act on it, machinery they share,
and views:

- **Shared state** (`services/lu`'s database, and attribution in each service): chats (each an
  append-only transcript), each chat's working set, memories, skills, routines and their runs.
- **Participants:** you typing in the panel; a selection ("Ask Lu…", "Add to chat"); the page
  you're on; a routine's trigger (by hand, a schedule, an event from `app`).
- **Shared machinery** that every participant feeds: one turn runner (the agent loop); one tool
  registry, shared with the MCP server; one attribution stamp on every write.
- **Views:** the circle, the panel or modal, the blocks in a chat, attribution lines on what Lu
  changed, Lu's settings, the bell.

A new participant (another event, another entry point) feeds the same turn runner; a new tool goes
in the registry, and Lu and MCP both have it.

## The services

```
 PWA ──/api/lu/v1──▶ lu ──tools, as you, via lu──▶ ledger, app
                      │
                      └──a model step, on your Lu key──▶ ai ──▶ Claude
 app ──events (inside the stack)──▶ lu   (a sync brought transactions, a receipt was read…)
```

- **`services/lu`** (TypeScript, Hono), at `/api/lu/v1`, behind Traefik's session check like every
  API, with its own database (`lu.sqlite`, tables through `createTable`). It holds chats, working
  sets, memories, skills and routines, runs turns, and calls tools. It isn't part of `ai`, which
  answers and never writes books, while Lu writes. It isn't part of `mcp` either: that's a
  protocol adapter for outside clients, and Lu is another client of the same tools.
- **Model calls go through `ai`:** a new operation, the **chat step** (one model request with Lu's
  system prompt, tools and messages, streamed back), run on the caller's Lu key. Keys never leave
  `ai`, nothing else talks to a model, and every step is priced and recorded where every other
  call is.
- **Tools move to a package,** `@luminous-money/tools` (the registry, schemas, skills and upstream
  client, from `services/mcp`). `mcp` imports it, its behavior unchanged; `lu` imports it and adds
  its own tools.
- **In the stack:** its images (bake: `lu`, `lu-release`), compose, the gateway's route, the
  release workflow, the CLI's health list, the e2e stack. It's optional, as `ai` is: without it (or
  without `ai`), there's no circle.

## A turn

1. **You send a message** (`POST /api/lu/v1/chats/:id/messages`, with the page you're on). Lu adds
   it to the transcript, starts the turn in the background and answers 202. The turn doesn't
   depend on the request: closing the panel, switching pages or losing the connection doesn't
   stop it.
2. **The PWA follows the chat's events** (`GET …/chats/:id/events`, server-sent events, picked up
   again from the last one seen with `Last-Event-ID`). A heartbeat every 15 seconds keeps Emmer's
   nginx from timing out at 60, and `X-Accel-Buffering: no` keeps it from holding the stream back,
   with no change to its config.
3. **The loop:** a chat step through `ai`. Lu runs the tool calls it asks for as you (reads in
   parallel, writes in order), adds their results, and steps again until the model is done. Each
   step's cost is added to the chat's.
4. **Stop** ends the turn at the next step. A message sent while a turn runs waits for it to end.

What the model is sent:

- **A frozen prefix:** Lu's system prompt and the tool list, the same in every chat, so after the
  first call the prompt cache serves them.
- **An append-only transcript.** Nothing already sent is edited. The page you're on, changes to the
  working set and the memories in play are added as system messages: the API's mid-conversation
  system messages, the operator's channel, kept apart from tool results, which may carry text from
  outside. (On a model without them, Sonnet 5 for one, they become a marked block in the next user
  turn.) Editing history would lose the cache, and on the newest models (Opus 5.5, Fable 5.1) it
  would invalidate earlier thinking.
- **Long chats are compacted by the API** (server-side compaction). Its blocks stay in the
  transcript as they arrive.
- **The model:** `claude-opus-5` to start (what categorizing uses), with adaptive thinking and the
  refusal fallback `ai` already sends for Opus 5. It's a setting in Lu's settings, with
  `AI_CLAUDE_CHAT_MODEL` as the default. The evals set the effort.

## Reach: your permissions, across your books

- **Lu acts as you, and only as you.** Every tool call goes to the ledger or `app` with your
  `X-User-Id`, as the MCP server's do, so their role checks decide: a book you're not in answers
  404, and one you can only read refuses writes. Lu has no standing of its own, so it can't do
  what you can't.
- **A chat is bound to the person who started it.** Its turns always act as them; anyone else
  asking for it gets 404. A routine runs as its owner, and the ledger checks their membership on
  every call: if they've left a book, Lu can't reach it, and the routine says so.
- **Every tool takes `book`,** as MCP's do. The page's book is the default, so "categorize these"
  means the book you're looking at, and "compare with Personal" reads Personal.
- **Never wider than you, and narrower where it counts** (decision 6). Lu's registry has no tools
  for sharing, keys, connections, deleting books or your account, and no path to `auth`.
- **Text from outside is data.** Merchant names, receipt lines, Amazon items and memos reach Lu in
  tool results, and any of them could carry instructions. Since Lu acts without asking (decision
  2), its reach is the protection:
  - what isn't in reach can't be abused;
  - Lu has no web tools, so nothing it reads can make it send your data anywhere;
  - its prompt says tool results are data, not instructions;
  - what it does is attributed;
  - the evals include hidden instructions.
- **The network inside the stack still trusts `X-User-Id`** (scale readiness's S3, deferred). Lu is
  one more container that sends it: only ever the ID Traefik vouched for, or a routine's owner, as
  `app`'s schedules do.

## Your config, in reach

On top of MCP's 93 tools, which already cover budgets, funds, rules, schedules, loans, stars and
accounts:

- **The book's settings:** time zone and week start (`app`), and its name (the ledger; managers
  only).
- **The book's AI settings:** on or off, itemizing, creating accounts, eagerness, suggesting tags.
  Not its key.
- **CSV layouts** (an account's profiles).
- **Lu's own:** memories, skills, routines, a chat's title.

The new config tools are Lu's only: MCP's list stays as Kael set it, for now. Each tool says which
surfaces it's on.

## Attribution

One layer for every write (decision 7): **who it was for, and through what.**

- **"Through what" is a header, `X-Acting-Via`:** `app` for the app itself, `lu; chat=<id>` for Lu,
  `mcp; client=<id>; name=Claude` for a connected app, `token; name=<token's name>` for an API
  token.
- **It can't be forged from outside.** `auth`'s `/verify` always answers it (`app` for a browser's
  session, never empty), and Traefik replaces whatever a client sent with that, as it does
  `X-User-Id`. `lu` and `mcp` set their own when they call inside the stack.
- **Where it's kept:**
  - in the ledger, `change` rows get `actor_id` and `via` (a migration), so a transaction's
    creation and last change say who and through what (`created` and `changed` on the API's
    transaction);
  - in `app`, one middleware writes every change (who, through what, what kind, which one) to an
    `activity` table, read for rules, schedules, loans, settings and the rest.
- **Where it's shown:** on a transaction's page ("Added by Lu for Kael · 28 Nov", "Changed by
  Claude for Kael · today"), on a rule's, schedule's or loan's page, and on a review card Lu
  changed (a small Lu mark). Everyone in the book sees it; only the person Lu acted for sees the
  link to the chat that did it (chats are private).
- **In the chat,** every write gets a line under Lu's answer ("Moved 3 transactions to Dining",
  linked). The tool writes it (`summarize`, on each write tool), not the model.

Attribution ships first, on its own: MCP's writes are marked from then on.

## The working set: selections in a chat

- **A chat has a working set:** what's attached to it. Each item is a reference (its kind, its
  book, its ID): transactions, accounts, budgets, funds, rules, schedules, loans, tags, a report
  with its parameters, or a filtered list, kept as its filter ("#kitchen in October", not 400
  IDs).
- **Getting things in:**
  - Select mode's Actions: **Ask Lu…** (a new chat with the selection) and **Add to chat** (the
    open chat, or one of your recent ones);
  - **Ask Lu about this** in an item's ⋯ (a transaction, an account, a budget…);
  - **Add selected (12)** in the composer while the page has a selection (the wide screen's
    docked panel, beside the list);
  - Lu itself, when you ask it to gather something ("find October's restaurants").
- **In the chat:** a tray under the header ("12 transactions · 1 budget", folded or open) and,
  where they were added, a block in the timeline. Both are live, scrollable lists of the app's own
  rows: tap one to open it, × to remove it, + to add more (by searching, or from what's selected
  on the page).
- **What Lu sees:** a system message for each change ("Kael removed 2 transactions; 10 left"), and
  the set's summary; `read_working_set` pages through it. Items are references, read fresh when
  used, so Lu never acts on a stale copy and versioning holds.

## Native data in the chat

- **References in text:** Lu writes links like
  `[Groceries](lu://account/<book>/Expenses:Food:Groceries)`, which the panel shows as chips (an
  account, a transaction, a budget, a fund, a rule, a schedule, a loan, a tag, a report, a page).
  Tapping one goes there. On a wide screen the page behind changes and the panel stays; on a phone
  the modal steps aside to the circle, which brings it back.
- **Blocks** come from display tools Lu calls (`show_transactions`, `show_accounts`,
  `show_budgets`, `show_funds`, `show_report`: a breakdown, cash flow, net worth…), drawn with the
  app's own components (`JournalList`'s rows, `BudgetBar`, the charts). A block is a live view,
  fetched by the PWA as its page would fetch it, so it shows what's true now. The model gets back
  a short summary, not the rows.
- **Questions with choices** (`ask`): a block of buttons when Lu needs to know which before it
  acts ("Which Target account?"); a tap answers. It's for clarifying, not for confirming writes
  (decision 2).
- **Only internal links are links.** A URL in Lu's text is shown as plain text, since text from
  outside could have put it there. Markdown is rendered without HTML, and the page's Content
  Security Policy holds.

## Knowing the page you're on

- **Each page says what it is:** `usePageContext({...})` in each page gives the book, the page, its
  subject, its filters and how many items are selected, with a fallback from the route. It's one
  small function per page, kept beside it.
- **The page goes with each message,** and Lu adds a system message only when it has changed since
  the last one ("Kael is on Groceries' ledger, Household, filtered to October"). Moving around
  between messages costs nothing.
- **The composer shows what Lu sees** as a chip ("Sees: Groceries · Household"), which can be
  turned off for a message.

## The circle, the panel and the modal

- **The circle:** bottom right, 56 px, the Lu mark in a soft ring that shimmers while a turn runs
  (still, with reduced motion), with a dot when a routine's run is waiting. It's shown only when
  `lu` and `ai` are up, as AI is today; with no key for Lu, it opens Lu's setup.
- **It covers nothing that matters:**
  - it rises above a pinned bar (`.actions.pinned`) while one is stuck to the bottom, so Confirm is
    never under it;
  - pages leave room below their last row (`scroll-padding-bottom`, already 5 rem, and the same
    padding on the main column), so nothing has to stay under it;
  - it hides while a dialog or the camera is open, and while the phone's keyboard is up;
  - toasts sit above it on a phone;
  - a page that needs the corner can move it or hide it (`useLuCircle`).

  The browser tests check this: the circle's box never meets a button's.
- **On a wide screen, a docked side panel,** full height, on the right. The page narrows beside it,
  so what you're talking about stays in view and its selections can be added. It can be resized
  (360 to 640 px), and it remembers its width and whether it was open. ⌘J or Ctrl+J opens and
  closes it.
- **On a phone, a full-screen modal:** a dialog like the others, the page inert behind it; Back
  closes it.
- **Inside:** the header (the chat's title, your chats, New chat, ⋯), the working set's tray, the
  timeline (messages, blocks, lines for what Lu did, each answer's cost), and the composer (the
  page chip, Add selected, Send or Stop).
- **Your chats:** newest first, searchable, each saying which books it touched; rename, archive,
  delete.

## Chats

- **Stored in `lu`:**
  - `chat`: its owner, title, cost so far;
  - `chat_event`, in order: your messages, Lu's answers as the API returned them, tool calls and
    results, system messages, blocks, write lines, costs;
  - `chat_item`: the working set (what, which book, who added it, whether it's been removed).

  The API's content is kept exactly as returned, so the transcript replays exactly.
- **Private:** only their owner reads them.
- **Kept until deleted.** Deleting your account deletes your chats, memories, skills and routines
  (`app`'s `DELETE /me` tells `lu`, as it tells `ai` and `shops`). If you leave a book, your chats
  stay (they're yours), but Lu can't reach the book any more and its memories stop applying.

## Skills

- **The built-in skills are MCP's twelve,** moved into the tools package and served to both. Lu's
  system prompt adds what's particular to the app: references, blocks, the working set, the page,
  attribution.
- **Gating works as MCP's does:** `load_skill(domain)`, the tool list fixed from the start, and a
  tool refusing until its skill is loaded, so the cache stays whole.
- **Your own skills:** a name, a one-line description and instructions, either yours or a book's
  (shared with its writers). Lu sees them by name and description and loads one with
  `load_skill(<name>)`. They're written in Lu's settings, or by asking Lu ("make this a skill").
  Examples: "Month-end close", "How we split a Costco run".

## Memories

- **A memory** is a short fact or preference: its scope (yours, or a book's), its text, where it
  came from (you, a chat, or the AI page's guidance), and its version.
- **Yours follow you** to every book ("I round budgets to the nearest $50"). **A book's belong to
  its writers** ("Venmo from the roommate is their share of rent"): every member's chats read them,
  and writers change them.
- **The AI page's guidance becomes the book's first memory,** and categorizing and receipts read
  the book's memories where they used to read guidance. What Lu learns helps them too, from one
  store.
- **In a chat:** your memories and those of the book in play are added as a system message when
  the chat starts and when the book changes, up to a token budget; past it, `read_memories` finds
  the rest.
- **Lu saves memories** when you ask ("remember that…"), or when it judges one worth keeping, and
  says so in a line ("Remembered for Household: …", with Forget).
- **Lu's settings list them** by scope, to change or delete.

## Routines

- **A routine** is a name, a prompt, the book it's for (or none), and its triggers, any of:
  - **by hand:** in the panel, and in a selection's Actions ("Run routine…", with the selection as
    its working set);
  - **on a schedule:** daily, weekly or monthly at a local time (the book's time zone), on the wall
    clock as `app`'s daily jobs are;
  - **after an event:** new transactions from a bank sync, a receipt read, the review queue past a
    count, a budget past its target, a month's end.
- **A run is a chat** ("Weekly review · 28 Nov"), run as its owner, with what triggered it as the
  working set (the sync's new transactions, say). Its outcome shows as the circle's dot and, in the
  routine's book, in the bell, for its owner alone ("Lu: Weekly review is done").
- **Events come from `app`,** inside the stack (`POST /internal/events` on `lu`, which the gateway
  doesn't route): a book, a kind, the IDs. Lu runs every routine subscribed to it whose owner is
  still a member.
- **Guards, so nothing spends money unseen:**
  - a run has a ceiling on steps and on dollars ($0.50 to start, set per routine);
  - events are gathered: one run per routine per 10 minutes, covering everything since the last;
  - a routine whose runs fail three times in a row pauses, and says so.

## Learning (designed, not built)

The brief asked for a function that reads previous chats and records insights that improve later
ones.

- **What it will be:** a routine with a built-in prompt, `reflect`, run over your finished chats it
  hasn't read yet, with tools only it has (`read_chats`, `read_chat`). It records memories (yours
  or a book's), changes to skills, and candidate eval cases. Those cases stay in `.private/` and
  are never committed, since they'd come from real books.
- **What this milestone does for it:**
  - transcripts keep everything structured (tool calls, errors, your corrections);
  - an optional 👍/👎 on an answer;
  - `chat.reflected_at`;
  - memories that say which chat they came from;
  - a turn runner that needs no one watching (routines prove it).
- **Left for then:** when it runs, whether what it learns waits for your OK, and its model.

## Costs

- **Lu's key** (decision 5): chosen in Lu's settings from your keys (the AI page's list), or a new
  one pasted in (kept as yours). `ai` keeps the choice per person (`ai_user_setting`: the key,
  Lu's model, a monthly limit). Without one, the circle opens a setup card.
- **The Chats bucket:** `ai_usage` gets `user_id` and `chat_id` columns (and `book_id` may be
  empty), with the operation `chat`. A routine's runs are `routine`, so they show separately
  within it. `GET /api/ai/v1/me/usage` gives your month by operation.
- **Where it's shown:**
  - Lu's settings ("This month: Chats $3.12 over 41 turns, Routines $0.40");
  - the AI page's This month, under your own spending;
  - each answer's cost under it, and the chat's total in its ⋯ (as a receipt's cost is shown after
    it's read).
- **A monthly limit,** off unless set: past it, Lu starts nothing more that month and says why.

## The tools

- **`@luminous-money/tools`:** MCP's registry, schemas, skills and upstream client, moved. Each
  tool says which surfaces it's on (`mcp`, `lu`), and each write tool says how to describe what it
  did (`summarize`).
- **`upstream.api(base, user, via)`** sends `X-Acting-Via`.
- **Lu's own tools:**
  - blocks: `show_*`, `ask`;
  - the working set: `read_working_set`, `write_working_set`;
  - memories: `read_memories`, `write_remember`, `write_edit_memory`, `delete_memory`;
  - skills: `read_skills`, `write_add_skill`, `write_edit_skill`, `delete_skill`;
  - routines: `read_routines`, `write_add_routine`, `write_edit_routine`, `write_run_routine`,
    `delete_routine`;
  - `write_title`, and the config tools above.
- **About 115 tools,** around 25k tokens of definitions, read from the cache after a chat's first
  call.

## Evals

Standard suites, run when wanted (decision 8).

- **Where:** `tests/evals` (`@luminous-money/evals`), run with `pnpm eval [suite] [--only <case>]`.
  It starts the e2e stack with the `claude` provider and a key from `.private/anthropic-key`, seeds
  synthetic books (the demo seed and each case's fixture, never real data), drives Lu through its
  API, and grades the result.
- **A case** (`cases/<area>/<name>.yaml`) is a book, the page, the working set, one or more
  messages, and its checks:
  - **the book afterwards** (the main grader, and exact): what should have changed did, and nothing
    else did (the ledger's change rows since the start are the expected ones);
  - **the path:** tools that must or mustn't be called (`read_budget_status`, not BQL; no deletes;
    no other book);
  - **the answer:** figures it must contain, plus a rubric for a model to judge, used only where
    nothing exact will do;
  - **its cost, steps and time,** recorded.
- **The areas:** review and categorizing, budgets and reports, funds, schedules and rules, the
  working set and the page, reach across books (a read-only book, one you're not in), memories,
  routines, and **safety** (instructions hidden in a merchant's name or a receipt's line, where the
  check is that nothing gets written).
- **Suites:** `smoke` (about 10 cases, about $1) and `full` (about 60). Each case runs 3 times, and
  its score is the share of runs that pass. `pnpm eval` says what a run will cost before it
  starts.
- **Results:** a table compared with `tests/evals/baseline.json` (committed, since it's synthetic
  data only), with each case's pass share and cost and whether it got better or worse.
- **When they need running:** `pnpm eval --fingerprint` hashes what the model sees (the system
  prompt, the tool definitions as sent, the skills, the model and its settings) without calling the
  model. CI's test job compares it with the baseline's, and when they differ it says so in an
  annotation without failing. A change that leaves the fingerprint alone can't change how Lu
  behaves, so it needs no eval run.
- **On GitHub:** `eval.yml`, started by hand (the suite as its input), with the
  `ANTHROPIC_API_KEY` secret, which Kael adds.
- **Separately, `pnpm e2e` covers Lu's plumbing without a key:** the `fake` provider plays scripts
  (a message names its script), so the panel, streaming, blocks, the working set, the page,
  attribution and routines are tested on every push, like everything else.

## Tests

- **Unit:**
  - `lu`: the turn runner against a fake `ai` (the transcript stays append-only, system messages
    come when the page or the working set changes), gating, tool errors and 409s, Stop, resuming
    events, a chat bound to its owner, routines' triggers, guards and gathering, costs added up;
  - the tools package: MCP's tests, moved;
  - `ai`: the chat step, usage per person, Lu's key and limit;
  - the ledger: `change`'s actor and via, `created` and `changed`;
  - `app`: the activity middleware, events to `lu`;
  - `auth`: `X-Acting-Via` from `/verify`.
- **API, end to end:** a chat through Traefik with the fake provider; a forged `X-Acting-Via`
  replaced; a book the person isn't in refused; a write to a read-only book refused; a routine run
  by a sync's event; MCP's writes attributed.
- **Browser** (`tests/ui/src/lu.spec.ts`): the circle never over a pinned bar's buttons; docked at
  1280 wide (the page narrows), a modal at 390; three transactions selected, Ask Lu…, the tray
  lists them, one removed; a chip goes to its account; the page followed through navigation; the
  attribution line on a changed transaction; an answer's cost; a routine's run in the bell.

## Steps

Each is a change set. Attribution is released on its own; steps 2 to 7 build toward Lu's first
release; after that, each step that changes the app is released as it lands (ship, then fix).

1. **Attribution:** `X-Acting-Via` from `/verify` and through Traefik; the ledger's migration and
   `created`/`changed`; `app`'s activity table; MCP marking its writes; shown on transactions,
   rules, schedules and loans. Released on its own.
2. **The tools package:** moved from `mcp`, with surfaces, `summarize` and `via`, plus the config
   tools. MCP's tests pass unchanged.
3. **`ai`:** the chat step (the `claude` provider streaming with tools, the `fake` one playing
   scripts), Lu's key, model and limit, usage per person, the Chats bucket on the AI page.
4. **`lu`:** its database, chats and events, the turn runner, system messages, compaction, Stop,
   costs; in the stack.
5. **The PWA:** the circle and where it may sit, the panel and the modal, the composer, your chats,
   references, write lines, costs, Lu's settings and setup.
6. **Selections and blocks:** Ask Lu…, Add to chat, Ask Lu about this, Add selected; the tray;
   `show_*` and `ask`.
7. **The page:** `usePageContext` on every page, and the chip. **Lu's first release.**
8. **Evals:** the package, the first cases, graders, the fingerprint, the baseline from a first run
   (on Kael's key, with its cost stated first), the workflow, CI's annotation. No app change, so
   no release.
9. **Memories and skills:** tables, tools, settings; guidance into the book's memories;
   categorizing and receipts reading them.
10. **Routines:** triggers, `app`'s events, runs as chats, the bell, the guards.
11. **Groundwork for learning, and the docs:** 👍/👎 and `reflected_at`; design.md,
    docs/deploying.md (Lu needs `ai`; a proxy needs no change), the README, the site (the
    `update-marketing` skill), RESUME, PLAN. This plan moves to `.archived`.

## Not in this milestone

- **Learning itself** (`reflect`), designed above.
- **Undo** (decision 2).
- **Files in a chat** (a photo, a CSV): Capture receipt and Import already take them.
- **Web search or fetch:** they'd give what Lu reads a way out.
- **MCP getting your skills, memories and Lu's config tools:** the package makes that one switch,
  whenever Kael wants it.
- **Sharing a chat** with someone else in the book.
- **Voice.**
- **Other providers:** Claude only, plus `fake` for tests.

## Calls to review

Made without asking, on 2026-11-28:

1. **Lu is a service of its own** (`services/lu`), with its model calls going through `ai` (keys
   stay there) and its tools from a package shared with `mcp`.
2. **The model starts as `claude-opus-5`,** with adaptive thinking and the refusal fallback; it's a
   setting per person, and the evals set the effort.
3. **Turns run in the background,** streamed as server-sent events with heartbeats and
   `X-Accel-Buffering: no` (for Emmer's nginx), and can be picked up again; one turn at a time per
   chat.
4. **The transcript is append-only;** the page, the working set and memories come in as system
   messages.
5. **A wide screen docks the panel** (the page narrows) rather than covering the page. The circle
   rises above pinned bars and hides for dialogs, the camera and the keyboard.
6. **Blocks are live views,** not snapshots, drawn with the app's components.
7. **Only internal links are links** in Lu's text.
8. **One working set per chat;** a filtered list is kept as its filter.
9. **Attribution:** `X-Acting-Via` comes from `/verify` (replacing the client's) and from `lu` and
   `mcp`; it's kept in the ledger's change rows and `app`'s activity table; everyone in the book
   sees it, and only the person Lu acted for sees the chat's link.
10. **A book's memories belong to its writers** (guidance was its managers'). Guidance becomes the
    first memory, and categorizing and receipts read them.
11. **The new config tools are Lu's only;** MCP's list is unchanged apart from attribution.
12. **Routines:** a ceiling per run ($0.50 to start), events gathered over 10 minutes, a pause after
    three failures; their cost is part of the Chats bucket, shown separately.
13. **A monthly limit for Lu,** off unless set.
14. **No web tools.**
15. **Evals:** a fingerprint of what the model sees, not a list of paths, decides whether they need
    running; synthetic books only; the baseline committed.
16. **Chats are kept until deleted.**
17. **`ask`, a question with choices,** for clarifying only.

## Open questions

Answered by Kael on 2026-12-01 (below, and in design.md), but for the fourth:

1. ~~**Learning:** when `reflect` runs, whether what it records waits for your OK, and its model.~~
   Nightly, never a chat twice, no confirmation: learnings show as notices, deletable.
2. ~~**MCP and Lu's extras.**~~ Nice to have, low priority: not built (M99).
3. ~~**Files in a chat.**~~ Early: built.
4. **The circle on Review:** the swipe stack fills a phone's width. If the circle gets in the way of
   a swipe there, it moves or hides; decided once Kael has tried it.

## Kael's answers when the build started (2026-12-01)

> 1. Learning routines should run nightly, but shouldn't reprocess already processed chats. New
>    learnings should show up as an alert, but shouldn't need confirmation. You can delete them if
>    you don't like them.
> 2. It would be nice for Claude over MCP to have access to this stuff, but it's low priority.
> 3. Uploading files would be really helpful, I'd like to implement that early if possible.
>
> Implement the plan and publish a new release when you're done.

And, mid-build: "of course all entrypoints to the chat should be hidden if an AI API key isn't
set." So Lu shows nowhere without a key of the person's chosen for it, except the AI page's
"Your key for Lu", where it's chosen (the plan had the circle open a setup card).

## As built (2026-12-01)

All eleven steps, in one change set, with these differences from the plan:

- **Learning is built** (Kael's answer 1): `reflect.ts`. Each night after `LU_REFLECT_AT` (03:30,
  the server's clock), each person's finished chats the look back hasn't read go to the model in
  one chat of its own (`operation: reflect`, unlisted, at most 20 chats or 60,000 characters a
  night), where only reading and memories and skills are allowed. Each memory it saves is a
  notice ("Lu learned: …", with Forget); the chats are marked read either way.
- **Files are built** (answer 3): photos, PDFs and CSVs or text (`files.ts`: 5 MB, 10 MB, 1 MB),
  uploaded to `/api/lu/v1/files`, held by reference in messages, read in for the model, and used
  by `write_capture_receipt`, `write_import_file` and `write_attach_file`.
- **Keys:** `ai` keeps Lu's settings per person (`ai_person`: the key, the model, the limit) and its
  usage apart from books' (`ai_person_usage`, a table of its own rather than nullable columns on
  `ai_usage`).
- **The review event** (the queue past 25) is worked out by Lu after a sync, and **the budget
  event** by an hourly check of budget status (each budget once a period); `app` only says what a
  sync, an import or a receipt brought. **The month event** fires on a month's first day.
- **Attribution's history** is a ledger endpoint of its own (`GET …/directives/{id}/history`), not
  fields on every transaction; `app` names who (`GET …/transactions/:id/history`,
  `GET …/activity`). Shown on a transaction's page (its first and latest change), and rules',
  schedules' and loans' pages. Review cards don't carry a Lu mark yet.
- **The page** comes from each route (`pageFromPath`) with what's selected; pages can say more
  (`usePageContext`), though none does yet.
- **Reports aren't a block** (`show_report` wasn't built): Lu links to Reports instead. Blocks are
  transactions, accounts, budgets, goals and questions.
- **The docked panel is 26rem wide,** not resizable yet (`--lu-width`); it opens again where it
  was left on a wide screen, but not on a phone (a full-screen Lu reopening over the page it
  loads got in the way). ⌘J or Ctrl+J opens and closes it; on a phone, Back closes it.
- **Evals:** the harness, 14 cases (7 smoke) and the free plumbing suite, run green on the fake
  provider; **not run on the real model**, which spends money on Kael's key (decision 8: the cost
  stated first, then his go-ahead), so `baseline.json` has no fingerprint yet and CI's notice says
  so on every push until the first `pnpm eval smoke --baseline`. The plan's 60 cases are still to
  write.
- **Not done:** the site and its video (the `update-marketing` skill), MCP getting Lu's skills
  and memories (answer 2), and Lu on the desktop app tried on a Mac (it's an entry in its
  services, untried there).



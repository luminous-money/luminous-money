Luminous Money
==================================================================================================

**Household accounting for modern life.** Double-entry accounting to manage your assets,
expenses, goals, budgets and loans on mobile or desktop. Open source and self-hostable.

Under the hood, it's a database-driven double-entry accounting system. It uses
[Beancount](https://github.com/beancount/beancount) as its accounting engine and its import/export
format, and has a mobile-first app built for fast review and categorization. It runs two ways: as a
**desktop app** on your own computer (Linux or macOS), with your phone paired to it from anywhere,
or as a **server** with Docker, for a household or anyone you invite. Either one hosts many books,
each independent: switching books is like switching profiles.

**See it:** [the demo video and a tour of the features](https://luminous-money.github.io/luminous-money/).

> **Status: early, and in daily use.** Releases are on
> [GitHub](https://github.com/luminous-money/luminous-money/releases), and the milestones built
> so far are in [docs/PLAN.md](docs/PLAN.md). Expect it to change quickly.

## What it does

- **Books:** any number, each independent, each shareable with other people who can
  view, edit or manage it. Bank connections, AI keys and Amazon sign-ins are each person's,
  shared with the books they choose (a connection's accounts all, or some), so one connection
  serves a household book and a personal one. Every book exports to a Beancount file, and a new
  book can start from one.
- **Getting transactions in:**
  - CSV imports that learn each bank's file format
  - bank feeds through [SimpleFIN Bridge](https://bridge.simplefin.org/), synced every
    morning; brokerages bring their holdings, and Fidelity's activity is read into trades,
    dividends and transfers of shares
  - receipts photographed, uploaded or shared to the installed app (Android), read by the AI and
    itemized into splits
  - Amazon orders, each charge itemized into the bank's or card's transaction (the server signs
    in to Amazon for you, its credentials sealed); items Amazon marks HSA or FSA eligible are
    tagged, with the order's invoice attached
  - scheduled transactions, staged as they come due
  - all of it matched against what's already in the books, so nothing comes in twice (a scheduled
    bill takes in the bank's row whichever comes first), and transfers between your own accounts
    paired into one
- **Review:** a mobile-first queue to confirm, categorize (swipe right to confirm, left to skip),
  tag and assign to budgets and goals, with search and filters. Bulk actions in Select mode work
  on any ledger as well, in one go however many are selected, and Merge joins duplicates into one.
- **Categorization:** your rules, then what each payee and each item went to before, then
  optional external categorizers ([their API](docs/categorizer-api.md)), then the book's AI
  (Claude, with your own API key), split by split. What the AI costs is shown as it goes.
- **Accounts:** a chart of accounts with balances rolled up (rename, move, archive, merge,
  delete), imported from a CSV or migrated from GnuCash with its history, rules learned from that
  history, and suggestions for what's uncategorized. An account at a bank can be divided into
  parts (padding, general use) that the feed keeps in step with the bank.
- **Investments:** holdings with lots, cost basis and gains, prices fetched every morning, trades
  booked by tax-aligned rules, and revalued assets such as a house or a car.
- **Planning and tracking:**
  - budgets for what you spend, refilled each period from what's unallocated; what's left rolls
    over or goes to a goal, and a target marks where the bar turns amber
  - goals for what you're saving for, holding dollars or shares, with a target and how close each
    is; budgets and goals are a ledger beside the accounts, and an account can belong to one (a
    401(k) to Retirement)
  - loans managed from their amortization table, with escrow and its bills, and their payments
    counted as spending if you like
  - tags on splits (a receipt's one item, say), counted in reports by what's tagged, and
    proposed by your history and the AI; HSA and FSA eligible spending is tagged as it comes in,
    and listed when it has no receipt yet
  - reconciliation against a statement, and bank-fed accounts that reconcile themselves
- **Reports:** this month's spending against the budget and a projection, cash flow, breakdowns
  by account over any range of months (as a donut, or a bar a month), down to each split, the
  largest transactions, net worth, and what an account typically comes to.
- **Lu, the assistant in the app:** a circle in the corner opens a chat beside the page (full
  screen on a phone) that sees the page you're on and what you've selected, shows the app's own
  lists and budget bars, and works on your books and settings as you, never past your role.
  What it changes says "Lu for you". It reads photos, PDFs and CSVs you send it, keeps memories
  (yours and each book's), learns from your chats overnight, and runs routines by hand, on a
  schedule or after a bank sync. It runs on a key of your own, with its own line in the AI's costs.
- **Claude, or any AI assistant:** an MCP server, so Claude (claude.ai, its apps, Claude Code)
  can find, categorize, enter and report on your books as you, after you allow it.
- **Your phone, anywhere:** an instance with no address of its own (the desktop app, or a server at
  home) pairs phones with a QR code and reaches them through a relay (Luminous Money's, or your
  own), sealed end to end so the relay can't read it; on the same Wi-Fi the phone goes straight to
  it. The phone installs the app from the browser, and upgrades with the instance.
- **Running it:** the desktop app's tray and Settings back up, restore and keep it running; on a
  server, one command installs, upgrades (backing up first), backs up (encrypted if you like) and
  restores everything, collects logs and reports health, with optional built-in HTTPS and private
  instances for a list of emails. Either one's backups restore on the other, and admins get a
  System page.

## Run it

Two ways, the same app and books in each, and each one's backups restore on the other.

### On your computer: the desktop app

The whole stack on one computer, with no Docker: download it from the
[latest release](https://github.com/luminous-money/luminous-money/releases/latest) (an AppImage for
Linux x64, a dmg for Apple silicon Macs) and open it. Setup makes your account (and lets you name
anyone else who may make one), then the window opens on your books. Closing it leaves them running
in the tray, where Settings has backups, restore, start at login and **Remote access**: turn it on,
**Pair a device**, and scan the QR code with your phone to use your books from anywhere while the
computer's on and awake. The macOS build isn't signed yet: one command lets it open
([apps/desktop](apps/desktop/README.md#on-a-mac-unsigned), which has the rest).

### On a server

On a home server for a household, or a public server, with Docker:

```sh
curl -fsSL https://github.com/luminous-money/luminous-money/releases/latest/download/luminous-money -o luminous-money
bash luminous-money install
```

It asks a couple of questions (this machine or your own network, or a public server with a domain
and HTTPS), starts everything, and tells you where to open it; create your account there. A home
server with no domain can reach phones through the relay too (`./luminous-money remote on`).
Upgrading, backups, logs, health, remote access, running your own relay, every setting, and running
it behind a proxy you already have: **[docs/deploying.md](docs/deploying.md)**.

## Work on it

- **[RESUME.md](RESUME.md):** where work stands and what to do next. Start here.
- **[docs/PLAN.md](docs/PLAN.md):** the roadmap: the milestones ahead and those done.
- **[docs/milestones/](docs/milestones/):** each milestone's plan. Done ones are in
  `docs/milestones/.archived/`; open questions, polish and loose ends are
  [M99: Follow-ups](docs/milestones/m99-follow-ups/PLAN.md).
- **[docs/design.md](docs/design.md):** the decisions behind the system and its architecture.

You need Docker with buildx, plus Node 24 and pnpm 11 (via corepack) for the TypeScript
workspace.

```sh
pnpm install         # TypeScript workspace, for editors and host-side scripts
pnpm build           # build every service image (docker buildx bake)
docker compose up -d # run the stack on http://localhost:8080 (LUMINOUS_MONEY_PORT to change)
```

Then open `http://localhost:8080/`, which redirects to the app at `/ui/`, and **create an
account** (anyone can). For demo data, make an API token on "Your account" and run
`LUMINOUS_MONEY_TOKEN=lm_… pnpm seed`, which gives your account two demo books.

| Path | What |
|---|---|
| `/ui/` | The PWA: books, then each book's review queue |
| `/api/auth/v1` | Sign up, log in, sessions and API tokens; every other API needs a session or token |
| `/api/ledger/v1/docs` | The ledger API's interactive docs |
| `/api/app/v1` | The PWA's API: imports, bank feeds, rules, schedules, funds, loans, orders |
| `/api/ai/v1` | Each book's AI settings, and reading receipts |
| `/api/shops/v1` | Reading shops' orders (Amazon) |
| `/api/lu/v1` | Lu, the in-app assistant: chats, memories, routines |
| `/api/mcp/v1` | The MCP server, for Claude and other AI clients ([connecting](docs/deploying.md#connecting-claude-the-mcp-server)) |
| `/api/health` | The stack's health, public (for uptime monitors) |

## Everyday commands

| Command | What it does |
|---|---|
| `pnpm build` | Build every service image for this machine |
| `pnpm test` | Every test suite and contract check, in Docker (`docker buildx bake test`) |
| `pnpm e2e` | Build everything and run the end-to-end suites (API, browser, and the `luminous-money` command) against throwaway stacks |
| `pnpm test:cli` | Just the `luminous-money` command's test (images built already) |
| `pnpm e2e:local` | Run both end-to-end suites against an already-running stack (start it with `AUTH_TEST_USERS=true`) |
| `pnpm test:unit` | The TypeScript unit tests on the host (no Docker) |
| `pnpm seed [book]` | Seed a demo book with recent purchases staged for review (default: `demo`, plus the small `demo-household`) |
| `pnpm generate` | Regenerate `packages/ledger-client` after changing the ledger's API |
| `pnpm icons` | Regenerate the PWA's PNG icons from `services/app/public/icon.svg` |
| `pnpm format` | Format the TypeScript and CSS with Prettier (`pnpm test` checks it) |
| `pnpm release` | Build `linux/amd64` + `linux/arm64` images and push them (set `REGISTRY`, `VERSION`). Releases normally come from a `v*` tag, through `.github/workflows/release.yml` |
| `pnpm --filter @luminous-money/app dev` | Vite dev server for the PWA, proxying `/api` to a running stack |

## Repository layout

One repository and one product. Each language keeps its own native tooling (pnpm for TypeScript,
uv for Python), and Docker is the common build and test interface.

```
compose.yaml          the product: the whole stack (works with compose and swarm)
compose.relay.yaml    a relay of your own, for remote access
compose.e2e.yaml      overlay that adds the end-to-end runner
docker-bake.hcl       every image, test target and release platform
node.Dockerfile       the shared TypeScript workspace stage, its checks, and the e2e image
.github/workflows/    CI on every push; a release (images, the bundle, the desktop installers) on every v* tag
apps/
  desktop/            the desktop app: the whole stack with no Docker, a window, a tray, Settings
deploy/
  gateway/            the gateway image: Traefik, its routes (/api/*, /ui/*), optional HTTPS
  env.example         every setting a deployment has
  relay.env.example   every setting a relay has
services/
  auth/               TypeScript: accounts, sessions and tokens          → /api/auth/v1
  ledger/             Python: system of record, Beancount engine      → /api/ledger/v1
  app/                TypeScript: PWA, imports, the pipeline           → /ui, /api/app/v1
  ai/                 TypeScript: AI settings, reading receipts         → /api/ai/v1
  shops/              Python: shops' orders, Amazon first               → /api/shops/v1
  mcp/                TypeScript: the MCP server                        → /api/mcp/v1
  lu/                 TypeScript: Lu, the in-app assistant: chats, routines → /api/lu/v1
  remote/             TypeScript: remote access's endpoint: pairing, devices, the tunnel
  relay/              TypeScript: the relay phones reach an instance through (stateless)
packages/
  tools/              the tools an AI works with a book through, and their skills (MCP's, Lu's)
  ledger-client/      typed client generated from the ledger's OpenAPI schema
  ai-api/             the ai service's types, shared with app and the PWA
  db/                 SQLite for the TypeScript services: migrations, timestamps, health, lint
  csv-import/         bank CSVs: parsing, guessing a profile, reading rows
  remote/             remote access's protocol: pairing, sealing, the tunnel's streams
  forwarded/          a client's address behind proxies
tests/
  e2e/                API end-to-end tests through the gateway
  ui/                 browser end-to-end tests (Playwright) through the gateway
  simplefin-fake/     a stand-in SimpleFIN Bridge for the end-to-end stacks
  evals/              Lu's evals on the real model, run by hand (`pnpm eval`)
scripts/              luminous-money (the deployment command), and the scripts behind pnpm's
docs/                 design, the roadmap, deploying
  milestones/         each milestone's plan (.archived/ once done; m99-follow-ups/ for loose ends)
```

## License

[GPL-2.0-or-later](LICENSE). The ledger uses [Beancount](https://github.com/beancount/beancount),
which is GPL-2.0-only, so this is the most recent GPL that can be combined with it; "or later"
leaves room for a newer GPL if Beancount ever allows one.

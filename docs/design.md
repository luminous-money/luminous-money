# Design

The durable decisions behind Luminous Money and the architecture they add up to. What's being built
next lives in [PLAN.md](PLAN.md); where work stands right now lives in
[RESUME.md](../RESUME.md).

## Why this exists

GnuCash has worked for years, but it has three problems:

1. **Entering and categorizing transactions takes forever.** This is by far the biggest one.
2. **There's no usable mobile workflow.** The mobile app only creates log entries that get
   applied to the desktop file later.
3. **Asset values go stale,** so net worth is rarely current.

## Decisions

### Our own system, with Beancount as the engine

We considered patching GnuCash: adding a "staged" transaction state and bolting on an HTTP server.
We rejected it:

- GnuCash expects a single process to own the book. It locks the file, and the GUI doesn't notice
  changes made to the SQLite backend from outside, so a server and the desktop app would be two
  writers fighting over one book.
- Exposing engine functions as REST endpoints gives an RPC layer over internals, not a domain API.

We also considered keeping Beancount `.beancount` files as the system of record, and rejected
that too. It meant building database features on top of text files: stable IDs, splitting files by
month, a parse cache, a separate index, enforcing a single writer, and cursors on file changes.

So:

- **A database is the system of record.** Every Beancount directive (transactions, opens and
  closes, prices, balance assertions, commodities) is a row, with an ID, timestamps, author,
  status as ordinary columns.
- **Beancount is the accounting engine.** Booking (lots, cost basis, capital gains), multiple
  currencies and commodities, validation (balancing, balance assertions), plugins and BQL all run
  in Beancount over entries loaded from the database. Rebuilding that would turn months of work
  into years.
- **Beancount text is the interchange format.** It's used for imports, exports and backups.
  Exports carry each entry's ID in its metadata, so re-importing an export (e.g. a restore)
  updates entries instead of duplicating them.
- **Reports are our own, not Fava's.** Fava was the original plan for desktop reporting, run
  read-only over exports. It was dropped (2026-10-09) because it didn't look useful for our
  purposes; reports will be built on the generic ledger-graphs libraries (PLAN.md, M12).
  Bringing Fava back would only take an image, a route, and a loop writing exports for it.

**The engine spike is done and proved the approach** (see [`services/ledger`](../services/ledger)):

- **Each directive is stored as its canonical Beancount text** plus derived columns for SQL.
- **The engine renders a book's rows to text and runs Beancount's public `loader.load_string`.**
  No internal APIs are needed. Parsing is only about a third of the load time, so caching parsed
  rows wasn't worth the complexity.
- **Round trips are exact.** A multi-year `bean-example` ledger and a feature fixture produce the
  same booked entries and errors after import → database → export. The fixture covers:
  - FIFO lots and `@@` conversions
  - `pad`, includes and plugins
  - posting flags and multi-line metadata
  - `custom`, `query`, `event`, `note` and `close` directives
- **Validation problems map back to the directive** that caused them, through its ID.
- **BQL runs over the in-memory booked book.**
- **Incremental backups restore to an identical book,** deletions included.
- **The image builds for `linux/arm64`,** and the tests pass on aarch64.

### Staging is a status, not a separate store

Every Beancount transaction carries a flag: `*` means confirmed and `!` means unconfirmed. Entries
the system creates for you (imports, mirrored entries, scheduled entries) arrive as `!` with a
proposed match or categorization. The **review queue is every `!` entry**, and confirming one
changes its flag to `*`. Staged entries are real entries from the moment they're created. In the
database, the flag is a status column on the entry, and an export writes it out as the flag.

**`!` is "unconfirmed" everywhere,** in the UI, the code and these docs: it says what's true (you
haven't confirmed it yet). "Pending" is kept for the bank's own meaning, a transaction it hasn't
posted yet (SimpleFIN's `pending`).

### Writes: JSON for transactions, Beancount text for everything

The ledger API accepts writes in two forms, and both store the same canonical row:

- **Transactions as JSON** (`/api/ledger/v1/books/{book}/transactions`). This is what the app uses
  when it composes or edits a transaction from form fields. `ledger` renders the Beancount text
  itself, so Beancount syntax never leaves the one service that understands it.
- **Any directive as Beancount text** (`/directives`, `/import`). This covers raw editing, every
  directive type, bulk import and restore.

Anything written one way reads back the other way. The JSON is designed to lose nothing:

- **Numbers are decimal strings,** never JSON numbers, so amounts can't pick up floating-point
  error between a form field and the ledger.
- **Metadata values keep their Beancount type:** text, boolean, `{"number"}`, `{"date"}` or an
  amount. A read → edit → write cycle therefore changes nothing it didn't mean to.
- **Validation happens in two layers.**
  - The schema rejects malformed shapes: bad decimals, floats, unknown fields, empty postings.
  - Re-parsing the rendered text rejects anything Beancount wouldn't accept, such as account
    names, flags and metadata keys.
- **Incomplete amounts** (an elided number with an explicit currency) have no JSON form and read
  back as omitted. They're rare and still fully supported through the text endpoints.

Every endpoint has a typed response model, so the generated TypeScript client describes real
request and response bodies.

### Versioned, partial edits

Every directive's `updated_at` is its version.

- **Every write moves it forward,** to a timestamp strictly later than before, even when the
  clock hasn't moved or has gone backwards (a Pi has no hardware clock).
- **Every edit sends the version it read:** in the body for JSON, and as a query parameter for
  text edits and deletes. If the stored version has moved on, the edit is refused with
  **409 Conflict** (which includes the current version). The check runs inside the write's
  database transaction.
- **Edits are partial: `PATCH /transactions/{id}` changes only the fields it names.** Confirming
  is `PATCH {flag: "*"}`, and a description edit is `PATCH {narration}`. A late save can never
  overwrite fields it didn't touch. `PUT` remains for full replacement, and is versioned too.
- **Imports and restores apply Beancount text by ID** and aren't versioned: they're bulk
  operations with their own semantics.

The API's JSON is snake_case (`updated_at`, `created_at`, `directive_id`), like the database
and the Python behind it. One convention everywhere.

### Accounts: leaves hold transactions, nodes hold sub-accounts

Beancount has no notion of node accounts, so Luminous Money layers one on, using only ordinary
Beancount:

- **A leaf** is a plain `open` directive. It holds transactions and can't have sub-accounts.
- **A node** is an `open` with `kind: "node"` metadata. It holds sub-accounts and can't hold
  transactions.
- **The five top-level accounts are built-in nodes in every book,** a new book included.
  Beancount can't `open` a bare root, so they exist without directives. Their names follow the
  book's `name_*` options.
- **A parent that was never opened but has accounts under it is an implicit node.** Beancount
  already refuses postings to it. Imported books get a sensible tree this way, and an implicit
  parent can be opened explicitly, but only as a node.
- **New accounts are named in full and always sit below a top-level account,** whose root sets
  the type (asset, liability, equity, income, expense). The nearest existing ancestor must be an
  open node. Levels in between that don't exist at all are opened as explicit nodes along the
  way, in the same write, so they persist on their own (and show up in the chart of accounts).
  Everything opens when the nearest opened ancestor did, else with the earliest account under
  it, else at the book's first entry, so it can take any of the book's transactions.
- **Names follow Beancount's account syntax:** each part starts with a capital letter or digit,
  then letters, digits and dashes. That's Beancount's rule, not ours: account names are bare
  tokens in its file format, so a space would end one. The UI turns spaces into dashes as you
  type.
- **Names the app makes from words are title-cased** (2026-10-26), by one normalizer,
  `toSegment` (the PWA's `lib/accounts.ts`): words split at spaces, underscores and dashes,
  joined by dashes, each starting with a capital (the rest kept, so `PNC` and `401k` survive),
  short joining words inside a part lowercase (`Gifts-and-Giving`), anything Beancount doesn't
  allow dropped. A picker's suggestion, a divided account's parts and an imported chart use it,
  and typing (`typed`) does the same without changing the length, so the cursor stays put: a
  joining word is lowercased only once another word follows it. One rule everywhere keeps a
  book's names consistent, whoever (or whatever) made them; before, only a part's first letter
  was capitalized, so typing gave `Coffee-shops` beside the seed's `Coffee-Shops`.
- **Postings to node accounts are refused on write** (422). Imported data that does it is flagged
  as a validation problem. That check runs after Beancount's loader rather than through its
  `extra_validations` hook: Beancount 3.2 appends those to its global list of validations on
  every load, so they'd run once more each time.
- **Pickers offer only leaves open on the transaction's date** as posting targets, and only
  nodes as parents.
- **Account lists are A–Z** (Kael, 2026-11-02), by what they show (a part or a starred account
  by its display name), case and accents aside and numbers by value (`alphabetical` and
  `sortedBy` in `web/lib/accounts.ts`). Groups stay: the search picker lists the root that fits
  first (expenses for money out) and, while typing, the best matches first; Import keeps its
  Starred group. Within each, A–Z (it used to be shortest first).

### Start fresh, no GnuCash conversion

The GnuCash book is too big to be worth converting. The new books start from opening balances on
a cutover date. GnuCash stays read-only as the archive for anything earlier. The cutover date and
where opening balances come from are **deferred** until hydration.

### Build the UI first, then hydrate

Importing real transactions commits us to the new system, since keeping the same transactions in
two places isn't workable. So the order is:

1. **Build the UI and tooling** against test data.
2. **Iterate until it's genuinely pleasant** to use day to day.
3. **Only then hydrate** with real accounts: opening balances, then live feeds.

GnuCash stays the system of record until step 3.

The test data has three layers:

- **Hand-written fixtures** for tests.
- **A synthetic data generator** for decades-scale benchmarks and demos.
- **The SimpleFIN demo connection** once bank feeds are in.

### Easy for anyone to stand up, not tied to any one host

The goal is for someone else to run it with very little effort. A **Compose file is the product**:

- The whole system is a set of images plus one data volume and one env file.
- `docker compose up` on any host runs it.
- The same file also deploys to a single-node Docker Swarm with `docker stack deploy`. So we stick
  to Compose-spec features that both support, and ship prebuilt images rather than `build:` keys,
  which `stack deploy` ignores.

**Our first deployment target is a spare Raspberry Pi 3 in the basement.** That target can't leak
into the code. Supporting it means:

- **Multi-arch images** (`linux/arm64` and `linux/amd64`), built in CI.
- **A 64-bit OS on the Pi.** Python wheels for 32-bit ARM are spotty.
- **Staying small:** the Pi 3 has 1 GB of RAM, so we use as few services as practical and avoid
  heavy runtimes.
- **No Pi-specific paths, devices or scripts in the app.** All host details come in through the
  env file and the volume mount.

A prebuilt Raspberry Pi image, or other packaging, can come later as a thin wrapper around the
Compose file (e.g. OS + Docker + Compose file + first-boot setup), not as a separate build.

**TLS is optional and built in** (production readiness, 2026-10-19): by default the stack
exposes one plain-HTTP port, right for a laptop, a LAN, a tunnel or a proxy the operator already
has; given a domain, the gateway gets its own Let's Encrypt certificate and serves HTTPS, so a
small company's public server needs nothing in front of it. (Before, TLS was always the
operator's job; that's still one choice of three.)

### Operating it: releases, upgrades, backups, logs, health

From production readiness ([its plan](milestones/.archived/production-readiness/PLAN.md)). The aim: from
finding it on GitHub to running it, on a laptop or a public server, in one command.

- **Releases are version tags:** CI builds every image for both architectures onto GitHub's
  registry and attaches the **bundle** (`compose.yaml`, `env.example`, the `luminous-money` command)
  to a GitHub release. A deployment pins its version in `.env`; nothing changes until its operator
  changes it.
- **The gateway is our image** (Traefik, pinned, with the routes inside): routes belong to a
  version (M16 added one), so they ship with it, and a deployment is just `compose.yaml` and
  `.env`. Its static configuration is written at start from the environment (HTTP only, or
  HTTPS for a domain; which proxies to trust).
- **One command for the host** (`scripts/luminous-money`, bash 3.2 and Docker, nothing else): install,
  status, up/down, upgrade, backup, restore, logs, report, config. It's tested end to end in
  `pnpm e2e` (`scripts/cli-test.sh`).
- **Upgrades back up first,** then pull, pin, restart and wait for health. **Pulling comes
  before anything changes** (`compose.yaml`, the command, `.env`'s version), so an upgrade stopped
  while pulling leaves the deployment as it was; one stopped later is finished by `upgrade` to
  the same version, which checks what's running against what's pinned rather than trusting `.env`
  alone. **Images are pulled one at a time:** with Docker's containerd image store, images
  unpacking the same layer at once can wait on each other for good. Both from Emmer's upgrade to
  0.1.17 (2026-11-05): `compose pull` hung on app, ai and auth (one Node base) for 17 minutes,
  and once stopped, `.env` said 0.1.17 while 0.1.15 ran, so `upgrade` said it was done; one at a
  time, the same images took under a minute. Migrations stay
  automatic and forward-only (each service migrates as it starts and refuses a newer database),
  so going back is restoring the pre-upgrade backup with the old version: simpler and safer than
  down-migrations nobody exercises.
- **An upgrade that's up removes older releases' images,** keeping the one it left (going back
  needs it, and needs no download). Only the repositories of the images the stack runs, only
  version tags, and never images built here; a failure to remove one doesn't fail the upgrade.
  From Emmer (2026-12-04): 41 releases' images, 80 GB, had piled up, and after a reboot
  containerd needed more than systemd's 90 seconds to start under the boot's disk load, taking
  Docker down with it for 8 minutes.
- **Whole-system backups are online and consistent:** a one-off container of the ledger's image
  (it has Python's SQLite) copies every database on the volume with SQLite's backup API while the
  services run, plus the attachments (written once, never changed), plus `.env` (its keys open
  what's stored: a backup without them can't be fully restored). Restoring takes the backup's
  keys too. The per-user Beancount backup API stays, for people's own copies.
- **A backup can be encrypted, to public keys given when it's made** (`backup --encrypt-to`;
  Kael, 2026-12-03, after Emmer's weekly archives, `.env` and all, were found travelling to every
  machine holding the hierarchy):
  - **age, to recipients:** an `age1…` key or an SSH one, or a file of them. A scheduled backup then
    needs only public keys, so nothing on the machine, or wherever the archives are copied, can
    open them; the private key lives elsewhere (a password manager). Passphrases were the other
    way: a scheduled run would have to keep one on the machine, beside what it seals.
  - **age itself, not our own format:** an archive opens with stock `age -d` on any machine, even
    without Luminous Money. The host needs age only to use the option (the command says so).
  - **Sealed as it's compressed** (`gzip | age`), so no unencrypted copy is left in `backups/`.
    `--keep` counts both kinds together.
  - **Upgrades' own backups stay unencrypted,** on the machine: undoing a failed upgrade at 3 in the
    morning shouldn't need a key from a password manager.
  - **Restoring** (`--identity`) opens the archive once, into a private file beside the backups,
    before anything stops: a key that doesn't open it changes nothing.
- **Logs go to standard output,** capped by Docker (5 × 10 MB per service); `report` bundles them
  with status and the settings (every secret hidden) for bug reports.
- **Health is layered:** each service's `/health` (status, version, schema; read from its
  database, so it says the database answers), each image's healthcheck on it (so Compose can
  wait for healthy, and swarm can restart), and a public `/api/health` from `app` that says only
  up or down per service, for uptime monitors.
- **The certificate is watched,** when the gateway serves HTTPS itself: `app` reads its expiry
  from the gateway's Prometheus metrics (`traefik_tls_certs_not_after`, on the internal port
  only) rather than the certificate store, which holds the private key. Traefik renews at 30 days
  left, so under 14 is a renewal that's been failing for two weeks (`degraded`, time to fix it);
  expired or missing is `down`. `status` adds the last day's Let's Encrypt errors from the log.
- **Daily jobs keep the wall clock's time, asleep or off** (`daily.ts`, 2026-11-22). The bank
  feeds, Amazon, prices, schedules and the update check run in `app` at startup and at their
  local times. Each one checks for itself whether it's due, so a stack started late, or brought
  up and down all day on a laptop, catches up on its first run and doesn't repeat it after that.
  The timer wakes every 10 minutes and runs a job once one of its times has passed since its last
  run. It never sleeps until the next time outright, because a timer counts only the time the
  machine is awake (Node's, on Linux and in Docker Desktop's VM). A laptop closed from 5pm to 9am
  would otherwise have run the morning's syncs at 4pm. The timer, not the job, tracks when a job
  is due: not every job skips its own work when it isn't due (the update check asks GitHub every
  time), and a sync that failed would be retried every tick, spending SimpleFIN's daily requests.
  **The first run waits** (up to 2 minutes) for `ledger` and `shops` to answer `/health`. Compose
  starts the services together, and `app` is up first, so its startup run could reach neither:
  that day's Amazon sync was lost, and the bank's rows were fetched but not imported until the
  next day.
- **Every service knows its version** (a build argument baked in), for `/health` and support.
- **Admins are named, not made:** `LUMINOUS_MONEY_ADMINS` lists emails, and an admin is a
  signed-in user with one of them **confirmed** (auth forwards `X-User-Email-Verified` with the
  rest), so no one can claim an admin's address by signing up first; without email, `auth`'s
  `confirm-email` confirms it. There are still no special accounts: an admin is an ordinary user
  with one more page.
- **The system page tells, it doesn't do:** versions, health, schema, the certificate, data
  sizes, the last backup (a marker `backup` leaves on the volume), and the latest release (asked of
  GitHub once a day unless `LUMINOUS_MONEY_UPDATES=off`). Upgrading needs control of Docker, so
  it stays on the host (`upgrade`, or `auto-upgrade`'s cron line, with `auto`); the app never
  holds the socket. Nothing about the system reaches anyone else: its API answers 404.

### TypeScript where we write code, existing tools where they already exist

Code management should be simple, declarative and intuitive, and deployment self-contained. A
small set of services is fine, since performance isn't a concern on this workload.

- **New services are TypeScript.**
- **`ledger` is the one Python service,** because Beancount's engine only exists in Python.
- **Traefik is used as is.**

### One monorepo, native tooling per language

The stack mixes languages, but it ships as one unit and most features cut across services, so it
lives in **one repository with no submodules**. (Things with an independent life, like Cati, stay
separate repos and connect over HTTP.)

- **Each language uses its own native workspace:** pnpm for TypeScript (`packages/*`,
  `services/*`, `tests/*`), and uv for Python (`services/ledger`).
- **Docker is the common build and test interface.** Every service has a Dockerfile, and its
  `test` stage runs the suite at build time.
- **`docker buildx bake` declares every image, test target and release platform**
  (`docker-bake.hcl`), and `compose.yaml` declares how they run. The root `package.json` only
  holds aliases for these: `pnpm build`, `pnpm test`, `pnpm e2e`, `pnpm generate`,
  `pnpm release`.
- **Cross-language contracts are generated, committed and checked.**
  - `ledger` publishes its OpenAPI schema, and `packages/ledger-client` is generated from it.
  - `pnpm test` fails if the committed client has drifted from the service, so an API change
    breaks the TypeScript build rather than a running Pi.

### Front-end data: TanStack Query over a generated client

- **`openapi-fetch`** with the generated `@luminous-money/ledger-client` types is the transport.
- **TanStack Query** handles caching, refetching and mutations. Reads are queries, and edits are
  mutations that update every cached copy of what they change.
- **Edits to one transaction share a mutation scope,** so they run one at a time in order. Each
  reads the transaction's latest version from the cache when it runs, not when it was queued.
- **A 409 refetches the book's data** and says it changed elsewhere.

### Many books, one ledger database

- A book is a first-class record, and every ledger API is scoped to a book.
- **All books live in one ledger database,** which keeps one change log and one backup cursor
  for everything.
- **Only `ledger` writes to the ledger database.** Every other service goes through its API.

### SQLite by default, one database per owning service

SQLite ships by default, on the data volume. Each database has exactly one owning service:

| Database | Owner    | Holds                                                                                                                              |
| -------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| ledger   | `ledger` | Books, directives, entry status, the change log and backup cursors.                                                                |
| app      | `app`    | CSV profiles and import history (batches, rows, outcomes, candidates). Later: scheduled-transaction templates, categorizer config. |
| auth     | `auth`   | Users (and, from M8, credentials).                                                                                                 |

All three live on the one data volume (`ledger.sqlite`, `app.sqlite`, `auth.sqlite`). Every
service runs as UID 1000, so they can share it. The TypeScript services use `packages/db`: the
same `createTable`, timestamp and migration rules as the ledger's, on Node's built-in
`node:sqlite`, with its own lint check.

Database access goes through a small interface in each service, so another database could be
swapped in later without touching callers.

**Every table has non-null `created_at` and `updated_at` columns.**

- Tables are only ever created through the migration framework's `create_table` helper, which
  adds both columns. A lint check in `pnpm test` fails on any other `CREATE TABLE`.
- The columns have no defaults, so a write that forgets them fails loudly.
- Timestamps are ISO 8601 UTC with microseconds and fixed width, so text order is time order.
- Migrations are numbered, append-only, and tracked by SQLite's `user_version`.
- Migration 1 is the baseline. A database from before migrations is refused with a message to
  recreate it, which is safe because no real data exists before hydration.

### Performance over decades of data

Benchmarked on an x86 desktop with synthetic books built from `bean-example`
(`services/ledger/bench`):

| Book                  | Directives             | Full load (book + validate) | Single write | SQL reads | BQL        | Steady memory |
| --------------------- | ---------------------- | --------------------------- | ------------ | --------- | ---------- | ------------- |
| 20 years, 1 history   | 7.5k txns, 6.3k prices | 0.7 s                       | 3–16 ms      | 2–4 ms    | 70–85 ms   | ~66 MB        |
| 20 years, 5 histories | 38k txns, 31k prices   | 3.8 s                       | 8–20 ms      | 7–20 ms   | 210–360 ms | ~207 MB       |

The Pi 3 hasn't been measured yet. Expect it to be roughly an order of magnitude slower;
`bench.py` runs there unchanged. What the numbers settle:

- **The app's reads are SQL,** and they're fast at any scale: the review queue, lists, search,
  and the 14-month resolver context. None of it goes through Beancount.
- **Writes don't wait for full validation.** A write does structural checks synchronously: the
  text is exactly one well-formed directive, and its ID is consistent. Full-book validation
  (balance assertions, booking, plugins) runs **asynchronously after writes, debounced**.
  `problems` reports the latest completed validation. On a Pi with decades of data, a full load
  could take most of a minute, and nobody should wait that long to confirm a coffee.
  (Today's spike still validates on demand; making it asynchronous is the next step for
  `ledger`.)
- **Memory is the binding constraint on a 1 GB Pi, not time.** `ledger` holds the booked book in
  memory: about 200 MB at decades scale. That's comfortable, and archiving closed periods is the
  lever if it ever isn't. (With Fava, a second copy of the book would have doubled that.)
- **Price directives are about 45% of the synthetic book.** Their count, not transactions, may
  dominate growth, so `bean-price` should record at a sensible frequency (e.g. weekly, not daily).

### Backups: incremental, cursor-based, and made of Beancount files

- **Every change to the ledger database appends to a change log** with a monotonic sequence number
  and a timestamp.
- **The cursor is the sequence number,** not the timestamp. The Pi 3 has no hardware clock, so its
  clock can jump at boot before network time sync. The timestamp is still recorded, so "since
  date X" can be resolved to a cursor.

A backup request says "since cursor _N_" and gets back:

- **A Beancount chunk:** the current version of every directive changed since _N_, each with its
  ID in metadata. Deletions appear as tombstones (`custom "luminous-money" "deleted" "<id>"`, which is
  valid Beancount syntax). Chunks stay readable without this application.
- **Non-ledger state:** a dump of the app and auth databases. They're small and rarely change, so
  dumping them whole is simpler than computing diffs.
- **A new cursor** to use next time.
- **Books deleted since the cursor** (`deleted_books`). Their chunks hold every directive's
  tombstone.

**Restoring** means replaying the chunks in order (the latest version of each ID wins, and
tombstones delete), then loading the state dumps. A full export at any cursor is also available.

**Consistency:** `ledger` owns the cursor. It holds a brief write lock while it records the cursor;
the other services' dumps are taken right after. Their state changes rarely, so that short gap is
acceptable.

Backups are pulled over the API (`/api/ledger/v1/backup?since=<cursor>`), so external tools (a cron
job, Syncthing into the hierarchy, offsite storage) decide where they go.

### Routing and auth: Traefik + forwardAuth

Traefik is the only exposed port. One box serves the UI and the APIs, so routing is by
**top-level prefix: `/api` for every API and `/ui` for the PWA.** A future, separate UI would get
its own top-level prefix rather than sharing `/ui`, where the PWA's service worker would also have
to be told to leave it alone.

- **Each service serves under its full prefix,** so Traefik strips nothing.
- **Routes come from Traefik's file provider** (`deploy/traefik/routes.yml`), not Docker labels.
  The same config then works under Compose and Swarm, and Traefik needs no Docker socket.
- **The gateway sets the security headers, once for every service** (scale readiness, S2,
  2026-11-18), so no service can forget them:
  - every response: `nosniff`, `X-Frame-Options: DENY` (the OAuth consent page, framed by
    another site, could be clicked into giving a book away), `Referrer-Policy: same-origin`, and
    HSTS for a year over HTTPS only (TLS at the gateway, or a trusted proxy's
    `X-Forwarded-Proto: https`; Traefik doesn't count the header without `sslProxyHeaders`).
    No `includeSubDomains` or `preload`: an operator's other hosts are theirs to decide.
  - **Redirects name a path, never a URL** (2026-12-24): `/` → `/ui/` was Traefik's
    `redirectRegex` to `${1}/ui/`, whose scheme is the gateway's own connection's, so behind
    Emmer's nginx (TLS ended there) `https://luminous.money/` went to `http://…/ui/`. Port 80
    is closed there, so a first visit, before HSTS, timed out. A path keeps the browser's scheme
    and host; app's own (`/ui` → `/ui/`) already did.
  - `/ui`: a Content Security Policy keeping the PWA to its own origin (`script-src 'self'`,
    `connect-src 'self'`, `frame-ancestors 'none'`). Styles may be inline (charts' tooltips
    write them into their markup), images `data:` and `blob:` (a receipt's preview). The APIs
    go without one: JSON doesn't run, and an attachment brings its own (Attachments (M16)).
  - **Every browser test checks the policy** (`tests/ui/src/fixtures.ts`): the browser blocks
    quietly, so a test fails if it logged a refusal.
- **Each service limits request bodies itself** (scale readiness, S4, 2026-11-18): nothing reads
  more than its limit, refused (413) before a byte is read when `Content-Length` says it's over,
  or once past it when sent chunked. Not the gateway: Traefik's buffering middleware buffers
  responses too, which would hold up the MCP server's streamed ones.

  | Service         | Limit                            | Why                                                                         |
  | --------------- | -------------------------------- | --------------------------------------------------------------------------- |
  | `ledger`        | 25 MB; an attachment, 5 MB       | a whole book's Beancount text; the file itself                              |
  | `app`           | 25 MB and a form's fields (1 MB) | an upload: a receipt, an attachment, a bank's CSV, another system's history |
  | `ai`            | 25 MB                            | a receipt or a loan table, as base64, from `app`                            |
  | `mcp`           | 4 MB                             | JSON-RPC messages; no files yet                                             |
  | `auth`, `shops` | 64 KB                            | forms and small JSON                                                        |

  25 MB is what docs/deploying.md already tells a proxy (`client_max_body_size 25m`). The
  Python services use their own `bodies.BodyLimit` (ASGI; `shops` has a copy, the two sharing
  no package), which reads the body up to the limit and hands it on, so an oversized one is
  always a 413. The TypeScript ones use Hono's `bodyLimit`: a chunked one past the limit is cut
  off, but a handler that swallows a body it can't read (`.json().catch(...)`) answers its own
  error rather than 413. Browsers always send `Content-Length`, so only scripts see that.

| Route                  | Goes to    | Notes                                                                                            |
| ---------------------- | ---------- | ------------------------------------------------------------------------------------------------ |
| `/api/auth/v1`         | `auth`     | Login, logout, who's logged in, and the verify endpoint. The only API without the session check. |
| `/api/ledger/v1`       | `ledger`   | Books API: entries, staging, BQL, import/export, backup.                                         |
| `/api/app/v1`          | `app`      | Review queue, the resolver pipeline, schedules, import sources.                                  |
| `/api/mcp/v1`          | `mcp`      | The MCP server (AI clients). Without a token, the 401 says where to sign in.                     |
| `/.well-known/oauth-*` | `auth`     | OAuth's metadata for MCP clients. No session check.                                              |
| `/ui`                  | `app`      | The review PWA. Unknown paths under `/ui` get the app shell, for client-side routing.            |
| `/`                    | (redirect) | Redirects to `/ui/`.                                                                             |

How auth works (M8; the shape is M1's):

- **Every API route except auth's carries Traefik's forwardAuth check** (the `session`
  middleware).
  - Before forwarding a request, Traefik calls `auth`'s `GET /verify`. Without a valid session
    or API token the answer is 401, and the request never reaches a service.
  - On success, `auth` answers with `X-User-Id`, and Traefik sets that header on the forwarded
    request, replacing anything the client sent.
- **There's no Traefik plugin.** The token logic lives in the `auth` service, in TypeScript.
- **A client's address is the rightmost one a trusted proxy vouches for** (`@luminous-money/forwarded`,
  auth's limits on guessing and the relay's per address; 2026-12-03): from the right of
  `X-Forwarded-For` (after the connection's own address), the first that isn't a trusted proxy's
  (`LUMINOUS_MONEY_TRUSTED_PROXIES`, the gateway's setting; private networks by default). Found on
  Emmer, behind nginx: auth took the last entry, which is Docker's own address for every client,
  so 20 wrong passwords from anyone made everyone wait (up to 15 minutes, renewed by one more);
  the relay took the first, which a client writes itself, so its limits per address could be
  dodged with a header. Anything a client sends is to the left of what a trusted proxy added, so
  it's never reached. An IPv6 client counts by its /64.
- **Services trust `X-User-Id`,** since they're only reachable through Traefik on the internal
  network. `app` passes it on when it calls the ledger as that user; `auth` does the same to
  delete an account's books. That network is one flat network, though, so any container (`shops`'
  headless Chromium, say) could call the ledger as anyone: scale readiness's S3, deferred
  indefinitely (Kael, 2026-11-19).
- **No special accounts.** Luminous Money may run as a public service, so anyone can sign up, and
  there's nothing global to administer: everyone is an ordinary user, including whoever runs the
  server. Operator tasks (reset links, disabling an account, key rotation) go through `auth`'s
  command line (`node dist/cli.js`), not an admin role.
- **A private instance lets in only the emails its operator lists** (Kael, 2026-10-24):
  `LUMINOUS_MONEY_SERVICE_MODE=private` with `LUMINOUS_MONEY_ALLOWED_EMAILS` (comma-separated,
  any case; `access.ts`). Anyone else's sign-up is refused (403, "This is a private instance:
  request access from the server administrator"), and once every allowed email has an account,
  `/config` says sign-ups are closed and the login page shows that sentence instead of "Create
  an account". It governs creating accounts only: those already made stay. Admins aren't
  allowed implicitly (`app` names them, `auth` lets people in): one list, said once. Named
  `LUMINOUS_MONEY_*`, like every setting.
- **Who you are is apart from how you prove it.** A user is a name and an email (unique,
  case-insensitive). An `identity` is a way to log in: a password now, and OIDC providers later
  as another kind, with nothing else moving. Sessions record which one started them.
- **Passwords** follow NIST SP 800-63B rev. 4 and OWASP:
  - 15 to 128 characters, NFKC-normalized, with no composition rules or forced rotation
  - checked against Have I Been Pwned's range API (k-anonymous; it passes if HIBP is down)
  - Argon2id (19 MiB, 2 passes) from Node's own `crypto` (Node 24), stored as PHC strings and
    redone at login when the parameters rise
  - guessing slows down per account and per client IP
- **Tokens are short-lived access with rotating refresh** (OAuth 2.1 / browser-apps BCP shape).
  - **Access tokens:** 10-minute Ed25519 JWTs (`sub`, `sid`). The key pair lives in `auth.sqlite`,
    and the public keys are published at `/.well-known/jwks.json`; `cli.js rotate-keys` adds one.
  - **Refresh tokens:** opaque, hashed, rotated on every use. A token used again after a
    10-second grace ends its whole session (theft); the grace covers two tabs at once.
  - **A session is a refresh-token family.** It ends after 60 days unused or a year at most, or
    when ended: logging out, ending it from another device, a password change (the others) or
    reset (all).
  - `/verify` checks each access token's session in the database (one indexed read), so ending a
    session stops its access token at once, even from the CLI's separate process.
- **In the browser, tokens never touch JavaScript.**
  - Both are `HttpOnly`, `SameSite=Strict` cookies, `Secure` (and `__Host-`/`__Secure-`
    prefixed) behind HTTPS. The refresh cookie's path is `/api/auth/v1/token`, so it goes
    nowhere else.
  - On a 401 the PWA refreshes once, under a Web Lock across tabs, and retries; while open, it
    refreshes ahead of expiry.
  - `auth` refuses writes whose `Origin` isn't its own.
- **Other clients** get tokens in the body (`"delivery": "body"`) and send `Authorization:
Bearer`. **API tokens** (`lm_…`, hashed, optionally expiring) serve scripts and backups; they
  reach every API but can't manage the account.
- **Apps connected by OAuth** (MCP clients: "The MCP server", below) get tokens for the MCP
  server alone.
- **Email is optional** (`SMTP_URL`): with it, verification and reset links (to
  `LUMINOUS_MONEY_PUBLIC_URL`, never the request's Host). Without it, resets go through the CLI.
- **Deleting an account** deletes every book it owns, through `app`'s book deletion.
- **Test stacks** (`AUTH_TEST_USERS=true`) let login take an email alone, so tests don't share
  state. It's off by default, and `pnpm e2e` turns it on.
- **Books belong to users.** Every book has an owner, and a book endpoint answers only its owner:
  anyone else gets 404, as if the book didn't exist. Sharing and permissions come in M13.

### Books, starred accounts and balances (M1, M2)

- **A book's name is its Beancount `option "title"`,** so exports and backups carry it. Book IDs
  are generated, so books can be renamed (versioned, like any edit).
- **No account kinds** (M2 replaced M1's "money accounts"). Marking an account as a bank account
  or a credit card bought nothing a name and a star don't. Users create any account by its full
  name, anywhere the account rules allow; filing a card under assets is theirs to make.
- **Starred accounts are the home page.** Stars are per user, kept in `app` (user, book,
  account), since they're a preference rather than bookkeeping: shared books (M13) can show each
  user their own, and exports stay free of them. Renaming accounts will have to carry them along,
  as it will CSV profiles.
- **Display names:** `display-name` metadata if set, else the name's last segment with dashes as
  spaces.
- **Display signs:** liabilities and income are shown inverted wherever amounts are read (home
  cards, ledgers, previews; later reports), so a card shows what's owed and income is positive.
  Editors show stored signs, since splits sum to zero. Colors follow the stored sign, the effect
  on net worth. One helper (`shown`) decides, so every view agrees.
- **An opening balance** is just a number from a statement, with its date, for any leaf: an
  opening-balance transaction against `Equity:Opening-Balances` (written even for zero), and the
  account opens then.
  - The balance means "at the end of that day", so imported rows from that day or earlier are
    skipped as already counted. An account without one has no cutoff.
  - **The opening balance's date is the account's `as_of`,** wherever it's moved. Moving it back
    (with the balance as of the earlier date) lets older history import.
- **Accounts open by their first posting.** Open dates are incidental here, so a write that
  posts to an account before its `open` moves the `open` back to meet the account's earliest
  posting, instead of leaving the book invalid. That covers moving an opening balance back, and
  categorizing old imports into new accounts.
- **Balances and account ledgers come from plain SQL, not a Beancount load.**
  - Each posting stores its change to its account, with an elided amount filled in when that's
    unambiguous (one currency, no lots or prices).
  - When it isn't, that account's balance falls back to Beancount.
  - Unconfirmed transactions count.
- **An account's ledger** is its transactions newest first, in keyset pages of 200. Each shows
  its running balance and the other account (or `<multiple>`).
  - **The full view** starts at the newest and loads older pages as you scroll.
  - **A partial view** starts at a date (`?date=`, the newest 200 on or before it) and loads
    either way: older pages as you scroll, newer ones above with "Load more" (by hand, so
    landing mid-ledger doesn't pull in everything above). Every page names the cursors either
    side of it (`next_cursor`, older; `prev_cursor`, newer), so pages load outward from
    any one until the whole ledger is there. The date sits in the URL so Back from a
    transaction returns to the same view.

### Investments (M5)

- **No investment account kind.** Any account can hold any commodity. A **brokerage** is an
  account with accounts under it (imported books often open parents plainly, so "has accounts
  under it" decides, not `kind`); its balances, summary, ledger and holdings cover the subtree.
  A leaf holding several commodities works too.
- **Prices are the books' `price` directives,** read with SQL through a derived `price` table
  (ledger migration 4). Value is in the book's operating currency, through one other currency
  if need be.
- **Posting amounts are weighed as booking would:** a blank amount opposite lots at a known
  cost, or priced postings, is filled in (migration 5 recomputed old ones), so running balances
  survive buys. Only a reduction whose lot booking must pick (`{}`) is left to Beancount.
- **Cost basis without a full load: account-scoped booking.** Booking is per account, so the
  ledger books only an account's slice (every open, close and commodity, and the transactions
  touching the subtree), cached until the book changes: 222 ms cold and 72 ms cached for the
  decades-scale book's brokerage, against 4 s for a full load (x86).
- **Booking follows tax reporting:** per account, matching what the broker reports (1099-B);
  new books default to FIFO. FIFO, LIFO, HIFO and specific lots (STRICT) are Beancount's.
  **Average cost** isn't (Beancount 3 refuses `AVERAGE`), so such accounts use `NONE` booking
  and Luminous Money reduces at the average cost (shown as one average lot).
- **Trades are built by the ledger** from a form's description: a buy is a lot at cost; a sale
  writes each lot it draws on explicitly (by the account's method), with the gain per lot
  split into `Income:Capital-Gains:Short-Term` and `:Long-Term` (held more than a year); a
  dividend can be reinvested. Previewed, then checked by account-scoped booking before writing.
  Trades are entered by hand (no brokerage CSV trades yet).
- **Revalued assets** (a house, a car) are plain currency balances whose `open` carries
  `revalue-every` (days, default 350). "Update value" writes the change against
  `Income:Unrealized-Gains`, so it falls in its period. Shares and funds keep prices: their
  gains are shown, not booked, until a sale.
- **Staleness is the asset's:** a commodity's `stale-after` (default 7 days), a revalued
  account's `revalue-every`.
- **Prices are fetched with beanprice** (its `price:` metadata on `commodity` directives, e.g.
  `USD:yahoo/VTI`), each morning at 07:00 in the book's time zone (after the previous close),
  as one of `app`'s daily jobs (alongside the schedule generator at midnight), for books with a
  time zone and owner. A price is recorded unless that date has one; failures are per
  commodity. `ledger.price_sources.fixed` is a no-network source for demos and tests.
- **A price says where it came from** (Kael, 2026-11-12: prices a bank feed records every sync
  said "entered by hand"): a price directive's `source:` is `"bank"` (a linked brokerage's
  holdings, each sync) or `"fetched"` (beanprice, the morning's or a day's for a history), none
  by hand (`PriceIn.source`). A commodity's `price_from` is its latest price's, read from that
  directive's text as commodities' metadata is (no derived column), and Commodities says it:
  "from the bank feed", "fetched from USD:yahoo/VTI", "entered by hand", and, beside a price
  that wasn't fetched, the source the morning's fetch asks.

### Importing CSVs (M1)

- **CSV profiles** say how a bank's export is laid out: the preamble, header, date column and
  format, signed or debit/credit amounts, description, and optionally payee, bank ID and running
  balance.
  - One is guessed from the first file (`packages/csv-import`, shared by the browser and the
    server), confirmed by the user, and stored in `app`'s database.
  - **An account can have several,** since banks export more than one layout. A file is read
    with the first that fits it.
  - **A file that fits none asks** whether it's really for this account. If it is, it's profiled,
    and the new profile either replaces the saved ones or is added to them.
- **An import** reads every row with the fitting profile and fingerprints it:
  - **the fingerprint** is the bank's ID if mapped; otherwise the date, amount and description,
    plus the row's occurrence among identical ones in the file
  - **rows skipped:** duplicates of earlier imports, rows before the opening balance, and rows
    that can't be read
  - **the rest** go through the pipeline, then are staged in one atomic ledger batch as unconfirmed
    transactions against `Expenses:Uncategorized` or `Income:Uncategorized`
  - **recorded:** the batch and each row's outcome; the last batch's time is the account's
    "last updated"
- **Exporting:** any user can download a book as one Beancount file (Manage books → Export),
  which the ledger's `/import` restores. `/backup?since=` serves scheduled backups of all of the
  caller's books. CSV profiles and import history aren't included.
- **The pipeline, as built:** a chain of resolvers over a batch and its context (the account's
  transactions around the batch's dates). M1's only resolver is the matcher: the same amount,
  within ±5 days, ranked by closeness in date. It identifies and ranks; nothing acts on matches
  yet.

### Chart of accounts (M10)

- **The tree is one read** (`GET /accounts/tree`): every live posting's change, summed per
  account as Decimals and rolled up through every ancestor, then valued in the operating
  currency at the latest prices. Plain SQL plus Python, no Beancount load: 46 ms on a five-year
  demo book. A node's figure is one number, its subtree's value (holdings at market).
- **Renaming is moving:** the full name changes, and every directive naming the account or one
  under it is rewritten in one atomic write (97 ms for an 882-split branch):
  - postings, opens and closes
  - balances, pads, notes, documents
  - custom directives' account values

  Renaming onto an existing account is refused, with merging offered instead. The top-level
  account can't change (that would change the account's type).

- **Deleting moves every split** of the account and its subtree to one substitute, so no other
  account's balance changes, and drops the accounts' opens, closes, balances, pads, notes and
  documents. Merging is the same operation. The substitute can be any type, with a warning when
  it differs. For a node, the other way is to delete what's under it one by one.
- **Or it goes with its transactions** (`purge`, 2026-10-23): every transaction posting to it or
  under it is deleted whole, from every account it touches, in one write. That changes other
  accounts, so the editor first shows, in red, what goes and each other account that changes (by
  how much, and how many of its reconciled splits go, so its statements stop holding), and then
  asks for the name as any deletion does. `app` forgets what it kept about them: by account
  (stars, links, profiles, import history, rules, schedules) and by transaction (proposals, and
  other accounts' import rows, so re-importing a file brings those back instead of calling them
  duplicates).
- **Archiving is Beancount's `close`,** on a date no earlier than the last transaction, with an
  optional closing transfer of what's left. An archived account leaves pickers, home and imports,
  and its bank feed stops. Unarchiving removes the close.
- **Protected:**
  - the top-level accounts
  - the system accounts the code relies on (uncategorized, opening balances, unrealized and
    capital gains, fees)
  - a brokerage's parts (`:Cash` and holdings), which follow the brokerage
- **The page is one card,** a section per type with its top-level row as the header, built for
  a thumb: every row is a full-width target at least 3rem tall. Tapping a node opens or closes
  it (remembered per device); its › opens its editor, where "Add an account under it" lives.
  Tapping a leaf opens its ledger. Amounts with no price mark the figure with `*`, named once
  under the card. In the editor, both names save as one form, and an asset's settings (which
  lots sales draw on, revaluing) are a card of their own; they live only there, not on the
  ledger. Archiving and deleting are folded rows below: rarely needed, and consequential.
- **`app` follows the ledger:** renames, merges and archives go through `app`, which changes the
  ledger first and then, in one transaction, everything it keeps by account name:
  - **renamed:** stars, CSV profiles, import batches, schedules, rules, proposals, bank links
    and attempts
  - **merged:** they move to the substitute; stars and links on the deleted account go

### Importing a chart of accounts (2026-10-26)

- **A CSV, read in the browser, written in one call.** The PWA reads the file (headers matched
  loosely; a GnuCash account export's `full_name` and `description` are read), normalizes each
  name, and plans every row against the book: added (a node if another row goes under it),
  already here (left as it is: settings are the editor's), or refused with why. Nothing is
  written until **Add**; then the ledger's `POST /accounts/batch` opens them in one atomic write,
  each checked against the book and those before it, as one `POST /accounts` would be, and a
  refusal names its account. Rows that can't be added don't stop the rest: the preview lists
  them, and the file can be fixed and chosen again (what was added is then "already here").
- **The order is the ledger's to keep simple:** the planner sends what has no balance first,
  each by name, so a node precedes what's under it, and `Equity:Opening-Balances`, if the file
  names it, exists before a balance needs it.
- **Balances are as a statement shows them,** as in Add an account: a card's is what's owed,
  stored negative. An opening balance needs its date; nothing guesses one.
- **Imported accounts aren't starred:** a chart can hold hundreds, and home is for the few
  watched ones.
- **Accounts have a description** (`description` metadata on the `open`, one line), set there
  or in the editor; a divided account keeps it on the whole, like its cards. The AI is told it
  with the chart (2026-10-26), so a chart's own words help it choose.
- **GnuCash's account tree export is read as it comes** (2026-10-26): `Full Account Name`,
  `Description` (else `Notes`), `Placeholder` (a node), `Hidden` (left out unless asked), and
  `Type` placing a name that doesn't start with a top-level account under its type's (`BANK`
  under Assets). GnuCash's `Imbalance-*`, `Orphan-*` and trading accounts are left out.

### Migrating from another system (2026-10-26)

Bootstrapping a book is the hard part: its accounts, and the history that tells the categorizers
where things go. The migration (`/books/:book/migrate`) is one workflow for both, offered from
setup and Accounts until it's been done once.

- **Steps, kept on the server** (`book_migration`: the step, and what each did), so it can be
  left and picked up: SimpleFIN's daily requests may mean coming back tomorrow. Files aren't
  kept; a step that needs one asks again. Only managers migrate (it sets up the AI and rules).
- **The chart is the chart import's** (`shared/chart.ts`), planned and added by `app` as the
  import page does, and it records a **mapping** from every old name to the book's. An old
  asset or liability can be **Same as** one the book has (a live book's accounts linked to the
  bank under other names), or left out, so nothing is duplicated.
- **The history is kept, never committed** (`reference_transaction`): GnuCash's transactions
  export read split by split (each line carries its transaction's ID), amounts by value in the
  transaction's currency, voids left out, names through the mapping (else the same
  normalization). It follows renames, merges and divisions like everything `app` keeps by name.
- **The history categorizer learns from it after the book's own** (only when its own history
  has nothing for the payee), at 0.8 of the confidence, toward open leaves only. That's always
  on once there's imported history: it's the point of bringing it.
- **The reference is derived, never stored:** per payee key, from the imported history and the
  book's own confirmed transactions, weighted by recency (half-life 180 days): how often, when
  last, and per account its share and amounts. Worked out each time it's used, it can't go
  stale, and "regenerating it as history advances" is simply what happens. The AI categorizer
  gets the entries closest to each batch's payees (key overlap, a key's words all in the
  other's counting as close: the old books' "Corner Cafe" for the bank's "SQ *CORNER CAFE
  CHICAGO"), at most 40, as compact lines in its prompt. It's turned on per book by the
  migration's reference step; Suggest categories and receipts use it from then on.
- **No AI builds the reference or the rules:** counting is free, instant, repeatable and easy
  to check; the AI earns its cost by using them. So rules and suggestions are offered without
  the AI too (only the reference step needs it).
- **Rules come from consistency:** a payee seen 3 or more times, 90% to one account, that no rule
  covers. Each matches by the payee's key, or by its description containing the key when that
  catches more of what's waiting (hand-typed old names against the bank's text).
- **Suggestions for everything uncategorized run in the background** (hundreds, the AI 20 at a
  time), 40 at a time through Suggest categories' own path, progress in the migration's state; a
  restart marks a running one stopped, to run again.

### What the AI costs (2026-10-26)

Kael's concern: an AI that categorizes hundreds of transactions shouldn't spend money unseen.

- **Every call is priced where it's made:** the `ai` service prices each answer's reported usage
  (`services/ai/src/pricing.ts`: input, output, cache reads and writes, at each model's list
  prices, and a fallback's attempts each at its own model's) and logs it, one line a call, then
  one for the operation (`luminous-money logs ai`). It's an estimate (list prices, the global
  endpoint); the Console's billing is the truth, and a model it has no prices for is "an
  unknown amount" rather than a guess.
- **Every operation's total is kept** (`ai_usage`, failed ones too: their calls still cost) and
  returned with its answer as `cost`. `app` adds an operation's up (a receipt: reading, then
  categorizing; Suggest categories: every batch) and says it after it runs: in Select mode's
  toast, in review after a receipt (`?ai_cost=`, not stored), and on the migration's suggestions.
- **The AI page shows the month so far** (UTC), by operation, under Costs (below). Per book,
  since each book has its own key.
- **The fake provider's calls are made up** ($0.0042 each), so tests can see costs shown and
  added.

### The AI page: Lu on or off; one Costs (Kael, 2026-12-15)

Kael: the Lu section is "Lu" (was "Your key for Lu"), with an Enabled toggle that shows its
settings when on and is off and disabled without a key; the book's "This month" and Lu's own
cost line become one **Costs**, a clearer breakdown of all of it, at the bottom, chats counted
per chat rather than per message.

- **Lu's on or off is the person's** (`ai_person.enabled`, migration 6), on by default, so a key
  chosen before keeps Lu running. Off, Lu isn't ready: no circle, `/status` says `off`, a chat
  step and a message are refused (409 `off`), routines fail saying so, and the night's look back
  skips it. The toggle reads off whenever there's no key (the fake provider counts as one).
- **What the toggle hides:** the model and the monthly limit. The provider and the key stay
  shown, since the toggle can't be turned on without them (a call made without asking).
- **Costs is a table:** "This book" (reading receipts, categorizing, reading loan schedules),
  then "Lu (yours, in every book)" (chats, routines' runs, looks back), then the total; each row
  what it counts and what it cost. Lu's rows count chats (`COUNT(DISTINCT chat_id)`): a routine's
  run and a night's look back are chats of their own, so they're counted the same way. The
  steps are still a row each in `ai_person_usage`; the limit still adds up their dollars.

### Budgets (M11)

_Superseded by Budgets and goals (below): a budget is a fund now, and accounts' budgets are no
longer read but Expenses' (the monthly total)._

A budget is how much an account may take in a period (a **limit**, for expenses) or should
bring in (a **goal**, for income, assets such as savings, and liabilities being paid down).

- **Kept in the ledger as `custom "budget"` directives,** Fava's format, so exports, backups
  and M10's rename carry them:
  - each is a **version** from its date until the account's next one, and its periods count
    from that date; a change is a new version from the period it starts in, so earlier periods
    keep the budget they had
  - `every: N` metadata for periods of more than one unit; `quarterly` for three months
  - a top-level account is written as a string (`"Expenses"`): Beancount's account token needs
    two parts
  - 0 ends a budget; ending one with nothing before it removes it outright
- **Periods** are every N days, weeks, months or years from the start, as schedules' are (M3),
  months on the start's day clamped to short months.
- **The rule:** no budget is higher, per year, than one on an account above it (a weekly $150
  under a monthly $600 is about $7,826 a year against $7,200: refused). Every write is checked,
  both ways, on every day from its start on where a version changes. A move (M10) that breaks
  it is allowed, and the Budgets page flags it.
- **Other:** a budgeted node with budgets under it (the nearest down each branch) keeps the rest
  as its Other: its budget less theirs (restated in its period), and its flow less theirs over
  its period. When theirs add up to more, Other is negative and flagged.
- **What counts:** the account's flow over the period, its subtree included, read as the
  account reads (spent, earned, put in, paid down). Refunds take spending back; transfers inside
  the subtree cancel out. **Unconfirmed transactions count**, shown apart. Only the operating
  currency counts; other currencies are listed. Since Loans' step 2, read as **outflows** when
  any account counts as spending ("Outflows" below): a loan's principal and escrow count under
  the expense accounts they count as, and what escrow pays isn't counted again.
- **A target** (Kael, 2026-11-28): a spending budget can have one, `target: 600.00 USD` on its
  version (more than 0, no more than the amount; per period, restated as the budget is). It's
  a marker only: a tick on the bar, and where the bar turns amber (90% without one). What's
  left is still the budget less what's spent, and nothing else reads it, so a budget without
  one is exactly as before. It's what a budget with savings carved out of it needs (the Baby
  budget's $1,000, $600 to spend and $400 saved), without calling the saving an expense: Kael
  turned down a fund that counts as spending (Funds B's plan, "Budget funds"). Only limits
  have one: a goal's bar has no amber to move. It's part of the version, so setting the budget
  again without it clears it.
- **Excluded transactions:** `budget: FALSE` on a transaction (a roof, once in twenty years)
  keeps it out of budgets while it's categorized and counts everywhere else, reports included.
  The ledger derives a `budgeted` column from it, so budget sums stay one indexed query.
- **Status is the ledger's** (`GET /budgets/status?on=&basis=`), not `app`'s as first planned:
  restating budgets across periods (weekly as per month) is exact with Decimals there, the
  period math lives in one place, and the caller passes "today", so no time zone is needed.
  4 ms for 8 budgets on a five-year demo book (1,967 transactions).
- **Per month** restates every budget per month and measures this calendar month; home's one
  bar is the highest-level expense budgets (no budget above them) on that basis.
- **Archived accounts' budgets rest** (they're not shown while it's archived, and come back
  when it's unarchived). **Deleting or merging an account drops its budgets:** they're its own,
  so they don't move to the substitute.
- **A book's weeks start** on a day kept in `app`'s book settings (Monday unless set; a
  versioned `PATCH /settings`), where a new weekly budget starts by default.
- **Starred budgets are home's Budgets card** (Kael, 2026-11-15), as starred funds are its Funds
  card: per user, in `app` (`budget_star`: user, book, account; migration 25), keyed by the
  budgeted account, so a rename carries it and deleting or merging the account drops it, as
  its budgets go. ☆ beside a budget on the Budgets page stars it; a budget set where there was
  none (Budgets' + Add, a row, an account's editor) is starred for whoever set it, as a new
  fund is. The card (under "Spent this month", above recent transactions: Kael, 2026-11-17;
  it was between the accounts and Funds, under their short rule) lists starred
  budgets in the order starred, each over its own period ("$312 of $400 this month", the bar,
  what's left and the days), opening Reports drilled into its account (Kael, 2026-11-23: the
  breakdown and its splits are where "where did it go" is answered; it opened the account, a
  node's editor, which an asset's budget still does), with All budgets ›. A star
  whose budget has ended, or whose account is archived, shows nothing; with none to show,
  there's no card. Budgets set through the API start unstarred: nothing says whose they'd be.
  "Spent this month" above stays the sum over the highest-level expense budgets.

### Merging (2026-12-01)

Kael was paid on the 27th; the bank feed brought the deposit in on the 29th, and the payroll
schedule's occurrence came due on the 30th and sat beside it as a duplicate. The matcher only
runs when a bank row arrives, so a row that comes in before its occurrence is due had nothing
to match. Kael: when an occurrence is posted, run the matcher against what's around it; and a
**Merge** bulk action that links the selection the way the matcher does, to fix any that still
slip through.

- **One primitive, `server/merge.ts`,** used by both. What a match leaves is one transaction a
  bank row holds, so a merge makes that: **the one that didn't come from an import stays** (a
  schedule's, a receipt's, one typed in: it says what the money was), and the others, staged
  from bank rows, are deleted, their rows now holding it as `matched`. Among imports alone (a
  bank that reported one charge twice), the confirmed one stays, else the earliest. More than
  one that didn't come from an import is refused: that's two entries, not a bank row and its
  transaction, so deleting the extra is the fix.
- **What stays takes the bank's amount and date.** The amount as confirming a match does (a
  blank split absorbs the difference); a two-split one's other side follows, and one with
  neither is refused. The date is the bank row's (the earliest, with several), since that's when
  the money moved: the occurrence's date was a guess. The matcher itself still leaves a matched
  transaction's date alone.
- **Confirmed if any of them was,** and the rows' matches with it: final when it's confirmed,
  proposed for review otherwise, as the matcher does.
- **Refused:** one going away that has attachments (deleting would lose them), and one kept
  with no split in a moved row's account. All or nothing, against the versions read (409).
- **The generator** (`stageOccurrences`) runs the matcher for each occurrence, as the incoming
  side, against the transactions staged from bank rows in its accounts within the window
  (`db.bankRows`), with its splits' tolerances; pairing is `assign`'s, closest first. Not ones
  another occurrence stands for, a paired transfer's (rows in two accounts), or ones with
  attachments. **An unconfirmed one is merged into the staged occurrence. A confirmed one stands
  for the occurrence as it is,** and nothing is staged: what a person confirmed (and how they
  categorized it) isn't replaced behind their back. A merge that fails leaves the two side by
  side, as before. Loans already did this their own way (`loan-payments.ts` fills in the bank's
  transaction with the payment's splits), and keep it.
- A new schedule starting in the past gets the same: its backfill takes in the bank's history
  instead of staging a second copy beside it.
- **Merge is a bulk action** (`op: "merge"`, two or more, asking first) and a tool
  (`write_merge_transactions`, review's skill), so Lu and the MCP server can fix one too.

### Transfers paired in review

A transfer between two of your accounts arrives twice: money out in one account's import, the
same money in through another's, a day or so later. Both would sit in review, uncategorized.

- **A pair** is two unconfirmed transactions staged by imports, in different asset or
  liability accounts (a card payment counts), one out and one in by the same amount, within 7
  days, each still uncategorized **or categorized as this very transfer** (its other side the
  other's account). History learns that the bank's side of a card payment goes to the card, so
  from the second month on that side arrives categorized; taking only uncategorized ones left
  every such payment in review twice, the card counted paid twice once both were confirmed
  (Kael's shared book, 2026-12). Categorized as anything else, it isn't a pair. The closest
  dates pair first; each pairs once.
- **Pairing makes them one:** the transfer (out of one, into the other, on the earlier date,
  still unconfirmed) replaces the two in one atomic ledger write. `app` keeps the two as they
  were (`transfer_pair`), and the import rows that held them now hold the transfer, so
  duplicates, matching and "Not at the bank" carry on unchanged.
- **Reject** (in review, and on the transaction's page) restores the two, with their rows
  pointing back, and remembers the pair so it isn't made again. **Confirming** is just
  confirming; the kept originals are forgotten on the next pass.
- **When:** after every import (a file, a bank's sync even with nothing new, a new link), over
  the whole book's review, so the second side pairs whenever it arrives.

### Reports (M12)

- **Two libraries of our own,** since nothing generic exists to adopt (Fava's, Paisa's and
  Actual's charts live inside those apps; fava-dashboards only inside Fava):
  - **`@luminous-money/ledger-graphs-api`**: plain TypeScript, no
    dependencies. Reports over a **posting stream** (`{transaction, date, flag, budgeted, payee,
narration, account, amount, currency}`, plus current balances and prices for net worth),
    returning plain JSON datasets. Roots are parameters; sums run in integer cents; simulations
    take a seed, so they're stable and testable.
  - **`@luminous-money/ledger-graphs-ui`**: React charts over those
    datasets, drawn with Apache ECharts (a peer dependency; only the line, bar and pie charts are
    bundled, SVG-rendered). The host passes a theme (ours reads the app's CSS variables, light
    or dark) and the charts describe themselves for screen readers.
  - Their home is the public [luminous-money/ledger-graphs](https://github.com/luminous-money/ledger-graphs)
    monorepo (ISC), published to npm by its CI with npm's trusted publishing; the app depends on
    the published versions.
- **`app` computes them** (`/books/:book/reports/*`): it reads the window each report needs from
  the ledger's `transactions/compact` (which says what's `budgeted`) and runs the library; the
  page passes "today". The PWA loads the charts lazily, so ECharts isn't in the first screen.
- **"Spent this month"** (home): expenses under the highest-level expense budgets (or all of
  them), what's excluded from budgets left out, against those budgets per month, and the 85th
  percentile of 2,000 simulated months, each day drawn from the same day of one of the last 12
  (so rent on the 1st stays on the 1st), exclusions included.
- **Reports page:** cash flow (6 months, this one so far), a breakdown of expenses or income
  (over any range of months, the last 6 through this one by default, at a depth, 6 slices and
  Other, drilling in), this month's
  largest expenses, and net worth (24 month ends backed out from today's balances, holdings at
  each month end's price; what has no price is named, not counted).
- **Cash flow is money in and out of the cashflow accounts** (Kael, 2026-12-04/05, case by case;
  `shared/cashflow.ts`), not income less expenses (which counted gross pay's deferrals,
  dividends and fees inside retirement, and missed money moved out). An asset or liability is a
  **cashflow account** (its money spendable: checking, savings, cards, the taxable brokerage, an
  HSA's cash) or not (a 401(k), an HSA's investments, the 529, escrow, what's owed you, a house,
  a car, loans but cards): set on the account's page (`cashflow:` on its `open`), its subtree
  too, the nearest setting winning; set nowhere, under `Assets:Bank`, `Assets:Cash` or
  `Liabilities:Credit-Cards` (the names the app suggests) or with a payment card. A
  transaction's flow is its change to the cashflow accounts, with its equity (an opening
  balance, a correction, `Equity:External` aren't flows); shares weigh their cost (the stream's
  `weight`), so buying them isn't a flow and a sale is its gain or loss, and a reinvested
  dividend in the brokerage is in. What follows, as Kael ruled it: net pay is in and gross pay's
  deductions aren't anything; spending from a cashflow account is out, a refund in; money into
  any other account is out (principal, escrow, the 529, a 401(k), a lamp bought for one of us),
  back is in (a withdrawal, sale proceeds, a repayment, a personal loan deposited); within
  another account nothing flows (a 401(k)'s dividends, gains and fees; escrow paying the tax;
  the 529 paying tuition; a car loan paying the dealer). So a car bought outright is out at
  once and a financed one as it's paid. With tags, the tagged splits outside the cashflow
  accounts. No lens and no funds: "Leave out what goals paid for" and Cash flow/Actual are the
  breakdown's (and the largest's), on its card. The chart is `ledger-graphs-ui`'s with In and
  Out (its labels are fixed there).
- **The breakdown as Cash flow or Actual** (Kael, 2026-12-05; it was Outflows/Expenses). **Cash
  flow** (the default) is the card above by category, so its In and Out add up to the card's:
  "where your liquid cash came from and went". **Actual** (`?lens=actual`) is the books as
  booked, plain double-entry income and expenses, the backstop to compare it with. Kael weighed
  that an HSA contribution reading as Out may look like spending, and took it: you asked for
  inflows and outflows, and that is one; Actual is there for income and expenses.
  - **Each transaction's flow** (the card's own `flowOf`, so they can't disagree) is shared over
    the splits outside the cashflow accounts on its side, in proportion, in cents
    (`flowShares`, shared/cashflow.ts): in, those money came out of; out, those it went into. So
    a paycheck's flow is its net pay, all its income's, and what gross pay paid straight for (a
    401(k), the HSA, premiums) isn't anything, as on the card (Kael's paycheck is one income
    split paying all of those). A receipt's charge is its items', a reward on it netted away. A
    refund is In, as "… refunds". With no split outside on its side (a sale's gain, unbooked),
    it's the cashflow account it came out of. A rule for the part of an income split that's
    "cashflow" (net pay plus premiums) was weighed and dropped: its premiums would count on both
    sides, so In and Out wouldn't be the card's.
  - **What counts as spending** (Loans) is named as its expense: a mortgage's principal and
    escrow, paid from checking, are Housing. Everything else outside is its own slice: money
    moved to the 529, a 401(k) from checking, an HSA, "To …"; back from one, "From …". The top
    level is a level under each root (`Expenses:Food`, `Assets:Investments`), drilling into any.
  - **In and Out:** the sides read In and Out under Cash flow (Income and Expenses under Actual),
    as they hold more than income and expenses. In the stream the graphs read, each share is
    under `In:` or `Out:` before its account; the report gives the accounts back as they are.
  - **Its transactions** are the shares themselves (`reports/breakdown/splits`), so the window
    agrees with the chart: a paycheck shows its net pay. The largest is the largest Out.
    Spending by fund still reads through the outflows lens, and "Leave out what goals paid for"
    takes the goals' part of a share that goes to an expense.
- **The breakdown as a donut or a bar a month** (Kael, 2026-11-23): the donut is a month's
  average over the breakdown's months ("per month"); the bars are each of those months as it was,
  stacked in the donut's colors with Other on top, and the list under them is the months summed,
  so nothing in the bars reads as an average. One dataset draws both: ledger-graphs' `breakdown`
  has each month's amounts beside its slices (`byMonth`) and its `BreakdownBarsChart` draws
  them, so the slices and their colors are the same in both and the list is the legend.
- **Its months are any range** (Kael, 2026-11-23, `v1.8.0`; ledger-graphs 1.0.0's `from` and
  `through`), not a choice of 3 to 12: a button reads the range ("Jun 2026 – Nov 2026", one month
  alone as "Nov 2026", "All time") and opens a year of months (any year, ‹ ›) with quick spans
  (This month, 3, 6 and 12 months, This year, All time). A first tap picks a month alone, a
  second the other end. By default the last 6 months through this one.
  - **It stops at today,** silently: a range into next year is kept as picked, in the button and
    the address, but a month ahead adds nothing, so it can't drag the average down. From is the
    1st of its month.
  - **Today's month counts as the part of it gone** in the average (on the 23rd of a 30-day
    month, 23/30 of a month), so the day-to-day spending so far isn't spread over a whole month.
    It overstates what's paid early in the month (rent on the 1st, divided by a few days' worth)
    until the month fills in; Kael would rather that than understate the many small things.
    A month alone isn't averaged: it's what it came to (so far).
  - **Tags aren't a special case** (Kael, 2026-11-23): a tag's breakdown averages like any other,
    the bars having each month's real amounts. With tags it starts on All time, as a past
    trip's tag would otherwise show nothing. The API keeps `total=true` (summed, not averaged)
    for the MCP: what a trip came to in all.
- **Tapping the bars** (Kael, 2026-11-23): over several months, a bar narrows the breakdown to
  its month, with no category picked; at one month, a tap on a category opens it, as the list
  does. Either chart opens a leaf too (its own transactions), as the list already did.
- **Its controls:** Expenses or Income across; the months beside Pie or Bars (icons, to leave
  the months room); then, drilled in, the trail back out. **No Level** (Kael, 2026-12-04, it
  was 1 to 4): the top level always, and drilling in is how deep.
  Where it is (`?side=`, `?of=`, `?from=`, `?through=`, `?chart=bars`) is in the address, so
  coming back from one of its transactions finds it where it was; a change of tags goes back to
  the default months.
- **The breakdown's transactions** (Kael, 2026-11-14): under the chart, a small window of its own
  lists everything under what's broken down (the root, or the account drilled into, and those
  under it), from the journal: newest first, paged as it scrolls. **Each row is a split, not a
  transaction** (Kael, 2026-11-23): its account under what's drilled into, its memo, its own
  amount (income as earned, positive), so a receipt's groceries read $30, not the receipt's
  $100, and a receipt split under two categories is two rows. Only splits with every tag
  chosen count. Read as outflows, the journal is lensed as the report is (its `lens=outflows`,
  the ledger's outflows lens over each page): Rent and mortgage shows the mortgage payment's
  share that counts there ("paid into Loans:Mortgage"), and the tax bill escrow paid isn't
  there again. **It's the breakdown's months** (Kael, 2026-12-04; until then it was everything,
  as an account's ledger is, and a past range's list didn't match its chart): the journal from
  the range's last day (`date`), its rows on or after the first day kept, and no older page
  asked for once one reaches before it (the journal has no lower bound to ask with).
- **A change to the breakdown says it's loading** (Kael, 2026-12-05: "there's no loader"): its
  months, lens, side or level keep the chart and its transactions on screen while the next
  arrive (the queries' placeholder data), dimmed, untappable and under a spinner
  (`components/Loading.tsx`'s `Updating`), after the same quarter-second as every loader, so a
  quick change doesn't flash it.
- **Leaving out of the breakdown** (Kael, 2026-12-15): Cmd- or Ctrl-click (a long press on a
  touch screen, which has neither) a category, in the chart or the list, to break the rest down
  without it and what's under it: the total and every share are the rest's, as if it weren't
  there. The same on a transaction in the window below leaves that transaction out; it stays
  listed, faded ("left out"), and a plain tap on it, or the same click again, brings it back,
  while a tap on one that isn't left out opens it as before. The window's rows are links, so
  the browser's own menu opens one in a new tab (the Cmd-click that would is taken). Other's
  Cmd-click leaves out what's in it; its plain tap shows 6 more categories, a page at a time to
  all of them. Above the chart, **Leave out** lists the level's every account with something in
  its months, left out or not, to tick (hidden until something's left out, or "Leave out…"
  opens it), and how many transactions, to bring back.
  - **A dropdown, not pills** (Kael, 2026-12-17): closed it says what's left out ("Left out:
    Insurance, Jewelry +1 · 1 transaction"); open, each transaction left out is a line
    (`2026-10-13 | Exteriors Web | $14,077.60`) that a tap brings back, then the level's
    accounts to tick. The transactions come first, being few and easy to lose below a long
    list of accounts. The line's amount is what the transaction would have added there (under
    the account open, in the months), from the server (`left_out` on `/reports/breakdown`), so
    it reads right whether or not the window below has loaded that transaction; one with
    nothing there says so.
  - **Each level keeps its own**, in the address, so a breakdown left out can be shared and a
    breadcrumb finds a level as it was: `breakdown[<level>][pg][size]`,
    `breakdown[<level>][exclude][accounts][]`, `breakdown[<level>][exclude][transactions][]`,
    a level being the account drilled into or, at the top, the side (`lib/breakdownLevels.ts`).
    Drilling into an account starts it afresh (Kael: "you're dropping to the next level"); the
    levels above keep theirs. Kael's `breakdown[pg][size]` is per level too, since a level's
    Other holds different accounts (calls made without asking).
  - **The server leaves them out** (`exclude`, `exclude_transaction`, repeated, on
    `/reports/breakdown`), before breaking down, and returns the level's accounts (`level`)
    from the stream as it was; `slices` goes past 12 for Other's paging. The window drops the
    splits of accounts left out (they're out of the chart), and fades the transactions.
  - **The charts' taps say which keys were held** (ledger-graphs 1.1.0): `onSelect(account,
{ keys })`, a new `onOther(accounts, { keys })`, and `keys.toggle` for Cmd or Ctrl; 1.2.0
    adds the long press (`keys.long`, 500 ms held still), since ECharts makes no click of a touch
    held past 300 ms. A Cmd-click on a bar's slice goes to the slice even where a tap narrows
    to the month. The list's rows take the same long press (`lib/longPress.ts`), and neither
    opens the device's own menu for a held touch.
  - **Not left out:** "(itself)", what's open: leaving it out would leave out the level.
- **A month chosen in cash flow** (Kael, 2026-12-17): tapping a month (its bars, its point or
  its name) chooses it: the other months dim, the four totals are its own (In, Out, Net, and
  **Average a day** in place of Average a month: the same figure a period down, a month so far
  over its days so far), and the breakdown is that month's, with its other choices back as they
  are at first (Out, Cash flow, goals counted, the top level, the donut, nothing left out); the
  tag filter stays, being the page's. Tapped again, or "All 6 months", all of them again.
  - **One state, the breakdown's months:** a month is chosen when the breakdown covers exactly
    one of cash flow's months, so the address says it already (`from=…&through=…`), and a
    breakdown narrowed to one month some other way (its bars, its months picker) shows in cash
    flow too. No `month` parameter of its own.
  - **No reload:** the cash flow report has every month's in and out already, so choosing one
    is immediate; only the breakdown reads again, kept on screen while it does, as before.
- **What's kept out of budgets can be left out** (Kael, 2026-11-14): Reports count it by default
  (`budget: FALSE`, a once-in-decades roof, is still spending), which made a category's average
  look wrong beside its budget. "Leave out what's excluded from budgets" (`?budgeted=only`, with
  the lens switch) drops those transactions from cash flow, the breakdown and its
  transactions (the journal's `budgeted` filter) and the largest, as budgets do. Net worth is
  balances, so it isn't affected. Reports' filters travel together as one `ReportReading`
  (tags, lens, budgeted) rather than one more argument each.
- **An account's "Typically"** (expense and income accounts): the median week, month and year
  (52 weeks, 12 months, up to 5 years) and what 85% of simulated ones stay under.
- **The journal** (`GET /books/{b}/journal`): every transaction, newest first, keyset-paged in
  SQL a page at a time (no running balance to accumulate), as account ledgers are. Home shows
  its first page in a window of its own; its title opens the Transactions page, paged and
  dated as an account's ledger is (one paging hook and its pieces, `components/Paged`).
- **A journal row's amount is what left where money is held** (`lib/journal.ts`'s `movement`;
  Kael, 2026-11-17): the outflow from the balance sheet's accounts (`Assets:`/`Liabilities:`),
  else what reached them, else (only categories) the larger of in and out; each account's
  splits are summed first, and from → to counts each account once. It was the larger of all
  money in and all money out, which counted a negative category with the charge: an itemized
  receipt with an `Income:Discounts` split (gift cards bought below their value) read as the
  charge plus the discount, and one with per-item coupons as the gross. No user setting: the
  roots already say which accounts hold money (a gift card is one, and buying it isn't
  spending). A paycheck now reads as what reached the bank, not its gross. An account's
  ledger was already right: its amount is that account's change.

### What reports read, kept per book version (2026-12-15)

Kael: "all graphs, including reports and also the homepage graph … are very sluggish. Please
identify indexes or SQL query optimizations that can improve responsiveness without changing the
results." Measured on a copy of the live book in a local stack (kept only in `/tmp` and a
throwaway volume, then deleted), and against the live instance read-only:

- **The SQL wasn't the slow part, and no index would help:** every query on the reports' path
  already searches an index (`directive_live` for the window, the posting and split-tag primary
  keys), and the posting stream's query took 7 ms of `compact`'s ~100 ms on the live book; the
  split-tag subqueries were 1 ms of it. What took the time was Python: working out what funds
  make of each transaction (`fundbook.flows`, ~50%) and copying models (~20%).
- **Emmer is a Raspberry Pi 4,** about 15 to 20 times slower at this than a laptop: the same
  book's reports took 80 to 400 ms locally and 1.5 to 3.5 s live. So every millisecond here is
  15 there.
- **`compact` keeps what funds and the lens make of each transaction, per book version**
  (`service._COMPACT`, keyed on the book's latest change, as the funds' own `fundbook.loaded`
  already is): a transaction reads the same whatever window asked for it, so a report's next
  window, or the next report, reads only the SQL and builds only what's new. Every write goes
  through the change log, so a changed book always reads afresh (the version is read before the
  rows: a write between leaves the memo older than its rows, never newer).
- **The account tree likewise** (`chart._TREES`, per version and day): net worth and the funds
  listing (which the home graph and the breakdown ask for its kinds) each read it.
- **Net worth reads every commodity's prices in one call** (`GET /prices` without `commodity`:
  each one's latest 400, as one by one): it was one request per commodity, 47 on the live
  book, which contended for the one ledger process (180 ms here at once; seconds on the Pi).
- **Results don't change:** `test_report_reads.py` checks `compact` in every window, with tags
  and the lens, kept and fresh, and after writes; the tree, kept and fresh, after a price; and
  every commodity's prices against each one's.
- **Measured on the live book's copy** (warm, here; the Pi about 15 times these): home's
  spending 190 → 60 ms, cash flow 100 → 35, the breakdown 90–180 → 50–60, its transactions
  100–140 → 45–60, net worth 230–400 → 65–105, `compact` 60–120 → 20. The first read after a
  write still reads the whole window.

### Sharing books (M13)

- **One owner, any number of members,** each with a role: **read** (sees everything), **write**
  (changes the contents), **manage** (and who has it, its name and settings); the owner alone
  deletes it. Members' stars stay their own.
- **Membership is the ledger's** (`book_member`), since it's where every read and write is
  checked: reading (GET) needs read, anything else write, members and the name manage, deleting
  the owner. A non-member gets 404 (as if there were no such book), a member without the role 403. `Book` carries the caller's `role`, and the book list has shared books too. (A restored
  backup is the books' text, without members.)
- **`app` checks the same** before its own writes (one middleware: anything but a read needs
  write; members and invitations check their own), so its routes can't do what the ledger would
  refuse.
- **Invitations are links for one person** (`book_invite` in `app`: a token's hash, a role, who
  invited, the email it's for, an optional name, 3 days, used once, revocable). Only the account
  with that email can accept one (until emails are verified, the one it was made with). Accepting one adds the caller **acting as the
  inviter**, so the ledger checks the inviter still manages the book. No email is sent: the link
  is copied or shared (the phone's share sheet). An invitation opens even for someone with no
  book yet.
- **Names:** auth's forwardAuth check passes on `X-User-Name` and `X-User-Email` (URI-encoded)
  beside `X-User-Id`; `app` remembers each user's (`user_profile`) for members' lists.
- **Leaving or being removed:** what acted as them in the book (schedules, the price run) acts as
  the owner from then on. What they shared with it goes ("Shared connections", below): their
  bank connections, with every link on them; links they made on someone else's connection act
  as that connection's owner. Their AI key and Amazon sign-in stop being used there.
- **Read only in the PWA:** a notice under the masthead, and the main write entry points hidden
  (importing, adding transactions or accounts, the ledger's actions, budgets' editing); anything
  else is refused by the server, saying why.

### Shared connections (2026-11-24)

Kael started a second book ("Personal") fed by the household's SimpleFIN connection, and asked
for it to work "even when [one deployment serving one household] is not the case". [The
plan](milestones/shared-connections/PLAN.md) has his brief and the calls made without asking.

- **A connection, key or sign-in is a person's; sharing puts it in a book.** One shape in all
  three services, each keeping its own secrets (`app` SimpleFIN's, `ai` AI keys, `shops`
  Amazon's): its owner alone changes or deletes it, and it goes into books they're a member of.
  What's the book's (links, the AI's settings, Amazon's cards and accounts, what was read)
  stays the book's. _Why:_ one bank login, one Anthropic account or one Amazon account usually
  serves more than one book, and its owner, not the book, is who pays for it and can revoke it.
- **Bank feeds: a share is all its accounts, new ones too, or those chosen** (Kael: "an explicit
  'all accounts' option [that] includes any future accounts"). A book sees only what's shared
  with it, and only shared accounts can be linked, the owner's too: sharing is what puts an
  account in a book. Its owner shares; any writer of the book links, unlinks, chooses dividends,
  reads again and syncs (Kael agreed: Sync now spends the owner's requests, and syncs it
  everywhere).
- **A bank account still links into one book.** Shared with two, it's linked in one and the other
  says where: importing one account into two books would bring everything twice.
- **Unsharing what's linked is refused** ("unlink it first"), rather than unlinking it: nothing
  stops syncing as a side effect of a sharing change.
- **A bank's problems go where they're about** (`errorsIn`): one naming an account, to the books
  it's shared with; one about the connection (the Bridge's plain strings, which name banks in
  words), to books it's shared with all its accounts, and to its owner wherever it's shared.
  _Why:_ until this, a connection's problems went to every writer of every book linked to it,
  so a personal bank's would have shown in the other person's bell.
- **A new account under all its accounts is announced** ("New at SimpleFIN: …", dismissable),
  in each book shared that way, until it's linked: not linked by itself, since a link needs an
  account in the book and a way to start.
- **Existing connections were shared with the books they were linked in, only the linked
  accounts** (app migration 27): what those books already showed anyone but the owner.
- **AI: a book uses one key, chosen by a manager from their own** (or pasted, becoming theirs);
  others see whose ("Kael's key, …abcd"), never which. Its owner can always take it out, and
  it isn't used once they've left the book (checked whenever the book's AI is read or used).
- **Amazon: a book uses one sign-in, chosen by a manager from their own,** with Amazon's
  session (`/data/shops/amazon/logins/<id>/`); only its owner sees its email. Each book syncs
  on its own, one at a time per sign-in (one session), and keeps its own cards: Kael's personal
  cards included in Personal, excluded from the household's. A charge with no card (points, a
  gift card) goes to every book using the sign-in (Kael: deleted where it doesn't belong).
- **Keys and sign-ins from before became their book owner's** the first time the owner's
  request reached `ai` or `shops`: neither recorded who set them, and only the ledger knows a
  book's owner. Until then they worked as before; the old columns go once Emmer's are taken
  (M99).
- **Deleting an account** forgets its connections, keys and sign-ins: `app`'s `DELETE /me` tells
  `ai` and `shops` too, as far as they can be reached.

### Reconciliation (M14)

- **Kept as Beancount,** so exports carry it: the statement as `custom "statement" <account>
<balance>` dated its day (`source: "bank"` for an automatic one), and `reconciled: <statement
date>` on each posting it covers. On the posting, not the transaction: a transfer's two sides
  reconcile with two different statements. `posting.reconciled` (ledger migration 9) is the
  mark's derived column, for SQL.
- **A statement holds by marks, not dates** (as GnuCash and QuickBooks do it): the postings
  reconciled with it and the statements before it add up to its balance. Not a `balance`
  assertion, which checks everything _dated_ up to a day: a transfer two banks date apart, with
  statements that don't line up, can't satisfy both sides' that way; moving its date breaks one
  side, and splitting it through an in-transit account was turned down as clutter. So nothing's
  date moves, a transaction not on a statement stays outstanding, and Beancount carries
  statements without checking them (the ledger does). Balance assertions from imported books
  are still checked by date.
- **The starting balance is what's reconciled so far** (the sum of reconciled postings), not
  the last statement's figure: the two agree until an edit breaks one, and then the next
  reconciliation still starts from the truth while the account says it's off.
- **Finish only when it balances** (the ledger refuses anything else, 422); "Save for later"
  keeps a draft in `app` (`reconcile_draft`, one per account, shared by the book's members,
  versioned), since a draft isn't the books' business until it's finished.
- **Marks belong to reconciliations:** edits through the JSON API keep a posting's mark while it
  stays in the same account, and new transactions arrive without one; only reconciling and undo
  change them. (Text imports and restores keep what the text says.)
- **What starts ticked** is `app`'s to say: what was imported into the account (a file or the
  bank: import rows hold them) and the opening balance (it came from a statement). Reconciling
  confirms the unconfirmed ones ticked.
- **Divided accounts** (gone with Budgets and goals, 2026-11-30): an asset or liability node
  could be one real account (`divided: TRUE` on its `open`), its sub-accounts dividing what's in
  it. It's reconciled as one (its statements
  count the whole subtree's marks), transfers between its parts reconcile themselves, and
  its parts can't be reconciled, linked to a bank or divided themselves. Named for what it is,
  not for reconciling: M15 links one to a bank. `shared/divided.ts` says what follows, for the
  server and the PWA; the ledger enforces it.
- **A divided account's main part** (M15, `main-part:` on its `open`) is where what comes in
  lands: a bank link's transactions and a file's rows stage there (a rule may land them in
  another part: `category_rule.part`), while the whole stays the account for everything else
  (the link, import batches and duplicates, the matcher's candidates from all its parts, not at
  the bank, reconciling). It can't be deleted or archived until another part is main; renames
  rewrite it. A transaction's part is just its posting's account, so moving one between parts
  changes nothing else.
- **Dividing an account you have** keeps its name: the leaf's `open` becomes the divided node's,
  everything that was its own (transactions with their marks, opening balance, settings) moves
  to the main part, and its statements and budgets stay with the whole, the real account. So
  what `app` keeps by name stays put (links, stars, profiles, batches, rules' conditions, a
  reconciliation in progress), and only what posts to it follows to the main part: schedules'
  templates, rules' categories, open proposals (`db.divideAccount`). The other parts get their
  amounts by one transfer. Undividing waits.
- **Bank-fed accounts** are compared with the bank's day-end balance the day before its balance
  date (so a late posting that day can't break it), backed out from the reported balance and
  the mirror, with where they diverged. After each sync, one that agrees, with everything
  through then confirmed and nothing in progress, is reconciled automatically; an automatic
  reconciliation replaces the latest if that was automatic too and in the same month, so
  there's one a month rather than one a day.
- **Ledgers filter by reconciliation** on the server (`reconciled=`), so pages stay full and
  running balances stay the account's. In the journal a transaction is reconciled when its
  asset and liability postings all are. Select all selects what's shown.
- **Imported files with a balance column** keep their last balance (`import_batch.end_date`,
  `end_balance`), checked against the books at import and offered as Reconcile's prefill. The
  running balance says which way a file runs on a single day, and whether a card's balance is
  shown owed or as stored.

### Attachments (M16)

- **Files belong with the transactions they're about,** so the ledger keeps them: an
  `attachment` row (book, transaction, filename, content type, size, SHA-256; ledger migration 10) and the bytes on the data volume (`attachments/<book>/<id>`). Deleting the transaction or
  its book deletes them. A transaction says how many it has (`attachments`).
- **The body is the file** (`POST …/transactions/{t}/attachments?filename=`, its
  `Content-Type` the type), not multipart: one file per request, and the ledger stays free of
  form parsing. 5 MB each (413 above).
- **The server keeps images as every browser shows them, so no client has to:** the PWA
  attaches through `app` (`POST /api/app/v1/books/{b}/transactions/{t}/attachments`, the same
  shape), which, like a receipt, goes through `normalized` (`server/images.ts`) first. An
  iPhone's HEIC (known by its bytes: browsers often give it no type) or any image that isn't
  JPEG, PNG, WebP or GIF becomes a JPEG at most 4,000 px a side (the camera's High photo
  size), and so does one over 5 MB, stepping down to 3,000 then 2,000 px until it's under 5 MB
  (2,000 before 2026-12-21); anything else is kept as it is. HEIC is decoded by libheif in WASM (`heic-decode`), since
  sharp's own build has no HEVC; sharp does the rest. Uploads may be 25 MB before that. The PWA
  still shrinks a big JPEG, PNG or WebP before sending it, only to send less.
- **Only images and PDFs open in the browser; anything else is downloaded** (scale readiness,
  S1, 2026-11-18). A file's type is whatever its uploader said, and it's served from the app's
  own origin, so an HTML file shown in place would run as the app for whoever opened it (a
  shared book's other members, say): stored XSS. The ledger (`file_headers` in `api.py`) shows
  in place only JPEG, PNG, GIF, WebP, AVIF and PDF (not SVG, which can hold scripts), sends
  everything with `nosniff` so the browser never guesses a type, and sandboxes every file but a
  PDF (`Content-Security-Policy: sandbox`; Chrome won't show a PDF under it). Any file is still
  accepted: refusing types would only move the problem to the next one nobody thought of. The
  type is kept lowercased. Serving files from another origin would be stronger, and comes with
  object storage (scale readiness, P6).
- **Exports and backups don't carry them yet:** they're Beancount text. Noted for later.

### Receipts and AI (M16)

- **One `ai` service owns everything AI** (`/api/ai/v1`, TypeScript): people's keys, each
  book's AI settings and the key it uses ("Shared connections"), the providers, and two narrow
  operations `app` composes. Nothing else
  talks to a model, so M19's AI categorization lands in the same place, with the same key and
  guidance.
- **Two operations that share no context** (Unix-style: small, composed):
  - **extract** (`claude-sonnet-5`): one file of a batch at a time (2026-12-18), the receipts
    it begins or carries on, each one's facts: payee, date, the total with the receipt's words
    for it, refund or not, every payment (card brand and last four, and its amount), and the
    lines that make up the total (tax, tip, fees and discounts are lines like the rest;
    subtotals aren't). It knows nothing of the book, and isn't told what the person said. The
    images go only to the cheaper model.
  - **categorize** (`claude-opus-5`): where transactions' unconfirmed splits belong, from the
    chart, the history and the book's guidance; text only, the chart cached in the system
    prompt. Told what the person said, it may remake a transaction instead.
    Each is tested and tuned on its own.
- **Reading runs in the background** (2026-11-02): the two calls take a minute or more (76
  seconds on Emmer, where nginx gave up at 60 and the PWA showed a bare 504). Read receipt
  sends `Prefer: respond-async`; `app` answers 202 with a job (`server/jobs.ts`, in
  memory, an hour after it finishes) and the PWA asks after it every 1.5 seconds, showing its
  step ("Reading the receipt…", "Finding where it belongs…", "Saving it…"), riding out a
  minute of blips. Without the header the request waits, as before (scripts, the API suite).
  Capture doesn't use a job: its batches go through the receipt queue (below).
  When the outcome can't be known (a 504, a lost connection, a restart that lost the job), the
  error says it may have finished and where to look. Failed responses whose body doesn't say
  why are put in words by `statusMessage` (`web/lib/format.ts`), and an unreachable server is
  "Couldn't reach the server" rather than "Failed to fetch".
- **The total is where the prompt invests most:** the whole receipt's, every payment together,
  with the usual traps spelled out (a signed slip's handwritten tip, savings lines, cash and
  change, holds, returns); the answer quotes where it read it; and if a receipt's lines don't
  sum to it, the service tells the model so once, in the same conversation, before reporting
  by how much it's off.
- **It answers; it doesn't write books.** `app` puts the transaction together and stages it, as
  it stages imports, so staged transactions keep one writer and the AI service needs no write
  access to the ledger. Roles come from the ledger: read sees the settings, manage changes them,
  write uses the operations.
- **Its health is how the rest knows it's there:** the PWA offers AI (the masthead's camera)
  only when `GET /api/ai/v1/health` answers and the book is **ready** (enabled, a provider, and
  a credential). With the service down, nothing AI shows and the rest is unchanged.
- **Credentials are sealed** with `AI_ENCRYPTION_KEY` (the sealer SimpleFIN uses, now in
  `@luminous-money/db`) and never sent back: the settings say only that one is set, whose it
  is, and its last four characters. Claude takes an API key (it has no OAuth for third-party
  apps). A key is a person's, put in books ("Shared connections").
- **The paying account is matched, not guessed:** asset and liability accounts list their
  **payment cards** (brand optional, last four; on the `open`, so exports keep them; a card is
  one account's), and the receipt's card names the account; else (a lone payment) the page it
  was captured from; else `Assets:Unknown`, a system account review asks to replace ("Paid from") before it can be
  confirmed (a paying side on an expense account would be a transaction between two categories,
  which the bank's copy could never match). A divided account takes it in its main part.
- **Without AI, a capture still makes something:** with the book's AI not set up, each file is
  a transaction of its own (a zero total), attached, with `receipt-note:` saying why and what
  the person said (shown on its review card and its page); so is a file the reader found no
  receipt in. With AI, a failure stops the batch instead, kept to try again (the receipt
  queue, below). Staged unconfirmed with
  `source: "receipt"`, it never confirms itself, and the matcher finds it when the bank's copy
  arrives.
- **A receipt for a purchase already here is read into it, not made again** (Kael,
  2026-10-24). Each payment is matched on its own (2026-12-18: a bank's transaction is only
  ever one payment of what may be a bigger transaction): the matcher looks at that payment's
  account's transactions within its window (5 days either side of the receipt's date). The match must be clear: exactly the receipt's
  amount, a purchase or refund (no other asset or liability in it, nothing at a cost or price),
  no receipt read into it yet (`receipt-read:`, or made from one), and the one candidate or the
  closest in date. Otherwise it's a new transaction, as before. The bank's copy keeps its date,
  its payee (unless one was typed) and its paying posting, with that posting's part and
  reconciliation mark. Its other side becomes the receipt's splits when it's itemized or still
  uncategorized; a categorized one keeps its category (a lone payment, not itemized, nothing
  said: it isn't asked about). Either way it goes back to review (`!`): a confirmed
  transaction is unconfirmed, and its note says so. A split tender whose payments each have a
  bank copy here is read into the first, and the others are merged into it as Merge does: each
  keeps its own payment posting, and the rows that held them hold it. The other way round, a
  bank row coming after the receipt matches it by its own account's part, so each card's row
  finds the same transaction.
- **Reading a receipt into a transaction** is the same with the transaction given (its page:
  **Read receipt** on a photo or PDF it holds, with the book's AI set up; or `POST
…/transactions/{t}/receipt` with a new `file`). Its amount is the total ("the transaction's
  amount was kept"), so what the lines don't cover (a tip written on the slip) is a split of
  its own. Its paying posting is the one on the receipt's card's account, else its first asset
  or liability; a transaction with none can't take a receipt.
- **Providers are a small interface** (`extract`, `categorize`, or `ReadFailed`): `claude` (the
  official SDK, structured output against JSON Schemas checked again with zod;
  `AI_CLAUDE_EXTRACT_MODEL` and `AI_CLAUDE_CATEGORIZE_MODEL` override the models; the server-side
  fallback on a refusal for the models that have one) and `fake` (deterministic, for test
  stacks: `AI_PROVIDERS` lists what a stack offers).
- **Review takes one item** (`?only=<id>&back=…`), so a capture lands on its transaction and
  confirming or skipping it returns to where the capture started.
- **A new receipt's card is a form: Cancel, Save, Confirm** (Kael, 2026-11-25). Confirming is
  still the primary action, but not every receipt is ready to confirm, so Save keeps it
  unconfirmed (it's in review later) and Cancel, in the card's left corner, deletes it and its
  receipt after asking. It's a transaction made from a receipt (`source: receipt`), wherever
  it's reviewed (since 2026-12-18; before, only the one capture opened): one read into the
  bank's copy keeps Skip, since cancelling would delete the bank's transaction.
- **Shared to the installed app, photos are receipts** (Kael, 2026-11-25: take it with the
  phone's camera, then Share; several at once since 2026-12-18). The manifest's `share_target`
  posts the files to `/ui/share-receipt`. The service worker answers that
  (`public/share-target.js`, loaded with Workbox's `importScripts` ahead of its routes), keeps
  them in a cache of their own, in order, and opens `/ui/receipt?shared=1`. That goes to
  Capture receipt in the book you'd start in (or the first you can change), with the files in
  its strip and a Book choice, since a household's receipt could go in either book. The files
  stay until they're sent, so changing books keeps them; the next share replaces them. Done in
  the browser, not by the server: the post comes from the operating system, and the person
  still chooses the book and says what they like about them.
  A share that reaches the server (no service worker yet) opens Capture receipt, which says the
  file didn't arrive.
  - **Only on Android, and only installed from Chrome, Edge or Samsung Internet.** Those install
    a WebAPK, which is what registers the share target. Brave and Firefox only add a home-screen
    shortcut, and Safari has no share target, so iPhones can't. An installed app picks the
    manifest up when Chrome updates its WebAPK (within a day or so), or at once if reinstalled.
- **A photo is the camera's most, up to the photo size chosen in the camera** (Kael,
  2026-12-21: "the resolution is super low… give the user some say"). Asked for nothing,
  `getUserMedia` gives a camera's 640×480 video, and a photo was a frame of that, so the 2,000 px
  limit never mattered. The camera (`Camera.tsx`) now asks for 4096×3072 ("ideal", so it gets
  the camera's most), takes a still with `ImageCapture.takePhoto()` where there is one (Chrome
  on Android: the sensor's photo, not a video frame), else a frame, and shrinks it to the
  **Photo size** chosen over the live view: High (4,000 px a side, the default) or Standard
  (2,000). It's on the camera rather than in settings so it's there when a receipt's hard to
  read, and it's kept per device (`localStorage`), since it's about that phone's camera and
  its connection. A photo's JPEG quality steps down (0.88 to 0.6) to stay under what an
  attachment may be; an upload the PWA shrinks follows the same size.
- **Capture is a batch with a prompt, and it doesn't wait** (Kael, 2026-12-18). The camera stays
  live; each shot (or file uploaded) joins a numbered strip, in order, so the prompt can say
  "the 4th"; a tap shows one full size, × (top left) to go back, the red trash (top right) to
  take it out. The form's inputs (Paid from, Itemize, total, date, payee, note) gave way to
  one optional prompt for the whole batch, for the categorizer: what's typed is said the way a
  person says it ("split between our Fidelity Visa and Jess's card; the cheese and wine were
  hers"), not as fields. Itemizing is the book's setting. The page's account still goes along,
  unseen, as a lone payment's account when its card names none. At most 10 files and 18 MB
  kept a batch; each file is checked before the answer, so what can be fixed is said while the
  person's there. Then it's 202 and back where they came from, with a toast saying the
  receipts are being read and will be in Review.
- **The receipt queue: kept until made, all or nothing, picking up where it stopped** (Kael,
  2026-12-18: "I often snap a picture of the receipt then throw it away"). Every batch is kept
  (`receipt_batch`, its files in `receipt_batch_file`) until its transactions are written and
  attached, then it goes; nobody sees the queue otherwise (`server/receipt-queue.ts`). Its
  files are read in order, each answer kept as it comes; only once every file is read (a batch
  may be related photos) is anything categorized, and everything is written in one change, then
  each transaction's files attached, each counted. A failure anywhere (a file the AI couldn't
  read, categorizing that failed, the ledger) stops the batch; it's tried again once at once,
  from where it stopped, then waits, `failed`, in its sender's bell (`receipt-failed`, not
  dismissable) with **Try again** (from where it stopped: a 10-file batch that failed on the 6th
  reads from the 6th) and **Discard** (asked first; its files go). A batch a restart cut off
  carries on when the app starts. Without `Prefer: respond-async` the request waits for the
  batch (Lu, scripts), and a failure is 502 with the batch's ID.
- **The reader finds every receipt, a file at a time in one conversation** (2026-12-18): one
  photo may hold several (each reported on its own), and one receipt may carry on from an
  earlier file (a long receipt, an invoice's second page): each file is read in the
  conversation of the ones before it and what each said, so it can add to a receipt already
  reported (`continues`, by its number), giving the whole receipt as now known. The
  conversation so far is cached, so each step reads it from there. A file with none in it has
  none. Each receipt is its own transaction, with the files it's in attached (a photo of three
  receipts is attached to all three); everything is categorized in one request.
- **Split tender is the payments; the categorizer does the rest** (Kael, 2026-12-18: the reader
  "should be prepared to say the payment comes from two different sources"; before, the total
  was "the amount charged to one card"). The reader reports every payment with its amount; the
  draft has a posting for each, on the account holding its card, else `Assets:Unknown` (chosen
  in review), each with its card as its memo, and the categorizer sees them all. Nothing here
  works out what a split meant: a partner's card stays on `Assets:Unknown` unless the person
  says otherwise, and what they say ("the cheese and wine were on her card, ignore that part")
  is the categorizer's to act on. Payments that don't each say how much are one posting of the
  whole, and the note says so.
- **What the person said beats history, and can remake a transaction** (2026-12-18): each
  transaction carries the prompt (`instructions`) and which of the batch it is (`from`:
  "receipt 2 of 3, from file 4 of 5"), the model is told to follow it over history and the
  reference, and with a prompt the AI goes first in the chain, so a rule or a payee's history
  can't settle a split before it's heard. When what was said changes what the transaction is
  (part left out, a payment someone else's, one receipt made two), it answers with the
  transactions to make instead (`transactions`: every posting, balancing), checked like any
  proposal (open accounts, the transaction's currency, only with instructions) and winning over
  any placing of its splits.

### Shops: reading Amazon (the Amazon orders spike, 2026-11-06)

[The plan](milestones/.archived/amazon-orders/PLAN.md) has Kael's brief and answers; the service is
`services/shops` (its README has the routes).

- **A service of its own, in Python** (`shops`, `/api/shops/v1`), mirroring `ai`: it owns
  people's Amazon sign-ins and their secrets ("Shared connections"), each book's Amazon
  connection, and narrow operations other services can compose.
  Python because [amazon-orders](https://github.com/alexdlaird/amazon-orders) is: Amazon has no
  API for a shopper's orders, and that library keeps up with Amazon's pages, its sign-in, its
  two-step codes and its bot checks, validated nightly. Porting it would be owning all of that.
- **The server logs in as the sign-in's owner** (Kael's choice, knowing it's against Amazon's
  conditions of use and can break when Amazon changes): the email, the password and the
  authenticator app's setup key (so it makes its own codes), sealed with
  `SHOPS_ENCRYPTION_KEY`, else `AI_ENCRYPTION_KEY` (every deployment has it, and backups and
  restores carry it with the data). Amazon's session is kept between syncs, so most don't sign
  in at all.
- **It signs in in a browser, as a person would** (2026-11-07, after two tries on Emmer): a
  full Chromium in its new headless mode, with an ordinary user agent and without the
  automation flag, answers each sign-in page (the email, the password, a code from the setup
  key, "remember this device") and hands its cookies to amazon-orders, which reads the pages.
  amazon-orders' own way (requests and forms, and Playwright's headless shell for a challenge)
  met Amazon's bot check from Emmer every time, on the home page and then the sign-in, and its
  browser never cleared it; probed without an account, the headless shell never got a page,
  while the full Chromium got Amazon's sign-in at once. Two more things it learned there:
  Amazon's own script holds the password form back in a headless browser (its passkey code
  fails), so a form nothing was sent for in 20 seconds is sent as a plain form, which is what
  amazon-orders posts anyway; and an email or password is never sent twice (a page asking
  again with an error ends the sign-in with Amazon's words, one without waits, then stops).
  Image captchas, codes Amazon sends by email or text, and approvals stop the sync, saying what
  Amazon asked (status `login`); a sign-up page (an email Amazon doesn't know) is never filled
  in. The page a sign-in stopped on is kept beside the session (`output/signin-failed.png` and
  `.html`), on the server only. It makes the image large (about 1.6 GB).
- **Amazon's "I am human" checkpoint is ticked:** right after signing in, Amazon put a "Check
  the box to continue" page in front of every page of the account (a hidden token and a
  checkbox). The browser ticks it while signing in, and the reading session submits its form
  and asks again whenever it shows up later; if it comes straight back, the sync stops.
- **A sync runs in the background** (Emmer's nginx gives up at 60 seconds), one per book, and
  says its step; its outcome is the connection's status (`ok`, `login`, `failed`), which isn't
  an edit, so it doesn't move the settings' version.
- **It reads gently:** Amazon's Transactions page back to `sync_from` on the first sweep, after
  that only two weeks before the last sync (`BACK_READ_DAYS`; Kael, 2026-12-21: "the daily sweep
  should only go back two weeks"; before: "it's not the end of the world if we miss one or two
  Amazon orders"), then the orders behind new charges (and the last 14 days' again), one at a
  time, a second apart. From the last sync rather than today, so days without one aren't lost.
  Only a new sign-in or a changed `sync_from` is a first sweep again (`read_back_to` cleared);
  including or excluding a card isn't (Kael, same day: one reached back months on 2026-12-18),
  so a newly included card's charges come from two weeks back.
- **A bot check on a page read after signing in is an error that says so,** rather than a page
  read as having no charges.
- **A charge is the book's by its card** (Kael, 2026-11-07): only the cards included (every
  card, if none is), never one excluded; one paid with no card (a gift card or points) is
  always kept. A sync reads every charge (the Transactions page is cheap), keeps the book's,
  reads only their orders, and forgets what's no longer the book's, so another card's orders
  aren't kept where the book's members could see them.
- **A new card is said, not guessed at** (Kael, 2026-12-18): with some cards included, a card
  Amazon shows that's neither included nor excluded (a replacement card, say) has its charges
  left out, which only the sync's status said in passing ("3 on other cards left out"). The bell
  says it now (`shop-card`), until the card's included or excluded; the Amazon page marks it
  "left out". It's worked out from the connection each time (its cards, each with when a sync
  first saw it, and its lists), like Amazon wanting a person to log in, so it needs no state of
  its own. Not the card's account chosen by itself from the bank's charges (Kael: "that seems
  like a lot"): including it, and adding it to the card account it's paid from, are the
  person's.
- **A charge Amazon dates anew is the same charge** (2026-11-21): Amazon has no ID for a
  charge, so its ID is its date, amount, card and order; and a charge read the day Amazon makes
  it is dated a day later from the next sync on (four of Kael's in two weeks). Each read as a new
  charge of the same order, so the book got a second transaction (its lines "Part of …", the
  order seeming charged twice) and the bank's one row had two to choose from. Now a kept charge
  the sync should have listed (dated after where it read back to) and didn't is the listed one
  of the same order, amount and card nearest it, within 3 days (`amazon.redated`): it keeps the
  ID it was kept under and takes the new date. One kept under both dates already is folded into
  the first the same way. Recognized at the source, not in the book: once two transactions
  exist, nothing tells a re-dated charge from an order really charged twice, which is itemized
  per shipment as before (`shops.lines`), one transaction per charge, each matched to its bank
  row. **At the edge of the read** (2026-12-04, two more of Kael's, and two earlier the same
  way): a charge dated anew keeps its first date's ID with its new date, so the day a sync reads
  back exactly to that date, Amazon listed it under the new date's ID, and the kept one, not after
  where the read starts, wasn't looked for. Now one kept on or before that day is the listed one
  only on its very date (same order, amount and card): nearby isn't enough there, since it may
  not have been read at all. A charge has no ID of Amazon's to keep instead (Kael asked about an
  invoice ID): an order can be charged several times, per shipment.
- **After each sync, it hands the book its charges** (`POST /api/app/v1/books/{book}/orders`,
  as whoever synced; `APP_URL`), each with its lines (`shops.lines`): what `app` takes from any
  shop. A failed hand-over is said in the status and tried again by the next sync. They're all
  it keeps (`all_of: "amazon"`), so the book forgets a charge `shops` no longer has (one folded
  into another, or no longer the book's by its card); its transaction stays, as the book's.

### Shops' orders in the book (Amazon orders, steps 2 and 3, 2026-11-07)

[The plan](milestones/.archived/amazon-orders/PLAN.md) has Kael's answers. `app` knows nothing of Amazon's
pages: a shop's reader hands it charges (`shared/orders.ts`), and `server/orders/` does the rest.

- **A charge is a receipt** (Kael: "look at these Amazon charges as simple receipts"): paid from
  the account holding its card (`paidWith`, by its last four); **always itemized**, even into a
  transaction already categorized (the point of reading Amazon), and back in review; read into
  the bank's copy when it's here (`matching`, as a receipt's: exactly its amount, within the
  window, nothing read into it yet, a clear match), else **made as its own** (`source: "order"`),
  which the bank's copy is matched to when it comes in, as a receipt's is. Its marks:
  `order:` (the shop and order numbers), `order-url:`, `order-read:`, `order-note:`. A
  transaction with an order read into it isn't matched by another charge, nor a receipt. Its
  card in review and its page say its order, linked to the shop's page for it (`OrderNote`,
  Kael, 2026-12-21; only an `https:` link).
- **One with no account holding its card waits** (it's likely a card that isn't this book's),
  shown on the shop's page with why; it's tried again whenever the shop sends charges and after
  each bank feed sync (`synced`), and can be read into a transaction by hand
  (`POST …/orders/{shop}/{id}/assign`). One paid with no card waits too.
- **Lines are the reader's to make** (`shops.lines`), each `{text, amount, account?}`, summing
  to what the card paid (`app` refuses ones that don't): items at their price less their share
  of the order's discounts (in proportion to price, cents to the largest), then shipping, gift
  wrap and tax as lines of their own, then a gift card or rewards points as negative lines from
  their accounts (the shop's settings; `Income:Uncategorized` by default), opened if they
  aren't yet. Items are placed by the categorize chain (item history first, so what's been
  bought before goes where it went, the book's AI last); a line with an account isn't.
- **Amazon charges per shipment** without saying which items: an order charged once is all of
  it; one charged in parts is matched to its shipments by their sums (the order's total shared
  by each shipment's items; the best fit within 5%, clearly better than the next), each charge
  its shipments' items and its share of the rest, the difference in its tax line; when it
  can't tell, the charge is one line naming the order's items.
- **A refund names only its order** (Kael asked whether it could name its items): it's the
  order's only item; else the only item in a shipment Amazon marks returned or refunded; else
  the one set of items (the marked shipments' first) whose share of the order is the refund.
  Each item's line is its price less its discounts (scaled down for a partial refund), the rest
  tax, negative; its memo is the item's title, so item history credits where the purchase went.
  Otherwise it's one line naming the order's items. On Kael's 112
  charges: 86 itemized, 18 refunds and 6 parts of unclear orders a line each, 2 with no order
  (before refunds were matched to their items).
- **The same charge again changes nothing** once read (keyed by the book, shop and its ID); one
  still waiting takes what's new (its order may have been read since). The exceptions are a line
  newly marked HSA or FSA eligible and an order's invoice newly kept ("Where tags come from: HSA
  tracking", below).
- **The morning sync** (`orders/sync.ts`, a daily job at 09:00 in the book's zone, after the
  bank feeds): each book that's had a shop's charges, once a local day, as whoever sent them
  last; not while Amazon wants a person. That's said in **Notifications** ("Amazon wants you to
  log in again", linking to its page), read from the connection's status each time, so it goes
  once a sync gets in (`server/shops.ts`, `SHOPS_URL`).

### Split flags and categorizing splits (M16)

- **What's unconfirmed is a split:** a proposed split carries Beancount's posting flag
  (`! Expenses:Groceries`); the side that's known (the bank's, a matched card's, one you chose)
  has none. The transaction's flag keeps its meaning (`!` in review), so the queue, budgets,
  ledgers, reconciling, schedules and pairing are unchanged.
- **Confirming confirms its splits:** the ledger drops posting flags whenever a transaction is
  written `*`, by any JSON route, the flag alone or reconciling (one rule in the engine, so no
  caller can forget). Text imports and restores keep what the text says. Choosing an account
  yourself drops that split's flag (review, Select mode, the transaction's page).
- **The flag replaces a guess:** "Suggest categories" and re-applying a rule used to infer what
  the user hadn't decided (the other side uncategorized, or still exactly as proposed); now they
  act on flagged and uncategorized splits. The posting's flag and `memo:` are derived columns
  (ledger migration 11), so the compact history carries them.
- **The chain works on splits:** a transaction to categorize carries its splits to place (a bank
  row has one, the whole amount). A proposal places particular splits and/or gives a
  **fallback**, one account for the rest. A split takes its best proposal, else the best
  fallback, else stays uncategorized; a fallback never replaces a split placed by name.
  - **Settling:** a split is settled by a proposal for it at 0.9; a fallback settles a
    transaction only when it has one split. So bank rows settle exactly as before, and a payee
    rule ("Jewel → Groceries") doesn't stop a receipt being itemized: it catches what's missed.
  - **Who answers at which level:** rules and payee history match the transaction (a fallback);
    **item history** (`items`) matches a split's memo against confirmed splits, at the same
    payee first; the AI answers per split, with a fallback, and may propose accounts to open
    (with the book's account creation on).
  - **External categorizers keep API v1:** they get one-split transactions as before (no
    `splits`, no memos); with several splits their one-posting answer is the fallback.
  - **The AI is in the chain for receipts and Suggest categories** (a selection, or a
    migration's last step), not imports or bank feeds: whether those should ask it by themselves
    is an open question ([M99](milestones/m99-follow-ups/PLAN.md#open-questions)).

### Tags (M17; a split's since 2026-11-12)

- **A tag says why, or what something was part of** (a trip, a project, something to claim
  back); an account says what the money was for. Tags cut across accounts, so the questions
  they answer are "what did the trip cost, and on what?" and "which are still to claim?"
- **Tags are a split's** (Kael, 2026-11-12: "moving tags from transaction level to split
  level"): since receipts and Amazon orders, a transaction is often many items, and one of them
  is the gift or the HSA-eligible one. M17 had Beancount's own `#tag`s, on transactions; they
  were moved rather than kept beside split tags as a shorthand, at Kael's call ("no one else is
  using this, and I'm happy to just lose any tags I've already used"). No registry: a tag
  exists while a split has it, without colors, descriptions or a hierarchy.
- **In the books, the posting's `tags:`** (`tags: "#gift #hsa-fsa-eligible"`, one string, since
  Beancount metadata has no lists; the `#` so the text reads as tags and a search for `#gift`
  finds them), read leniently and refused (422) when a word isn't a tag. The ledger's API has
  them as `Posting.tags`, rendered into the metadata and read back out of it, so a split's
  `meta` never holds `tags`, as a transaction's never holds `funds`. A transaction's own
  `#tag`s (the ones M17 wrote, or an imported book's, `pushtag` blocks included) aren't read:
  they stay in the text unseen until the transaction is next saved, which writes it without
  them. Nothing rewrote them, since nothing reads them.
- **Read with SQL:** a derived `posting_tag` table (ledger migration 14, which dropped M17's
  `transaction_tag`), written with the postings on every write; the text stays the source of
  truth. The ledger lists a book's tags (`GET /books/{b}/tags`: each with how many transactions
  have a split with it, and their first and last dates) and filters the journal, an account's
  ledger and the compact stream by `tag` (repeated): **a transaction is kept when one of its
  splits has every tag,** so `#italy-2026` and `#gift` find the gift bought in Italy, not a
  receipt with a dinner in Italy and a gift beside it. Lists show the whole transaction; an
  account's ledger keeps a row whose tagged split is in another account, and filters after its
  running balances are worked out, as the reconciliation filter does. Rows' `tags` are every tag
  their splits have; the compact stream's and the journal's postings each have their own.
- **What's typed is made a tag by one normalizer** (`shared/tags.ts`, as `names.ts` makes
  account names): lowercased, accents off, anything Beancount doesn't allow in a tag made one
  dash ("Trip to Italy!" is `trip-to-italy`), so `Vacation` and `vacation` can't be two tags.
  The ledger accepts any tag Beancount does (an imported `#Trip2019` keeps its capitals) and
  refuses the rest with a 422 rather than a parse error.
- **Tagging a split:** each split's Tags are in its split editor (opened from the transaction
  page's list of splits, each shown with its memo and tags; saved with the page), and Select
  mode there tags several at once. A schedule's template uses the same splits, so its splits'
  tags are seen and every occurrence carries them.
- **Tagging a whole transaction** (a review card's Tags, Select mode's **Edit tags…**): its tags
  read as its splits' together. **A tag added goes on what the money was for,** the splits off
  the balance sheet (the expense, the income), or on every split when all are on it (a transfer,
  a trade): the bank's side of a purchase is the same money, and Reports never count it. **A tag
  removed comes off every split.** One rule (`shared/tags.ts`), which the server applies to a
  bulk edit (`server/bulk.ts`); a card's edit is made from the latest copy, so a category picked
  a moment before isn't undone.
- **Edit tags… is a checklist with a third state** (Kael, 2026-11-22; it was Add tag… and Remove
  tag…, one tag at a time). Each tag's box is checked when all of the selection have it, `–`
  when only some do, empty when none do. The selection's tags come first, most common first,
  then the book's others, in the order the list opened with, so a row doesn't move when it's
  tapped. A tap puts a tag on all of them or takes it off all of them. A `–` goes to checked,
  then empty, then back to `–`, which undoes the tap: Kael asked for `–` to checked, and the way
  back is what Gmail's labels do. **Only what changed is sent:** the bulk edit takes `add` and
  `remove` lists, so a `–` left alone stays as it is on each one, rather than being made all or
  none. A tap outside the list saves, as Kael asked; Cancel or Escape doesn't. Typing filters
  the list, and a tag the book doesn't have yet is offered at its end, to add (Enter takes a
  match first, as `TagInput` does). Changing tags doesn't ask about a reconciled
  transaction: amounts and accounts don't change.
- **Kept when splits are rewritten:** every edit to a split spreads the posting it had, so its
  tags stay. Itemizing passes them on: a receipt or a shop's order read into a transaction
  already here, or a category with several splits placed on a bank row, gives the new splits
  the tags of the one they replace (a charge tagged `#italy-2026` in review, then read from its
  receipt, stays the trip's). Pairing a transfer keeps each side's tags on its split.
- **Filtering:** ledgers and Transactions (the funnel's Tags, `?tag=`), review (the same,
  filtered in memory), and Reports (a filter at the top, `?tag=`): **cash flow, the breakdown
  and the largest count only the splits with every tag,** a receipt's `#gift` and not the
  groceries beside it (`reports.ts` keeps them from the compact stream; the outflows lens reads
  the whole transaction first, and a split it adds carries the tags of the one it comes from).
  The breakdown starts on **All time** and the largest covers all time, since a tag usually
  marks a trip or a project rather than this month's spending (since 2026-11-23 the breakdown
  averages a tag's months like any other's). Net worth (balances) isn't filtered and is set aside, saying so; home's
  "Spent this month" and an account's "Typically" aren't filtered.
- **A filter's tags show as soon as it's focused** (Kael, 2026-11-14: it "should search as you
  type and present matching options as a dropdown"). It already narrowed as you typed, but only
  opened once something was typed, and stayed closed when nothing matched, which read as no
  search at all (his book had one tag left after the move to splits). A filter
  (`TagInput` with `allowNew={false}`: Reports, ledgers' funnel) now lists every tag on focus,
  most used first, narrows as you type, and says "No tags match"; Tab and comma take a choice
  only when something's typed, so tabbing past adds nothing. Adding tags is as it was: the list
  waits for typing, since what's typed can be new.
- **Not funds:** a tag overlaps others and adds up to nothing, while setting money aside needs
  something exclusive and conserved. That's what funds are for (Funds A, below).
- **Funds stay the transaction's** for now; a split's fund is [split-level tags and
  funds](milestones/split-level-tags-and-funds/PLAN.md)' second step.

### Where tags come from: HSA tracking (2026-11-19)

[HSA tracking](milestones/.archived/hsa-tracking/PLAN.md) has Kael's answers and what Amazon's
pages showed. It brought [Tags, more](milestones/tags-more/PLAN.md)'s slice: the chain
proposing tags. Rules', schedules' and receipts' Tags are still Tags, more's.

- **One fixed tag for what an HSA or FSA can pay back, `hsa-fsa-eligible`** (`HSA_FSA_ELIGIBLE`,
  Kael): the point is knowing, years later, which purchases qualified. Fixed rather than a
  book's setting or a described tag, since Amazon's mark has one meaning and the AI is told to
  look for it in every book; one tag for both, since Amazon's mark doesn't tell them apart.
- **A shop's mark tags outright** (Kael: it's Amazon's word, not a guess): `OrderLine.hsa_fsa_eligible`
  tags the line's split as the charge is itemized. When every item of a charge is marked, its
  tax, shipping and gift wrap are too (`shops.lines._eligible`), as Amazon's own eligible amount
  counts them; a mixed charge tags its items only (its tax would need splitting by Amazon's
  amount, which is kept, `totals.hsa_fsa_eligible`, but not used).
- **Orders read before the mark are read again once** (`Db.unmarked_orders`, at the next sync),
  and **a charge already read takes the tag then** (`OrdersStore.receive` returns the newly
  marked lines, `retag` adds the tag to the split with that memo and amount): only adding, the
  transaction staying where it was, confirmed or not, since it's a fact. A split re-split since
  isn't found and is left.
- **Tags don't compete** (Tags, more's decision 3, as Kael settled it): every proposal's tags go
  on its splits, whether or not its account won (`Decision.tags`, `{index, tag, by}`), a whole
  transaction's on every split being placed; `placed()` adds them beside what's there, never
  removing one, so orders, receipts, imports and Suggest categories all get them. A tag that
  isn't already normal is dropped. Acceptance stays about accounts (decision 8).
- **History** proposes a tag every one of the payee's past transactions it learned from has
  (3 or more: a payee always `#business`, not a trip's), **item history** the tags of the item's
  most recent confirmed split (decision 11, Kael): the chain doesn't ask the AI about a split
  item history settled, so without it a repeat item would never be tagged; and one whose tag
  was taken off isn't tagged again.
- **The AI is offered the book's tags and `hsa-fsa-eligible`,** and only those are kept
  (decision 7, with that one exception, Kael). The book's tags are its context's: the 14 months
  of history categorizers already get, with each tag's count and dates (`contextTags`), rather
  than another call to the ledger; a tag unused that long is unlikely to apply. They go in the
  user message, since they change as the book is tagged; the instructions (`TAGS_INSTRUCTIONS`)
  in the cached system prompt: a tag only when history shows it or a tag's dates fit, and
  `hsa-fsa-eligible` on medical care as IRS Publication 502 counts it, not general health.
- **"Suggest tags"** (an AI setting, `suggest_tags`, on by default, decision 9): off, the ai
  service offers no tags, strips history's, and drops any in the answer. Amazon's mark is a
  fact, so it tags either way.
- **Review says where a tag came from:** the proposal record keeps its tags' sources
  (`proposal.tags`, app migration 26; Amazon's as `by: "amazon"`), and a card lists each still on
  its splits ("#hsa-fsa-eligible on Digital thermometer from Amazon's order").
- **Paying one back isn't tracked yet** (Kael): decided when the first payback comes. The past
  beyond Amazon is the MCP server's: Claude can tag past splits through `write_edit_transaction`.
- **A claim needs its documentation** (Kael, 2026-11-20). **An eligible Amazon charge gets its
  order's invoice attached:** `shops` keeps the invoice of each order with an eligible item, once
  (`save_invoices`: Amazon's printable invoice read with the session, printed to a PDF in a
  headless Chromium that runs none of its scripts and loads only pictures and styles from
  Amazon's image hosts; about 4 seconds each after the browser starts), says so on the charge
  (`orders[].invoice`), and `app` fetches it (`ShopsPort.invoice`) and attaches it when the
  charge has an eligible line and its transaction holds no file yet (`attachInvoices`; a receipt
  already there documents it too), on reading the charge or when one already read gets its
  invoice later (`refresh`). Only eligible orders' (Kael): each is one more Amazon page, and
  every one counts toward its bot score. The invoice shows Amazon's own eligible amount.
- **An invoice on demand where the book says eligible and Amazon didn't** (Kael, 2026-12-21:
  a medicine the AI tagged, which Amazon left unmarked, came with no invoice). A transaction
  read from an Amazon order, with an `#hsa-fsa-eligible` split (whoever tagged it, whenever) and
  no file, has **Attach invoice** on its review card (beside "without a receipt", showing as the
  tag's added there: Kael tags in review and finishes before confirming) and on its page
  (`InvoiceButton`, `invoiceOffered`). It's a background job in `app` (`invoices.ts`,
  `POST …/transactions/:id/invoice`, 202): `app` asks `shops` for each order's invoice
  (`POST /api/shops/v1/books/:book/amazon/orders/:number/invoice`, which returns the one kept,
  else logs in as the book's sign-in after any sync with it, reads and prints it as
  `save_invoices` does, and keeps it) and attaches it. Kael's call over the reader asking the
  book at each sync: `shops` stays as it was and never calls `app`, and Amazon is asked only when
  a person wants one; only the book's own orders. Amazon's marked orders are still kept and
  attached at the sync.
  - **"Fetching invoice…" is kept, not shown from memory** (`invoice_fetch`, app migration 32):
    the button says it and waits across a reload (`GET …/invoice-fetches`, polled while one's
    fetching), a restart carries on, and one that failed keeps why (shown, the button back)
    until it's tried again; done, it's gone and the card reads again, holding the file. Kept
    beside the transaction rather than in its meta (as Kael first put it): writing the
    transaction would change its version under an edit being made in review (a 409), and
    attaching a file doesn't.
- **Needing a receipt is worked out, not stored** (Kael, over a `#needs-receipt` tag): a
  transaction with an `#hsa-fsa-eligible` split and no file attached. A stored tag would have to
  be kept right by every path that tags or attaches (review, Select mode, the MCP server,
  receipts, orders) and by deleting a file; worked out, it can't drift, and an invoice that
  couldn't be fetched shows up by itself. The ledger's journal and an account's ledger take
  `attached` (true: holding a file; false: none; an account's ledger filters after its running
  balances, as for tags), a general filter that composes with the tag: every list's filter
  (Transactions, review, an account's ledger: 2026-11-21) has **Receipt** (`?receipt=no`), a
  review card says "HSA or FSA eligible, without a
  receipt to claim it with", with **Attach one** (Open camera or Upload, attached right there:
  it was a link to the transaction's page, which Kael read as the card taking the tap,
  2026-12-21; the camera covers the page from `body`, out of the swiped card) and a link to all
  without one (`?tag=hsa-fsa-eligible&receipt=no`), and the MCP server's `read_transactions` and
  `read_account_ledger` have `attached`.
  Only eligible spending is flagged (Kael); the filter works with any tag.

### Search and the filter by accounts (2026-11-07)

Kael asked for both on review and Transactions.

- **Search** reads the payee, the description and every split's memo (a receipt's or an Amazon
  order's item), ignoring case: a transaction is found when each word typed is in one of them
  (any of them: "megamart milk" finds the Megamart receipt with milk on it). It's `?q=` in the
  URL, sent once typing pauses (300 ms), with what was shown kept on screen while the new pages
  load.
- **The filter by accounts** is the funnel's Accounts (any of them): a transaction is kept when
  a split is in a chosen account or under it, so choosing `Expenses:Home` takes in its
  kitchen and garden. Nodes are offered beside leaves. It's `?account=` (repeated).
- **Transactions asks the ledger** (`/journal`'s `q` and `account`, with SQL: `LIKE` with its
  wildcards escaped, and the posting table's `memo`), so pages stay full and paging works as
  before. **Review filters what it holds** (`lib/filters.ts`, read the same way), since the
  queue is loaded whole; there the funnel has Accounts and Tags, not Reconciliation.
- **Back keeps them:** both are in the URL, and a card's links (its page, a rule, a fund) come
  back to it.

### Budgets and goals (2026-11-29, built 2026-11-30)

Funds became the one engine under two things people manage: **budgets** (for spending; they
refill) and **goals** (for saving), and accounts tie into them. [The milestone's
plan](milestones/.archived/budgets-and-goals/PLAN.md) has Kael's brief, the model worked through, the
screens and the calls made without asking. This takes the place of Funds A's lines and Funds B's
default funds (below), M11's account budgets and M14/M15's divided accounts, which are kept
below as the record of what came before. Kael's calls, with their reasons:

- **You must be able to see what you're allocating, so accounts can belong to funds** (a dated
  `custom "fund-account"`, the nearest up the tree winning, Unallocated to keep a subtree out).
  Funds were decoupled from accounts on purpose, and that went too far: $300k of a $400k
  Unallocated sitting in retirement accounts mustn't be mistaken for grocery money. Money in an
  account that belongs to a fund is that fund's; what's spent under `Expenses:Baby` is Baby's.
- **Budgets own expense accounts; goals own the rest** (enforced): a budget owning a card would
  tie the budget's balance to the card's debt.
- **A fund goes on a split** (`fund:`, as tags do), in place of a transaction's lines with their
  own amounts, To/From/For and caps, which were too complicated. Setting money aside on a
  transfer is a split per fund. A split in an account that belongs to a fund is always its
  owner's: an override goes on what it pays for (an HSA charge named Healthcare).
- **What a transaction does is worked out, never written:** money flows from each split that
  gives to each that takes, in proportion, each flow some fund's by the plan's rules (`fundbook`
  in the ledger, ported to `shared/funds.ts` so the PWA reads it out as splits are edited). One
  real record: the lenses only label a draw as spent or moved, so fund balances are the same
  under Outflows and Expenses.
- **Refills, covers and leftovers are computed too:** a budget takes its amount from Unallocated
  on each period's first day; spending past zero in a budget is covered by Unallocated that day
  (you're told, and a move from another fund takes its place); what's left at a period's end
  stays or goes (Unallocated by default). Unallocated goes below zero, and the paycheck brings it
  back; a goal's dollars can too (below, "Goals aren't covered").
  **A period's end, chosen** (Kael, 2026-12-05): what's left goes to a fund (Unallocated by
  default: the auto-save, into a goal, is choosing one) or rolls over; rolling over, each
  period's refill is the whole amount, or only what **tops it up** to the amount (nothing when
  what's left is that much: `refill: "top-up"` on its `custom "fund-budget"`). Kael's first ask
  was to refill only the difference from Unallocated rather than send what's left back and the
  whole amount in; that's rolling over and topping up, so it's a choice beside the others. What's
  left goes on the new period's first day, beside the refill (it went the day before, until
  then: every past month's last day showed each budget emptied and Unallocated holding all of
  it). "Carried" is a rolling-over budget's balance as the period began.
- **The monthly total stays Fava's `custom "budget"` on `Expenses`**, and **Other** is it less
  the budgets, measured as what Unallocated paid for. Home's bar is everything but what goals
  paid for, against it.
- **Goals aren't covered; a goal worth less than nothing is overspent** (Kael, 2026-12-14).
  A goal saved in shares paying for a repair from checking went below zero in dollars, and
  Unallocated covered it: the goal looked untouched and the spending landed in the slush fund,
  where nobody looks. That's right for a budget (Groceries over is Unallocated's to absorb) and
  wrong for a goal, whose balance is what's left of savings. "Never overspend a fund" held, but
  covering didn't prevent overspending: it moved it out of sight. So, by kind (no per-fund
  setting): only budgets are covered. A goal's dollars go below zero while what else it holds is
  worth more, and its value is what it holds less that; that's frequent and benign, so it's
  quiet (the cash row on its page isn't red). **Overspending** is a transaction or move leaving
  a goal (owning no accounts) worth less than nothing at that day's prices, while it still is at
  the day's end: each overspent it, even when it was below zero already (a spend earlier that day
  that left it above zero didn't), and each is a notification (dismissable, 45 days, muted goals' not), with Move money in… (from Unallocated,
  for what brings it back to zero). Kael ruled out the review queue and anything said as prices
  move: a goal whose shares fall can flap across zero, so prices alone never notify; its value
  is red on its page, the Goals page and home while it's below zero. A move in that day brings
  it back, as a move replaces a cover. Only what purely took from it counts (spending, a move
  out; not a sale inside it). **What a goal spent before it was created is still covered**
  (Kael: a roof paid before he started tracking repairs was saved for first, which is what
  Unallocated's cover says); what it spends after isn't (his $1,434 of basement work, which no
  longer comes out of Unallocated).
- **Covers stay worked out, never written** (Kael asked, 2026-12-14, whether they should be
  transactions to delete, for more control; content with this). A cover depends on the day's
  spending, refills, moves, the budget's amount and belonging, all of which change after the fact
  (late bank feeds, confirming, re-dating, recategorizing, a rule re-applied), so a stored one
  would go stale and need rewriting on every edit, and a deleted one would need a meaning (never
  cover that day, whatever it comes to?). Refills and leftovers are the same kind of entry. The
  control is overrides, which are records: a move that day takes a cover's place (Take it from…),
  and deleting the move brings the cover back. The cost: a rule changed, as here, changes past
  covers on upgrade. If a budget should ever run below zero instead, that's a policy beside its
  period's end ("cover from Unallocated / leave it below zero"), not deletable covers.
- **Covers are a queue of their own** (Kael, 2027-01-01: each cover was a notification, so a busy
  month filled the bell, and one dismissed or 45 days old was gone for good). The Covers page
  (`/covers`, beside Budgets and Goals) has those to confirm, then every past one; the bell has
  **one** notification while any waits, which only leads there and can't be dismissed.
  - **Still worked out, never written** (above). The ledger's `/funds/covers` now gives each day a
    budget _would have_ ended below zero without that day's moves (`short`), what Unallocated put
    in, and the moves in, so one another fund covered is still there to see and change, old
    ones included. A move in that day with money left, or passing through, isn't a cover.
  - **Confirming is the book's, not a person's** (`app`'s `cover_confirmation`), as confirming a
    transaction is; dismissing was each person's. It's kept with the amount: a cover that comes to
    something else later (a late transaction) waits again, and a confirm of an amount that's
    changed is refused (409).
  - **Editing one is editing its moves**: Take it from… on Unallocated's (confirmed or not),
    Change… on a move, whose Delete brings Unallocated's back. Nothing else is stored to edit.
  - **Nothing ages out.** So history doesn't flood the queue, covers from before it began (the
    upgrade, less the 45 days notifications went back: `cover_start`) don't wait, and migration
    34 confirms those already dismissed. Muted funds' are listed, and never wait.
- **What goals pay for is off the bar and the budgets, and only that:** `budget: FALSE` goes.
  A roof paid from its goal is still an expense everywhere else; Reports' "Leave out what goals
  paid for" leaves it out there too.
- **Muted funds** (escrow, a house) work but are kept out of the way; **stars** are a person's
  (`fund_star`, budgets and goals alike). **Divided accounts go:** funds do what they were for,
  and Kael didn't use them.
- **Old data isn't migrated** (Kael, 2026-11-29): `funds:` lines, `budget:`, default funds,
  account budgets but Expenses', and an open's `divided:`/`main-part:` aren't read, and drop out
  of a directive's text when it's next saved. Kael's book was snapshotted privately and restored
  by hand.
- **A goal's Delete takes it and every mention of it** (Kael, 2026-11-30: marked dangerous;
  first without asking, then, the same day, behind a confirmation, since a fat-finger would lose
  a goal's whole history: Delete… opens a dialog saying what goes, Cancel focused), so a goal set
  up wrong (his first Property goal owned the house's
  whole value, and overdrew Unallocated) can just go. Its declaration, budget versions and links
  go; its moves with Unallocated go, and a move with another fund keeps that fund's side
  (Unallocated's instead), so deleting one fund never changes another's balance (Kael
  agreed); splits lose its
  `fund:` (who pays falls back to their accounts); budgets that left what was left to it leave
  it to Unallocated; `app`'s rules and schedules stop naming it and its stars go (budgets, rules
  and schedules are changed, never deleted) (the delete goes through `app`,
  as renaming does). What it held is Unallocated's. Transactions keep their amounts, accounts
  and reconciliation marks: the ledger and its reconciliation are as they were. A budget's
  Delete… is only there with no history, through the same dialog; the ledger deletes either kind.

Made while building it (each easy to change):

- **A fund's balance counts every transaction and move whatever its date, as net worth does,**
  so Unallocated can't absorb a future-dated one; refills, covers and leftovers are worked out
  only up to the day asked. Budget status counts only up to its day.
- **Effects are worked out on reading** (plan call 9), not stored. On a 3-year demo book (3,540
  postings), listing funds takes 0.10 s and budget status 0.08 s. Since more pages read them
  (the browser suite slowed under load), the ledger keeps what it worked out of a book (the book
  as funds read it, its transactions, a few timelines) while the book's latest change is the
  same (ledger migration 17 indexes changes by book), and rows skip it for a book with no
  funds; a repeated read is a few milliseconds. Stored effects still wait for scale readiness.
- **Where a fund can't be named, writers leave it off** rather than fail: a rule's fund on an
  import, Select mode's Fund… (which replaces what the splits named; null clears them), a
  paired transfer (each side's own split's fund; the receiving split also takes what either side
  said the money was for), and itemizing (the items take a fund the replaced split named alone).
- **Reports' Funds mode** relabels each expense split by who paid it (`<Expenses>:<fund>`, muted
  ones as "Muted") and breaks that down a level deep; a slice opens its fund.
- **Covers have their own queue** (below, "Covers are a queue of their own"); Take it from… opens
  Move money from another fund, the cover's amount and day filled in.
- **A transaction's Funds section is a read-out inside More**, where funds were folded since
  2026-11-14; a share no fund has to give still blocks saving by hand.
- **New loan makes Home** (for a home loan; the loan's name otherwise) owning what it bought and
  the loan, **and Escrow** owning escrow, both muted, from the borrowing (or today, when its
  history comes in as it stands). An existing goal of that name is used; a budget is refused.
- **A fund's page is `/funds/<name>`** for both kinds; its crumbs go up to Budgets or Goals.
- **A fund's Add… finds accounts by search** (the app's picker, without "Create account": an
  account is made where accounts are), and **holds the form, frozen with "Adding…", until the
  page has read the account in** (2026-11-30: it used to close at once and the account turned
  up a moment later). Its cards are a `.stack`, spaced as other pages' are.
- **Without divided accounts,** reconciling is a leaf's, cards go on leaves, and a rule's part is
  dropped (`app` migration 28, with `budget_star`).

### Funds A (2026-11-02)

_Superseded by Budgets and goals (above): funds go on splits now, and lines aren't read._

Funds say what money is _for_, as a second ledger beside the accounts (where it is). Funds A is
the version with no rules (Kael: "I've held an easy version of this milestone hostage to a hard
version"); Funds B ([its plan](milestones/funds-b/PLAN.md)) adds the rest, in steps: shares
in funds first (below). The whole design, with Kael's answers, is [A's plan](milestones/.archived/funds-a/PLAN.md).

- **Money reaches or leaves a fund only when you say so:** a transaction's lines ("for
  Emergency", "from Emergency"), or a move between funds. Unallocated is net worth less every
  fund, the house and retirement included, worked out and never written, so nothing has to be
  kept in step with the accounts. Drawing a fund below zero is allowed, shown in red.
- **In the books, as text:** a fund is `custom "fund"` (description, target, archived), a
  transaction's lines are one `funds:` metadata string on the transaction (`Emergency +500.00
USD; Wedding -20.00 USD`, read from the right so names can hold spaces and digits), and a move
  is `custom "fund-move"`. Exports, backups and restores carry funds with no new work. Lines are
  on the transaction, not its splits: putting them on splits would mean cutting the bank's
  split in two, which breaks review cards, matching and reconciliation. A derived `fund_line`
  table (ledger migration 13) is read with SQL, as `posting` and `transaction_tag` are.
- **What a transaction is to funds comes from its change in net worth** (its asset and
  liability splits, weighed in the operating currency): money in goes _to_ funds, money out
  comes _from_ them, a transfer (between your accounts, paying a card, a trade) puts money
  _toward_ them, and with More options takes from them too. So a refund is money in (it can go
  back to the fund that paid), and an opening balance can start a fund. Lines add up to no more
  than the transaction, each way: to shift more, move money between funds.
- **The ledger checks lines only when they change** (`fundlines.checked`), so recategorizing in
  review, pairing a transfer or matching an import can never fail because of a fund. A page
  whose saved lines no longer fit says so, and saving its other changes keeps them; Save waits
  only on lines you've changed. `shared/funds.ts` is the same rules in TypeScript, so the PWA
  says what's wrong before the ledger would.
- **Funds hold dollars** (the operating currency) in A, but every stored amount keeps its
  commodity and a fund reports `holdings` and `value`, so asset-aware funds (B's first step) lift
  one check rather than rework the model.
- **The Funds section** (a transaction's page, New transaction, a schedule's template) reads the
  splits as they're edited: one sentence ("$1,000.00 coming in. Without a fund, it's
  Unallocated."), a line per fund (To / From / For, a native select with each fund's balance, an
  amount), and always what it does to each fund, Unallocated included. **The first line
  follows**: it holds what the transaction has left on its side until an amount is typed, so
  choosing a fund puts all of it there, and typing $300 into a second line leaves $700 in the
  first. On a phone a line is two rows, as a split is. The section shows when the book has a
  fund to choose, or the transaction has lines, so books that don't use funds don't see it.
- **Elsewhere:** review cards have one compact select (the whole amount, or Unallocated), and
  show split or partial lines as chips with Edit…; Select mode's **Fund…** gives each selected
  transaction a fund for all of it, by its own kind; rows, review cards and schedules show
  chips in words ("to Emergency", "from Wedding"); a rule's **Fund** puts what it imports
  toward, or takes it from, that fund (an archived one is left off rather than failing the
  import); the Funds page, a fund's page (history with a running balance), Move money, and a
  home card.
- **Starred funds are home's Funds card** (Kael, 2026-11-07), as starred accounts are its
  accounts: per user, in `app` (`fund_star`: user, book, fund), followed on a rename (which
  goes through `app`). ★ on a fund's page stars it; the Funds page marks starred ones and says
  where to star. A fund made with New fund is starred for whoever made it, as an added account
  is. The card lists only starred, active funds, under its own heading inside it, with All
  funds ›; Unallocated isn't a fund to star, so it's left to the Funds page. With none starred,
  there's no card (an upgraded book's funds start unstarred: nothing says whose they'd be).
- **Roles:** managers set funds up (create, rename, describe, target, archive, delete); writers
  choose funds on transactions and move money. Renaming goes through `app`, as accounts do, so
  rules and schedule templates that name the fund follow.
- **Archiving** moves what's left (to Unallocated, or another fund) on the archive date, no
  earlier than the fund's last entry, and takes it out of the pickers; lines already on it stay.
  Deleting is only for a fund with no history.

### Funds B, step 1: shares in funds (2026-11-03)

_Shares in funds stand; default funds became Budgets and goals' belongs-to, and lines went to
splits._

Funds hold any commodity, so Kael's Fidelity accounts are represented in funds: a brokerage whose
funds hold cash and shares, and two IRAs that are wholly Retirement's. [B's
plan](milestones/funds-b/PLAN.md) has the walkthrough and Kael's answers ("Decided with Kael").

- **Funds read a transaction one commodity at a time.** Each commodity's change is its
  balance-sheet splits' units, with Funds A's kind and cap per commodity. A buy is dollars out
  and shares in, so one fund can make a whole trade (`Emergency -3000.00 USD; Emergency +10
VTI`), and a sale's gain needs no line: the fund that sold gets the proceeds. This replaced A's
  single kind weighed in dollars, which couldn't say which shares a fund got; for every USD-only
  transaction it's the same. Units need no booking, so a sale's empty cost (`{}`) reads too.
- **A fund appears once per commodity,** and a line in a commodity the transaction doesn't move is
  refused. Only commodities the book has can be moved, so a typo can't make a new one.
- **Values follow prices; nothing else does.** A fund's holdings are valued at the day's prices,
  each with its price and date; targets stay in dollars, judged by value. Funds hold shares, not
  lots, so they don't use cost basis and show no gains.
- **Unallocated per commodity** is what the accounts hold less what funds hold; its value is
  still net worth less every fund's.
- **No fund goes below zero in a share by hand** (Kael). A write by hand (a transaction, a move,
  a default, a deletion) that would leave one there is refused; a transaction is checked only
  when its share effects change or it's confirmed, as A's lines are checked only when they
  change. What `app` writes by itself (imports, bank feeds and their position changes, receipts,
  schedules, pairing: `?staging=true`) is kept, and if it takes a share a fund doesn't have it's
  **short**: listed by `GET /funds/short`, marked and put first in review, with the only fund
  that holds enough suggested, and Confirm waits for a fund. "Short" counts the whole book,
  whatever the dates, as balances do. Dollars stay as in A: below zero is allowed, shown in red.
- **Notifications** (Kael): a bell beside the camera (for writers, per book, always there, with a
  count) opens a queue, oldest first. A notification that waits on a condition isn't stored:
  it's read from the condition (here, the short transactions), so a fix made anywhere clears it,
  and it can't outlive its problem. Dismissing is stored in `app`, per person (a bank feed's
  problem, the first kind that can be: "Bank feeds", below).
- **Default funds are Kael's earlier idea, made to fit lines on the transaction.** A dated
  `custom "fund-default" <account> "<fund>"` says that from that day, what changes in the account
  (and under it) with no line saying otherwise is the fund's. Each balance-sheet split counts for
  its account's default (else Unallocated); a `+` line takes over from the splits that went up, a
  `-` line from those that went down, and the rest stays with their defaults; with none
  anywhere, that's A. It meets the old idea's goals: money entering lands in the default with
  nothing marked, transfers included; defaults work both ways; a choice on the transaction
  overrides; defaults win over conversions; defaults route money and don't pin balances (money
  can be moved out of a default fund); Unallocated can be a default apart from none, for the
  fill rules to come. A "belongs to" the plan first had pinned the fund to the account, with no
  way to override or redistribute, so it was dropped. Defaults are dated so changing one never
  rewrites history, and they're worked out on reading (the transactions touching a defaulted
  account), not stored on transactions, so they can't go stale.
- **Screens:** a trade's Funds section has From fund and To fund (Kael's words; To follows From
  until it's changed; Split it for parts), the review card and the Trade page too; several
  commodities get a group each. Move money takes several amounts, each in shares or in dollars
  (turned into shares at the price on the move's date, rounded to the places the book writes
  that commodity in, at least three). The Funds page and a fund's page list holdings; a fund's
  history shows a transaction's lines together and includes what defaults gave it, so it adds up.
  A default fund is set in an account's editor or beside a linked bank account, saying what it
  will do before it's saved. They stay "Funds" though they hold mutual funds: holdings are always
  named by ticker.

### Loans, step 1 (2026-11-05)

A loan is managed from an amortization table, and its payments are staged with principal,
interest and anything paid with them (escrow, PMI) apart. [The loans plan](milestones/.archived/loans/PLAN.md)
has the walkthrough, Kael's answers and the calls made without asking.

- **A loan is accounts, tables, others and extras.** Its accounts: what's owed (a liability),
  what pays it, where interest goes, and optionally what it bought. Its first **table** is where
  it starts, worked out from terms or imported (a CSV with its columns guessed, or a PDF or image
  read by the book's AI; since step 3, the UI only works it out); a later table takes over from its date (the lender's new schedule, an
  adjustable rate's reset). **Others** are each a name, an account and an amount from a date, so
  "escrow becomes $482.17 from January" is a new version of Escrow. **Extras** are extra
  principal with every payment from a date.
- **The books win; the table is where they start** (Kael). A payment is its table's row while
  what the books say is owed before it is what the row says was owed, to the cent, so an imported
  table is honored as the lender wrote it, rounding included. Otherwise (after an extra payment,
  a re-base) it's worked out from the books: interest is a month's rate on what's owed the day
  before it's due, principal is the rest of the table's payment, which stays the same, so the
  loan ends sooner. Only a new table changes the payment. That's how an amortized loan works:
  an extra payment invalidates the rest of the original table.
- **The payment is an M3 schedule the loan keeps,** its occurrences worked out by the loan
  (`server/loan-payments.ts`), so review, matching the bank's row (the paying split carries the
  tolerance; escrow takes up the difference, principal without escrow: Kael), auto-confirm and
  upcoming rows are schedules'.
  Its schedule can't be edited or deleted on its own. A payment already in the paying account
  (the bank's) is filled in rather than staged twice.
- **History, when a loan is declared already under way:** _from the start_ (the borrowing, then
  every payment due, confirmed or not; those due before the paying account's books begin come
  from Opening Balances, so that account's balance isn't changed by money that left before its
  history, and are the whole payment, escrow and the rest included: Kael, 2026-11-06, since
  escrow's bills were backfilled but not what paid for them, so escrow came out short); _from today_ (one transaction saying what's
  owed, against Opening Balances or, for an asset not in the books, the asset; Kael); or
  _already in the books_. Payments from the next one. Since step 3, New loan offers the first
  two (against Opening Balances) and notices the third.
- **Changing it:** a dated change fills in again the unconfirmed payments from its date
  (confirmed ones stay). **Extra payment** writes its own transaction toward principal. **The
  lender's statement** (what was owed on a day) writes the difference as an adjustment (against
  interest by default), so the books agree with the lender.
- **Escrow is an account the lender holds** (`Assets:Escrow:…`): the payment fills it, and the
  tax bill and insurance are ordinary schedules paid out of it, which the loan's page lists and
  links to, with "+ A payment from escrow". Its balance follows what the lender does.
- **Kept in `app`** (migration 20), beside the schedule it drives: a book's export doesn't carry
  loans, as it doesn't carry schedules; whole-system backups do.

### New loan as a questionnaire: Loans, step 3 (2026-11-06)

New loan asked for its accounts up front, before saying what each was for, and opened each one
as it was named. Kael found it hard to follow, so it became a questionnaire that only gathers
answers ([the plan's step 3](milestones/.archived/loans/PLAN.md#step-3-setting-a-loan-up-a-questionnaire)
has his answers and the calls made without asking).

- **One step a screen,** each a question: what it's for (a home, a car or something else, and
  "123 Main St"), its terms (and the table they make, to check against the paperwork), what's
  paid with it, its payments so far (only when some are due), how it's paid, then a page to
  check it all over. Back and Next, a progress bar; the answers are kept in the browser's
  session (`web/lib/loan-setup.ts`, which holds all of it but the screens).
- **Accounts are named from what it's for,** so nothing has to be chosen before it means
  anything: `Liabilities:Loans:Mortgages:123-Main-St`, `Expenses:Financing:Interest:123-Main-St`,
  `Assets:Property:123-Main-St`, `Assets:Escrow:123-Main-St` and the like. They're shown, each
  changeable, on the last page, beside the money that goes to them, marked new or already in
  the books. Paid from defaults to a bank-linked account (a starred one first), else one under
  `Assets:Bank` (Kael).
- **Nothing is made until Confirm,** which is one request: `POST loans` with a `setup` (accounts
  to open, what it bought at what it cost, escrow's balance, the bills paid from escrow, what
  counts as spending), all checked before anything is written; the accounts open first, in one
  all-or-none write. Its pickers' "Create account" only names an account.
- **History is two choices** (Kael): record each payment, or start from what's owed now, always
  against Opening Balances. A loan account that already says what's owed is noticed, and
  nothing is written for it: "already in the books" is no longer a choice, but still the server's
  `books`.
- **What it bought, when it's new, starts at what it cost** (asked, optional) on the day it was
  borrowed, against Opening Balances, and is a revalued asset. **Escrow starts at what the
  lender says it holds** (asked, optional): after the payments and the bills paid from escrow
  are staged (a bill that started in the past stages what's due since), the difference is
  written against Opening Balances, so escrow holds that on the day given (today, unless said).
- **Counting principal and escrow as spending is opt-in** (Kael), on the last page, suggesting
  `Expenses:Financing:Principal:X` and `…:Escrow:X`; the loan's page suggests the same.
- **Tables are worked out from terms only** in the UI (Kael: importing a lender's table wasn't
  likely to be useful); the CSV reader, `loans/read` and the `ai` service's operation stay.
- **Due dates are read in UTC** (`formatMonth`, `formatFullDay`): formatted in the browser's
  zone, the 1st showed as the month before in the Americas. Tables show full dates.

### Outflows: Loans, step 2 (2026-11-05)

Spending as it's felt, beside spending as it's booked (Kael): a loan's payment pays down a debt
for something bought long ago, and escrow fills an account the lender holds, yet both are the
month's spending in daily life.

- **An asset or liability can count as spending:** `outflow:` on its `open` names an expense
  account. What's paid into it (or its subtree) is spending, as that account; what's paid out of
  it for expenses isn't counted again (the tax bill paid from escrow was spent as escrow filled).
  Money out of one masks the transaction's expenses first, then what it pays into another that
  counts, in proportion; borrowing and refunds are never spending.
- **A lens, not a second set of books:** the ledger rewrites the posting stream as it's read
  (`transactions/compact?lens=outflows`, `outflows.py`): splits scaled and splits added (marked
  `outflow_of`), unbalanced on purpose. Nothing is written; balances, reconciliation and funds
  never see it. Budget status reads through it when any account counts, so budgets, home's
  "Spent this month" and Reports' spending all count outflows from one implementation.
- **The traditional view stays:** Reports switches to **Expenses** (`?lens=expenses`), the
  expense accounts as booked; net worth and an account's Typically always read the books.
  (Since 2026-12-05 Reports' breakdown is Cash flow or Actual, which reads what counts as
  spending as its expense too; budgets and home still read the lens.)
- **Set** in an account's editor (Counts as spending), on a loan's page (As spending), or by New
  loan (checked by default).
- **An opening is never spending** (Kael, 2026-11-14). A transaction with `opening: TRUE` states a
  balance rather than recording something that happened: an account's opening balance, a
  loan's "Borrowed" or "What's owed", and "What escrow holds" when a loan comes into the books.
  The lens leaves it as it is, so what escrow held before the books began isn't that month's
  spending (Kael's first month counted all of it). A payment before the bank's history,
  which New loan books against Opening Balances too, is an event, not marked, and still counts.
  It's a mark, not a rule about Opening Balances, because the two look alike: both come from it,
  and escrow's figure can be dated after the payments it's reconciled with. The ledger keeps it
  in a column (migration 15), as `budget: FALSE` is kept, and the compact stream says it
  (`CompactTransaction.opening`). What was written before it isn't marked; Kael's escrow figure
  was marked by hand.
- **An expense account that something counts as says so** (Kael, 2026-11-14): its balance is
  only what's booked to it, often nothing, which read as if the payments were missing. Its page
  has a "Counted as spending here" card: the accounts that count as it (linked), this month's
  spending there and the 6-month average as outflows read it (Reports' breakdown of that
  account, so booked spending is in it too), and their transactions.

### Bank feeds: SimpleFIN (M9)

[SimpleFIN](https://www.simplefin.org/protocol.html), usually through the SimpleFIN Bridge, is the
bank feed. Its shapes are the Bridge's actual ones, which go beyond the spec: `payee`, `memo`
and `holdings`, and errors either as coded `errlist` or as the older plain `errors`.

- **Connections are the user's; links go into books.** One access URL usually covers every
  institution connected at the Bridge, so it's stored once and fetched once, wherever its
  accounts are linked. A link ties one bank account to one account in one book. Its owner
  shares it with each book, all its accounts or those chosen ("Shared connections").
- **A connection is named "SimpleFIN" and its id's first 8 characters** (Kael, 2026-11-07), not
  its institutions, which ran long with a Bridge holding many; its accounts are listed with a
  rule between each.
- **A connection's accounts are Linked, folded, then Unlinked, open** (Kael, 2026-12-04): each
  grouped by bank as before. One linked in another book isn't shown at all, nor offered when
  sharing: it's that book's. One seen unlinked during a visit stays under Unlinked once linked
  (its Belongs to and dividends are set there), and moves to Linked the next time the page is
  opened, so linking never moves a row out from under you. The sections are in each
  connection's card, under its Sync now and its problems, which are the connection's.
- **A brokerage's rows are read for what they are** ([the brokerage activity
  plan](milestones/.archived/brokerage-activity/PLAN.md), Kael, 2026-11-07). Its rows over SimpleFIN are
  all cash, each saying in words what it was, so a reader per institution
  (`simplefin/activity.ts`; Fidelity's, for now) reads each before it's staged:
  - **A sweep** (into or out of the core money market, which the books count as cash) is left
    out: an import row marked `left-out`, so it never comes back. Read one by one, never paired:
    a sweep moves cash to cash whether or not the event beside it is there, and Fidelity's don't
    pair neatly (one redemption covered two buys).
  - **A dividend** (only the exact `DIVIDEND RECEIVED … (<SYM>)`) is confirmed by itself to the
    link's dividend account. Nothing that merely looks like income is, so capital gain
    distributions and returns of capital wait in review until they've been seen.
  - **A trade** (bought, sold, reinvested into a fund) is M5's trade booking, for review: lots
    by the account's method, gains by term (Kael chose lots in the books; the 1099-B is the
    authority). Its shares are the snapshot's change since the books when that accounts for
    the day's trades, else the row's amount over that day's price (fetched and recorded,
    `POST /prices/on`), marked estimated, for the snapshot to settle.
  - **A transfer of assets** is shares (a lot at the snapshot's average cost, against
    `Equity:Opening-Balances`), or cash from the old broker (`Equity:Opening-Balances`, for
    review): it was never income.
  - **Anything else** (a deposit, a transfer, the unknown) goes through the usual pipeline.
  - **Why read rather than settle everything from the snapshot:** the rows say what happened
    and when (income, a trade's price, what's taxable); the snapshot only says where things
    ended up. The snapshot settles what the rows can't: an estimate's shares, and a difference
    nothing explains.
- **Dividends go to one income account per brokerage link** (Kael: "configurable somewhere"),
  chosen beside the link. The default is the one useful for taxes: `Income:Dividends` for a
  taxable account, so its year is the 1099-DIV's ordinary dividends, and
  `Income:Retirement:Dividends` for a retirement account (an IRA, a Roth, a 401(k), an HSA, by
  the bank's or the book's name), whose dividends aren't taxed. **When that account has
  sub-accounts** (a book that keeps dividends by brokerage), it can't hold them, and nothing
  guesses which one should: the link's import refuses, before writing its brokerage rows, with
  "choose one under Bank connections" (a 422, not the ledger's refusal as a 500), and the
  dividend comes in at the next sync after the choice (Kael's sync, 2026-12-05).
- **One link that can't import doesn't stop the others:** a sync imports each of the
  connection's links, reconciles them all, and only then says the first link's problem, so one
  brokerage's refusal doesn't keep a new account (or the checking) from coming in.
- **The snapshot is the truth for shares** (`settle`, after each sync): an estimated trade from
  the last week is booked again with the snapshot's shares when that's within a quarter of its
  estimate; a difference nothing explains is staged as a position change only once it's been
  seen on three days, since a trade's row can come a day after its shares. **Cash isn't
  written:** a read brokerage's cash is compared with the bank's (M14's "Matches the bank" or
  "Off by", as its cash), because a pending row the bank already counts would otherwise be
  counted twice when it posts.
- **A history opens positions as they were** (at linking, and when read again): each position
  opens at today's shares less what the history's trades and transfers moved. When that leaves
  next to nothing (within 5%) or less, there was none, and the estimates take up the difference
  in proportion to their size, so the books end at today's shares exactly and only the split
  between opening and trades is estimated. The opening lot's cost is today's cost less what the
  history's buys paid.
- **Read again** (`simplefin/reread.ts`, beside a brokerage link; previewed) rebuilds a
  brokerage from what's already fetched, with no SimpleFIN requests: it keeps what touches
  another account (a transfer from checking) and what reads as anything else (with what you
  made of it), deletes the rest of what's in the brokerage, and reads the rows again. It isn't
  one atomic write (a sale's lots depend on what's written before it), but it can always be
  run again: it deletes everything the bank brought each time.
- **Only institutions with a reader are read.** Linking a brokerage says whether its activity
  can be read; another's comes in as cash, as before, with a link to open an issue or send a
  pull request with a reader.
- **The access URL is a credential:**
  - it's sealed at rest (AES-256-GCM, `SIMPLEFIN_ENCRYPTION_KEY`, required at boot)
  - it never reaches the browser
  - it's only ever fetched over `https`, from allowlisted hosts (`SIMPLEFIN_HOSTS`), never a
    private address, never following a redirect, since this may be a public server and a setup
    token is a URL the user pastes
- **Fetching and importing are separate.**
  - Fetching is rationed. The Bridge allows about 24 requests a day; we stop at 20. It
    recommends 45-day windows (its notice, 2026-10-16) and a 5-day overlap.
  - What comes back fills a **mirror** of the bank's posted transactions (pending ones are
    skipped: they change, and get new IDs when they post).
  - Importing makes import batches from the mirror through the CSV pipeline (`importRows`),
    so fingerprints (`id:sfin:<id>`), matching, categorization and review are the same.
  - Rows are dated when the transaction happened (`transacted_at`, else posted), in the book's
    time zone. The narration is the bank's raw text (`memo`); the payee is the Bridge's.
- **Cross-source matching:** a transaction held by a CSV row may still be matched by a bank row
  (and the other way round). The rule against claiming a held transaction is for rows of the
  same stream.
- **Linking: the bank is the source of truth.** Every link fetches the bank's whole history
  first (as far as it goes: windows back until 180 days are empty). Call its first date S.
  - **New:** the account opens on S − 1 at the reported balance less everything synced, so the
    books agree with the bank from the start.
  - **Reconcile** (an existing account; the default):
    - Your transactions from S on are unconfirmed, except those matching the bank, which are
      confirmed (yours kept: date, payee, splits).
    - The opening balance becomes whatever makes the balance at S − 1 the bank's.
    - The bank's unmatched transactions import.
    - Yours the bank doesn't know stay unconfirmed, marked **Not at the bank** in review.
  - **Start over** deletes the account's transactions first (the user's choice, never the
    default). **From a date** reconciles nothing.
  - The reconcile is one atomic ledger write (`/transactions/changes` takes versioned updates
    too); the import after it is an ordinary batch.
- **Linking happens in the background.** Some banks answer slowly (minutes per request), and a
  long history is many windows.
  - The choice is recorded as an **attempt**, and its history is fetched in the background.
    Out of requests, it waits for the next morning.
  - Its preview fills in when the history is in, and the user confirms when they come back.
  - Attempts survive restarts.
- **Syncing:** once each morning, at a random minute between 06:00 and 08:00 in the first linked
  book's time zone (the Bridge asks apps to spread out), plus "Sync now".
  `LUMINOUS_MONEY_SIMPLEFIN_MODE=on-demand` (Kael, 2026-10-24; default `daily`) leaves out the morning
  sync, and with it the morning's resuming of link attempts, so only Sync now spends a
  connection's requests: for a development stack holding the same connection as a live one.
- **Brokerages** (seen with Fidelity, 2026-10-16):
  - **Holdings come only with transactions,** not with balances-only requests, so a
    balances-only fetch keeps the holdings already saved.
  - **Each sync's holdings are a snapshot.** It records that day's price per symbol. For a
    brokerage whose rows aren't read, where the bank's shares differ from the books', it stages
    a buy or sale for review through M5's trade booking, paired with the bank's matching cash
    transaction when there is one. One whose rows are read settles them (above).
  - **Money-market core positions** (priced at 1, like SPAXX, or a known core fund with no
    shares) count as cash. **A position without shares isn't one** (it opened as a zero-share
    lot, which broke the ledger's holdings for the account).
  - **Cost is the snapshot's cost basis, else its `purchase_price` times the shares:**
    Fidelity's cost basis is always `0.00`, which opened every lot at no cost; its purchase price
    is the average cost per share. Zero is unknown, not free.
  - **A position without a symbol** (a unit investment trust) is named by its description's first
    words (`XT-UNIT-98765-EXAMPLE`); a transfer row naming a CUSIP is read as the one such
    position.
  - **A new brokerage opens with one estimated lot per position,** at its cost: SimpleFIN
    sends totals, not lots.
- **What an account shows:** its balance is the books', as everywhere. A synced account adds
  "Reported today 6:00am: $…", the bank's. The Bridge's errors are shown in plain words, and its
  notices (advice like the 45-day one) are told apart from failures.
- **An error is its connection's unless it names an account** (Kael, 2026-11-12: one bank's
  login request showed on every linked account; and "let's not do string matching"): an
  account's page shows only an error with that account's `account_id`. Anything else (the
  Bridge's plain strings, like "Connection to Example 529 Plan may need
  attention. Auth required", or a revoked connection) is shown, as the Bridge words it, on its
  connection's card on Bank connections and in the bell, never on accounts. The Bridge sends
  those strings, not coded errors with a connection's id (we don't ask for its protocol 2,
  whose accounts are shaped differently).
- **And in the bell, dismissable:** each problem a sync reports (not a notice) is a
  notification for the book's writers, where it's for them to see ("Shared connections"): a connection's titled as Bank connections names it
  ("SimpleFIN 1a2b3c4d needs attention"), one naming an account by its institution, each
  linking to its connection's card (`?connection=<id>` scrolls to it) and SimpleFIN Bridge.
  Dismissing it is the person's own (`app`'s `notification_dismissal`, migration 24); the
  card, and a named account's page, go on saying it. Each card dismisses on its own, several at
  once (Kael, 2027-01-01): a dismissal takes only itself off the queue on screen, since the
  server's answer to one can be from before another went. Each error keeps `since`, the first sync
  in a row that reported it, and that is in the notification's ID: one that stops being
  reported goes, and one that comes back is new.

### Configuration: `@wymp/config-simple`

`auth` and `app` read every setting in one `src/config.ts`, through `@wymp/config-simple`,
following its README:

- **Checked at boot:** a missing or malformed setting stops the service with a list of what's
  wrong.
- **Only production-safe defaults** are in code; anything without one is `REQUIRED`.
- **`APP_ENV`** (`production` by default, `development` or `test`) picks `.env/<APP_ENV>`, which
  ships in the image. `.env/local` (not committed) overrides it, and real environment variables
  override both.
- **The e2e stack** sets `APP_ENV=test` and little else: its settings (test users, Mailpit, the
  fake SimpleFIN server, a fixed key for its made-up data) live in `.env/test`.
- **The ledger** (Python) keeps its two environment variables as they are.

### Books are independent

A book is a self-contained set of accounts and transactions, and **the selected book is the
context for everything** in the app, like switching profiles. Nothing spans books: no combined
views, and no transactions across them.

**Cross-book transactions were dropped (2026-10-14).** The design used to have "cross-book
groups": one event (a salary split between a personal and a shared account, an expense paid from
the shared book on someone's behalf) recorded as legs in several books, kept in step by account
pairs and mirroring. Instead, each book records its own side of such an event, as an ordinary
transaction, from its own accounts' data: money leaving personal checking for joint checking is a
transfer out in one book and a deposit in the other.

As built in M6:

- **The selected book is in the URL.** Every page but Manage books is under `/books/:book/…`, so
  links and bookmarks say which book they mean, and TanStack Query's keys are already per book.
  `/` opens the last book used, remembered per device (and user) in local storage.
- **The masthead's book switcher** lists the user's books and Manage books.
- **Names are unique per owner,** ignoring case, since the switcher shows names alone. A taken
  name is the input's problem (422), not a version conflict (409).
- **Creating a book goes through `app`,** which creates the ledger's book and its settings (time
  zone, owner) together, so every book has a time zone. Books from before that get the browser's
  once, the first time the PWA sees them.
- **A book can start from Beancount text,** such as an export: a restore. It's a copy: every
  directive gets a new ID (IDs are unique across books), tombstones are dropped, and the text's
  title gives way to the new name. Text that doesn't parse creates nothing.
- **Deleting a book is for good,** behind typing its name, with Export offered alongside. The
  ledger tombstones every directive and marks the book deleted rather than dropping its row, so
  the next incremental backup carries the deletion (the chunk's tombstones, and the backup's
  `deleted_books`). `app` then forgets everything it kept about the book, in one transaction.

### Scheduled transactions

The scheduler is a participant like the importers: when a template comes due, it stages `!`
entries.

- **Salary is the motivating case:** one template, monthly, with gross pay, taxes and deductions,
  and the net deposit.
- **Amounts can vary from one occurrence to the next,** so each split of a template can carry
  a **match tolerance** (an amount either way, default 0). An import within it matches, and
  confirming the match takes the bank's amount; the blank split absorbs the difference.
- **When the real deposit arrives through the bank feed, it gets matched, not duplicated.** See
  the resolver pipeline below.

As built in M3:

- **Schedules live in `app`:** a rule plus a transaction template (no date or flag), owned by a
  user, versioned like every edit.
- **The rule is small, not RRULE:** every N days, weeks, months or years from a start, until an
  optional end; months on the start's day or listed days (or the last day), clamped to short
  months; weekends kept or moved to the Friday before or Monday after. One shared module
  (`src/shared/schedule.ts`) computes and describes it for both the server and the PWA.
- **The generator** runs in `app` at startup, after saves, and once a day just after midnight
  in each book's time zone (a book setting in `app`, defaulting to the browser's), acting as the
  owner. An occurrence is staged on its (weekend-adjusted) date as a transaction marked
  `schedule`/`schedule-date`: unconfirmed for review, or confirmed if the schedule confirms
  automatically. The bank's row matches it on import (M2). **One that came in first is taken
  in** (2026-12-01; "Merging" below).
- **Each occurrence is staged once.** A schedule's `last_applied` date is the last nominal date
  it ran for; the generator stages from after it (or from the start) through today. So "Not
  this time" (deleting an unconfirmed occurrence, distinct from review's "Skip") is for good. A new
  schedule starting in the past stages everything since its start.
- **Editing resets a schedule to now:** its unconfirmed occurrences from today on are deleted
  (not ones an import matched) and staged again as edited; dates already past are never staged
  by an edit.
- **Upcoming occurrences** (16 days) show in account ledgers as grayed rows with a projected
  balance, and on the Schedules page.
- **Failures are per schedule:** the error is kept and shown, and retried on the next run.
- **"Repeat…" keeps none of the transaction's own meta but `budget`** (Kael, 2026-11-13). The
  rest says where that one transaction came from (a bank row's `source`, `import-batch` and
  `import-id`, a receipt's, an order's, a schedule's), and copied into the template every
  occurrence claimed it too: a payroll schedule made from a bank row staged each paycheck with
  that row's import ID. Being left out of budgets is a person's choice about the payment, so it
  repeats. What's kept is a list of what to keep, not of what to drop, since new sources add new
  keys. Splits' meta (a memo) is kept.

### The resolver pipeline: matching and categorization

Matching an import to an existing entry and guessing its category are one job: deciding what each
incoming transaction is. The job runs on **batches**, because the context is large and should be
built once per batch, not once per transaction.

```
resolve(batch: IncomingTxn[], context: Context) -> Resolution[]   // a subset; the rest pass on

Resolution =
  | { kind: "match",    txn, existingId, confidence }   // same event as an existing entry
  | { kind: "proposal", txn, postings,   confidence }   // a guessed categorization / split
```

**Resolvers are chained.**

- The batch passes through an ordered list of resolvers.
- Each one resolves what it can and passes the remainder to the next.
- Anything left at the end is staged with no proposal.
- The chain is configured per installation.

The default chain:

1. **`matcher` (built in):** finds existing entries that represent the same event. These include
   staged scheduled legs, mirrored legs, manual entries, and overlapping imports from another
   source. The criteria:
   - same account
   - date within a few days
   - exact amount, unless the existing entry's amount is marked as an estimate

   As built in M2:
   - **Only transactions already in the imported account match.** Guessing transfers across
     accounts would match far too much. A transfer is recognized because the first import's
     side was categorized to this account; then it's simply a transaction here.
   - **Not ones this account's imports already hold** (staged or matched), so two identical
     coffees in two files stay two.
   - **Every candidate is linked to the row,** best first. Each transaction goes to one row: the
     best pairs are taken first, and a row whose candidates were all taken is staged, its
     candidates still linked.
   - **A matched row adds nothing:** it holds the existing transaction, and the books don't
     change.
   - **No match is final until it's confirmed in review,** where it can be moved to another
     candidate, swapped with the row holding one (one operation, since a held transaction can't
     be taken), or undone ("Not a match" stages the row on its own). **Except a match with a
     transaction already confirmed, which is final at once** (Kael, 2026-11-12, reversing the
     first call: a receipt confirmed before its bank row came in went back to review, and
     "confirmed transactions should stay confirmed even when they match"). It takes the bank's
     amount within a scheduled split's tolerance as confirming would; one that can't is left
     proposed. So two coffees typed by hand and matched crossed stay crossed (the same amounts,
     a day apart), and a wrong match with a confirmed transaction isn't offered for undoing.
   - **A candidate deleted since isn't offered** (Kael, 2026-11-21: "just fix that now"): a
     row's candidates are kept as its import found them, so review asks the ledger which it
     still has (`proposedMatches`) and leaves the rest out, and moving a row to one is refused.
     Checked when read, not kept up to date on each delete: a delete can come from anywhere (a
     transaction's page, the MCP server, the ledger's API), and a review has few rows proposed.
   - **Known miss:** pairing is by proximity, not order (two coffees entered on the 5th and 7th,
     imported on the 7th and 8th, pair crossed). Swapping fixes it; order-aware assignment is a
     Polish to-do.

2. **Categorizers** (built in M4), after matching and assignment, for the rows to be staged:
   - **`rules`:** the user's own rules (account, payee, description text, amount range →
     category, optional payee, optionally confirm automatically). The most specific match wins.
     The payee is the bank's (SimpleFIN's own field), matched whole; the description's text is
     found anywhere; both ignoring case, and literal. Either may be marked a regular expression
     (`payee_regex`, `contains_regex`; Kael, 2026-12-21): JavaScript's, as typed (`\s`, `\t`,
     `\.` work without escaping again), found anywhere unless anchored; one that won't compile
     can't be saved and matches nothing. The marks aren't conditions (`specificity` counts the
     five, and a field left out isn't one: a rule sent without `payee` was once taken as having
     a condition, matching everything). **No payee key** (Kael, same day: "less confusing"): rules once matched the
     description made plain (`payeeKey`), which read as the payee and wasn't; app migration 33
     made each key a description pattern of its words in order (`keyPattern`: `costco gas` is
     `\bcostco\b.*\bgas\b`; looser, never missing what it caught), as are a migration's
     suggested rules and "Remember as a rule…" for a transaction with no payee (one with a payee
     gets "Its payee is"). History and "similar" still go by the key, unseen.
   - **`history`:** what the same payee (by payee key, exact then similar; same account first)
     was confirmed as in the last 14 months, with a confidence from agreement and volume, and
     the payee the user last gave it.
   - **External providers,** configured per installation (`CATEGORIZERS`), speaking the
     [categorizer API](categorizer-api.md) we define as the system of record. Built-ins
     implement the same contract, so a provider is a peer. That's how an LLM categorizer such
     as Cati plugs in; the Cati integration itself is out of scope for now.

   Each is asked only about rows not yet settled (a proposal at 0.9 or more settles one). Then
   the most confident postings and payee are applied at **any** confidence: review is where
   weak ones get corrected. Only a user's rule can confirm automatically. Proposals are kept in
   `app`, shown in review with their source, and settled on confirm (accepted unchanged or
   not), which gives an acceptance rate per categorizer; providers can get that as feedback.
   A rule's proposal keeps which rule (`proposal.rule_id`, app migration 31), and a card whose
   category is still that rule's links to it ("View the rule") where it would offer "Remember
   as a rule…" (Kael, 2026-12-21: there's a rule already); the link goes with the rule.

Resolution only proposes. Everything lands in the review queue (new transactions as `!`, matches
as proposed), with the match or proposal shown and confirmable with one tap, except what a
user's rule confirms automatically. Review also has "Also categorize N similar" (same payee key,
same account), "Remember as a rule", and Select mode for doing many at once.

**Select mode's bulk actions are one menu** (Actions ▾, `lib/bulk.ts`), the same in review, an
account's ledger and Transactions: Confirm, Categorize as… (an account picker in the bar), Edit
tags…, Fund…, Merge (below), and Suggest categories, which asks the book's AI too, when it's set up (M19's
categorizer, already there for receipts). Each says why it can't run when it can't; a new bulk
action is one more entry.

**Each bulk action is one request and one write** (`POST …/transactions/bulk`, `server/bulk.ts`,
2026-11-22). The PWA sends the selection with the versions it read, and what to do (`confirm`,
with review's proposed matches; `categorize`; `tags`, as `add` and `remove`; `fund`). `app`
reads them all at once (the ledger's list takes `id`s), works out each one's change with the
rules the PWA used to apply (`shared/split.ts`, `shared/funds.ts`, `shared/tags.ts`), and writes
them in the ledger's one atomic `transactions/changes`. Before, the PWA read and PATCHed each
transaction in turn, two requests each through the gateway and its auth check, and a match at a
time after that: tagging 46 in review took most of a minute (Kael). In the ledger alone, 46
writes one at a time took 0.88 s on a 7,800-transaction book, and 0.08 s as one batch. **One
that's changed since it was read refuses all of it** (409, `stale`): every edit is versioned,
and half a bulk edit is harder to see than none. The mutation settles only once the lists are
read again, so the next action sends their new versions. A transaction that can't take the
change (more than two splits, say) is skipped and counted, as before; a sale that needs a fund
is skipped by the server too, its matches with it.

**What a bulk action did is a toast** (sonner, 2026-11-22): it shows while the request runs, then
turns into what it did or why it couldn't. It used to be a line under the bar, which the bar
being sticky made easy to miss, and which said nothing while it ran. **Suggest categories is only a bulk action** (Kael, 2026-10-24): a button over every
unconfirmed transaction ran rules and history alone, which had already run on import, so it
rarely found anything and seemed to do nothing. Select all, then Suggest categories, does that
and asks the AI.

#### Context

Building the context is its own module, shared by every resolver, so no resolver reimplements it.
The context is **every entry from the 14 months before the batch, plus anything dated after it**
(e.g. scheduled legs that haven't come due yet). It's taken from all of the book's accounts and
never sampled. The window is measured from the batch's earliest transaction, so backfilled
imports get their own history.

- **Matching** needs every entry near each transaction's date, which the full window guarantees.
- **Categorization** gets a full year of recurrences (monthly, quarterly, annual), plus a couple
  of months of overlap to see last year's equivalent period.

The window is large, but algorithmic matching handles it easily and current LLMs take datasets
this size. We tried to design a sampling scheme and couldn't find a way to narrow the window that
didn't lose signal.

The context also carries the chart of accounts and, later, **artifacts** such as Amazon invoices
and grocery receipts that let a resolver split a single charge into several categories.

### The site and its demo video (2026-11-14)

Kael asked for a video of the features, made with the Stageshow skill, and a landing page for it
on GitHub Pages: https://luminous-money.github.io/luminous-money/. All of it is in `site/`
([its README](../site/README.md)).

- **Scenes, not screen recordings:** each feature is a short faux-UI scene in the app's own look
  (`site/src/look.css`), built with the Stageshow kit. A recording of the real app would need a
  book of plausible data, go stale with every design change, and couldn't play live on the page
  or reflow for a phone; a scene does both, and every name and figure in it is made up, so no
  real financial data can leak into it.
- **One set of scenes for the page and the video:** `site/src/scenes/index.ts` holds their order
  and copy. The page plays each as it scrolls into view; the video is recorded from the reel
  (`reel.html`), a scene at a time.
- **Recorded frame by frame on a virtual clock** (`site/scripts/record.mjs`): a real-time screen
  capture drops frames under load; stepping the kit's clock and screenshotting each frame makes
  the video the same every time.
- **A standalone npm project,** outside the pnpm workspace and the Docker builds
  (`node.Dockerfile.dockerignore`): its tools (Playwright, ffmpeg, the kit) have nothing to do
  with the app, and shouldn't touch its lockfile or images.
- **Published from a `gh-pages` branch** (`site/scripts/publish.sh`), the built `dist/` only. The
  video (about 5 MB) and its poster live there and not on main, so main's history doesn't carry
  every re-recording; `publish.sh` takes the published ones when none were recorded locally.
- **A relative base** (`base: './'`), so the build works under Pages' `/luminous-money/` and
  anywhere else.
- **Kept current by a skill** (Kael, 2026-11-24): `.agents/skills/update-marketing/SKILL.md` lists
  every asset (the page, the video, the poster that is also the app's link preview, the README,
  the repository's description, the app's pitch), how to find what changed since each was
  published (`site/scripts/since-published.sh`, from the `gh-pages` commits' "The site, from
  <commit>"), how to regenerate and publish, the voice, and the words below that don't change.
  The page and the video are published separately, so each has its own baseline.
- **The MCP server is its own scene** ("Full MCP server", 2026-11-24), not a point under
  Bring your own AI: that one is the app's AI on your API key, this one is Claude (your own
  subscription) working in the books as you. It's claude.ai in a browser on the wide design and
  the phone on the compact one, Claude's look kept neutral (no logo of theirs), our blue only on
  our tools; its figures are the reports scene's October.
- **Two ways to run it, told as two scenes** (Kael, 2026-12-04: "note the two different methods
  of deployment"): "Desktop app with phone pairing" (the desktop app's Settings pairing a phone
  through the relay) and "Or run it as a server" (the installer), last before Get started, which
  is two cards side by side (the desktop app's download; the server's command) over the steps
  both share. The video's outro keeps "Run it yourself, today." over both ways. The desktop scene
  shows the phone on the relay's own page tapping Scan the code (a real way to pair), rather than
  a camera, so the phone is on screen from its first frame.
- **Lu is its own scene** ("In-app AI Assistant"), beside "Full MCP server": Lu is the app's
  own assistant on the page you're on, Claude is your own subscription from outside. Lu opens
  over the page's right side, as the app does on a window under 64rem.
- **The pitch, in Kael's words (2026-11-16):** "Household accounting for modern life." (the
  second line keeps the white-to-cyan glow), then "Double-entry accounting to manage your
  assets, expenses, goals, budgets and loans on mobile or desktop. Open source and
  self-hostable." (Kael added "Double-entry accounting to", 2026-11-24.) The loans scene is
  "Easily manage mortgages and loans" (Kael, 2026-12-05; it was "Managing loans, made easy").
  **The scenes' titles say what the feature is** (Kael, 2026-12-05, every one renamed: "I hate
  the 'Your bank, synced', 'Receipts, itemized' construct"): a verb phrase or the feature named
  plainly ("Live sync from your financial institutions", "Attach and itemize receipts", "Amazon
  integration", "In-app AI Assistant", "Full MCP server", "Rich drill-down reports", "Budgets
  and Goals", and Kael's yes to "Desktop app with phone pairing" and the tiles "Shared books"
  and "Tags and HSA tracking"), never a noun with a twist after a comma; Lu's line opens "A rich, integrated AI
  assistant that knows your money." The skill's Voice says so. The reel's intro card and the page's `<title>` and
  `og:description` follow the same words, though the published video changes only when it's
  recorded again. **So does every headline elsewhere** (Kael, 2026-11-24): the login page's
  hero, the app's description (`index.html`, the manifest) and its link previews (`og:` tags,
  the site's poster as their image), the README's opening and the repository's description on
  GitHub.

### The MCP server (2026-11-17, built 2026-11-18)

An AI assistant (Claude, or any MCP client) works with a book as the user: `services/mcp`, at
`/api/mcp/v1`. [Its plan](milestones/.archived/mcp-server/PLAN.md) has the tools by domain and
the spike's numbers. Kael's calls, with their reasons:

- **Reading and writing at once,** one milestone: an assistant is meant to work with a book as
  Kael does, and that's mostly writing (entering, categorizing, review).
- **A service in the stack** (Streamable HTTP, behind Traefik's session check like every API),
  not a local process: one URL for every client, the phone included, installed and released
  with the rest. It has no database: every tool is a call to the ledger or `app` as the user, so
  roles and versioning hold as they do for the PWA.
- **OAuth from the start:** claude.ai's and the Claude apps' connectors sign in by OAuth, so
  without it they couldn't connect at all (below). API tokens still work as Bearer.
- **No rule for the AI's writes:** it does what the user asks, or uses its judgement, as the
  user would in the app. It stages or confirms as the app can; nothing marked its writes until
  Lu's attribution (below: Kael, 2026-11-28): every write now says it came through Claude.
- **Skills from the server:** MCP has no way to give a client a skill, so the server brings its
  own (`services/mcp/skills/<domain>.md`): one tool, `load_skill(domain)`, and twelve domains
  (base, review, accounts, budgets, reports, funds, investments, loans, schedules, reconciling,
  receipts, imports). Every other tool's description starts with its domain.
- **Gating by refusing, not by changing the tool list:** every tool is listed from the start,
  and refuses ("Load the loans skill first") until its domain's skill (and the base) is loaded
  in the session. The spike (2026-11-17) found a tool list that changes mid-conversation
  re-reads the whole conversation in Claude Code (a prompt-cache miss: on an 800k-token one,
  about $3 each time on Sonnet) unless its tool search is forced on; a refusal is only a message
  at the end. The cost is the list's size: 93 tools, about 21k tokens of definitions, which
  clients with tool search load as needed.
- **Names say what a tool does:** `read_…`, `write_…`, `delete_…`, with MCP's annotations to
  match (`readOnlyHint`; `destructiveHint` on deletes and on writes that change rather than
  add), so a client can grant reads at once (`mcp__<server>__read_*` in Claude Code; claude.ai
  groups by the annotations) and ask before deletes.
- **Curated tools, not generated from the OpenAPI document:** 82 ledger operations, many of
  them parts of one task (confirming in review is a PATCH and a settle), and none of `app`'s.
  The ledger's tools take its OpenAPI schemas (resolved inline), so they're described as the API
  is; `app`'s are written from its types. Edit tools for schedules, loans and rules name their
  add tool's fields rather than repeating the schema, to keep the list smaller.
- **Sessions** (`Mcp-Session-Id`) are in memory, bound to the user who started one, holding
  which skills are loaded; unused for 12 hours, or after a restart, a client starts a new one
  (MCP says it must on a 404) and loads the skills again when a tool says so.
- **Left out:** creating or deleting books, sharing, setting up bank and Amazon connections, AI
  and book settings, migration, the system page and the user's account (management, done in the
  app); and, until there's a way to send a file through MCP (**uploads**, later: Kael), capturing
  a receipt or importing a file. Reading a receipt already attached is in.

**OAuth in `auth`** (claude.com's connector requirements, and MCP's authorization spec):

- **Discovery:** `/verify`, asked about a request on its way to `/api/mcp/`, answers a 401 with
  `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/api/mcp/v1"`
  (Traefik passes the refusal on). That document (RFC 9728) names the resource as the URL the user
  types into Claude (`https://<host>/api/mcp/v1`) and `auth` as its authorization server, whose
  metadata (RFC 8414) is at `/.well-known/oauth-authorization-server`. Both are `auth`'s, at the
  root, routed without the session check. The host is `LUMINOUS_MONEY_PUBLIC_URL`, or the
  request's forwarded scheme and host.
- **Registration is dynamic** (RFC 7591), for public clients only (no secret: PKCE instead).
  Client ID metadata documents (which Claude prefers when advertised) aren't offered, so `auth`
  never fetches a document from outside. Redirects are `https`, or loopback on any port (RFC
  8252: Claude Code's).
- **The consent is the PWA's** (`/ui/authorize`, the authorization endpoint): logged out, the
  login comes first on the same address; then "Claude wants to use Luminous Money as you", Allow
  or Deny. It posts to `auth`'s `/oauth/authorize` with the login's cookie (the Origin check
  holds), which checks the client and the exact redirect and answers where to send the browser.
  A request whose app or redirect can't be trusted is shown as an error, never redirected.
- **Codes** are single use, five minutes, hashed (`oauth_code`); one used twice ends the session
  it was traded for. S256 PKCE only.
- **A grant is a session** (method `oauth`, the app's name as its device, `client_id` and
  `audience` on it; auth migration 3), so it has the browser's rotation, reuse detection and
  limits, and ending it stops its token at once. The Account page lists these under **Connected
  apps**, with Disconnect. Its refresh token is traded only at `/oauth/token` (form-encoded or
  JSON, RFC 6749 errors), never at the browser's `/token`.
- **Audience-bound tokens:** an app's access token's `aud` is the MCP server's URL, and `/verify`
  lets it through only on the way to `/api/mcp/`; it's refused everywhere else, `auth`'s own
  routes included. The `mcp` service reaches the ledger and `app` inside the stack with
  `X-User-Id`, so the token goes no further than the tools.

### Lu, the in-app assistant (decided 2026-11-28, built 2026-12-01, `v1.15.0`)

An AI assistant inside the app, opened from a circle in the corner. [Its
plan](milestones/.archived/lu/PLAN.md) has Kael's brief, the design, what the build settled and the
calls made without asking; [the overview](milestones/.archived/lu/overview.html) explains it in
pictures. Kael's calls, with their reasons:

- **A chat is the person's, across their books:** an assistant that compares the household's book
  with a personal one, or follows you from one to the other, can't be bound to one book. Each call
  is checked against the person's role in its book, so Lu's reach never exceeds theirs.
- **Lu acts freely, as Claude does over MCP:** no confirmations and no Undo, as decided for MCP (an
  assistant is meant to work as the person does). What protects the books is what it can reach
  (below), and attribution.
- **It reaches all of the person's config but sharing, keys, connections, deleting books and their
  account:** Lu reads text written by others (bank descriptions, receipt lines, Amazon items), any
  of which could carry instructions. Since it doesn't ask, what could give a book away or take over
  an account stays out of its reach, as it does for MCP. It has no web tools either, so nothing it
  reads can send data anywhere.
- **Chats are private; memories are the person's or a book's.** A book's memories are shared with
  its writers and take over the AI page's guidance, so categorizing and receipts learn from what Lu
  learns: one store.
- **A key of the person's, chosen for Lu, pays,** since a chat spans books. Chats are their own
  bucket in the AI's costs (`chat`, `routine` for routines' runs, `reflect` for the nightly look
  back), counted against the person rather than a book.
- **Routines are saved prompts with triggers** (by hand, a schedule, an event); each run is a chat.
- **Every write says who it was for and through what** (`X-Acting-Via`: the app, Lu, a connected
  app by name, an API token), stamped by `auth` so it can't be forged from outside. MCP's writes
  are included, which reverses "nothing marks its writes" (above).
- **Evals run when wanted, not on every push:** locally, or by a workflow started by hand, since
  they spend real money. A fingerprint of what the model sees says when a change could affect Lu
  at all.

Kael's answers when the build started (2026-12-01):

- **Without a key for Lu, every way into it is hidden** (the circle, Select mode's Ask Lu… and Add
  to chat, Ask Lu about this): an assistant that can't answer shouldn't be offered. The key is
  chosen on the AI page ("Your key for Lu"), which is the one place Lu shows without one.
- **Learning runs nightly, never reads a chat twice, and needs no confirmation:** what it learns
  is a memory, told as a notice ("Lu learned: …") with Forget beside it. Deleting what you don't
  want is cheaper than approving everything.
- **Files in a chat early:** photos, PDFs and CSVs, which Lu reads and can turn into a receipt's
  transaction, an import, or an attachment.
- **MCP getting Lu's skills and memories:** wanted, low priority; not built (M99).

What building it settled:

- **`lu` is a service of its own; its model calls go through `ai`.** `ai` answers and never
  writes books, and Lu writes; keys never leave `ai`, which runs one model step at a time (`POST
/me/chat`, streamed as JSON lines) and prices it, so nothing else talks to a model. Lu's tools
  are MCP's, moved into `@luminous-money/tools` (each tool says the surfaces it's on: Lu's
  settings tools are Lu's), plus its own (blocks, the working set, memories, skills, routines,
  files).
- **A turn runs on its own and streams.** The person's message starts it and the request answers
  202; the PWA follows the chat's events (server-sent, resumed by `Last-Event-ID`, a heartbeat
  every 15 seconds and `X-Accel-Buffering: no` for Emmer's nginx). Closing the panel doesn't stop
  it; a restart does, and the chat says so.
- **The transcript is append-only, and the app's context is one system message per turn**, right
  after the person's message (the API's mid-conversation system messages: the operator's channel,
  apart from tool results, which may carry text from outside). It says only what's new: the page,
  the date, working-set changes, a book's memories the first time the chat is in it. A model
  without system messages (Sonnet 5) is told it in the person's turn instead.
- **Files are kept by reference** (`lu_file` in the transcript, the bytes in `lu-files/`), read in
  each time the model is asked, so the transcript stays small.
- **Blocks are live:** Lu's `show_*` draw the app's own rows and bars, fetched when shown, so they
  say what's true now. Only `lu://` links are links in Lu's text.
- **Attribution is kept where each service keeps its changes:** the ledger's change rows (an
  ASGI middleware puts the request's actor in a context variable the store reads, so no call site
  passes it), and `app`'s `activity` table (one middleware for rules, schedules, loans, settings and
  file layouts). `app` passes the request's via on to the ledger (`AsyncLocalStorage`).
- **The book's guidance becomes its first memory the first time its AI categorizes:** `ai` asks
  `lu` for the book's memories, handing over the old guidance once; without Lu, the field as
  before. With Lu deployed, the AI page points to memories instead of the field.
- **Events come from `app`** (a sync's or an import's staged transactions, a receipt) inside the
  stack; Lu works out the rest itself: the review queue past 25 after a sync, a budget past its
  target hourly, a month's first day.
- **A routine's run has a ceiling** ($0.50 to start), events are gathered for 10 minutes, and three
  failed runs pause it. **The nightly look back only reads and records** memories and skills: any
  other tool is refused in it.

### The desktop app (decided 2026-11-30, built 2026-12-01)

An Electron app that runs the whole stack on one computer, the PWA unchanged in its window, with a
tray and Settings to manage it ([its plan](milestones/.archived/desktop/PLAN.md), `apps/desktop/`). Kael's
calls and what building it settled, with their reasons:

- **The services run natively, as child processes,** from runtimes the app bundles, not in
  Docker: needing Docker Desktop wouldn't be self-contained. It's another host for the same
  services, which "no host-specific paths in the app" (above) already allows: every service took
  its port, data folder and neighbours from the environment.
- **A host apart from the window** (Kael, after the spike): the services run under the host, a
  process of the app's own executable with no window, and the window, tray and Settings are a
  client of it on a Unix socket. Closing the window, or the app crashing or updating, leaves the
  books running, as a server keeps running with no browser open; it's the server's shape again
  (Docker and `luminous-money` there, the host and the tray here). Electron stays for the window:
  the PWA is tested on Chromium, where Tauri's system webview is WebKit, and the shell is a
  quarter of the size.
- **The host is the app's executable in Node mode** (`ELECTRON_RUN_AS_NODE`, since 2026-12-03,
  Kael: the size and memory): it only runs processes, and as Electron with no window it still
  had Chromium's (GPU, network, zygotes), 440 MB of the stack's 1 GB; in Node mode it's one
  process of 120 MB. It reads its code from app.asar. An AppImage's files exist only while it
  runs, so from one the host is started through the AppImage, mounted afresh, its entry found
  under `APPDIR`; AppRun adds `--no-sandbox` where user namespaces are restricted unless it's
  there already, and Node refuses it as an option, so the host is given it after `--`, as the
  script's. The control socket is its single-instance lock (a second can't listen on it); it
  reconnects remote access when the clock jumps between ticks (a computer waking), where
  Electron's `powerMonitor` said so before. Until 1.18 it was Electron with no window, with a
  Chromium profile of its own (`host-profile/`, removed at its first start in Node mode).
- **At login, not at boot:** the books are the user's, in their home folder. Start at login opens
  the app hidden (macOS's login items, `~/.config/autostart` on Linux), which starts the host.
  Before anyone logs in is a system service: a server deployment.
- **A new version takes the host over, backing up first,** as `luminous-money upgrade` does: the
  app stops a host of another version and starts its own; the host backs up before a new
  version's first start; a new version opened while the old one runs is handed over to.
- **The gateway reads the release's `routes.yml`,** only each `http://<service>:<port>` pointed at
  a local port, so the routes, the session check, the headers and the PWA's policy aren't written
  twice. A test fails when compose.yaml has a service the desktop doesn't run, or the routes name
  one. **Since 2026-12-03 it's the host's own, in Node, not Traefik** (Kael: "fine to just write
  our own gateway if we're not getting any real value out of Traefik"): on a desktop Traefik did
  prefix routing, forwardAuth, three header policies and a redirect, for 185 MB on disk and
  86 MB running, the stack's biggest process. `gateway.ts` does what routes.yml uses, from that
  file (staged as JSON), and refuses at start anything else it finds there (another rule, a
  middleware or header option it doesn't know), so a route added for the server stops the
  desktop's tests rather than being passed over. Before Traefik went, the two were run side by
  side on the same routes with an echo for every service (22 kinds of request: forwardAuth's
  request, the identity headers it replaces, X-Forwarded-*, the headers over the service's,
  redirects, 404, streaming): no difference left. The server keeps Traefik (HTTPS, certificates,
  metrics).
- **Everything listens on loopback** (`HOST`, a setting the four TypeScript services gained,
  unset on a server). The internal key the first plan had (the services checking one the gateway
  adds) is left for remote access: on a personal computer, only another of its accounts could
  reach the ports.
- **The gateway's port is chosen once and kept:** the origin is what the PWA's service worker,
  cookies and storage belong to.
- **The settings are a `.env` with a server's keys,** so a desktop backup restores on a server and
  the other way round; the backup file is a server's (`ledger.snapshot`'s tar with the `.env`).
  The desktop's own settings are `LUMINOUS_MONEY_BACKUP_*` keys, which a server ignores. Edits are
  versioned like every other: the file's modification time is the `updated_at` sent back.
- **Setup registers the allowed users** (Kael), as a private server does, so nothing changes when
  remote access comes; the one setting up is the admin. **It makes the admin's account too**
  (Kael, 2026-12-03): step 1 takes their name, email and password, saves the email (allowed, and
  the admin), then signs up once the stack is up, in a hidden page of the window's own session,
  so the window opens signed in (Setup run again over an existing account signs in instead).
  Step 2 adds anyone else's email, or is skipped: the instance is private either way, and
  Settings adds more. A settings change saved while the stack is still starting restarts what it
  touches once it's up: those already launched had the settings as they were. A desktop has no email, so its allowed
  emails are **confirmed by the operator's word**: `LUMINOUS_MONEY_CONFIRMED_EMAILS` (a setting
  auth gained, useful to any server without email) confirms an account when it signs up or logs
  in. A forgotten password is a reset link made in Settings (auth's `reset-link`).
- **The system page says the desktop's way** (`LUMINOUS_MONEY_DEPLOYMENT=desktop`): download the
  new version, the tray's Back up now, the logs in Settings.
- **Python is python-build-standalone 3.12,** each service's packages in a folder of its own
  (`uv pip install --target`) on `PYTHONPATH`: relocatable, where a venv's interpreter link isn't.
  Beancount has wheels for every platform.
- **The TypeScript services run on a bundled Node 24,** as the images do, on every platform.
  Electron's own Node is built on BoringSSL, which has no `crypto.argon2`: on macOS (which used
  it, to save the size of another Node) signing up failed with ERR_CRYPTO_ARGON2_NOT_SUPPORTED
  (Kael's first run, 2026-12-03). On Linux, sharp's libvips and Electron's binary each bring a
  GLib besides, and every image logged GLib-CRITICAL errors.
- **Amazon's Chromium is downloaded the first time a sign-in needs it** (Kael), by shops itself
  (`ensure_browser`), into the app's folder; a server's image has it already.
- **Unsigned until it's proven out** (Kael): macOS builds are ad-hoc signed, which Apple silicon
  needs to run them at all, so updates are downloaded by hand (electron-updater can't update an
  unsigned Mac app); the tray says when one's out.
- **Remote access is a milestone of its own** (Kael); **size is for later** (Kael): 400 MB, 1.2 GB
  unpacked (Electron 274 MB, shops' Playwright 209 MB, Traefik 178 MB). **Then the easy part of
  it** (Kael, 2026-12-03, "any low-hanging fruit that doesn't require a total re-architecture"):
  Playwright's driver runs on the bundled Node (`PLAYWRIGHT_NODEJS_PATH`) rather than its own
  (122 MB); staging keeps only this platform's native packages (the workspace installs every
  image platform's: 30 MB on Linux, more on a Mac); echarts is the PWA's alone, a dev
  dependency of the app's, bundled by Vite (67 MB, the app's image too); Chromium's strings in
  English only. 1.2 GB unpacked to 990 MB, the AppImage 390 MB to 335 MB (released: 319 MB, the
  dmg 358 to 279 MB). **Measuring memory, PSS, not RSS:** RSS counts the pages processes share
  (Node's binary, Chromium's) in each, and overstated it; in PSS, the host in Node mode saved
  about 100 MB (a windowless Electron is 130 MB over seven processes, Electron as Node 29 MB),
  not the 300 MB RSS said. The stack then: 444 MB, Traefik 86 of it. **Then Traefik**, above:
  the host's own gateway. **Not done: the TypeScript services in one process** (Kael asked to
  try it, 2026-12-03). As worker threads in one Node they work, but save nothing: 184 MB PSS
  against 186 as five processes, since what each costs is its own V8 isolate and modules, which
  a worker has as a process does; Node's binary was shared already. One isolate for all five
  would share its runtime, but not their modules (each its own node_modules), and they'd share
  one process.env, which each reads at start. The experiment is on the `desktop-workers`
  branch.

### Remote access (planned 2026-12-01, revised 2026-12-02)

An instance (the desktop app, or a server deployment such as a Raspberry Pi at home with no
public domain) reached from a phone anywhere: directly when it can be, through a relay when it
can't ([its plan](milestones/remote-access/PLAN.md)). Kael's decisions, and Claude's calls (which
await Kael's review), with the reasons:

- **The relay is trusted to serve its loader and service worker honestly, not with the data**
  (Kael, 2026-12-02: "you are choosing to trust that proxy. However, you are not choosing to give
  that proxy all of your data"). Any web app that encrypts in the browser rests on the same trust
  (Proton Mail's and Bitwarden's web vaults). What the relay stores, logs or carries is
  ciphertext; only changing the code it serves would get past that.
- **No subdomain per instance** (Kael): the first draft's TLS passthrough to
  `https://<id>.<relay-domain>/` with per-instance certificates was set aside as clunky. The phone
  runs on the relay's one origin, one instance per browser per relay (several only if easy, Kael;
  they aren't: a service worker can't read a tab's `sessionStorage` or reliably tell which tab a
  reload or a new tab came from).
- **The encryption is an endcap** (Kael: "an ingress/egress motion, not built deeply into the
  app"). It lives only in the relay's service worker and connector on the phone and the `remote`
  endpoint on the instance, which runs only when remote access is on. No service or PWA file
  changes, a direct install (Emmer) never runs it, and a check in `pnpm test` keeps the app's
  services free of `@luminous-money/remote`. The relay answers the PWA's own `/ui/sw.js` with its
  service worker, so the PWA's unchanged registration installs the endcap. The one edit in
  flight is a `<script>` tag for the connector, added to the app's HTML under a relay, since only
  a page can hold a WebRTC connection.
- **Servers support it as well as the desktop** (Kael): the endpoint is one service, `remote`, a
  container under compose's `remote` profile on a server (managed by `luminous-money remote …`,
  not a page in the app) and a child of the desktop's host.
- **Direct when possible, relayed when not, switching by itself** (Kael: as Syncthing does).
  The app's origin is the relay's, so the path is switched underneath it, request by request: a
  WebRTC data channel (the browser's own NAT traversal, no certificates or DNS names), set up by
  a sealed request through the relay and trying the LAN and, with the relay's optional STUN, a
  path through the routers. Requests start relayed, move to the channel when it opens, and are
  resent through the relay when it fails; the endpoint keeps writes' answers by request ID, so a
  resent write is never done twice. Mixed content and the lack of a LAN certificate rule out
  plain requests to the instance; WebTransport has no Node server yet; Plex-style LAN names bring
  back per-instance DNS and trip routers' rebinding protection. As built (`v1.18.0`): pages
  always go through the relay (a reload mustn't wait on a page that's going away); the page
  holding the channel acknowledges each request at once, so a page that's gone is noticed in a
  second; the endpoint notes a request's ID as soon as it reads it and reads a request it
  doesn't need to its end (cancelling a stream's reading side would end its answer too).
- **Pairing: a 256-bit secret in the QR code's fragment** (never sent to a server; Kael approved
  it over a typed phrase, which as the key would be crackable offline by the relay that records
  the traffic). It authenticates an X25519 exchange, so each device gets a key of its own, kept
  non-extractable on the phone; a lost phone is removed alone, and a secret seen later opens
  nothing the relay recorded.
- **Sealing:** AES-256-GCM in chunks, keys per request by HKDF, chunks bound to their request,
  direction, number and end; request IDs and times checked within a window against replays.
- **The endpoint sends opened requests to the gateway's plain HTTP entry point,** with the
  phone's address as `X-Forwarded-For`: no service, route or policy changes. Auth's cookies live
  in the service worker's own jar, since a response it builds can't set cookies (Kael: fine). It
  passes no `Origin` on (as built): the service worker already keeps writes to the app's own
  pages, and auth, with email, compares `Origin` with its public URL, which a relay's never is;
  to the services a sealed request is like a script's, and auth lets those write.
- **Off, it's absent:** compose.yaml's `remote` service is under a profile `luminous-money
remote on` adds, the desktop's supervisor runs it only while it's on (its optional services),
  and the endpoint itself idles unless `LUMINOUS_MONEY_REMOTE_ACCESS=on` (Swarm ignores
  profiles). Backups take `data/remote` along by adding it to the tar beside `.env`; the ledger's
  restore already unpacks any `data/` member, so no service changed for it.
- **A relay is its own compose file, not an install mode** (as built): `compose.relay.yaml` and
  `relay.env.example` in each release, its HTTPS the release's gateway image (a profile) or a
  proxy you have. `luminous-money`'s install, upgrade, status and backups all assume an instance;
  a relay keeps nothing and has one service. Its web build is deterministic, so the release's
  `relay-web.sha256` is read from the published image itself.
- **The relay keeps no state:** an instance's ID is the hash of its key (Syncthing's way),
  pairing IDs live in memory, and it's plain HTTP behind any TLS front. Each release publishes
  the hashes of what it serves to phones, and every instance checks its relay against them daily.
- **A public relay has limits on its whole, not only per instance and per address** (Kael,
  2026-12-03, keeping Emmer's public): anyone can open a tunnel, so per-address limits alone
  leave a relay's connections and bandwidth to whoever brings enough addresses.
  `LUMINOUS_MONEY_RELAY_MAX_TUNNELS` (1,000 by default) caps the WebSockets open at once
  (handshakes included), and `LUMINOUS_MONEY_RELAY_TOTAL_BYTES_PER_SECOND` (off by default) is one
  bucket every tunnel also draws from. For a relay on a home connection, kept under its upload,
  or behind a proxy whose connections other sites share. Addresses are read as auth reads them
  (Routing and auth).

## Architecture

The design separates four things:

- **Shared state:** the ledger database.
- **Participants:** anything that proposes entries.
  - importers: SimpleFIN, CSV upload, manual entry
  - the scheduler

  Adding a source means adding a participant, not changing the pipeline.

- **Routines:** the resolver chain, the context builder, and price fetching.
- **Views:** the PWA: the review queue now, then the chart of accounts, the general ledger and
  reports.

```
                        ┌──────────── traefik (upstream) ────────────┐
  operator's proxy ───▶ │  path routing · forwardAuth ─▶ auth /verify │
                        └───┬──────────────┬───────────────┬─────────┘
              /api/auth/v1  │ /api/app/v1, │ /api/ledger/v1│
                            │ /ui          │               │
                            ▼              ▼               │
                     ┌──────────┐ ┌─────────────────────┐  │
                     │ auth (TS)│ │ app (TS)            │  │
                     │ users,JWT│ │ participants        │  │
                     └──────────┘ │ context + resolvers │  │
                                  │ PWA + API           │  │
                                  └──────────┬──────────┘  │
                                             ▼             ▼
                                  ┌─────────────────────────────────┐
                                  │ ledger (Python)                  │
                                  │ system of record (SQLite)        │
                                  │ Beancount engine: booking,       │
                                  │ validation, BQL                  │
                                  │ import/export · backup chunks    │
                                  └─────────────────────────────────┘
```

### Services (initial)

| Service   | Language   | Role                                                                                                                                                                                                                                                                                     |
| --------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `traefik` | upstream   | The only exposed port. Routes by path prefix; forwardAuth to `auth`.                                                                                                                                                                                                                     |
| `auth`    | TypeScript | Sign-up, login, sessions and tokens, accounts, and the verify endpoint for forwardAuth. Owns users and their identities.                                                                                                                                                                 |
| `ledger`  | Python     | System of record for all books. Runs the Beancount engine (booking, validation, BQL). Owns Beancount import/export, the change log and backup chunks.                                                                                                                                    |
| `app`     | TypeScript | Serves the PWA (React + Vite + `vite-plugin-pwa`) and its API (Hono): CSV profiles and imports. Hosts the participants, the context builder and the resolver chain, and owns import history (later schedules too). Modules get split into their own services only when there's a reason. |
| `ai`      | TypeScript | Everything AI (M16): each book's AI settings and sealed credential, the providers (Claude; a fake for tests), and reading receipts for `app` to stage. Reads; never writes books.                                                                                                        |
| `mcp`     | TypeScript | The MCP server: AI clients work with a book as the user, through the ledger's and `app`'s APIs (the tools in `@luminous-money/tools`), with skills to load first. No database.                                                                                                           |
| `lu`      | TypeScript | Lu, the in-app assistant: people's chats, working sets, memories, skills and routines; the turn runner, acting as the person through the same tools, its model steps through `ai`.                                                                                                       |

## The review app

The main custom build: a mobile-first PWA. Features, in priority order:

1. **Process staged entries:** confirm a match or proposal with one tap, or change it.
2. **Bulk categorization:** select many entries and assign them at once.
3. **CSV import:** upload a bank export from the phone.
4. **Scheduled transactions:** define templates and see what's due.

It also needs a book switcher (M6).

### Enter is a new line to Lu (Kael, 2027-01-01)

Messages to Lu are often several lines, and a phone's keyboard has no Shift+Enter, so Enter
writes a new line and Ctrl+Enter or ⌘+Enter sends. Send says so where there's a mouse and room
(a desktop); a phone has the button.

### Its look: the original Luminous Money's

Reskinned from the original Luminous Money app (2026-10-23; its files are in
`../.archive/system`): its palette and its Lu logo, on our own layout, in light and dark.

- **Light:** a light gray behind white cards, a dark gray text, and its blue (`#0062a8`) as
  the accent. (The original's `#efefef` and `#333` became cooler grays in the design pass,
  2026-11-14.) **Dark:** its deep blue (`#003052`), cards a tenth lighter (as
  its panels were), white text, and its cyan (`#0ff`) as the accent, with dark text on it
  (`--on-accent`). Green and red keep their meaning (money in and out), brighter on the blue.
  The accent is `--accent`, not a color's name, so the next reskin is a change of values.
- **The Lu logo** (`public/icon.svg`) is the original's two drawings: the filled icon (its blue
  gradient) on light backgrounds, the outline in white (as its top bar drew it) on dark ones;
  the SVG switches itself by color scheme, so the favicon follows too. "Lu" is the Dongle font
  (SIL Open Font License) turned into paths, so nothing depends on the font being there. The
  PNG icons are rendered from it (`pnpm icons`): full bleed for iOS and Android's masks, which
  round and crop them. The maskable one keeps "Lu" inside the circle Android's launcher shows
  (an adaptive icon's middle 72dp of 108dp, a radius of a third), not just the spec's safe zone
  (a radius of 40%): sized for the safe zone, the installed app's icon was cut at the corners.
- **On a phone, signed in, the logo stands alone:** "Luminous Money" is long, and the camera,
  the book switcher and the menu need the room.
- **The footer is the brand,** the Lu logo small beside "Luminous Money" (Kael, 2026-11-06). It
  said "Early build · nothing here touches real money yet" until real books were kept here.

### Errors, loading, connection and new versions (2026-11-14)

From Kael's design pass ("a red 409 with no explanation"; pages and boxes blank while loading;
offline; picking up a new version).

- **Every refusal says what it means.** The services' details are fragments written for an API
  caller ("the loan changed since it was read"); the PWA shows them as sentences (`sentence` in
  `format.ts`, through `explain`). A response with no detail (a proxy's page) gets words for its
  status as well as its number (`statusMessage`), for every status, not just 5xx.
- **A stale edit is told apart from the other 409s.** A 409 can be a version that moved on, or a
  conflict with what's saved (a name already taken, the owner's role): the ledger and `app` mark
  the first with `code: "stale"` (`errorBody` in `api.ts`; the ledger's `StaleVersion` handler).
  Only that one reads "This changed somewhere else since you opened it, and has been reloaded",
  and the PWA reads everything again on one, so that's true; the others say their own reason.
  The code rather than matching the message, so wording can change freely.
- **Loading says so.** One `Loading` (a spinner and a word) everywhere a page or a part of one
  waits, fading in after a quarter second so a quick load never flashes it; a placeholder box
  (a chart's) carries the spinner too, and the app's start (the session, then the books) shows
  it rather than a blank page. Review's cards wait for what all of them show (the chart, funds
  and tags) and come in at once, rather than each filling in.
- **Offline, or the server not answering, is said at the top** (`Banners`): React Query already
  pauses while offline and sends held saves once back, and reads again on refocus and
  reconnect; the banner says so. A server that doesn't answer (no response, or a proxy's 502 or
  503: `serverReachable` in `session.ts`) is asked again every 15 seconds, and everything is read
  again once it answers.
- **A new version comes in without losing work** (`lib/updates.ts`). The service worker is
  `registerType: "prompt"`: a new release installs and waits. The app asks for one every 15
  minutes and on coming back into view, and reloads into it at the first quiet moment: no field
  typed in since the page was opened, none focused, no dialog open, no save on its way; and the
  app out of view, or moving to another page, or 30 seconds without a tap or key. Until then a
  banner says a new version is ready, with Reload. "Typed in" is read from the document
  (`input` events), so no form has to declare it. The first release with this still waits for
  the old worker's tabs to close: the old one never listened.
- **Reload waits for the new worker to be active, then reloads, whatever happens** (Kael,
  2026-11-16: Reload did nothing in the installed app on his phone). vite-plugin-pwa reloads
  only when the new worker takes control of the page, and a page no worker controls (opened
  before one was installed, or by a hard reload) is never taken over: there the new worker
  activates at once, the banner shows, and Reload had nothing to wait for. Now `reloadNow`
  tells the waiting worker to take over, waits for it to be active (at most 10 seconds), and
  reloads; with none waiting it just reloads. The button says "Reloading…" meanwhile. The
  browser test (`updates.spec.ts`) installs a byte-different "old" worker and lets the real one
  be the update, in a controlled page and in an uncontrolled one; it runs full Chromium told the
  suite's `http://traefik` is safe, since nothing else there has a service worker at all.

### The design pass: how it looks and moves (M20, 2026-11-14)

"It feels like open source software" (Kael). What made it so, and what replaced it; the list is
[M20's plan](milestones/m20-design-polish/PLAN.md).

- **One typeface, self-hosted:** Geist (Kael's choice; Fontsource's variable files, served with
  the app and precached, so no font CDN sees who uses it and it works offline), with figures in
  columns so money lines up. The system's font differed by device and had no tabular figures
  to rely on.
- **Depth over outlines:** cards on the paper with a faint shadow; controls raised white with a
  firm edge; primary filled. Quiet things (icons, menu items, text buttons) have no edge.
  Neutrals are cooler grays, every text color AA (4.5:1) on paper and cards; field edges stay
  short of 3:1, which reads heavy, and fields have labels.
- **Nothing depends on hover** (phone first): hover only adds emphasis. Explanations open on a
  tap (`Info`), folded parts on a tap (`More`, ⋯, the menu's sections). Touch targets are 44px
  (small marks get an invisible larger hit area).
- **Navigation is grouped and shared:** one `Nav` for the phone's drawer and the wide screen's
  sidebar; the everyday places always shown, the rest in sections that fold, the one holding
  the page you're on always open. The drawer is a modal dialog (focus inside, the page inert).
  **Review carries its count** (Kael, 2026-12-04): a red badge, as many as Review's page says
  are left (unconfirmed, plus those up for a proposed match), from the same queries, so the two
  agree and refresh together; none at 0, "99+" past 99. Counted without fetching the matched
  transactions themselves (`useReviewCount`). Review itself fetches the queue again on arrival
  (`fresh`), since the badge keeps it cached and rules or the AI may have changed it since. Only
  the item has it, not the phone's Menu button (not asked for).
- **Fold away the occasional, but say what's set:** "More" on a transaction and a review card
  holds funds and Exclude from budget, and its summary line names what's set, so folded isn't
  hidden; it opens itself when something there blocks saving. ⋯ holds actions taken now and
  then (Repeat…, Delete; an account's Reconcile, Edit, Sync now), as a disclosure of plain links
  and buttons rather than an ARIA menu (simpler for screen readers, and Tab works).
- **Sticky where it saves a scroll:** the masthead, frosted; an editor's Save and Confirm, a
  frosted bar. `scroll-padding` keeps what's scrolled to clear of both.
- **Fieldsets keep their semantics, lose the look:** the legend floats, so it's a heading inside
  the group rather than a label cut into its border.
- **Find on page** for the installed app (no browser chrome, so no browser find, and no page can
  open it): the CSS Custom Highlight API marks matches without touching the page.
- **Share page**, under Find on page, also only in the installed app (`lib/installed.ts`'s
  `installedApp`, which Find uses too; and the dev server): it has no address bar, so no way to
  copy where you are (Kael, 2026-11-17). It opens the system's share sheet with the page's
  address (Android's has Copy), closing the phone's menu; with no share sheet, it copies the
  address and says "Link copied".
- **Back is breadcrumbs, made from where you came from** (Kael's round, 2026-11-14): a lone "‹
  Home" on an account opened from the Accounts page was never where he wanted to go. A page's
  trail is the page it was opened from (`?back=`, kept with its query so review comes back to
  the same card) with that page's own trail above it, or, opened directly, its structure: an
  account under its parents under Accounts, an item under its list, everything under home.
  `lib/crumbs.ts` is pure (unit-tested); the menu's highlight follows the same `?back=` chain.
- **A list's header is one row** (`ListTools`): Search, Select, the filter. Filters live in the
  filter's panel and show, when it's closed, as pills that remove themselves; the search is a
  filter too, only more prominent. Select mode replaces the row but not the filter, so a
  filtered set can be selected, and an action leaves the selection as it was. **Selecting, the
  whole of `ListTools` sticks under the masthead** (Kael, 2026-11-22): the bar was sticky
  itself, but a sticky element can't leave its parent, and inside ListTools' box it scrolled
  away with the top of the list.
- **A choice of three or more stacks on a phone** (`.segmented`), by the viewport: side by side
  they squeezed past reading. (A container query was tried first; it made the control
  size-contained, which collapses it in a flex row.)
- **Hover is for devices with it** (`@media (hover: hover)`): a touch screen keeps "hover" on
  what was tapped, which tinted Select mode's cards gray.
- **Kael's nits, 2026-11-15:**
  - **An account's ledger:** its ⋮ (vertical, `Overflow`'s `vertical`) sits on the title's row,
    at its right; "+ Add transaction" is a small, dim, italic link under the list's search
    (`.add-line`), not the page's primary button: most transactions arrive by import.
  - **A chosen account in a picker** (`AccountPicker`'s closed field) is cut at its start, its
    leaf kept ("…Braces-and-Supports"), on one line, as a split's account is in the split
    list. The split editor still wraps it whole. Review's splits take no more than the card's
    width (`minmax(0, 1fr)`), so a long name or memo can't push the card off a phone's screen.
  - **Home's cards share their rows** (`.home-card`, `.home-list`, `.home-row`): Budgets and
    Funds look alike; `StarButton` (`components/Star.tsx`) is the one star, for accounts,
    funds and budgets.
- **Kael's nits, 2026-11-16:**
  - **An itemized transaction's splits stay picks in review** (every split but the account it
    came from, with its memo above), placed or not. A split used to be a pick only while still
    to place (flagged or uncategorized), so placing one turned it into a bare line with no memo,
    and changing it again meant opening the transaction. "Itemized" is any split but the first
    having a `memo:` (a receipt's or an Amazon order's lines); other transactions are as before.
  - **A split's memo wraps** on the transaction's page: the split is a button, and buttons
    don't wrap by themselves, so a long one (an Amazon item's name) ran off the card.
- **Kael's nits, 2026-11-17:** home's starred budgets sit under the month's spending, above
  recent transactions (Budgets (M11) has it); the installed app's menu has Share page (above).

### How the review queue works

The queue is every staged (`!`) transaction in a book, oldest first. It's built for the common
case without hiding the general one.

- **Splits are fully supported.** A transaction has any number of postings, in any currencies,
  with lots and prices. The queue just doesn't make the common case pay for that.
- **The happy path is a two-posting transaction,** as a bank feed delivers it.
  - The **anchor** is the side on a bank or card account (`Assets:`/`Liabilities:`): where the
    import came from. Its amount is shown on the card.
  - The **counterpart** is the side being categorized, shown as a searchable account picker.
    Accounts are filtered to those open on the transaction's date. Expense accounts are listed
    first for money out, income first for money in.
  - When both sides or neither are on the balance sheet (a transfer, say), the first posting is
    the anchor.
- **Anything else** (three or more postings, lots, prices) shows as a split summary that opens
  the detail view.
- **Skip moves an item to the end of the queue** and changes no data. Skips last for the browser
  session.
- **Coming back to the same place** (Kael, 2026-11-07): opening a card's transaction (or
  anything it links to) remembers the card and where it was on screen, with the cards after it
  and before it (`lib/place.ts`, for the session). Back or Confirm on the transaction's page
  comes back to it at the same height, or, if it's gone (confirmed), to the next one still
  there, and keeps it there for a moment while the page settles (cards above it loading), until
  it's scrolled by hand. Before, the list kept whatever height the transaction's page had been
  scrolled to: the top, or with skipped ones at the end, the bottom. A transaction's page opens
  at its top.
- **Swipe right to confirm, left to skip.**
  - The card follows the finger. Releasing past about a third of its width, or flicking, commits
    the action; anything less springs back. A label underneath shows what releasing will do and
    emphasizes once committing (with a short vibration on Android).
  - A card that can't be confirmed yet drags stiffly and springs back on release, and its
    category field shakes to point at what's missing.
  - Swipes can start anywhere on the card, wherever a thumb lands: the description field,
    buttons and links included. A drag never counts as a tap, never focuses a field (so the
    keyboard doesn't open), and suspends text selection. Vertical drags still scroll.
  - The buttons stay, for keyboards, desktops and accessibility. Reduced-motion settings turn
    off the animations.
- **Confirming or skipping slides the stack up.** By swipe or by button, the card flies off and
  its space collapses, so the cards below slide up. A skipped card reappears at the end; a card
  whose save fails comes back in place with the error.
- **Edits to a card apply in order, and only to their own fields.** Each is a PATCH, queued per
  transaction and sent with the version current when it runs (see "Versioned, partial edits").
  A description saved on blur and a confirm a moment later can't undo each other. An edit that
  rewrites the splits for one of their fields (tags, since they're splits') is made from the
  latest copy when it runs, so it can't undo a category picked a moment before.
- **"Create account" is always the last option** in a posting-account picker.
  - It opens a dialog (full screen on phones) with one field: the account's **fully qualified
    name**, prefilled from the search and freely editable. "Groceries" becomes
    `Expenses:Groceries`, under the root money flowed to (expenses for money out, income for
    money in). A typed root is kept ("assets:cash wallet" becomes `Assets:Cash-wallet`), a typed
    path keeps its colons ("Gifts and Giving:Friends" becomes
    `Expenses:Gifts-and-Giving:Friends`), and a
    typed path whose front names a node goes under it ("utilities:power" becomes
    `Expenses:Utilities:Power`).
  - Typing fixes the name up as you go: spaces become dashes, and each part starts with a
    capital, as Beancount requires.
  - **Autofill:** node accounts that continue what's typed (ignoring case) are listed under the
    field. Tab, or tapping one, fills in its next portion, through the next colon or to the end
    of its name. While more nodes still match, it fills the next portion again. The arrow keys
    choose which suggestion Tab uses. With nothing left to fill, Tab moves focus as usual, so it
    never traps the keyboard.
  - The dialog checks the name against the ledger's rules as you type, says why when it can't
    be created, and lists any levels on the way it will create as nodes.
  - **It always creates a leaf;** there's no leaf/node choice. The API can still create nodes,
    for the chart of accounts.
  - **Create** opens the account (and any nodes on the way) and picks it for the card.
  - **Cancel** returns to the dropdown exactly as it was, search included.
- **A picker opens on its account's name** (Kael, 2026-11-07), selected: typing replaces it as
  before, and it lists everything with the chosen account first until it's changed; but it can
  be edited instead, `…:Kitchen:Tools` into `…:Kitchen:Organizers`, which finds nothing and
  offers "Create account" with that name. Tab fills the search with the highlighted account's
  name, to edit from (and with nothing new to fill, moves focus as usual). Every account picker
  does this.
- **Tags and the fund on a card** (Kael, 2026-11-07): the card has the transaction's Tags, quiet
  until they're used: its splits' together, a tag added going on what the money was for and one
  removed coming off every split (tags are splits' since 2026-11-12, "Tags (M17)" above). An
  itemized card shows each split's tags beside it; one item's are changed on its page. The fund
  choice is on the card's own color,
  as the category's picker is, and as wide as the card: a fund is often only part of a
  transaction, which the card can't say ([split-level tags and
  funds](milestones/split-level-tags-and-funds/PLAN.md)), so it's kept
  from looking like the card's main question.
- **Edits save immediately and the item stays staged:** the description saves on blur or Enter,
  the category on pick. Nothing typed is lost to a skipped or abandoned review.
- **Confirm saves the current state with the `*` flag,** which takes the item out of the queue.
  It's disabled while the counterpart is `Expenses:Uncategorized`.
- **The detail view edits the whole transaction.**
  - Fields: date, payee, description, and every posting.
  - **Splits are shown as they are, and edited one at a time** (Kael, 2026-11-12: with tags and
    memos, a split had too much to show and change in place): each is its memo (a faint "Memo"
    without one, so every split is spaced alike) and tags, then
    its account (a long one losing its start, "…nses:Home:Supplies") and its amount
    (`Splits.tsx`). Tapping one opens **the split editor**, a dialog (full screen on a phone)
    with its memo (editable now, a posting's `memo:`), account, amount and currency, tags, and
    a schedule's match tolerance; Save or Enter puts it back in the transaction being edited,
    Cancel or Escape leaves it, and Delete takes it out. Nothing reaches the books until the
    transaction is saved or confirmed. **+ Add split** opens a blank one, searching for its
    account. The editor has no fund: funds are still the transaction's (its Funds section),
    until [split-level tags and funds](milestones/split-level-tags-and-funds/PLAN.md)' step 2.
  - **Select mode for splits:** a long press, or a click with Shift, Ctrl, ⌘ or Option, starts
    it, with the bar every list has; its actions are **Edit tags…** (the same checklist, applied
    to the rows in the editor) and **Delete** (not every split: a transaction keeps one). A schedule's template uses the same splits.
  - One amount can be left blank, and Beancount balances it; the list shows the value it will
    get ("$50.00 auto").
  - A live balance check (exact decimal arithmetic, no floats) blocks saving while the
    transaction is off.
  - Lots and prices are preserved untouched and left to the ledger to check on save, since their
    weights depend on booking.
  - **Delete** (Kael, 2026-11-06), for anyone who can write, asks first (the browser's confirm,
    as a rule's or a schedule's Delete does), then deletes it against the version last read or
    saved and goes back. It's for good: a schedule doesn't stage its date again ("Not this
    time" is the same delete), and what `app` kept about its import stays, so a bank feed or a
    CSV doesn't bring it back. The question says so when a schedule wrote it, or when it's
    reconciled (its statement can go out of balance).

## Components

| Concern                     | Choice                                                    | Notes                                                                                                                                           |
| --------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| System of record            | SQLite, behind an interface                               | One ledger database for all books.                                                                                                              |
| Accounting engine           | Beancount v3                                              | Also the import/export and backup format.                                                                                                       |
| Reports                     | Our own, on the ledger-graphs libraries                   | Planned (PLAN.md, M12). Fava was dropped.                                                                                                       |
| Mobile UI                   | PWA: React + Vite + `vite-plugin-pwa`                     | Served by `app` under `/ui`.                                                                                                                    |
| App API server              | Hono on Node                                              | Small footprint for the Pi.                                                                                                                     |
| Routing                     | Traefik                                                   | forwardAuth to `auth`, no plugins.                                                                                                              |
| Auth                        | JWT                                                       | Users, but no permissions yet.                                                                                                                  |
| Orchestration               | Compose spec                                              | `docker compose` or single-node Swarm (`docker stack deploy`) from the same file.                                                               |
| First host                  | Raspberry Pi 3, 64-bit OS                                 | One deployment target among others, not a dependency.                                                                                           |
| Bank feeds                  | SimpleFIN Bridge                                          |                                                                                                                                                 |
| Matching and categorization | Resolver chain: `matcher` → `rules` → optional `external` | Batch interface. Cati integration is deferred.                                                                                                  |
| Prices / net worth          | `bean-price` on a schedule                                | Covers market-priced holdings. Illiquid assets (house, car) get manual `price` entries now and then. Balance assertions from feeds catch drift. |

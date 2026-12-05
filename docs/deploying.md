Deploying Luminous Money
==================================================================================================

For whoever runs a Luminous Money server: on a laptop for yourself, on a home server for a
household, or on a public server for a company. It's the same thing everywhere: a directory
holding `compose.yaml` (from a release), `.env` (your settings and keys), the `luminous-money`
command, and `backups/`. Docker does the rest.

**Just for yourself, on your own computer?** The desktop app runs the same stack with no Docker:
download it from a [release](https://github.com/luminous-money/luminous-money/releases) (an
AppImage for Linux, a dmg for macOS on Apple silicon); its tray does what this page's command
does ([apps/desktop](../apps/desktop/README.md)). Its backups restore on a server, and a server's
on it.

There are no admin accounts: everyone, including you, signs up in the app like anyone else. What
only the server's operator can do happens on the server, through the `luminous-money` command and
`auth`'s command line. The people you name as [admins](#admins-and-the-system-page) also get a
System page in the app, and no one else sees anything about the server.

- [What you need](#what-you-need)
- [Installing](#installing): [on a laptop or home server](#on-a-laptop-or-a-home-server),
  [on a public server](#on-a-public-server), [a private instance](#a-private-instance),
  [behind a proxy you have](#behind-a-proxy-you-have), [by hand](#by-hand),
  [from a clone](#from-a-clone)
- [The `luminous-money` command](#the-luminous-money-command)
- [Upgrading](#upgrading) · [Backups](#backups) · [Logs](#logs) · [Health](#health-and-monitoring) ·
  [Admins and the system page](#admins-and-the-system-page)
- [Settings](#settings) · [The operator's commands](#the-operators-commands) ·
  [Several stacks on one machine](#several-stacks-on-one-machine) ·
  [Troubleshooting](#troubleshooting)

## What you need

- **A machine** running Linux, macOS, or Windows (with WSL 2), on amd64 or arm64 (a Raspberry Pi
  4 or 5 with a 64-bit OS works). About 1 GB of memory for Luminous Money (2 GB is comfortable), and
  a few GB of disk, plus room for backups.
- **Docker** 25 or later with Compose v2.17 or later: [Docker Engine](https://docs.docker.com/engine/install/)
  on Linux, [Docker Desktop](https://docs.docker.com/desktop/) on macOS or Windows. Check with
  `docker compose version`.
- **curl**, to download a release. (`openssl` is used for the keys if it's there.)

## Installing

### On a laptop or a home server

```sh
curl -fsSL https://github.com/luminous-money/luminous-money/releases/latest/download/luminous-money -o luminous-money
bash luminous-money install
```

It asks where people will reach it (choose "this computer, or my own network") and a port
(8080), then downloads the release, writes `.env` with fresh keys, starts everything and waits
until it's healthy. Open `http://localhost:8080/` and **create your account**.

- **Your phone, on the same network:** `http://<this machine's address>:8080/`. To install the
  app on your phone's home screen and use it offline, browsers want HTTPS; the simplest way at
  home is [Tailscale Serve](#behind-a-proxy-you-have), which needs no public server.
- **Only this machine:** `--bind 127.0.0.1`.
- **Somewhere else than `~/luminous-money`:** `--dir /srv/luminous-money`.

Bank feeds (SimpleFIN) only need to reach out to the internet, so a server for yourself never has
to be reachable from it.

### On a public server

1. **Point a domain at the server:** a DNS `A` (and `AAAA`, for IPv6) record for, say,
   `books.example.com`.
2. **Open ports 80 and 443** to it (a cloud firewall or security group, and `ufw allow 80,443/tcp`
   or the like on the machine).
3. **Install, with the domain:**

   ```sh
   curl -fsSL https://github.com/luminous-money/luminous-money/releases/latest/download/luminous-money -o luminous-money
   bash luminous-money install --domain books.example.com --email you@example.com
   ```

   The gateway gets a certificate from Let's Encrypt (the email is where it writes about it),
   renews it on its own, and sends HTTP to HTTPS. Open `https://books.example.com/`.
4. **Email** (recommended, for password resets and confirming addresses): uncomment `SMTP_URL`
   and `MAIL_FROM` in `.env`, then `./luminous-money up`. Without it, resets go through
   [`reset-link`](#the-operators-commands).
5. **Backups:** [schedule them](#scheduling) and copy them somewhere else.

Anyone who can reach the server can create an account (a few per hour per address:
`AUTH_SIGNUPS_PER_HOUR`), unless it's [private](#a-private-instance). Each account sees only its
own books and those shared with it.

### A private instance

For a household's server (or anyone's who isn't offering accounts to the world), say who may
create one in `.env`, then `./luminous-money up`:

```sh
LUMINOUS_MONEY_SERVICE_MODE=private
LUMINOUS_MONEY_ALLOWED_EMAILS=you@example.com,partner@example.com
```

Only those emails can sign up (in any case); anyone else is told it's a private instance. Once
every one of them has an account, the app stops offering sign-up and says instead: "This is a
private instance: request access from the server administrator." To let someone in, add their
email and `up` again. The list only governs creating accounts: taking an email out of it
doesn't touch an account already made (`disable` in [the operator's commands](#the-operators-commands)
does). [Admins](#admins-and-the-system-page) need to be on the list too, to sign up.

### Behind a proxy you have

If something already terminates TLS (Caddy, nginx, Traefik, a Cloudflare Tunnel, Tailscale
Serve), install Luminous Money on a local port and point the proxy at it:

```sh
bash luminous-money install --port 8080 --bind 127.0.0.1
```

Then in `.env`, set `LUMINOUS_MONEY_PUBLIC_URL` to the address people use (`https://books.example.com`)
and `./luminous-money up`. The proxy must pass `X-Forwarded-Proto: https`, which they all do; then
session cookies are `Secure`, and browsers are told to use HTTPS for the address from then on
(HSTS, for a year). It must also say who each client is, in `X-Forwarded-For` (Caddy and Traefik
do; nginx needs the line below): limits on guessing passwords count per client, and without it
every client is the proxy, so one person's wrong passwords make everyone wait. If the proxy isn't
on this machine or a private network, list its address in `LUMINOUS_MONEY_TRUSTED_PROXIES`. The
gateway sets the security headers itself (design.md, "Routing and auth"), so the proxy needn't
add any.

- **Caddy:** `books.example.com { reverse_proxy 127.0.0.1:8080 }`
- **nginx:** `proxy_pass http://127.0.0.1:8080;` with `proxy_set_header Host $host;`,
  `proxy_set_header X-Forwarded-For $remote_addr;` and `proxy_set_header X-Forwarded-Proto
  $scheme;`, and `client_max_body_size 25m;` (receipts and imports are uploads).
- **Tailscale Serve** (HTTPS on your tailnet, nothing public): `tailscale serve --bg 8080`; set
  `LUMINOUS_MONEY_PUBLIC_URL` to the `https://<machine>.<tailnet>.ts.net` address it prints.

### By hand

Everything the script does, you can do yourself. From the [release](https://github.com/luminous-money/luminous-money/releases)
you want, download `compose.yaml` and `env.example` into a directory, then:

```sh
cp env.example .env && chmod 600 .env
# Edit .env: set LUMINOUS_MONEY_VERSION to the release, fill in both keys (openssl rand -base64 32
# for each), and choose a port, or a domain.
docker compose up -d --wait
```

`compose.yaml` also works as a swarm stack: `docker stack deploy -c compose.yaml luminous-money`
(with the settings exported). The `luminous-money` command is for Compose.

### From a clone

To run what you've built (`pnpm build`) as a deployment, apart from the development stack:

```sh
scripts/luminous-money install --from . --dir ~/luminous-money-local --port 8090
```

`--from` takes `compose.yaml` from the clone and uses the images built here (version `dev`).

## The `luminous-money` command

`install` copies it into the deployment, so from then on it's `~/luminous-money/luminous-money`. It acts
on the deployment it lives in.

| Command | What it does |
|---|---|
| `status` | Each service's state, health and version; the version pinned, the latest release, and the last backup. |
| `up` / `down` | Start everything and wait until it's healthy / stop it. Your data stays. |
| `upgrade [VERSION]` | Back up, then move to VERSION (default: the latest release). See [Upgrading](#upgrading). |
| `backup [--keep N] [--encrypt-to KEY]` | A whole-system backup into `backups/`, keeping the newest N; encrypted to KEY with age ([Encrypted backups](#encrypted-backups)). See [Backups](#backups). |
| `restore FILE [--identity KEYFILE] [--version V]` | Stop, replace everything with the backup's, start. An encrypted one needs its key. |
| `logs [SERVICE…] [--since 2h] [--follow]` | The logs, timestamped. See [Logs](#logs). |
| `report [--since 24h]` | A bundle for a bug report: logs, status, versions, and the settings with every secret hidden. |
| `config` | Check `.env`, and show it with its secrets hidden. |
| `auto-upgrade on [--at HH:MM]` / `off` / `status` | Upgrade to each new release by itself, daily at a time (default 03:30), backing up first. See [Upgrading](#upgrading). |
| `help` | All of this. |

## Upgrading

A deployment runs the release pinned in `.env` (`LUMINOUS_MONEY_VERSION`), and nothing changes until
you change it. `./luminous-money status` says when there's a newer one; its notes are on the
[releases page](https://github.com/luminous-money/luminous-money/releases).

```sh
./luminous-money upgrade            # to the latest release
./luminous-money upgrade 0.3.0      # to a particular one
```

It **backs up first**, downloads the release's `compose.yaml`, pulls its images (one at a time),
and only then puts the new `compose.yaml` and `luminous-money` command in place, pins the version,
restarts, and waits until everything is healthy. Stopped while pulling, nothing has changed: run it
again. Stopped after pinning, `upgrade` to the same version again finishes it (it notices services
still running another version, rather than saying it's already on it). Once it's up, it removes
older releases' images, keeping the one it upgraded from (for going back): they'd otherwise pile up,
a few hundred MB each.

- **Migrations happen by themselves:** each service brings its own database up to date as it
  starts. They only go forward: a service refuses a database newer than itself.
- **Going back** means restoring the backup the upgrade made, with the old version:
  `./luminous-money restore backups/<the one before the upgrade> --version <old version>`. If an
  upgrade doesn't come up healthy, it prints exactly that.
- **By hand:** set `LUMINOUS_MONEY_VERSION`, replace `compose.yaml` with that release's, then
  pull each image (`docker compose config --images | xargs -n1 docker pull`) and `docker compose
  up -d --wait`. Back up first.

### Knowing there's a new release, and upgrading by itself

`LUMINOUS_MONEY_UPDATES` decides (the app asks GitHub for the latest release once a day, sending
nothing but the version it runs):

- **`notify`** (the default): the [system page](#admins-and-the-system-page) and `status` say when
  one is out. Nobody else sees a thing: end users are never told about upgrades.
- **`off`:** never asks.
- **`auto`:** it upgrades itself. `./luminous-money auto-upgrade on --at 03:30` sets this up: a
  line in your crontab runs `luminous-money upgrade --auto` every day at that time (the server's
  clock), which backs up and upgrades only when there's a newer release, logging to
  `backups/upgrade.log`. `auto-upgrade off` stops it; `auto-upgrade status` says which. Without
  cron, run `luminous-money upgrade --auto` from a systemd timer like the backup's.

Upgrades always happen on the server, never from the app: replacing the containers takes control
of Docker, which the app shouldn't have.

## Backups

```sh
./luminous-money backup --keep 14
```

A backup is one file in `backups/`, named for when it was made and the version:
`luminous-money-20261019T030000Z-0.2.0.tar.gz`. It holds:

- **Every database** (the books, accounts and sessions, the app's data, the AI settings), each
  copied with SQLite's backup API, so it's consistent even though everything keeps running;
- **the attachments** (receipts);
- **`.env`**, whose keys open the bank-feed and AI credentials stored in the databases.

So it holds everything, and it's as sensitive as your books: keep it as you'd keep them.

### Encrypted backups

To copy backups somewhere you'd rather not trust with your books (another machine, a cloud
folder), encrypt them with [age](https://age-encryption.org), to a key whose private half stays
with you:

```sh
age-keygen -o luminous-money-backups.key   # once, anywhere: prints its public key, age1…
./luminous-money backup --keep 14 --encrypt-to age1…
```

The backup is then `luminous-money-…tar.gz.age`, and only that key's private half opens it: keep
the key file in a password manager, not on the machine or where the backups go. `--encrypt-to`
takes an `age1…` key, an SSH public key (`ssh-ed25519 …`), or a file of them, one a line; give it
again for more than one. Nothing unencrypted is left in `backups/`. The machine needs age
(`apt install age`, `brew install age`), and only for this. Upgrades still back up unencrypted
first, so a failed one can be undone without the key.

### Scheduling

With cron (`crontab -e`), every night at 3:

```
0 3 * * * $HOME/luminous-money/luminous-money backup --keep 14 >> $HOME/luminous-money/backups/backup.log 2>&1
```

Or with a systemd timer: `/etc/systemd/system/luminous-money-backup.service`

```ini
[Unit]
Description=luminous-money backup

[Service]
Type=oneshot
User=you
ExecStart=/home/you/luminous-money/luminous-money backup --keep 14
```

and `/etc/systemd/system/luminous-money-backup.timer`

```ini
[Unit]
Description=luminous-money backup, nightly

[Timer]
OnCalendar=*-*-* 03:00
Persistent=true

[Install]
WantedBy=timers.target
```

then `sudo systemctl enable --now luminous-money-backup.timer`.

**Copy them off the machine**, too (rsync, restic, rclone, a synced folder): a backup on the disk
it's backing up doesn't survive the disk.

### Restoring

```sh
./luminous-money restore backups/luminous-money-20261019T030000Z-0.2.0.tar.gz
```

It asks first, stops everything, replaces the databases and attachments with the backup's, takes
the backup's keys, and starts again. Everything after the backup is gone. An encrypted one needs
its key: `./luminous-money restore backups/luminous-money-….tar.gz.age --identity
luminous-money-backups.key` (it's opened first, so a key that doesn't open it changes nothing).

**On a new machine:** install as usual, then restore the backup into the new deployment.
If the backup is from an older release than the one installed, that's fine (it's migrated as it
starts); from a newer one, pass `--version` with the backup's.

### Your own copy of your books

Separately, anyone can keep a copy of their own books: Manage books → Export (Beancount), or
the backup API with an API token (Your account → API tokens), which pulls what changed since last
time:

```sh
curl -fsS -H "authorization: Bearer $LUMINOUS_MONEY_TOKEN" \
  "https://books.example.com/api/ledger/v1/backup?since=$CURSOR"
```

Each answer has the Beancount changes since the cursor (deletions as tombstones) and the next
cursor to use. See design.md, "Backups".

## Logs

Every service logs to standard output; Docker keeps each service's last 50 MB (five files of
10 MB).

```sh
./luminous-money logs --since 1h          # everything from the last hour
./luminous-money logs app --follow        # one service, as it happens
```

The services are `traefik` (the gateway: one line per request), `auth`, `ledger`, `app` and
`ai`. Errors come with their stack traces.

**For a bug report,** `./luminous-money report` writes `luminous-money-report-<time>.tar.gz`: the last
day's logs (`--since` for more or less), what `status` says, the containers and images, the host's
Docker and disk, and `.env` with every secret hidden. Request paths in the logs name book IDs and
accounts (never amounts, passwords or keys): look it over before sharing it.

## Health and monitoring

- **`./luminous-money status`**: every service's state and health, its version and database schema,
  the latest release, the last backup.
- **`docker compose ps`** shows each container's health too: every image checks its own.
- **`GET /api/health`**, public, for an uptime monitor (Uptime Kuma, UptimeRobot, Healthchecks):

  ```json
  {"status": "ok", "services": {"auth": "up", "ledger": "up", "app": "up", "ai": "up"}}
  ```

  `200` with `ok`, or `degraded` when something needs attention but works (the optional AI
  service is down, or the certificate is expiring); `503` with `down` when the stack can't work.
  It says nothing more, so it's safe to leave public.
- **The certificate,** when the gateway serves HTTPS for a domain: `/api/health` adds it, and
  `status` shows it with anything Let's Encrypt complained about in the last day:

  ```json
  "certificate": {"domain": "books.example.com", "status": "ok", "expires": "2027-01-15T00:00:00.000Z", "days_left": 84}
  ```

  Traefik renews it 30 days before it expires, so `expiring` (under 14 days left) means renewals
  have been failing for two weeks: the health says `degraded` while there's still time to fix it.
  `expired`, or `missing` (none issued), is `down`. With a proxy of your own in front, its
  certificate is the proxy's to watch.

## Admins and the system page

Name the server's admins by email in `.env`:

```sh
LUMINOUS_MONEY_ADMINS=you@example.com,colleague@example.com
```

then `./luminous-money up`. An admin is anyone signed in with one of those emails, **once it's
confirmed** (so nobody can sign up with an admin's address before they do): with email set up,
from the link they're sent; without it, `docker compose exec auth node dist/cli.js confirm-email
you@example.com`, or name them in `LUMINOUS_MONEY_CONFIRMED_EMAILS` too (addresses you vouch
for, confirmed when they sign up or log in). Admins are ordinary accounts otherwise.

Admins find **System** in the menu: each service's state, version and database schema, the
certificate, how much data there is, the last backup, and whether a newer release is out (with
**Check now**). It changes nothing: it says what to run on the server. Anyone else gets "not
found".

## Lu, the assistant in the app

Lu runs in the stack as its own service (`lu`), beside `ai`, and needs nothing set up on the
server: each person chooses one of their own API keys for it on the **AI page** (Your key for
Lu), with its model and a monthly limit if they want one. Until they do, nothing of Lu shows for
them. Its chats, memories, skills and routines are on the data volume (`lu.sqlite`, and the files
sent to it in `lu-files/`), so backups carry them.

- **Behind a proxy of your own,** Lu's chats stream as server-sent events: Lu sends a heartbeat
  every 15 seconds and `X-Accel-Buffering: no`, so nginx's defaults (a 60-second read timeout,
  buffering) need no change. Another proxy must not buffer `/api/lu/v1/chats/*/events`.
- **Settings** (optional): `AI_CLAUDE_CHAT_MODEL` (Lu's default model, `claude-opus-5`) and
  `LU_REFLECT_AT` (when the nightly look back at chats runs, `03:30` on the server's clock).
- **What it costs** is each person's, on their own key: the AI page lists Lu's month (chats,
  routines, and the nightly look back) apart from what books' receipts and categorizing cost.

## Connecting Claude (the MCP server)

Luminous Money has an MCP server, so an AI assistant (Claude, or any MCP client) can read and
work with your books as you: find transactions, categorize what's in review, set budgets, record
a trade. Its address is your server's, at `/api/mcp/v1`:

```
https://books.example.com/api/mcp/v1
```

- **claude.ai and the Claude apps:** Settings → Connectors → Add custom connector, with that
  address. Claude sends you to Luminous Money to log in and allow it; the phone and desktop
  apps use the same connector. Claude's servers connect to yours, so it must be reachable from
  the internet over HTTPS on port 443 (a Tailscale-only server won't do), from Anthropic's
  addresses (`160.79.104.0/21`) if you filter.
- **Claude Code:** `claude mcp add --transport http luminous-money https://books.example.com/api/mcp/v1`,
  then `/mcp` to sign in. Or with an API token (Your account → API tokens), no sign-in: add
  `--header "Authorization: Bearer lm_…"`. To let it read without asking each time, allow
  `mcp__luminous-money__read_*`; writes are `write_*` and deletes `delete_*`.
- **What it signs in as:** a connected app acts as you, with your role in each book, and only
  through the MCP server. **Your account → Connected apps** lists them, with Disconnect, which
  stops one at once.
- **Behind a proxy of your own,** set `LUMINOUS_MONEY_PUBLIC_URL`: it's the address Claude is told
  to sign in at. (Without it, the address comes from the request's forwarded host.)

The assistant loads a skill first (how the books work), and one for each part of the app before
working in it; the server tells it so. Sending a file through it (a receipt's photo, a bank's
CSV) isn't possible yet: do those in the app.

## Remote access: phones through a relay

A server with no public address of its own (a Raspberry Pi at home, behind your router) can still
be reached from your phone anywhere: through a **relay** it holds a connection open to. Everything
is sealed between your phone and your server, with a key only the two of them share: the relay
passes it along and can't read it. ([Its plan](milestones/remote-access/PLAN.md) has the design;
the desktop app does the same from its Settings → Remote access.)

```sh
./luminous-money remote on                     # through Luminous Money's public relay
./luminous-money remote on --relay https://relay.example.com   # or one of your own
./luminous-money remote pair --name "My phone" # a QR code: scan it with the phone's camera
```

The phone opens the relay's pairing page, pairs, and opens Luminous Money from your server, as
it is there; log in as usual, and add it to the home screen (Install app on Android; Share → Add
to Home Screen on an iPhone). Nothing comes from an app store: upgrading the server upgrades every
phone.

- **What runs:** `remote`, a service under compose.yaml's `remote` profile (which `remote on` adds
  to `COMPOSE_PROFILES` in `.env`), with host networking: it reaches the gateway at
  `LUMINOUS_MONEY_PORT` on this machine. It keeps its key and your paired devices in
  `/data/remote`, which [backups](#backups) take along.
- **Its commands:** `remote devices` (each one, how it's connected, when it was last used),
  `remote rename ID NAME`, `remote remove ID` (its next request is refused) or `remote remove
  --all`, `remote status` (the relay, the tunnel, and whether the relay's files are its
  release's), `remote identity --new` (a new key: every device pairs again), `remote off` (the
  devices are kept).
- **Direct when it can be:** on the same Wi-Fi (or, with the relay's STUN, often through both
  routers), the phone connects straight to the server over WebRTC, on UDP port 7391
  (`LUMINOUS_MONEY_REMOTE_DIRECT_PORT`), and goes back through the relay by itself when that
  goes. Open the port in the server's firewall, if it has one, for the LAN; `remote on
  --no-direct` keeps everything relayed. `remote devices` says which way each device came last.
- **A server with its own domain** doesn't need it: phones reach it there. `remote on` refuses one.
- **The relay you choose is trusted with its code, not with your data:** it serves the page and
  the service worker that hold your phone's key, and sees which server and device each request is
  for, your phone's address, and the sizes. It can't see what's asked or answered. Once a day the
  server checks the relay's files against those its release published; `remote status` says if
  they differ. A relay of your own removes even that trust: see [Running a relay](#running-a-relay).

## Running a relay

A relay is a small service of its own: it keeps nothing (no database, nothing to back up) and
can't read what it carries. Each release has what it needs: `compose.relay.yaml` and
`relay.env.example`.

```sh
mkdir relay && cd relay
curl -fsSLO https://github.com/luminous-money/luminous-money/releases/latest/download/compose.relay.yaml
curl -fsSL https://github.com/luminous-money/luminous-money/releases/latest/download/relay.env.example -o relay.env
# Edit relay.env: the release (LUMINOUS_MONEY_VERSION), and where it's reached (below).
docker compose -f compose.relay.yaml --env-file relay.env up -d
```

- **With a domain of its own:** set `COMPOSE_PROFILES=https`, `LUMINOUS_MONEY_DOMAIN` and
  `LUMINOUS_MONEY_ACME_EMAIL`; the release's gateway gets a certificate and serves it on ports 80
  and 443 (they must reach the machine).
- **Behind a proxy you have:** set `LUMINOUS_MONEY_RELAY_URL` (its public URL, which instances
  sign their tunnels for and pairing links name); the relay listens on `127.0.0.1:8090`
  (`LUMINOUS_MONEY_RELAY_BIND`, `LUMINOUS_MONEY_RELAY_PORT`). For nginx:

  ```nginx
  server {
    server_name relay.example.com;
    # (listen 443 ssl, and its certificate, as for any site)
    client_max_body_size 26m;
    location / {
      proxy_pass http://127.0.0.1:8090;
      proxy_http_version 1.1;
      proxy_set_header Upgrade $http_upgrade;   # instances' tunnels are WebSockets
      proxy_set_header Connection $connection_upgrade;
      proxy_set_header Host $host;
      proxy_set_header X-Forwarded-For $remote_addr;   # its limits count per address
      proxy_set_header X-Forwarded-Proto $scheme;
      proxy_buffering off;                      # answers stream (Lu's, an export)
      proxy_read_timeout 1h;
    }
  }
  ```

  (`$connection_upgrade` is the usual `map $http_upgrade $connection_upgrade { default upgrade;
  '' close; }` in `http`.)
- **STUN** (UDP 3478, published by the compose file): instances and phones ask it their public
  addresses, so WebRTC can find direct paths through their routers. Open the port in the
  firewall; `LUMINOUS_MONEY_RELAY_STUN=off` runs without it (direct connections then work on a
  LAN only). It answers binding requests and nothing else, limited per address.
- **Upgrading:** change `LUMINOUS_MONEY_VERSION` in relay.env, then `docker compose -f
  compose.relay.yaml --env-file relay.env pull` and `up -d`. Instances reconnect by themselves,
  and phones take the new files in at a quiet moment.
- **Its limits** (per instance and per address: tunnels, requests, bytes a second; and the whole
  relay's: connections at once, and bytes a second across every tunnel, for one on a home
  connection) are in relay.env.example, with an abuse contact for its landing page and a list of
  instance keys to refuse. A client's address is the rightmost one in `X-Forwarded-For` that isn't
  a trusted proxy's (`LUMINOUS_MONEY_RELAY_TRUSTED_PROXIES`), so a client can't claim another. Its log says which instances connect, from where, and nothing of what they carry.
- **Health:** `/health` answers for uptime monitors; `/_relay/v1/info` says its version and the
  hashes of what it serves, which match `relay-web.sha256` in its release.

## Settings

All in `.env` (`env.example` in the release lists them). After changing any, `./luminous-money up`.

| Setting | What it does |
|---|---|
| `LUMINOUS_MONEY_VERSION` | The release this runs. `upgrade` changes it. |
| `LUMINOUS_MONEY_REGISTRY` | Where the images come from (`ghcr.io/luminous-money/luminous-money`; `luminous-money` for images built here). |
| `COMPOSE_PROJECT_NAME` | The stack's name in Docker, which keeps its data apart from other stacks on the machine. |
| `LUMINOUS_MONEY_PORT` | The HTTP port (default 8080; 80 on a public server). |
| `LUMINOUS_MONEY_BIND` | Listen only on this address (`127.0.0.1`: this machine). Default: every address. |
| `LUMINOUS_MONEY_DOMAIN`, `LUMINOUS_MONEY_ACME_EMAIL` | HTTPS for this domain, with a Let's Encrypt certificate (ports 80 and 443 must reach the machine), and the email Let's Encrypt writes to. |
| `LUMINOUS_MONEY_HTTPS_PORT` | The HTTPS port, with a domain (443). |
| `LUMINOUS_MONEY_PUBLIC_URL` | The address users reach, e.g. `https://books.example.com`. Links in emails point here, and `auth` accepts writes only from this origin. |
| `LUMINOUS_MONEY_TRUSTED_PROXIES` | Behind a proxy: the addresses whose `X-Forwarded-*` headers are believed, by the gateway and by `auth` (a client's address, which limits on guessing passwords count against, is the rightmost one in `X-Forwarded-For` that isn't one of these). Default: private networks and loopback. |
| `SIMPLEFIN_ENCRYPTION_KEY` | **Required.** Seals stored bank-feed credentials. 32 random bytes, base64. Without it, saved bank connections can't be opened (reconnect them with new setup tokens). |
| `AI_ENCRYPTION_KEY` | **Required.** Seals each book's AI provider key. 32 random bytes, base64. |
| `SHOPS_ENCRYPTION_KEY` | Seals each book's Amazon password and authenticator key (the `shops` service). Optional: without it, `AI_ENCRYPTION_KEY` does. 32 random bytes, base64. |
| `SMTP_URL`, `MAIL_FROM` | Email, for password resets and confirming addresses, e.g. `smtps://user:pass@smtp.example.com` and `Luminous Money <books@example.com>`. Optional. |
| `AUTH_BREACHED_PASSWORDS` | `true` (default) checks new passwords against Have I Been Pwned. Only the first five characters of the password's SHA-1 leave the server. |
| `AUTH_SIGNUPS_PER_HOUR` | Sign-ups allowed per client address per hour (default 20). |
| `LUMINOUS_MONEY_SERVICE_MODE` | `public` (default): anyone can create an account. `private`: only the emails in `LUMINOUS_MONEY_ALLOWED_EMAILS` ([a private instance](#a-private-instance)). |
| `LUMINOUS_MONEY_ALLOWED_EMAILS` | With `private`, who may create an account, by email, comma-separated. |
| `LUMINOUS_MONEY_CONFIRMED_EMAILS` | Emails you vouch for, comma-separated: an account with one is confirmed when it signs up or logs in, with no link (a server without email; the desktop app names its allowed emails so). |
| `SIMPLEFIN_HOSTS` | The SimpleFIN servers setup tokens may point to, comma-separated. Default: the SimpleFIN Bridge's. |
| `LUMINOUS_MONEY_SIMPLEFIN_MODE` | `daily` (default): bank feeds sync once each morning by themselves. `on-demand`: only when someone taps Sync now (for a test or development server sharing a live one's SimpleFIN connection, whose requests are limited). |
| `CATEGORIZERS` | External categorization providers ([categorizer-api.md](categorizer-api.md)). |
| `AI_CLAUDE_EXTRACT_MODEL`, `AI_CLAUDE_CATEGORIZE_MODEL` | Claude's models for reading receipts and categorizing (defaults `claude-sonnet-5`, `claude-opus-5`). |
| `LUMINOUS_MONEY_ADMINS` | The [admins](#admins-and-the-system-page), by email, comma-separated: they see the system page once their email is confirmed. |
| `LUMINOUS_MONEY_UPDATES` | `notify` (default), `off` or `auto`: whether to look for new releases, and whether the server upgrades itself ([Upgrading](#knowing-theres-a-new-release-and-upgrading-by-itself)). `auto-upgrade` sets it. |
| `LUMINOUS_MONEY_UPGRADE_AT` | With `auto`, when it upgrades (`HH:MM`): `auto-upgrade on --at` sets it, for the system page to show. |
| `APP_ENV` | Which settings file each service starts from. Leave it `production`. |
| `AUTH_TEST_USERS` | Test stacks only. **Never** on a real server: it lets anyone log in as any email. |

Each service checks its settings as it starts, and stops with a list of what's wrong
(`./luminous-money logs --since 5m` shows it).

## The operator's commands

```sh
docker compose exec auth node dist/cli.js <command>
```

| Command | What it does |
|---|---|
| `reset-link <email>` | Prints a password-reset link (works once, for a day). For servers without email, or when it doesn't arrive. |
| `disable <email>` / `enable <email>` | Stops an account logging in and ends its sessions, or lets it back in. |
| `rotate-keys` | Starts signing with a new key; tokens signed with the old one keep working until they expire (10 minutes). |
| `confirm-email <email>` | Marks an account's email confirmed, for a server without email: an [admin](#admins-and-the-system-page) counts once theirs is. |
| `claim-stub <email> <name>` | For a stack from before accounts existed: gives the old stub user's books to a new account, whose password is read from standard input. |

## Several stacks on one machine

Each deployment is its own Compose project (`COMPOSE_PROJECT_NAME`, from `--name` or the
directory's name), with its own data, so a development stack, a test run and the real thing never
touch each other. Give each its own port. `docker compose down -v` in one deletes only that one's
data.

## Troubleshooting

- **It won't start, or isn't healthy:** `./luminous-money logs --since 10m` and `./luminous-money config`.
  A service that stops at once usually says which setting is wrong.
- **"this database is at schema N, newer than this service":** the version went back without its
  data. Pin the version you came from, or restore the backup made before the upgrade with
  `--version`.
- **An upgrade sits at pulling for minutes:** with Docker's containerd image store (Docker 29's
  default), images unpacking the same layer at once can wait on each other for good, which
  `docker compose pull` (all at once) can set off. `upgrade` pulls one at a time; if you pulled by
  hand, stop it and pull each image on its own.
- **"address already in use":** another program (or stack) has the port: choose another
  (`LUMINOUS_MONEY_PORT`).
- **No certificate, or it's expiring:** the domain's DNS must point at this machine, and ports 80
  and 443 must reach it from the internet. `./luminous-money status` shows the certificate and
  the last day's Let's Encrypt errors; `./luminous-money logs traefik` has all it said. (It limits
  how often it'll try: fix the cause before restarting again and again.)
- **"cross-site request refused" when logging in:** `LUMINOUS_MONEY_PUBLIC_URL` has to be exactly the
  address in the browser (scheme, host and port), or unset.
- **Lost `.env`:** restore it from a backup. Without its keys, bank connections must be made again
  (new setup tokens) and AI keys entered again; everything else is unaffected.

The desktop app
==================================================================================================

The whole stack on one computer, with no Docker: a **host** runs each service as a child process
(the ledger and shops on a bundled Python, auth, app, ai, mcp and lu on a bundled Node) behind a
gateway of its own (`src/gateway.ts`, reading the release's routes.yml as Traefik does on a
server), and the **app** shows the PWA in its window, keeps a tray icon, and has
Settings. Why it's built this way: [its plan](../../docs/milestones/.archived/desktop/PLAN.md) and
design.md's "The desktop app".

Linux (x64, an AppImage) and macOS (Apple silicon, a dmg); no Windows yet.

## Using it

- **First run** is Setup, in two steps. **1, Admin account:** your name, email and a password.
  Your email is saved (the one that may make an account, and the admin), and once the stack is
  up your account is made and the window signed in to it. **2, Additional accounts:** anyone
  else's email, or Skip. Only the emails named can make an account, as on a
  [private server](../../docs/deploying.md#a-private-instance); Settings (in the tray) adds more
  any time. Then the window opens, signed in.
- **Closing the window** leaves your books running, in the tray. The tray: Open, each service's
  state, Back up now, Settings…, a new version when there is one, and Stop Luminous Money.
- **Settings:** who may make an account and who's an admin; a password-reset link (this computer
  can't send email); where backups go, when (daily, 03:00 at first) and how many to keep; Back up
  now and Restore (a server's backups restore here, and these on a server); start at login (in
  the tray, the window closed); its folder and logs.
- **A new version** is installed over the old one, and the old one's books carry on: before its
  first start it backs up (as `luminous-money upgrade` does), and opened while the old one runs,
  the old one hands over to it.
- **What it keeps** is in `~/.config/Luminous Money` (Linux) or
  `~/Library/Application Support/Luminous Money` (macOS): `data/` (every database and the
  attachments, as a server's data volume), `.env` (a server's settings keys, with the encryption
  keys and the port made on first run), `backups/`, `logs/` (each service's, the host's, and the
  gateway's access log), `host.sock` (the host's control
  socket) and `browsers/` (Amazon's Chromium, downloaded the first time it's needed).
- **Nothing is reachable from the network:** the gateway and every service listen on this
  computer's loopback only (`HOST=127.0.0.1`). The window is `http://127.0.0.1:<port>/ui/`, the
  port chosen on first run and kept (the PWA's origin); a browser on the same computer works too.
- **Remote access** (Settings → Remote access): your phone reaches it anywhere, while the
  computer's on and awake, through a relay (Luminous Money's public one, or your own). Turn it
  on, then **Pair a device** shows a QR code: scan it with the phone's camera, open Luminous Money
  there, and add it to the home screen. Everything is sealed between the phone and this computer
  with a key only they share: the relay passes it along and can't read it. Settings lists each
  device (how it's connected, when it was last used) with Rename and Remove; the tray says whether
  the relay's reached. It's the `remote` service, run only while it's on, keeping its key and the
  devices in `data/remote` (which backups take along). It connects out to the relay; on the same
  Wi-Fi the phone connects straight to it instead (WebRTC, on UDP port 7391, which macOS's firewall
  may ask about), and back through the relay when that goes (Settings → Remote access → More
  turns direct connections off). ([The plan](../../docs/milestones/remote-access/PLAN.md) has the design.)

## How it runs

One executable, two processes (`src/main.ts` and `src/host-main.ts`):

- **The host** (`src/host-main.ts`, `src/host.ts`): the supervisor (`supervisor.ts`: start,
  health, restart with back-off, stop, leftovers after a crash) over the services
  (`services.ts`, one entry each, and `gateway.ts`), the settings (`settings.ts`), backups
  (`backups.ts`), and the control API on `host.sock` (`control.ts`). It's the app's executable
  as plain Node (`ELECTRON_RUN_AS_NODE`), so none of Chromium's processes: no Electron in these
  modules. From an AppImage it's started through the AppImage itself, whose files only exist
  while it runs (`client.ts`'s `hostCommand`).
- **The app** (`luminous-money`, `--hidden` at login, `--settings` for Settings; `src/gui.ts`):
  finds the host or starts it (`client.ts`), takes over one of another version, and follows its
  status. Settings and Setup are `src/ui/settings.*` with `preload.cts`; Setup's account is made
  in a hidden page of the window's own session (`createAccount`), so auth's cookies are the
  window's.
- **The TypeScript services run on a bundled Node 24** (`runtime/node`, as the images run), not
  Electron's own: that one is built on BoringSSL, which has no Argon2 (auth's passwords).

## Building it

Needs Node 24 and pnpm (`corepack enable`), curl and tar. Not Docker, not Python: the runtimes
are fetched.

```sh
pnpm install                 # at the repo's root
cd apps/desktop
pnpm runtimes                # Python and Node into runtime/, uv into .cache/
pnpm services                # the services built into stage/ (`pnpm services ledger app` for some;
                             # not `pnpm stage`, which is pnpm's own command)
pnpm start                   # run it from here
pnpm dist                    # package it into release/
pnpm test                    # its tests
```

Build on the platform it's for: the runtimes and the Python packages are native. A release's are
built by the release workflow (`.github/workflows/release.yml`) and attached to the release. If
`node_modules/electron/dist` is missing after `pnpm install` (pnpm skipped its install script),
`node install.js` in `node_modules/electron` fetches it.

**`LUMINOUS_MONEY_DESKTOP_HOME=/some/folder`** keeps everything there instead: for trying a build
without touching your own (start at login still writes your real login items).

## On a Mac, unsigned

Until there's a Developer ID (the plan's decision 2), builds are ad-hoc signed, which Apple
silicon needs to run them at all. One built on the Mac itself opens like any app. One downloaded
is quarantined by Gatekeeper ("damaged" or "can't be opened"); after copying it to Applications:

```sh
xattr -dr com.apple.quarantine "/Applications/Luminous Money.app"
```

Still to see on macOS (Kael): the tray icon in the menu bar; an image through sharp (a receipt's
photo, or an attachment); start at login; and Stop leaving nothing running.

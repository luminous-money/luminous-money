Desktop: plan
==================================================================================================

> **Status: done (2026-12-01),** released as `v1.14.0` to `v1.14.3`: the first three published
> the server but not both installers (`pnpm stage` is pnpm's own command; macOS refused dangling
> links in the staged services, then ran out of open files), and `v1.14.3` has the AppImage and
> the dmg. Steps 1 to 7 are
> built and checked on Linux; step 8 (signing, auto-update) waits for Kael's keys and is in
> [M99](../../m99-follow-ups/PLAN.md#the-desktop-app), with what else it left over, Kael's macOS
> run among it. [`apps/desktop/README.md`](../../../../apps/desktop/README.md) says how to use,
> build and run it.

## The brief (Kael, 2026-11-30)

An Electron app people download and run as a self-contained local service. The UI is the web UI,
unchanged. A tray icon ([Lu]) manages the local server: preferences for the deployment (where
backups go), making a backup, adding allowed users, and so on.

Restated by Kael (2026-12-01): install an app; a collection of related services starts (possibly
on boot); a dedicated window shows the UI when you double-click the desktop icon or open it from
the tray.

## The shape

Electron isn't a container: it's a Chromium window plus a Node runtime whose main process can
start and supervise other programs. So the desktop app runs the stack's services **natively, as
child processes**, from runtimes it bundles, not as Docker images (needing Docker Desktop would
not be self-contained). It is just another host for the same services: design.md's "no
host-specific paths in the app; host details come through the env file and the volume" is what
makes this possible.

Two processes, both the app's own executable (decision 8):

```
the host  (`luminous-money --host`: no window; started by the app, or at login)
 ├─ supervisor: starts, health-checks, restarts and stops the services (one entry each)
 ├─ settings: a .env with a server's keys (env.example), in the app's data folder
 ├─ operations: backups (now, daily, before a new version's first start), restore
 └─ control: HTTP on a Unix socket in the app's data folder (host.sock, the user's alone)
      │
the app  (the desktop icon; the tray)
 ├─ window → http://127.0.0.1:<port>/ui/   (the PWA, unchanged)
 ├─ tray: status, Open, Back up now, Settings…, Stop Luminous Money
 └─ Settings and first run's Setup: small windows of its own, talking to the host

the host's children, each on 127.0.0.1 and a port chosen at start:
  traefik            the release's Traefik binary, routes.yml as released; the one kept port
  auth, app, ai, mcp Node 24 (Electron's own on macOS; a bundled one on Linux, for sharp)
  ledger, shops      a bundled Python 3.12 (python-build-standalone), each with its packages
```

- **The host outlives the window.** Closing the window, or the app crashing or updating, leaves
  your books running, as a server keeps running with no browser open. Stopping is the tray's own
  choice (Stop Luminous Money). This is the server's shape again: there, Docker runs the stack and
  `scripts/luminous-money` is the control panel; here, the host runs it and the tray is.
- **The host is the app's executable, as Electron, not in Node mode.** Node mode
  (`ELECTRON_RUN_AS_NODE`) can't be reached through an AppImage: its AppRun adds `--no-sandbox`
  where user namespaces are restricted (Ubuntu 24.04), and Node refuses it. So the host is the
  Electron main process with no window: on Linux with Chromium's headless platform
  (`--ozone-platform=headless --disable-gpu`, which run with no display, as at login before a
  session's display is up), on macOS with its Dock icon hidden. It keeps its Chromium profile in a
  folder of its own (`host-profile/`), apart from the window's.
- **One instance of each:** the window's by Electron's lock; the host's by its socket (a second
  host finds one answering and exits).
- **At login:** "Start at login" (Settings) opens the app hidden at login (macOS's login items; a
  `~/.config/autostart` entry on Linux), which starts the host if it isn't running and shows the
  tray. Login rather than boot: the books are the user's, in their home folder; before anyone logs
  in is a system service, which is what a server deployment is.
- **A new version takes over the host:** the app asks the host its version; if it's another, the
  app stops it and starts its own. The host backs up before a new version's first start (the
  version it last ran is noted in the data folder), as `luminous-money upgrade` does.
- **The gateway stays Traefik**, the real binary with `deploy/gateway/routes.yml`, so the routes,
  forwardAuth, security headers and CSP aren't written twice. Each `http://<service>:<port>` in
  the routes is pointed at its local port; a test fails if the routes name a service the desktop
  doesn't run.
- **The gateway's port is chosen once and kept**: the origin is what the service worker, the
  cookies and local storage belong to.
- **Settings stay a `.env` with env.example's keys**, so a desktop backup restores on a server
  (`luminous-money restore`) and the other way round. The desktop's own (where backups go, when,
  how many) are `LUMINOUS_MONEY_BACKUP_*` keys beside them, which a server ignores.

## Kael's decisions

1. **Amazon's Chromium is downloaded on demand,** when someone connects Amazon, not bundled.
2. **Code signing comes after it's proven out.** Kael gets the keys then; unsigned (ad-hoc signed)
   builds are fine until then.
3. **Remote access is a future milestone.** The services listen locally; very technical users can
   open it up themselves. A tunnel through a relay (the popular pattern for non-technical users)
   is for later.
4. **Setup registers the allowed users,** as a private server deployment does
   (`LUMINOUS_MONEY_SERVICE_MODE=private`), so the app doesn't change and it's ready for remote
   access.
5. **Size is a problem for later** (one Node process for the TS services, and so on).
6. **It lives in `apps/desktop/`,** in this monorepo.
7. **Linux and macOS first.** Kael has no Windows machine; if it works on both, we move forward.
8. **The host is split from the window** (2026-12-01, after the spike): asked whether there's a
   better way than Electron, Claude kept Electron for the window and tray (the PWA is tested on
   Chromium; Tauri's system webview is WebKit, and the shell is 274 MB of 1.2 GB) and proposed
   running the services in a host of their own. Kael: build it ahead of the services' changes.
9. **The first commit is the milestone, released** (2026-12-01), not the spike alone. Emmer isn't
   upgraded.

## Steps

1. [x] **Spike** (2026-11-30): the runtimes fetched and bundled per platform, the TS services on
   Node, the supervisor, a window on the PWA, a minimal tray; packaged as an AppImage. Proved on
   Linux; macOS is Kael's to try.
2. [x] **The host and the app, apart** (decision 8): `host.ts` (the supervisor, settings and
   operations behind `control.ts`, HTTP on `host.sock`), `main.ts` dispatching on `--host`,
   `client.ts` (the app's side of the socket: start the host if it isn't running, take over one
   of another version, wait for it), the tray from the host's status, Stop Luminous Money.
3. [x] **The services' changes:**
   - a `HOST` setting for auth, app, ai and mcp (unset: as now, every interface), which the
     desktop sets to `127.0.0.1`, so nothing of the stack is reachable from the network;
   - `LUMINOUS_MONEY_DEPLOYMENT` (`server`, the default, or `desktop`): the system page's advice
     says the desktop's way (the tray, a new version's download) instead of `./luminous-money`;
   - `LUMINOUS_MONEY_CONFIRMED_EMAILS` for auth: addresses the operator vouches for, confirmed
     when they sign up or log in, no link needed (the desktop has no email; its admins are these);
   - shops downloads Playwright's Chromium the first time a sign-in needs it (decision 1), into
     `PLAYWRIGHT_BROWSERS_PATH`; the server's image already has it, so nothing changes there.
4. [x] **Setup and Settings:** first run's Setup (your email, the admin; others allowed), writing
   private mode, the allowed emails, the admins and the confirmed emails; Settings (Users,
   Backups, Startup, About), versioned like every edit (the settings' `updated_at`; a stale one is
   refused with 409). A change restarts the services that read it.
5. [x] **Backups:** Back up now (tray and Settings), daily at a time with how many to keep, the
   folder they go to, Restore… from a file; and a backup before a new version's first start. The
   file is a server's (`luminous-money-<when>-<version>.tar.gz`: `ledger.snapshot`'s tar with the
   `.env` added), so `luminous-money restore` takes it.
6. [x] **Updates:** the system page checks GitHub (`LUMINOUS_MONEY_UPDATES=notify`) and the tray
   says when a new version is out, with a link to download it. Installing it is by hand until
   signing (step 8): electron-updater can't update an unsigned Mac app.
7. [x] **Releases:** the release workflow builds the AppImage (Linux x64) and the dmg (macOS
   arm64) and attaches them to the same GitHub release as the server's bundle.
8. [ ] **Later, with Kael's keys** (in M99) (decision 2): Developer ID signing and notarization, and
   auto-update (electron-updater).

## Calls made while building (to review)

- **The internal key is left out** (it was in step 2 of the first plan). Binding every service to
  loopback (`HOST`) keeps the network out. What's left is another account on the same computer
  reaching the services' ports, which needs the services to check a key on every request, theirs
  to each other included: a change across every service for a threat a personal computer rarely
  has. It's in M99, for when remote access comes.
- **`routes.yml`'s `services:` stays where it is** (the first plan moved it to a file of its own):
  pointing its URLs at local ports, with the test, does the job without changing the server.
- **No `snapshot` change:** the host adds the `.env` to the tar as the server's command does, with
  the system's `tar`.
- **The host is Electron, not Node** (above), costing an idle Electron main process (about
  100 MB) to stay reachable through an AppImage.
- **macOS builds are arm64 only** in CI: Intel Macs build their own until there's a runner for
  them.
- **Setup confirms every allowed email, not only the admin's:** a desktop can't send the link, and
  whoever set it up named them all (`LUMINOUS_MONEY_CONFIRMED_EMAILS` is the allowed emails).
- **Backups daily at 03:00, 14 kept, in the app's folder** at first; Settings changes all three.
- **Stop is the tray's (and Settings'),** and quits the app too; closing the window doesn't stop
  anything. Quitting the app alone (Cmd-Q on a Mac) leaves the host running.
- **A new version opened while the old runs is handed over to:** the old app starts it and quits
  (the new one couldn't start past the old one's single-instance lock otherwise).

## Findings (the spike, 2026-11-30; building it, 2026-12-01)

- **Beancount 3.2.3 has cp312 wheels** for macOS (x86_64, arm64), Linux (x86_64, aarch64) and
  Windows: nothing to compile. Each Python service's packages go into a folder of their own
  (`uv pip install --target`) for python-build-standalone, on `PYTHONPATH`.
- **Electron 45.5 runs Node 24.22 with `node:sqlite`** (SQLite 3.54.1), so the TS services need no
  Node of their own, **except on Linux:** there sharp under Electron's binary logged GLib-CRITICAL
  on every image (Electron's GLib and libvips' collide), so Linux bundles Node 24 (123 MB). macOS
  is expected not to have it (two-level namespaces); Kael's run says.
- **No service changed for the spike.** Each one's port, data folder and neighbours were already
  settings.
- **On Linux, everything worked from the AppImage:** the stack up in about 20 seconds, the PWA in
  the window (its service worker in control), sign-up through the UI, a book through the gateway,
  data and the port kept across restarts, a killed service restarted, Quit stopping every child,
  and a start after a crash stopping what the last run left (`pids.json`).
- **Size:** the AppImage is 400 MB, 1.2 GB unpacked. The largest: shops' packages (209 MB, mostly
  Playwright's driver), Traefik (178 MB), `app` (128 MB), Node on Linux (123 MB), Python (105 MB),
  the ledger's packages (74 MB); Electron itself 274 MB.
- **Electron with no display:** its main script runs, then it exits ("Missing X server") unless
  started with `--ozone-platform=headless` on the command line (`appendSwitch` is too late).
- **Building it:** a top-level `await` in the entry let a second copy start Chromium on the
  profile before the single-instance lock refused it, which broke the first copy's network (the
  entry is synchronous now). The version is read once: a new version installed over a running one
  (a Mac's /Applications) changes the file under it. Amazon's Chromium, downloaded by the bundled
  Python's Playwright, took 20 seconds and 681 MB.
- **Releasing it:** `pnpm stage` is pnpm 11's own command (the script is `pnpm services`);
  macOS's packaging refuses a dangling link, and pnpm's deploy leaves one per service (its link
  to its own source), so staging drops links that don't resolve inside the service; the app's
  status loop could overlap itself while a host started and start two (one look and one start at
  a time now, and the host takes Electron's single-instance lock on its own profile); a stopped
  host could stall in `app.exit` (it exits after 3 seconds regardless).
- **Checked on Linux, under Xvfb through the DevTools protocol:** Setup; sign-up (the admin
  confirmed with no link; the System page with the desktop's advice); Settings (Back up now, a
  reset link, saving, Restore, start at login); Stop leaving nothing; a backup before a new
  version's first start; a new version opened while the old runs taking over; and from the
  AppImage, the host started through it and outliving the app killed.
- **pnpm:** `pnpm deploy --prod` notes the workspace's own install as production-only, so the next
  pnpm command wants to reinstall it; `stage.mjs` runs `pnpm install` after deploying to put it back.
  Dependencies' install scripts need allowing (`allowBuilds` in pnpm-workspace.yaml: Electron's);
  the Docker builds skip Electron's binary (`ELECTRON_SKIP_BINARY_DOWNLOAD`).

## Open questions

- Remote access, as its own milestone (decision 3).
- Whether macOS needs the bundled Node too (sharp; Kael's run says).
- Size: Traefik is 178 MB of a 400 MB AppImage. A gateway in the main process would save it, at
  the price of a second copy of the routes and headers; worth it only if size matters more than
  that.

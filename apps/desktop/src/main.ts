/**
 * The desktop app's entry: one executable, two processes.
 *
 * - `luminous-money --host`: the host, running the stack with no window (host.ts). It keeps a
 *   Chromium profile of its own (host-profile/), apart from the window's.
 * - `luminous-money` (`--hidden` at login, `--settings` for Settings): the app, with the window,
 *   the tray and Settings (gui.ts), which finds the host or starts it.
 *
 * Synchronous on purpose: the app takes its single-instance lock before Electron starts anything
 * of Chromium's on its profile. A second copy that got that far (behind a top-level `await`)
 * broke the first one's network.
 */
import { app } from "electron";

import { runApp } from "./gui.js";
import { runHost } from "./host.js";
import { home, paths } from "./paths.js";

app.setName("Luminous Money");

if (process.argv.includes("--host")) {
  app.setPath("userData", paths.hostProfile());
  app.dock?.hide();
  // One host: its lock is on its own profile, apart from the app's.
  if (!app.requestSingleInstanceLock()) app.exit(0);
  else void app.whenReady().then(runHost);
} else {
  app.setPath("userData", home());
  runApp();
}

/**
 * The app's entry (`luminous-money`, `--hidden` at login, `--settings` for Settings): the window,
 * the tray and Settings (gui.ts), which finds the host or starts it. The host has an entry of its
 * own (host-main.ts), run as plain Node.
 *
 * Synchronous on purpose: the app takes its single-instance lock before Electron starts anything
 * of Chromium's on its profile. A second copy that got that far (behind a top-level `await`)
 * broke the first one's network.
 */
import { app } from "electron";

import { runApp } from "./gui.js";
import { home } from "./paths.js";

app.setName("Luminous Money");
app.setPath("userData", home());
runApp();

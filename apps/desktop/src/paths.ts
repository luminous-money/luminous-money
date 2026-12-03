/**
 * Where things are, for the app and the host alike (the host runs as plain Node: no Electron
 * here). What the app ships (`runtime/`, `stage/`) is in its resources when packaged (beside
 * app.asar, which holds this file), and in apps/desktop when run from the repo (`pnpm start`).
 * What it keeps is in its home: the app's folder in the user's data (~/.config/Luminous Money on
 * Linux, ~/Library/Application Support/Luminous Money on macOS, as Electron's appData), or
 * LUMINOUS_MONEY_DESKTOP_HOME.
 *
 *   data/           every service's database and the attachments (a server's data volume)
 *   backups/        backups, unless the settings say another folder
 *   .env            the settings (a server's keys)
 *   host.sock       the host's control socket
 *   logs/           each service's log, and the host's
 *   gateway/        Traefik's configuration, written at each start
 *
 * The window's Chromium profile is the home itself.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

/** The folder holding app.asar (packaged), or apps/desktop (from the repo): dist/ is in either. */
function shipped(): string {
  const above = dirname(import.meta.dirname);
  return basename(above) === "app.asar" ? dirname(above) : above;
}

const appData = () =>
  process.platform === "darwin"
    ? join(homedir(), "Library", "Application Support")
    : process.env.XDG_CONFIG_HOME || join(homedir(), ".config");

/** The app's home. Read before Electron is ready, so the app can put its profile in it. */
export const home = () =>
  process.env.LUMINOUS_MONEY_DESKTOP_HOME || join(appData(), "Luminous Money");

export const paths = {
  runtime: (...parts: string[]) => join(shipped(), "runtime", ...parts),
  stage: (...parts: string[]) => join(shipped(), "stage", ...parts),
  data: (...parts: string[]) => join(home(), "data", ...parts),
  backups: () => join(home(), "backups"),
  settings: () => join(home(), ".env"),
  socket: () => join(home(), "host.sock"),
  gateway: (...parts: string[]) => join(home(), "gateway", ...parts),
  logs: (...parts: string[]) => join(home(), "logs", ...parts),
  pids: () => join(home(), "pids.json"),
  /** Playwright's Chromium for shops, downloaded the first time Amazon's sign-in needs it. */
  browsers: () => join(home(), "browsers"),
};

/** The Node the TypeScript services run on (scripts/runtimes.mjs says why not Electron's own). */
export const node = () => paths.runtime("node", "bin", "node");

export const python = () => paths.runtime("python", "bin", "python3");

let release: string | undefined;

/**
 * The release this is (stage/version.json, written by scripts/stage.mjs), read once: a new
 * version installed over a running one (a Mac's /Applications) changes the file under it.
 */
export function version(): string {
  if (release) return release;
  try {
    release = JSON.parse(readFileSync(paths.stage("version.json"), "utf8")).version as string;
  } catch {
    release = "dev";
  }
  return release;
}

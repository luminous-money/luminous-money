/**
 * Where things are. What the app ships (`runtime/`, `stage/`) is in its resources when packaged,
 * and in apps/desktop when run from the repo (`pnpm start`). What it keeps is in its home: the
 * app's folder in the user's data (~/.config/Luminous Money on Linux,
 * ~/Library/Application Support/Luminous Money on macOS), or LUMINOUS_MONEY_DESKTOP_HOME.
 *
 *   data/           every service's database and the attachments (a server's data volume)
 *   backups/        backups, unless the settings say another folder
 *   .env            the settings (a server's keys)
 *   host.sock       the host's control socket
 *   logs/           each service's log, and the host's
 *   gateway/        Traefik's configuration, written at each start
 *   host-profile/   the host's own Chromium profile, apart from the window's (the home itself)
 */
import { app } from "electron";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const shipped = () => (app.isPackaged ? process.resourcesPath : app.getAppPath());

/** The app's home. Read before Electron is ready, so each process can put its profile in it. */
export const home = () =>
  process.env.LUMINOUS_MONEY_DESKTOP_HOME || join(app.getPath("appData"), "Luminous Money");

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
  hostProfile: () => join(home(), "host-profile"),
  /** Playwright's Chromium for shops, downloaded the first time Amazon's sign-in needs it. */
  browsers: () => join(home(), "browsers"),
};

/** The Node the TypeScript services run on: the bundled one (Linux), else Electron's own. */
export function nodeRuntime(): { command: string; env: Record<string, string> } {
  const bundled = paths.runtime("node", "bin", "node");
  if (existsSync(bundled)) return { command: bundled, env: {} };
  return { command: process.execPath, env: { ELECTRON_RUN_AS_NODE: "1" } };
}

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

/**
 * How to start the host: this app's own executable with `--host`. From an AppImage, the AppImage
 * itself (its files are only there while it runs); on Linux, Chromium's headless platform, so it
 * runs with no display.
 */
export function hostCommand(): { command: string; args: string[] } {
  const linux = process.platform === "linux";
  const command = (linux && process.env.APPIMAGE) || process.execPath;
  const args = app.isPackaged ? [] : [app.getAppPath()];
  if (linux) args.unshift("--ozone-platform=headless", "--disable-gpu");
  return { command, args: [...args, "--host"] };
}

/**
 * The app's side of the host: finding it (or starting it), taking over one of another version,
 * starting at login, and whether a newer release is out.
 */
import { app } from "electron";
import { spawn } from "node:child_process";
import { mkdirSync, openSync, rmSync, writeFileSync, closeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { call } from "./control.js";
import type { Status } from "./host.js";
import { hostCommand, paths, version } from "./paths.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const host = <T>(method: string, path: string, body?: unknown, timeoutMs?: number) =>
  call<T>(paths.socket(), method, path, body, timeoutMs);

export const status = () => host<Status>("GET", "/status", undefined, 3000);

async function reachable(): Promise<Status | null> {
  try {
    return await status();
  } catch {
    return null;
  }
}

/** Start a host of this version, detached: it outlives the app. Its output goes to its log. */
function startHost(): void {
  const { command, args } = hostCommand();
  mkdirSync(paths.logs(), { recursive: true });
  const log = openSync(paths.logs("host.log"), "a");
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(command, args, { detached: true, stdio: ["ignore", log, log], env });
  closeSync(log);
  child.unref();
}

let ensuring: Promise<Status> | null = null;

/**
 * The host, running this app's version: found, or started (stopping one of another version first,
 * as an upgrade does). Resolves with its status once it answers. One at a time: callers while a
 * host starts share its start.
 */
export function ensureHost(): Promise<Status> {
  ensuring ??= findOrStart().finally(() => (ensuring = null));
  return ensuring;
}

async function findOrStart(): Promise<Status> {
  const found = await reachable();
  if (found && found.version === version()) return found;
  if (found) {
    console.log(`the host runs ${found.version}; starting ${version()}'s`);
    await host("POST", "/stop").catch(() => undefined);
    for (let i = 0; i < 300 && (await reachable()); i++) await sleep(100);
  }
  // A socket nothing answers on is a host that's gone.
  rmSync(paths.socket(), { force: true });
  startHost();
  for (let i = 0; i < 600; i++) {
    const started = await reachable();
    if (started) return started;
    await sleep(100);
  }
  throw new Error(`the host didn't start: ${paths.logs("host.log")} says why`);
}

// Start at login: opening the app hidden, which starts the host and shows the tray.

const autostart = () => join(homedir(), ".config", "autostart", "luminous-money.desktop");

/** The command that opens this app (an AppImage's file, not where it's mounted). */
export function launcher(): string[] {
  const command = (process.platform === "linux" && process.env.APPIMAGE) || process.execPath;
  return app.isPackaged ? [command] : [command, app.getAppPath()];
}

export function startsAtLogin(): boolean {
  if (process.platform === "darwin") return app.getLoginItemSettings().openAtLogin;
  try {
    openSync(autostart(), "r");
    return true;
  } catch {
    return false;
  }
}

export function setStartsAtLogin(on: boolean): void {
  if (process.platform === "darwin") {
    app.setLoginItemSettings({ openAtLogin: on });
    return;
  }
  if (!on) return rmSync(autostart(), { force: true });
  const quote = (part: string) => `"${part.replace(/(["`$\\])/g, "\\$1")}"`;
  mkdirSync(join(homedir(), ".config", "autostart"), { recursive: true });
  writeFileSync(
    autostart(),
    [
      "[Desktop Entry]",
      "Type=Application",
      "Name=Luminous Money",
      "Comment=Your books, kept running",
      `Exec=${[...launcher(), "--hidden"].map(quote).join(" ")}`,
      "X-GNOME-Autostart-enabled=true",
      "",
    ].join("\n")
  );
}

/** Whether this start is one at login (to start hidden, in the tray). */
export const openedAtLogin = () =>
  process.argv.includes("--hidden") ||
  (process.platform === "darwin" && app.getLoginItemSettings().wasOpenedAtLogin);

// Updates: the latest release on GitHub, as a server's `luminous-money` finds it (where
// releases/latest goes, not the API and its limits).

export const REPO = "luminous-money/luminous-money";

export type Release = { version: string; url: string };

export async function latestRelease(): Promise<Release | null> {
  const response = await fetch(`https://github.com/${REPO}/releases/latest`, {
    method: "HEAD",
    signal: AbortSignal.timeout(10_000),
  });
  const match = response.url.match(/\/releases\/tag\/v(\d+\.\d+\.\d+)$/);
  return match ? { version: match[1], url: response.url } : null;
}

/** x.y.z order; a development build (anything else) isn't on the release line. */
export function newer(candidate: string, running: string): boolean {
  const parse = (v: string) =>
    v
      .match(/^(\d+)\.(\d+)\.(\d+)$/)
      ?.slice(1)
      .map(Number);
  const a = parse(candidate);
  const b = parse(running);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return false;
}

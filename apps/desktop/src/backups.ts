/**
 * Whole-system backups, as a server's `luminous-money backup` makes them, so either restores the
 * other's: `ledger.snapshot`'s tar (every database, copied with SQLite's backup API while the
 * services run, and the attachments), with the settings' `.env` added (its keys open what's
 * stored), gzipped, named `luminous-money-<when>-<version>.tar.gz`. Restoring takes the backup's
 * keys too, as the server's `restore` does.
 *
 * They're made by hand (the tray, Settings), daily at the settings' time (catching up on a time
 * missed while the computer was off or asleep, as app's daily jobs do), and before a new
 * version's first start.
 */
import { execFile, spawn } from "node:child_process";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { createGunzip, createGzip } from "node:zlib";

import { paths, python } from "./paths.js";
import { readSettings, writeSettings } from "./settings.js";

const run = promisify(execFile);

/** The keys a backup's `.env` brings back: they open what's stored. */
const KEYS = ["SIMPLEFIN_ENCRYPTION_KEY", "AI_ENCRYPTION_KEY"];

export type Backup = { file: string; name: string; bytes: number; made_at: string };

const stamp = (at: Date) =>
  at
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");

/** The ledger's snapshot module on the bundled Python, reading and writing the data folder. */
function snapshot(command: "backup" | "restore", version: string) {
  return spawn(python(), ["-m", "ledger.snapshot", command], {
    env: {
      PATH: process.env.PATH ?? "",
      PYTHONPATH: paths.stage("python", "ledger"),
      PYTHONNOUSERSITE: "1",
      PYTHONDONTWRITEBYTECODE: "1",
      LEDGER_DATA_DIR: paths.data(),
      LUMINOUS_MONEY_VERSION: version,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
}

async function finished(child: ReturnType<typeof snapshot>, what: string): Promise<void> {
  let errors = "";
  child.stderr!.on("data", (chunk) => (errors += chunk));
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  if (code !== 0) throw new Error(`the ${what} failed: ${errors.trim().split("\n").at(-1)}`);
}

/** Make a backup into `dir`, keeping the newest `keep` there. */
export async function makeBackup(dir: string, keep: number, version: string): Promise<Backup> {
  await mkdir(dir, { recursive: true });
  const name = `luminous-money-${stamp(new Date())}-${version}.tar.gz`;
  const tar = join(dir, `.${name}.tar.partial`);
  const file = join(dir, name);
  try {
    const child = snapshot("backup", version);
    child.stdin!.end();
    await Promise.all([
      pipeline(child.stdout!, createWriteStream(tar, { mode: 0o600 })),
      finished(child, "backup"),
    ]);
    // The settings beside the data: their keys open what's stored.
    await run("tar", ["-rf", tar, "-C", dirname(paths.settings()), ".env"]);
    // Remote access's key and paired devices, if it's been on: the restore puts them back with
    // the rest of the data folder, so a new computer keeps its devices.
    if (existsSync(paths.data("remote", "instance-key.pem")))
      await run("tar", [
        "-rf",
        tar,
        "-C",
        dirname(paths.data()),
        "--exclude=data/remote/control.sock",
        "data/remote",
      ]);
    await pipeline(
      createReadStream(tar),
      createGzip(),
      createWriteStream(`${file}.partial`, { mode: 0o600 })
    );
    await rename(`${file}.partial`, file);
    await chmod(file, 0o600);
  } finally {
    await rm(tar, { force: true });
    await rm(`${file}.partial`, { force: true });
  }
  await prune(dir, keep);
  const { size } = await stat(file);
  return { file, name, bytes: size, made_at: new Date().toISOString() };
}

/** The backups in `dir`, newest first (they're named by time). */
export async function listBackups(dir: string): Promise<Backup[]> {
  let names: string[] = [];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const backups = names.filter((name) => /^luminous-money-\d{8}T\d{6}Z-.+\.tar\.gz$/.test(name));
  backups.sort().reverse();
  return Promise.all(
    backups.map(async (name) => {
      const file = join(dir, name);
      const { size } = await stat(file);
      const when = name.match(/^luminous-money-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/)!;
      const made_at = `${when[1]}-${when[2]}-${when[3]}T${when[4]}:${when[5]}:${when[6]}Z`;
      return { file, name, bytes: size, made_at };
    })
  );
}

async function prune(dir: string, keep: number): Promise<void> {
  const backups = await listBackups(dir);
  for (const old of backups.slice(keep)) await rm(old.file, { force: true });
}

/**
 * Replace the data with a backup's, and take its keys into the settings. The services must be
 * stopped (the supervisor's `whileStopped`).
 */
export async function restoreBackup(file: string, version: string): Promise<void> {
  const settings = await run("tar", ["-xzOf", file, ".env"], { maxBuffer: 1 << 20 })
    .then(({ stdout }) => stdout)
    .catch(() => "");
  const kept: Record<string, string> = {};
  for (const line of settings.split("\n")) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (match && KEYS.includes(match[1]) && match[2]) kept[match[1]] = match[2];
  }
  const child = snapshot("restore", version);
  child.stdout!.resume();
  await Promise.all([
    pipeline(createReadStream(file), createGunzip(), child.stdin!),
    finished(child, `restore of ${basename(file)}`),
  ]);
  if (Object.keys(kept).length > 0)
    writeSettings(paths.settings(), { ...readSettings(paths.settings()), ...kept });
}

/** The last backup's marker (`ledger.snapshot` leaves it in the data folder). */
export async function lastBackup(): Promise<{ made_at: string; version: string } | null> {
  try {
    return JSON.parse(await readFile(paths.data("last-backup.json"), "utf8"));
  } catch {
    return null;
  }
}

/**
 * Whether a daily backup at `at` (HH:MM, this computer's time) is due: the latest such time
 * that's passed came after the last backup. Empty `at`: never.
 */
export function due(at: string, last: Date | null, now = new Date()): boolean {
  const match = at.match(/^(\d\d):(\d\d)$/);
  if (!match) return false;
  const latest = new Date(now);
  latest.setHours(Number(match[1]), Number(match[2]), 0, 0);
  if (latest > now) latest.setDate(latest.getDate() - 1);
  return !last || last < latest;
}

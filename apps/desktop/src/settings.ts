/**
 * The deployment's settings: a .env, with the keys a server's has (env.example), so a desktop
 * backup restores on a server and the other way round. First run fills in what a server's
 * `luminous-money install` would (the encryption keys, private mode), and the gateway's port
 * (chosen once and kept, as the PWA's origin: its service worker, cookies and storage belong to
 * it). The desktop's own settings (backups) are `LUMINOUS_MONEY_BACKUP_*` keys beside them, which
 * a server ignores.
 *
 * Edits are versioned, as every edit is: the settings' `updated_at` (the file's modification
 * time) is sent back with a change, and a stale one is refused.
 */
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

import { freePort } from "./ports.js";

export type Settings = Record<string, string>;

/** What Settings and Setup may change, and the services that read each (restarted on a change). */
export const EDITABLE: Record<string, string[]> = {
  // auth's confirmed emails are the allowed ones (services.ts)
  LUMINOUS_MONEY_ALLOWED_EMAILS: ["auth"],
  LUMINOUS_MONEY_ADMINS: ["app"],
  LUMINOUS_MONEY_UPDATES: ["app"],
  // Remote access (the endpoint, run only while it's on)
  LUMINOUS_MONEY_REMOTE_ACCESS: ["remote"],
  LUMINOUS_MONEY_REMOTE_RELAY: ["remote"],
  LUMINOUS_MONEY_REMOTE_DIRECT: ["remote"],
  LUMINOUS_MONEY_BACKUP_DIR: [],
  LUMINOUS_MONEY_BACKUP_AT: [],
  LUMINOUS_MONEY_BACKUP_KEEP: [],
};

export class StaleSettings extends Error {
  constructor() {
    super("the settings changed since they were read: read them again");
  }
}

export function readSettings(file: string): Settings {
  if (!existsSync(file)) return {};
  const settings: Settings = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (match) settings[match[1]] = match[2];
  }
  return settings;
}

/** When the settings last changed (ISO), their version for edits. */
export const settingsVersion = (file: string) => statSync(file).mtime.toISOString();

export function writeSettings(file: string, settings: Settings): void {
  mkdirSync(dirname(file), { recursive: true });
  const text =
    "# Luminous Money's settings on this computer: a server's .env keys (env.example).\n" +
    Object.entries(settings)
      .map(([key, value]) => `${key}=${value}`)
      .join("\n") +
    "\n";
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

const key = () => randomBytes(32).toString("base64");

/** The settings, with first run's filled in (and saved) where they're missing. */
export async function loadSettings(file: string, backups: string): Promise<Settings> {
  const settings = readSettings(file);
  const firsts: Settings = {
    SIMPLEFIN_ENCRYPTION_KEY: settings.SIMPLEFIN_ENCRYPTION_KEY || key(),
    AI_ENCRYPTION_KEY: settings.AI_ENCRYPTION_KEY || key(),
    LUMINOUS_MONEY_PORT: settings.LUMINOUS_MONEY_PORT || String(await freePort()),
    // No one signs up until Setup names who may (Kael's decision 4).
    LUMINOUS_MONEY_SERVICE_MODE: settings.LUMINOUS_MONEY_SERVICE_MODE || "private",
    LUMINOUS_MONEY_ALLOWED_EMAILS: settings.LUMINOUS_MONEY_ALLOWED_EMAILS ?? "",
    LUMINOUS_MONEY_ADMINS: settings.LUMINOUS_MONEY_ADMINS ?? "",
    LUMINOUS_MONEY_UPDATES: settings.LUMINOUS_MONEY_UPDATES || "notify",
    LUMINOUS_MONEY_BACKUP_DIR: settings.LUMINOUS_MONEY_BACKUP_DIR || backups,
    LUMINOUS_MONEY_BACKUP_AT: settings.LUMINOUS_MONEY_BACKUP_AT ?? "03:00",
    LUMINOUS_MONEY_BACKUP_KEEP: settings.LUMINOUS_MONEY_BACKUP_KEEP || "14",
  };
  const merged = { ...settings, ...firsts };
  if (!existsSync(file) || Object.keys(firsts).some((name) => settings[name] !== firsts[name]))
    writeSettings(file, merged);
  return merged;
}

/** What a change may hold, checked: a list of problems, empty when it's fine. */
export function problems(changes: Settings): string[] {
  const found: string[] = [];
  for (const [name, value] of Object.entries(changes)) {
    if (!(name in EDITABLE)) found.push(`${name} can't be changed here`);
    else if (/[\r\n]/.test(value)) found.push(`${name} is one line`);
  }
  const emails = (value: string | undefined) =>
    (value ?? "")
      .split(",")
      .map((email) => email.trim())
      .filter(Boolean);
  for (const name of ["LUMINOUS_MONEY_ALLOWED_EMAILS", "LUMINOUS_MONEY_ADMINS"])
    for (const email of emails(changes[name]))
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) found.push(`${email} isn't an email address`);
  const at = changes.LUMINOUS_MONEY_BACKUP_AT;
  if (at !== undefined && at !== "" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(at))
    found.push("backups' time is HH:MM (or empty: none)");
  const keep = changes.LUMINOUS_MONEY_BACKUP_KEEP;
  if (keep !== undefined && !/^[1-9]\d{0,3}$/.test(keep)) found.push("keep at least one backup");
  if (changes.LUMINOUS_MONEY_UPDATES && !["off", "notify"].includes(changes.LUMINOUS_MONEY_UPDATES))
    found.push("update checks are off or notify");
  const access = changes.LUMINOUS_MONEY_REMOTE_ACCESS;
  if (access !== undefined && !["on", "off"].includes(access))
    found.push("remote access is on or off");
  const direct = changes.LUMINOUS_MONEY_REMOTE_DIRECT;
  if (direct !== undefined && direct !== "" && !["on", "off"].includes(direct))
    found.push("direct connections are on or off");
  const relay = changes.LUMINOUS_MONEY_REMOTE_RELAY;
  if (relay) {
    let url: URL | null = null;
    try {
      url = new URL(relay);
    } catch {}
    if (!url || !["https:", "http:"].includes(url.protocol) || url.pathname.length > 1)
      found.push("the relay is an address (https://relay.example.com)");
  }
  return found;
}

/**
 * Apply a change made against the settings as they were at `seen`: the settings after it, and
 * the services that read what changed. Refuses a stale `seen` (StaleSettings).
 */
export function change(
  file: string,
  seen: string,
  changes: Settings
): { settings: Settings; restart: string[] } {
  if (settingsVersion(file) !== seen) throw new StaleSettings();
  const before = readSettings(file);
  const changed = Object.keys(changes).filter((name) => before[name] !== changes[name]);
  const settings = { ...before, ...changes };
  if (changed.length > 0) writeSettings(file, settings);
  const restart = [...new Set(changed.flatMap((name) => EDITABLE[name] ?? []))];
  return { settings, restart };
}

/** Setup is done once someone may sign up, and someone is the admin. */
export const setUp = (settings: Settings) =>
  !!settings.LUMINOUS_MONEY_ALLOWED_EMAILS?.trim() && !!settings.LUMINOUS_MONEY_ADMINS?.trim();

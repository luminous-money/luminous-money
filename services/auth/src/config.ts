/**
 * Every setting `auth` reads, in one place (`@wymp/config-simple`), checked at boot: a missing or
 * malformed value stops the service with a list of what's wrong.
 *
 * `APP_ENV` (production, development or test; default production) picks `.env/<APP_ENV>`, and
 * `.env/local` (not committed) overrides it; real environment variables override both. Only
 * production-safe values have defaults here; anything else comes from the environment's file or
 * the environment itself.
 */
import { existsSync } from "node:fs";

import { DEFAULT_TRUSTED_PROXIES } from "@luminous-money/forwarded";
import { configValue, validate, Validators, type ConfigError } from "@wymp/config-simple";
import * as dotenv from "dotenv";

import { SERVICE_MODES, type ServiceMode } from "./access.js";

export const ENVS = ["production", "development", "test"] as const;
export type Env = (typeof ENVS)[number];

const env = configValue("APP_ENV", "production", Validators.oneOf([...ENVS])) as Env | ConfigError;
for (const file of [".env/local", `.env/${env}`])
  if (existsSync(file)) dotenv.config({ path: file, quiet: true });

const configDef = {
  env,
  port: configValue("PORT", "num", 3000),
  /** The address to listen on (unset: every interface). The desktop app says 127.0.0.1. */
  host: configValue("HOST", "str"),
  dataDir: configValue("AUTH_DATA_DIR", "str", "/data"),
  /** Deleting an account deletes its books, through these. */
  ledgerUrl: configValue("LEDGER_URL", "str", "http://ledger:8000"),
  appUrl: configValue("APP_URL", "str", "http://app:3000"),
  /** Email (optional): password resets and confirming addresses, with links to `publicUrl`. */
  mail: {
    smtpUrl: configValue("SMTP_URL", "str"),
    from: configValue("MAIL_FROM", "str"),
  },
  publicUrl: configValue("LUMINOUS_MONEY_PUBLIC_URL", "str"),
  /** The proxies whose word on the client's address is believed (comma-separated CIDRs): the
   * gateway's setting, so a client is the same address to both. */
  trustedProxies: configValue(
    "LUMINOUS_MONEY_TRUSTED_PROXIES",
    "str",
    DEFAULT_TRUSTED_PROXIES.join(",")
  ),
  breachedPasswords: configValue("AUTH_BREACHED_PASSWORDS", "bool", true),
  signupsPerHour: configValue("AUTH_SIGNUPS_PER_HOUR", "num", 20),
  /** Who may sign up (access.ts): `public`, anyone; `private`, only `allowedEmails`. */
  serviceMode: configValue(
    "LUMINOUS_MONEY_SERVICE_MODE",
    "public",
    Validators.oneOf([...SERVICE_MODES])
  ) as ServiceMode | ConfigError,
  /** Comma-separated. */
  allowedEmails: configValue("LUMINOUS_MONEY_ALLOWED_EMAILS", "str", ""),
  /** Emails confirmed without a link (access.ts): the operator vouches for them. */
  confirmedEmails: configValue("LUMINOUS_MONEY_CONFIRMED_EMAILS", "str", ""),
  /** Test stacks only: log in by email alone. */
  testUsers: configValue("AUTH_TEST_USERS", "bool", false),
};

export const config = validate(configDef);
export type Config = typeof config;

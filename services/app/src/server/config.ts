/**
 * Every setting `app` reads, in one place (`@wymp/config-simple`), checked at boot: a missing or
 * malformed value stops the service with a list of what's wrong.
 *
 * `APP_ENV` (production, development or test; default production) picks `.env/<APP_ENV>`, and
 * `.env/local` (not committed) overrides it; real environment variables override both. Only
 * production-safe values have defaults here; anything else comes from the environment's file or
 * the environment itself.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { configValue, REQUIRED, validate, Validators, type ConfigError } from "@wymp/config-simple";
import * as dotenv from "dotenv";

import { DEPLOYMENTS, UPDATE_POLICIES, type Deployment, type UpdatePolicy } from "./system.js";

export const SIMPLEFIN_MODES = ["daily", "on-demand"] as const;
export type SimplefinMode = (typeof SIMPLEFIN_MODES)[number];

export const ENVS = ["production", "development", "test"] as const;
export type Env = (typeof ENVS)[number];

const env = configValue("APP_ENV", "production", Validators.oneOf([...ENVS])) as Env | ConfigError;
for (const file of [".env/local", `.env/${env}`])
  if (existsSync(file)) dotenv.config({ path: file, quiet: true });

/** A 256-bit key, base64. */
const key256 = (value: string | undefined) =>
  value === undefined || Buffer.from(value, "base64").length === 32
    ? undefined
    : "must be 32 random bytes, base64 (e.g. `openssl rand -base64 32`)";

const configDef = {
  env,
  port: configValue("PORT", "num", 3000),
  /** The address to listen on (unset: every interface). The desktop app says 127.0.0.1. */
  host: configValue("HOST", "str"),
  dataDir: configValue("APP_DATA_DIR", "str", "/data"),
  webRoot: configValue("WEB_ROOT", "str", fileURLToPath(new URL("../web", import.meta.url))),
  ledgerUrl: configValue("LEDGER_URL", "str", "http://ledger:8000"),
  /** auth, asked for its health only (Traefik checks sessions with it). */
  authUrl: configValue("AUTH_URL", "str", "http://auth:3000"),
  /** The gateway's internal port, where its metrics say when its certificate expires. */
  gatewayUrl: configValue("GATEWAY_URL", "str", "http://traefik:8082"),
  /** The domain the gateway serves HTTPS for, if it does: its certificate is watched. */
  domain: configValue("LUMINOUS_MONEY_DOMAIN", "str"),
  /** The ai service (M16): optional; receipts are made unread without it. */
  aiUrl: configValue("AI_URL", "str", "http://ai:3000"),
  /** Lu, the in-app assistant: optional; told what happens in books, for its routines. */
  luUrl: configValue("LU_URL", "str", "http://lu:3000"),
  /** The shops service (Amazon orders): optional; its notifications and morning sync. */
  shopsUrl: configValue("SHOPS_URL", "str", "http://shops:8000"),
  /** External categorization providers, a JSON list (docs/categorizer-api.md). */
  categorizers: configValue("CATEGORIZERS", "str"),
  system: {
    /** Admins: emails, comma-separated; those confirmed see the system page. */
    admins: configValue("LUMINOUS_MONEY_ADMINS", "str", ""),
    /** Whether to look for new releases (`notify`, `auto`) or not (`off`). */
    updates: configValue(
      "LUMINOUS_MONEY_UPDATES",
      "notify",
      Validators.oneOf([...UPDATE_POLICIES])
    ) as UpdatePolicy | ConfigError,
    /** With `auto`, when the host's timer upgrades (HH:MM): shown on the system page. */
    upgradeAt: configValue("LUMINOUS_MONEY_UPGRADE_AT", "str"),
    /** Where releases come from on GitHub. */
    repo: configValue("LUMINOUS_MONEY_REPO", "str", "luminous-money/luminous-money"),
    /** What runs the stack (`server`, or `desktop`: the desktop app), for the page's advice. */
    deployment: configValue(
      "LUMINOUS_MONEY_DEPLOYMENT",
      "server",
      Validators.oneOf([...DEPLOYMENTS])
    ) as Deployment | ConfigError,
  },
  simplefin: {
    /** Encrypts stored SimpleFIN access URLs. No default: `app` won't start without it. */
    encryptionKey: configValue("SIMPLEFIN_ENCRYPTION_KEY", "str", REQUIRED, key256),
    /** The only hosts a setup token or access URL may point to. */
    hosts: configValue("SIMPLEFIN_HOSTS", "str", "bridge.simplefin.org,beta-bridge.simplefin.org")
      .split(",")
      .map((h) => h.trim())
      .filter(Boolean),
    /** Test stacks only: allow plain HTTP and private addresses (the fake SimpleFIN server). */
    allowInsecure: configValue("SIMPLEFIN_ALLOW_INSECURE", "bool", false),
    /** `daily`: every linked connection syncs once a day by itself. `on-demand`: only when
     * someone taps Sync now (a development stack, say, that mustn't spend a real connection's
     * requests). */
    mode: configValue(
      "LUMINOUS_MONEY_SIMPLEFIN_MODE",
      "daily",
      Validators.oneOf([...SIMPLEFIN_MODES])
    ) as SimplefinMode | ConfigError,
  },
};

export const config = validate(configDef);
export type Config = typeof config;

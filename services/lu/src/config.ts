/**
 * Every setting `lu` reads, in one place (`@wymp/config-simple`), checked at boot: a missing or
 * malformed value stops the service with a list of what's wrong. `APP_ENV` picks `.env/<APP_ENV>`
 * (and `.env/local` overrides it); real environment variables override both.
 */
import { existsSync } from "node:fs";

import { configValue, validate, Validators, type ConfigError } from "@wymp/config-simple";
import * as dotenv from "dotenv";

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
  dataDir: configValue("LU_DATA_DIR", "str", "/data"),
  ledgerUrl: configValue("LEDGER_URL", "str", "http://ledger:8000"),
  appUrl: configValue("APP_URL", "str", "http://app:3000"),
  aiUrl: configValue("AI_URL", "str", "http://ai:3000"),
  /** At most this many model steps in one turn (a turn's loop of tool calls). */
  maxSteps: configValue("LU_MAX_STEPS", "num", 40),
  /** When the nightly look back at chats runs (learning), as HH:MM on this server's clock. */
  reflectAt: configValue("LU_REFLECT_AT", "str", "03:30"),
};

export const config = validate(configDef);
export type Config = typeof config;

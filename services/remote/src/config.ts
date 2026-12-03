/**
 * Every setting `remote` reads, in one place (`@wymp/config-simple`), checked at boot. `APP_ENV`
 * picks `.env/<APP_ENV>` (and `.env/local` overrides it); real environment variables override
 * both. A server's compose.yaml and the desktop app set where the relay and the gateway are.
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
  /** Its health, on this machine's loopback only (it runs with host networking on a server). */
  port: configValue("PORT", "num", 3010),
  host: configValue("HOST", "str", "127.0.0.1"),
  dataDir: configValue("REMOTE_DATA_DIR", "str", "/data/remote"),
  /** Off (the default), it holds no tunnel and pairs nothing: it only answers its health. */
  access: configValue(
    "LUMINOUS_MONEY_REMOTE_ACCESS",
    "str",
    "off",
    Validators.oneOf(["on", "off"])
  ),
  /** The relay: Kael's public one unless another is chosen. */
  relay: configValue("LUMINOUS_MONEY_REMOTE_RELAY", "str", "https://relay.luminous.money"),
  /** Direct channels (WebRTC): on, or off (relayed only); and the UDP port they share. */
  direct: configValue("LUMINOUS_MONEY_REMOTE_DIRECT", "str", "on", Validators.oneOf(["on", "off"])),
  directPort: configValue("LUMINOUS_MONEY_REMOTE_DIRECT_PORT", "num", 7391),
  /** Where opened requests go: the gateway's plain HTTP entry point, as a browser's would. */
  gateway: configValue("LUMINOUS_MONEY_REMOTE_GATEWAY", "str", "http://127.0.0.1:8080"),
  version: configValue("LUMINOUS_MONEY_VERSION", "str", "dev"),
  /** Where releases are published, for checking the relay's files against them. */
  releases: configValue(
    "LUMINOUS_MONEY_RELEASES",
    "str",
    "https://github.com/luminous-money/luminous-money/releases/download"
  ),
};

const validated = validate(configDef);

export const config = {
  ...validated,
  // Set but empty (a desktop's settings before one's chosen): the public one.
  relay: validated.relay || "https://relay.luminous.money",
};
export type Config = typeof config;

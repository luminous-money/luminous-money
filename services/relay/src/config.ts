/**
 * Every setting the relay reads, in one place (`@wymp/config-simple`), checked at boot. `APP_ENV`
 * picks `.env/<APP_ENV>` (and `.env/local` overrides it); real environment variables override
 * both. relay.env.example lists them for an operator.
 */
import { existsSync } from "node:fs";

import { DEFAULT_TRUSTED_PROXIES } from "@luminous-money/forwarded";
import { configValue, validate, Validators, type ConfigError } from "@wymp/config-simple";
import * as dotenv from "dotenv";

export const ENVS = ["production", "development", "test"] as const;
export type Env = (typeof ENVS)[number];

const env = configValue("APP_ENV", "production", Validators.oneOf([...ENVS])) as Env | ConfigError;
for (const file of [".env/local", `.env/${env}`])
  if (existsSync(file)) dotenv.config({ path: file, quiet: true });

const list = (value: string) =>
  value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

const configDef = {
  env,
  port: configValue("PORT", "num", 8090),
  host: configValue("HOST", "str"),
  /** Its public URL: what endpoints sign their handshakes for, and what pairing links name. */
  url: configValue("LUMINOUS_MONEY_RELAY_URL", "str"),
  /** The TLS front's addresses (CIDR), whose X-Forwarded-For is believed. */
  trustedProxies: configValue(
    "LUMINOUS_MONEY_RELAY_TRUSTED_PROXIES",
    "str",
    DEFAULT_TRUSTED_PROXIES.join(",")
  ),
  /** Its STUN server's UDP port (direct paths through both routers), or `off`. */
  stun: configValue("LUMINOUS_MONEY_RELAY_STUN", "str", "3478"),
  /** Instance keys refused (base64url, comma-separated). */
  banned: configValue("LUMINOUS_MONEY_RELAY_BANNED", "str", ""),
  abuseContact: configValue("LUMINOUS_MONEY_RELAY_ABUSE_CONTACT", "str", ""),
  version: configValue("LUMINOUS_MONEY_VERSION", "str", "dev"),
  limits: {
    tunnelsPerAddress: configValue("LUMINOUS_MONEY_RELAY_TUNNELS_PER_ADDRESS", "num", 20),
    newTunnelsPerMinute: configValue("LUMINOUS_MONEY_RELAY_NEW_TUNNELS_PER_MINUTE", "num", 10),
    requestsInFlight: configValue("LUMINOUS_MONEY_RELAY_REQUESTS_IN_FLIGHT", "num", 64),
    bytesPerSecond: configValue("LUMINOUS_MONEY_RELAY_BYTES_PER_SECOND", "num", 5_000_000),
    burstBytes: configValue("LUMINOUS_MONEY_RELAY_BURST_BYTES", "num", 20_000_000),
    requestBytes: configValue("LUMINOUS_MONEY_RELAY_REQUEST_BYTES", "num", 26_214_400),
    requestsPerSecond: configValue("LUMINOUS_MONEY_RELAY_REQUESTS_PER_SECOND", "num", 50),
    claimsPerMinute: configValue("LUMINOUS_MONEY_RELAY_CLAIMS_PER_MINUTE", "num", 10),
    pairingsPerHour: configValue("LUMINOUS_MONEY_RELAY_PAIRINGS_PER_HOUR", "num", 20),
    stunPerSecond: configValue("LUMINOUS_MONEY_RELAY_STUN_PER_SECOND", "num", 10),
    /** Its whole: connections open at once (tunnels, and handshakes under way), and bytes a
     * second across every tunnel (0: no cap but each tunnel's). For a relay on a home
     * connection, or behind a proxy with connections to spare for other sites. */
    maxTunnels: configValue("LUMINOUS_MONEY_RELAY_MAX_TUNNELS", "num", 1000),
    totalBytesPerSecond: configValue("LUMINOUS_MONEY_RELAY_TOTAL_BYTES_PER_SECOND", "num", 0),
  },
};

const validated = validate(configDef);

export const config = {
  ...validated,
  stun: validated.stun === "off" ? null : Number(validated.stun),
  trustedProxies: list(validated.trustedProxies),
  banned: new Set(list(validated.banned)),
};
export type Config = typeof config;
export type Limits = Config["limits"];

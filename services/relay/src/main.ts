import { config } from "./config.js";
import { createRelay } from "./relay.js";
import { loadWeb } from "./web.js";

if (!config.url) {
  console.error("LUMINOUS_MONEY_RELAY_URL is required: the relay's public URL (https://…)");
  process.exit(1);
}

const relay = await createRelay({
  port: config.port,
  host: config.host,
  origin: new URL(config.url).origin,
  stun: config.stun,
  version: config.version,
  abuseContact: config.abuseContact,
  trustedProxies: config.trustedProxies,
  banned: config.banned,
  limits: config.limits,
  web: loadWeb(),
});
console.log(
  `relay ${config.version} at ${new URL(config.url).origin}, listening on :${relay.port}` +
    (config.stun ? `, STUN on udp/${config.stun}` : "")
);

for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.on(signal, () => void relay.close().finally(() => process.exit(0)));

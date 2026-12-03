import { serve } from "@hono/node-server";
import { Hono } from "hono";

import { config } from "./config.js";
import { createEndpoint } from "./endpoint.js";

// Off, it holds no tunnel and makes no key: it only answers its health (a Swarm deployment, which
// ignores compose's profiles, runs it regardless).
const endpoint =
  config.access === "on"
    ? await createEndpoint({
        dataDir: config.dataDir,
        relay: config.relay,
        gateway: config.gateway,
        version: config.version,
        releases: config.releases,
        direct: config.direct === "on" ? config.directPort : null,
      })
    : null;
await endpoint?.start();

// Its health, on this machine only: up as long as it runs (the tunnel may be down: the relay
// isn't this instance's to answer for), with the tunnel's state for whoever asks.
const health = new Hono();
health.get("/health", (c) =>
  c.json({
    ...(endpoint?.status() ?? { access: "off" }),
    status: "ok",
    service: "remote",
    version: config.version,
  })
);
serve({ fetch: health.fetch, port: config.port, hostname: config.host }, (info) =>
  console.log(
    endpoint
      ? `remote ${config.version}: instance ${endpoint.identity.id}, health on :${info.port}, relay ${config.relay}, gateway ${config.gateway}`
      : `remote ${config.version}: remote access is off (LUMINOUS_MONEY_REMOTE_ACCESS), health on :${info.port}`
  )
);

for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.on(signal, () => {
    endpoint?.stop();
    process.exit(0);
  });

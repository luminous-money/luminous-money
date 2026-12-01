/**
 * The gateway: the release's Traefik with its routes (deploy/gateway/routes.yml, as staged), so
 * the routes, the session check, the security headers and the PWA's policy are the server's.
 *
 * Its static configuration is written here, as deploy/gateway/entrypoint.sh writes the server's:
 * plain HTTP on the kept port, on this computer's loopback only (remote access is a milestone of
 * its own), and the ping and metrics entry point app reads. The routes find the services by
 * their compose names (`http://ledger:8000`); here each is pointed at its local port.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

import { paths } from "./paths.js";
import type { Ports, Service } from "./services.js";

/** routes.yml with each `http://<service>:<port>` pointed at that service's local port. */
export function localRoutes(routes: string, ports: Ports): string {
  return routes.replace(/http:\/\/([a-z]+):\d+/g, (url, name: string) => {
    if (!(name in ports)) throw new Error(`routes.yml names ${url}, which the desktop doesn't run`);
    return `http://127.0.0.1:${ports[name]}`;
  });
}

function staticConfig(ports: Ports): string {
  return `# Written at start by the desktop app (gateway.ts), as entrypoint.sh writes a server's.
entryPoints:
  web:
    address: "127.0.0.1:${ports.gateway}"
    asDefault: true
    forwardedHeaders:
      trustedIPs: ["127.0.0.1/32"]
  ping:
    address: "127.0.0.1:${ports.gatewayPing}"
ping:
  entryPoint: ping
metrics:
  prometheus:
    entryPoint: ping
providers:
  file:
    filename: ${JSON.stringify(paths.gateway("routes.yml"))}
log:
  level: INFO
accessLog: {}
`;
}

export const gateway: Service = {
  name: "gateway",
  command: (ports) => {
    mkdirSync(paths.gateway(), { recursive: true });
    const routes = readFileSync(paths.stage("gateway", "routes.yml"), "utf8");
    writeFileSync(paths.gateway("routes.yml"), localRoutes(routes, ports));
    writeFileSync(paths.gateway("traefik.yml"), staticConfig(ports));
    return {
      command: paths.runtime("traefik", "traefik"),
      args: [`--configFile=${paths.gateway("traefik.yml")}`],
      cwd: paths.gateway(),
      env: {},
    };
  },
  health: (ports) => `http://127.0.0.1:${ports.gatewayPing}/ping`,
};

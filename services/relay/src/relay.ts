/**
 * A relay, put together: the HTTP app and the tunnels' WebSockets on one server. main.ts runs
 * one with the settings; the tests run one on a free port.
 */
import { createAdaptorServer } from "@hono/node-server";
import type { AddressInfo } from "node:net";
import { WebSocketServer } from "ws";

import { TUNNEL_PROTOCOL } from "@luminous-money/remote-protocol";

import { relayApp, type RelayOptions } from "./app.js";
import { serveStun } from "./stun.js";
import { trusted, Tunnels } from "./tunnels.js";

export async function createRelay(
  options: RelayOptions & { port: number; host?: string; banned: Set<string> }
) {
  const tunnels = new Tunnels(options.origin, options.version, options.banned, options.limits);
  const app = relayApp(tunnels, options);
  const server = createAdaptorServer({ fetch: app.fetch });
  const isTrusted = trusted(options.trustedProxies);

  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 256 * 1024,
    handleProtocols: (protocols) => (protocols.has(TUNNEL_PROTOCOL) ? TUNNEL_PROTOCOL : false),
  });
  server.on("upgrade", (request, socket, head) => {
    if (new URL(request.url ?? "/", "http://relay").pathname !== "/_relay/v1/tunnel") {
      socket.destroy();
      return;
    }
    const peer = (request.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
    const forwarded = String(request.headers["x-forwarded-for"] ?? "")
      .split(",")[0]!
      .trim();
    const address = isTrusted(peer) && forwarded ? forwarded : peer;
    sockets.handleUpgrade(request, socket, head, (ws) => tunnels.accept(ws, address));
  });

  await new Promise<void>((resolve) => server.listen(options.port, options.host, resolve));
  const port = (server.address() as AddressInfo).port;
  const stun = options.stun ? await serveStun(options.stun, options.limits.stunPerSecond) : null;
  return {
    port,
    tunnels,
    async close() {
      stun?.close();
      tunnels.stop();
      sockets.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

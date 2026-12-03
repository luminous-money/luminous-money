/**
 * The endpoint, put together: the instance's identity, its devices, the tunnel to the relay, the
 * requests coming through it, pairing, and the relay watch. main.ts runs one with the settings;
 * the tests run one against a relay of their own.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { controlApp, serveControl, type Endpoint } from "./control.js";
import { Devices } from "./devices.js";
import { Direct } from "./direct.js";
import { loadIdentity, newIdentity, type Identity } from "./identity.js";
import { Pairing } from "./pairing.js";
import { Requests } from "./requests.js";
import { relayOrigin, Tunnel } from "./tunnel.js";
import { checkRelay, type WatchView } from "./watch.js";

export type Options = {
  dataDir: string;
  relay: string;
  gateway: string;
  version: string;
  releases: string;
  /** Whether to check the relay's files daily (off in tests). */
  watch?: boolean;
  /** Direct channels' UDP port, or null for none (relayed only). */
  direct: number | null;
};

export type Status = {
  instance_id: string;
  relay: string;
  tunnel: Tunnel["state"];
  error: string | null;
  version: string;
  devices: number;
  watch: WatchView;
  /** Direct channels: off, or how many are open on which port. */
  direct: { port: number; open: number } | null;
};

const DAY = 24 * 60 * 60_000;

export async function createEndpoint(options: Options) {
  mkdirSync(options.dataDir, { recursive: true, mode: 0o700 });
  let identity: Identity = await loadIdentity(options.dataDir);
  const devices = Devices.in(options.dataDir);
  let requests!: Requests;
  const direct =
    options.direct === null
      ? null
      : new Direct({
          port: options.direct,
          stun: () => stunServers(options.relay),
          handle: (input, output, origin) => requests.handle(input, output, origin),
          paired: (device) => !!devices.get(device),
        });
  requests = new Requests(
    devices,
    () => identity.id,
    options.gateway,
    new URL(options.relay).host,
    direct ? { "/_remote/direct": direct.route } : {}
  );
  let pairing!: Pairing;
  const tunnel = new Tunnel(options.relay, identity, options.version, {
    stream: (stream) => requests.relayed(stream),
    claim: (pairingId, claim) => pairing.claim(pairingId, claim),
  });
  pairing = new Pairing(options.relay, tunnel, devices, () => identity.id);

  let watch: WatchView = { state: "unknown", checked_at: null, version: null, detail: null };
  const check = async () => {
    watch = await checkRelay(options.relay, options.releases);
    if (watch.state === "mismatch") console.error(`the relay's files: ${watch.detail}`);
  };
  let watcher: NodeJS.Timeout | undefined;
  tunnel.on("state", () => {
    console.log(
      `tunnel: ${tunnel.state}${tunnel.error ? ` (${tunnel.error})` : ""} · ${options.relay}`
    );
    if (tunnel.state === "connected" && options.watch !== false && !watch.checked_at) void check();
  });

  const status = (): Status => ({
    instance_id: identity.id,
    relay: options.relay,
    tunnel: tunnel.state,
    error: tunnel.error,
    version: options.version,
    devices: devices.list().length,
    watch,
    direct: direct ? { port: options.direct!, open: direct.size } : null,
  });

  const endpoint: Endpoint = {
    status,
    devices,
    pairing,
    newIdentity: async () => {
      identity = await newIdentity(options.dataDir);
      direct?.stop();
      devices.removeAll();
      pairing.cancel();
      tunnel.reconnect(identity);
    },
    reconnect: () => tunnel.reconnect(),
    closeDirect: () => direct?.closeAll(),
  };

  let closeControl: (() => void) | undefined;
  return {
    status,
    devices,
    pairing,
    tunnel,
    requests,
    endpoint,
    get identity() {
      return identity;
    },
    async start() {
      closeControl = await serveControl(
        join(options.dataDir, "control.sock"),
        controlApp(endpoint)
      );
      tunnel.start();
      if (options.watch !== false) watcher = setInterval(() => void check(), DAY);
    },
    stop() {
      clearInterval(watcher);
      tunnel.stop();
      requests.stop();
      direct?.stop();
      closeControl?.();
    },
  };
}

/** The relay's STUN server, if it runs one (its info says), kept for an hour. */
let stun: { relay: string; at: number; servers: string[] } | null = null;
async function stunServers(relay: string): Promise<string[]> {
  if (stun && stun.relay === relay && Date.now() - stun.at < 3_600_000) return stun.servers;
  let servers: string[] = [];
  try {
    const response = await fetch(`${relayOrigin(relay)}/_relay/v1/info`, {
      signal: AbortSignal.timeout(5000),
    });
    const info = (await response.json()) as { stun?: { port?: number } | null };
    if (info.stun?.port) servers = [`stun:${new URL(relay).hostname}:${info.stun.port}`];
  } catch {
    // No STUN: the LAN still works.
  }
  stun = { relay, at: Date.now(), servers };
  return servers;
}

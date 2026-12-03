/**
 * The endpoint, put together: the instance's identity, its devices, the tunnel to the relay, the
 * requests coming through it, pairing, and the relay watch. main.ts runs one with the settings;
 * the tests run one against a relay of their own.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { controlApp, serveControl, type Endpoint } from "./control.js";
import { Devices } from "./devices.js";
import { loadIdentity, newIdentity, type Identity } from "./identity.js";
import { Pairing } from "./pairing.js";
import { Requests } from "./requests.js";
import { Tunnel } from "./tunnel.js";
import { checkRelay, type WatchView } from "./watch.js";

export type Options = {
  dataDir: string;
  relay: string;
  gateway: string;
  version: string;
  releases: string;
  /** Whether to check the relay's files daily (off in tests). */
  watch?: boolean;
};

export type Status = {
  instance_id: string;
  relay: string;
  tunnel: Tunnel["state"];
  error: string | null;
  version: string;
  devices: number;
  watch: WatchView;
};

const DAY = 24 * 60 * 60_000;

export async function createEndpoint(options: Options) {
  mkdirSync(options.dataDir, { recursive: true, mode: 0o700 });
  let identity: Identity = await loadIdentity(options.dataDir);
  const devices = Devices.in(options.dataDir);
  const requests = new Requests(
    devices,
    () => identity.id,
    options.gateway,
    new URL(options.relay).host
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
  });

  const endpoint: Endpoint = {
    status,
    devices,
    pairing,
    newIdentity: async () => {
      identity = await newIdentity(options.dataDir);
      devices.removeAll();
      pairing.cancel();
      tunnel.reconnect(identity);
    },
    reconnect: () => tunnel.reconnect(),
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
      closeControl?.();
    },
  };
}

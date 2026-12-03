/**
 * Instances' tunnels: each a WebSocket an instance's endpoint opened and holds. The handshake
 * proves the instance holds the key its ID is the hash of; after it, the relay opens a stream
 * (mux.ts) for each phone's request, and passes pairing's control messages. One tunnel per
 * instance: a second for the same ID (a reconnect, a new version) replaces the first.
 *
 * Pairing IDs live here too, in memory: good for 10 minutes and one claim, one at a time per
 * instance. Nothing is written anywhere: a restart forgets them, and instances reconnect.
 */
import { BlockList, isIPv6 } from "node:net";
import type { WebSocket } from "ws";

import {
  b64url,
  fromB64url,
  instanceIdOf,
  Mux,
  parseMessage,
  randomBytes,
  TUNNEL_PROTOCOL,
  verifyTunnelAuth,
  type Claimed,
  type EndpointMessage,
  type RelayMessage,
} from "@luminous-money/remote-protocol";

import type { Limits } from "./config.js";

const PAIRING_MS = 10 * 60_000;
const AUTH_MS = 10_000;
const CLAIM_MS = 20_000;
const PING_MS = 20_000;

export class Tunnel {
  readonly mux: Mux;
  inFlight = 0;
  private readonly claims = new Map<string, (claimed: Claimed) => void>();
  /** A token bucket for what crosses it, both ways. */
  private tokens: number;
  private refilled = Date.now();

  constructor(
    readonly instanceId: string,
    readonly version: string,
    readonly address: string,
    private readonly socket: WebSocket,
    private readonly limits: Limits
  ) {
    this.tokens = limits.burstBytes;
    this.mux = new Mux((frame) => socket.send(frame), undefined, true);
  }

  send(message: RelayMessage): void {
    if (this.socket.readyState === this.socket.OPEN) this.socket.send(JSON.stringify(message));
  }

  close(code = 1000, reason = ""): void {
    this.socket.close(code, reason);
  }

  /** Pass a phone's claim on, and wait for the instance's word on it. */
  claim(pairingId: string, claim: unknown): Promise<Claimed> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.claims.delete(pairingId);
        reject(new Error("the instance didn't answer"));
      }, CLAIM_MS);
      this.claims.set(pairingId, (claimed) => {
        clearTimeout(timer);
        resolve(claimed);
      });
      this.send({ type: "claim", pairing_id: pairingId, claim });
    });
  }

  /** @internal */
  claimed(message: Claimed): void {
    this.claims.get(message.pairing_id)?.(message);
    this.claims.delete(message.pairing_id);
  }

  /** Wait until `bytes` may cross (5 MB/s, bursts of 20 MB, by default). */
  async pace(bytes: number): Promise<void> {
    for (;;) {
      const now = Date.now();
      this.tokens = Math.min(
        this.limits.burstBytes,
        this.tokens + ((now - this.refilled) / 1000) * this.limits.bytesPerSecond
      );
      this.refilled = now;
      if (this.tokens >= bytes || this.tokens >= this.limits.burstBytes) {
        this.tokens -= bytes;
        return;
      }
      const wait = ((bytes - this.tokens) / this.limits.bytesPerSecond) * 1000;
      await new Promise((resolve) => setTimeout(resolve, Math.min(wait, 1000)));
    }
  }
}

type Pairing = { instanceId: string; expiresAt: number };

/** Events in the past minute (or hour), per key. */
class Rate {
  private readonly seen = new Map<string, number[]>();
  constructor(private readonly windowMs: number) {}
  allow(key: string, max: number): boolean {
    const now = Date.now();
    const recent = (this.seen.get(key) ?? []).filter((at) => now - at < this.windowMs);
    if (recent.length >= max) {
      this.seen.set(key, recent);
      return false;
    }
    recent.push(now);
    this.seen.set(key, recent);
    return true;
  }
  sweep(): void {
    const now = Date.now();
    for (const [key, times] of this.seen)
      if (times.every((at) => now - at >= this.windowMs)) this.seen.delete(key);
  }
}

export class Tunnels {
  private readonly tunnels = new Map<string, Tunnel>();
  /** Each instance's last version seen (kept after it goes, for `/ui/sw.js`). */
  readonly versions = new Map<string, string>();
  private readonly pairings = new Map<string, Pairing>();
  private readonly perAddress = new Map<string, number>();
  private readonly newTunnels = new Rate(60_000);
  private readonly pairingsGiven = new Rate(3_600_000);
  readonly claimsMade = new Rate(60_000);
  readonly requestsMade = new Rate(1_000);
  private readonly sweeper: NodeJS.Timeout;

  constructor(
    /** The relay's origin, as endpoints sign it. */
    private readonly origin: string,
    private readonly relayVersion: string,
    private readonly banned: Set<string>,
    private readonly limits: Limits
  ) {
    this.sweeper = setInterval(() => this.sweep(), 60_000);
    this.sweeper.unref();
  }

  get(instanceId: string): Tunnel | undefined {
    return this.tunnels.get(instanceId);
  }

  get size(): number {
    return this.tunnels.size;
  }

  stop(): void {
    clearInterval(this.sweeper);
    for (const tunnel of this.tunnels.values()) tunnel.close(1001, "the relay is stopping");
  }

  /** A pairing ID's instance, spending the ID (one claim each). */
  spend(pairingId: string): string | null {
    const pairing = this.pairings.get(pairingId);
    this.pairings.delete(pairingId);
    return pairing && pairing.expiresAt > Date.now() ? pairing.instanceId : null;
  }

  /** A new WebSocket on /_relay/v1/tunnel: the handshake, then the tunnel's life. */
  accept(socket: WebSocket, address: string): void {
    if (socket.protocol !== TUNNEL_PROTOCOL) {
      socket.close(1002, "protocol");
      return;
    }
    const send = (message: RelayMessage) => socket.send(JSON.stringify(message));
    const refuse = (code: "bad_signature" | "banned" | "too_many" | "protocol" | "bad_message") => {
      send({ type: "error", code });
      socket.close(
        4000 + ["bad_signature", "banned", "too_many", "protocol", "bad_message"].indexOf(code),
        code
      );
    };
    const subnet = addressGroup(address);
    if (
      (this.perAddress.get(subnet) ?? 0) >= this.limits.tunnelsPerAddress ||
      !this.newTunnels.allow(subnet, this.limits.newTunnelsPerMinute)
    )
      return refuse("too_many");

    const nonce = randomBytes(32);
    send({ type: "hello", nonce: b64url(nonce), relay: this.origin, version: this.relayVersion });
    const timeout = setTimeout(() => socket.close(1008, "no handshake"), AUTH_MS);
    let tunnel: Tunnel | undefined;
    let alive = true;
    const pinger = setInterval(() => {
      if (!alive) return socket.terminate();
      alive = false;
      socket.ping();
    }, PING_MS);
    socket.on("pong", () => (alive = true));
    this.perAddress.set(subnet, (this.perAddress.get(subnet) ?? 0) + 1);

    socket.on("message", async (data, isBinary) => {
      alive = true;
      if (isBinary) {
        tunnel?.mux.receive(new Uint8Array(data as Buffer));
        return;
      }
      const message = parseMessage<EndpointMessage>(data.toString());
      if (!message) return refuse("bad_message");
      if (!tunnel) {
        if (message.type !== "auth") return refuse("bad_message");
        clearTimeout(timeout);
        if (message.protocol !== TUNNEL_PROTOCOL) return refuse("protocol");
        if (this.banned.has(message.key)) return refuse("banned");
        if (!(await verifyTunnelAuth(this.origin, nonce, message.key, message.signature)))
          return refuse("bad_signature");
        const instanceId = await instanceIdOf(fromB64url(message.key));
        if (socket.readyState !== socket.OPEN) return;
        this.tunnels.get(instanceId)?.close(4100, "replaced");
        tunnel = new Tunnel(
          instanceId,
          String(message.version ?? ""),
          address,
          socket,
          this.limits
        );
        this.tunnels.set(instanceId, tunnel);
        this.versions.set(instanceId, tunnel.version);
        tunnel.send({ type: "ready", instance_id: instanceId });
        console.log(`tunnel ${instanceId} (${tunnel.version}) from ${address}`);
        return;
      }
      switch (message.type) {
        case "pairing": {
          if (!this.pairingsGiven.allow(tunnel.instanceId, this.limits.pairingsPerHour)) {
            tunnel.send({ type: "error", code: "too_many", detail: "pairings" });
            return;
          }
          for (const [id, pairing] of this.pairings)
            if (pairing.instanceId === tunnel.instanceId) this.pairings.delete(id);
          const pairingId = b64url(randomBytes(16));
          const expiresAt = Date.now() + PAIRING_MS;
          this.pairings.set(pairingId, { instanceId: tunnel.instanceId, expiresAt });
          tunnel.send({
            type: "pairing",
            pairing_id: pairingId,
            expires_at: new Date(expiresAt).toISOString(),
          });
          return;
        }
        case "claimed":
          tunnel.claimed(message);
          return;
        case "ping":
          tunnel.send({ type: "pong" });
          return;
      }
    });

    socket.on("close", () => {
      clearTimeout(timeout);
      clearInterval(pinger);
      this.perAddress.set(subnet, Math.max(0, (this.perAddress.get(subnet) ?? 1) - 1));
      if (!tunnel) return;
      tunnel.mux.close();
      if (this.tunnels.get(tunnel.instanceId) === tunnel) {
        this.tunnels.delete(tunnel.instanceId);
        console.log(`tunnel ${tunnel.instanceId} closed`);
      }
    });
    socket.on("error", () => socket.terminate());
  }

  private sweep(): void {
    const now = Date.now();
    for (const [id, pairing] of this.pairings)
      if (pairing.expiresAt <= now) this.pairings.delete(id);
    for (const [subnet, count] of this.perAddress) if (count <= 0) this.perAddress.delete(subnet);
    this.newTunnels.sweep();
    this.pairingsGiven.sweep();
    this.claimsMade.sweep();
    this.requestsMade.sweep();
  }
}

/** An address's group for limits: itself (IPv4), or its /64 (IPv6, where one home has many). */
export function addressGroup(address: string): string {
  if (!isIPv6(address) || address.startsWith("::ffff:")) return address.replace(/^::ffff:/, "");
  const parts = address.split("::");
  const head = parts[0]!.split(":").filter(Boolean);
  const tail = parts.length > 1 ? parts[1]!.split(":").filter(Boolean) : [];
  const full = [...head, ...Array(8 - head.length - tail.length).fill("0"), ...tail];
  return `${full.slice(0, 4).join(":")}::/64`;
}

/** Whether an address is one of the trusted fronts (CIDRs). */
export function trusted(cidrs: string[]): (address: string) => boolean {
  const list = new BlockList();
  for (const cidr of cidrs) {
    const [network, bits] = cidr.split("/");
    const family = isIPv6(network!) ? "ipv6" : "ipv4";
    if (bits) list.addSubnet(network!, Number(bits), family);
    else list.addAddress(network!, family);
  }
  return (address) => {
    const plain = address.replace(/^::ffff:/, "");
    return list.check(plain, isIPv6(plain) ? "ipv6" : "ipv4");
  };
}

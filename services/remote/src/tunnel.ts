/**
 * The tunnel to the relay: a WebSocket the endpoint opens and holds, outbound, so nothing at home
 * needs opening up. It signs the relay's nonce with the instance's key, then carries every
 * relayed request as a stream (mux.ts) and the relay's control messages beside them (pairing).
 * It reconnects by itself, backing off (1 s, doubling to 60 s, with jitter), and at once when
 * asked (a desktop waking up).
 */
import { EventEmitter } from "node:events";

import {
  Mux,
  parseMessage,
  TUNNEL_PROTOCOL,
  tunnelChallenge,
  fromB64url,
  type ClaimPassed,
  type Claimed,
  type EndpointMessage,
  type MuxStream,
  type PairingGiven,
  type RelayMessage,
} from "@luminous-money/remote-protocol";

import type { Identity } from "./identity.js";

export type TunnelState = "connecting" | "connected" | "offline";

const PING_EVERY = 20_000;
const DEAD_AFTER = 60_000;

/** The relay's origin, as both sides sign and check it. */
export const relayOrigin = (relay: string) => new URL(relay).origin;

export const tunnelUrl = (relay: string) => {
  const url = new URL("/_relay/v1/tunnel", relayOrigin(relay));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
};

export interface TunnelHooks {
  /** A relayed request. */
  stream: (stream: MuxStream) => void;
  /** A phone's claim on one of this instance's pairing IDs. */
  claim: (pairingId: string, claim: unknown) => Promise<Omit<Claimed, "type" | "pairing_id">>;
}

export class Tunnel extends EventEmitter {
  state: TunnelState = "offline";
  /** Why it isn't connected, in words, when it isn't. */
  error: string | null = null;
  private socket?: WebSocket;
  private mux?: Mux;
  private backoff = 1000;
  private retry?: NodeJS.Timeout;
  private pinger?: NodeJS.Timeout;
  private lastHeard = 0;
  private stopped = true;
  private pairingAsked?: { resolve: (given: PairingGiven) => void; reject: (e: Error) => void };

  constructor(
    private readonly relay: string,
    private identity: Identity,
    private readonly version: string,
    private readonly hooks: TunnelHooks
  ) {
    super();
  }

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.retry);
    this.socket?.close();
    this.drop("stopped");
  }

  /** Reconnect now (a desktop woke up), or with a new key. */
  reconnect(identity?: Identity): void {
    if (identity) this.identity = identity;
    if (this.stopped) return;
    clearTimeout(this.retry);
    this.backoff = 1000;
    this.socket?.close();
    this.drop(null);
    this.connect();
  }

  /** A pairing ID from the relay (good for 10 minutes and one claim). */
  askPairing(): Promise<PairingGiven> {
    if (this.state !== "connected")
      return Promise.reject(new Error(this.error ?? "not connected to the relay"));
    this.pairingAsked?.reject(new Error("asked again"));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pairingAsked = undefined;
        reject(new Error("the relay didn't answer"));
      }, 10_000);
      this.pairingAsked = {
        resolve: (given) => {
          clearTimeout(timer);
          resolve(given);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      this.send({ type: "pairing" });
    });
  }

  private connect(): void {
    this.state = "connecting";
    this.emit("state");
    let socket: WebSocket;
    try {
      socket = new WebSocket(tunnelUrl(this.relay), TUNNEL_PROTOCOL);
    } catch (error) {
      this.error = `the relay's address isn't usable: ${error}`;
      this.later();
      return;
    }
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    this.lastHeard = Date.now();

    socket.addEventListener("message", (event) => {
      if (socket !== this.socket) return;
      this.lastHeard = Date.now();
      if (typeof event.data === "string") void this.control(event.data);
      else this.mux?.receive(new Uint8Array(event.data as ArrayBuffer));
    });
    socket.addEventListener("close", (event) => {
      if (socket !== this.socket) return;
      if (this.state !== "connected" && !this.error)
        this.error = event.reason || "couldn't reach the relay";
      else if (this.state === "connected") this.error = "the relay's connection closed";
      this.drop(this.error);
      this.later();
    });
    socket.addEventListener("error", () => {
      if (socket !== this.socket) return;
      this.error ??= "couldn't reach the relay";
    });
  }

  private async control(text: string): Promise<void> {
    const message = parseMessage<RelayMessage>(text);
    if (!message) return;
    switch (message.type) {
      case "hello": {
        const nonce = fromB64url(message.nonce);
        this.send({
          type: "auth",
          key: this.identity.key,
          signature: this.identity.sign(tunnelChallenge(relayOrigin(this.relay), nonce)),
          version: this.version,
          protocol: TUNNEL_PROTOCOL,
        });
        return;
      }
      case "ready":
        this.state = "connected";
        this.error = null;
        this.backoff = 1000;
        this.mux = new Mux(
          (frame) => this.socket?.send(frame),
          (stream) => this.hooks.stream(stream),
          false
        );
        clearInterval(this.pinger);
        this.pinger = setInterval(() => {
          if (Date.now() - this.lastHeard > DEAD_AFTER) this.socket?.close();
          else this.send({ type: "ping" });
        }, PING_EVERY);
        this.emit("state");
        return;
      case "error":
        this.error = errorWords(message.code, message.detail);
        this.socket?.close();
        return;
      case "pairing":
        this.pairingAsked?.resolve(message);
        this.pairingAsked = undefined;
        return;
      case "claim": {
        const claimed = message as ClaimPassed;
        const answer = await this.hooks
          .claim(claimed.pairing_id, claimed.claim)
          .catch((error) => ({ refused: String(error.message ?? error) }));
        this.send({ type: "claimed", pairing_id: claimed.pairing_id, ...answer } as Claimed);
        return;
      }
      case "ping":
        this.send({ type: "pong" });
        return;
    }
  }

  private send(message: EndpointMessage): void {
    try {
      this.socket?.send(JSON.stringify(message));
    } catch {
      // closed: the close handler reconnects
    }
  }

  private drop(error: string | null): void {
    clearInterval(this.pinger);
    this.mux?.close();
    this.mux = undefined;
    this.pairingAsked?.reject(new Error(error ?? "the tunnel closed"));
    this.pairingAsked = undefined;
    if (this.state !== "offline") {
      this.state = "offline";
      this.emit("state");
    }
  }

  private later(): void {
    if (this.stopped) return;
    clearTimeout(this.retry);
    const wait = this.backoff * (0.75 + Math.random() / 2);
    this.backoff = Math.min(this.backoff * 2, 60_000);
    this.retry = setTimeout(() => this.connect(), wait);
  }
}

function errorWords(code: string, detail?: string): string {
  const words: Record<string, string> = {
    bad_signature: "the relay didn't accept this instance's key",
    banned: "the relay refuses this instance",
    too_many: "the relay is refusing more connections from this address for now",
    protocol: "the relay and this instance don't speak the same version: upgrade the older one",
    bad_message: "the relay didn't understand this instance",
  };
  return detail ? `${words[code] ?? code} (${detail})` : (words[code] ?? code);
}

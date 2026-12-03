/**
 * The tunnel between an instance's endpoint and the relay: its version, the instance's ID, the
 * handshake's signed bytes, and the control messages (JSON, as text) beside the streams (binary,
 * mux.ts). docs/milestones/remote-access/PLAN.md, "The tunnel", has the reasons.
 */
import { base32, buffer, concat, fromB64url, utf8 } from "./bytes.js";

/** The tunnel's WebSocket subprotocol: changes within it only add. */
export const TUNNEL_PROTOCOL = "luminous-relay.1";

/** The sealed requests' version (seal.ts): the first byte of every request. */
export const SEAL_VERSION = 1;

/**
 * An instance's ID: the SHA-256 of its Ed25519 public key, base32, cut to 26 characters (130
 * bits). The ID names the key and the key proves the ID, as Syncthing's device IDs do.
 */
export async function instanceIdOf(publicKey: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", buffer(publicKey)));
  return base32(digest).slice(0, 26);
}

export const INSTANCE_ID = /^[a-z2-7]{26}$/;

/** What the endpoint signs to open a tunnel: the protocol, the relay it's for, the relay's
 * nonce. A signature made for one relay is no good at another. */
export const tunnelChallenge = (relay: string, nonce: Uint8Array): Uint8Array =>
  concat(utf8(`${TUNNEL_PROTOCOL}\n${relay}\n`), nonce);

/** Checks an endpoint's signature of the challenge: the relay's side. */
export async function verifyTunnelAuth(
  relay: string,
  nonce: Uint8Array,
  key: string,
  signature: string
): Promise<boolean> {
  try {
    const publicKey = await crypto.subtle.importKey(
      "raw",
      buffer(fromB64url(key)),
      { name: "Ed25519" },
      false,
      ["verify"]
    );
    return await crypto.subtle.verify(
      { name: "Ed25519" },
      publicKey,
      buffer(fromB64url(signature)),
      buffer(tunnelChallenge(relay, nonce))
    );
  } catch {
    return false;
  }
}

/** The relay's first word on a new tunnel. */
export type Hello = { type: "hello"; nonce: string; relay: string; version: string };

/** The endpoint's answer: its key, its signature of the challenge, and its versions. */
export type Auth = {
  type: "auth";
  key: string;
  signature: string;
  /** The instance's release (`/ui/sw.js` names it, so an open app learns of an upgrade). */
  version: string;
  protocol: string;
};

export type Ready = { type: "ready"; instance_id: string };

export type TunnelError = {
  type: "error";
  code: "bad_signature" | "banned" | "too_many" | "protocol" | "bad_message";
  detail?: string;
};

/** The endpoint asks for a pairing ID, and the relay hands one out. */
export type PairingAsk = { type: "pairing" };
export type PairingGiven = { type: "pairing"; pairing_id: string; expires_at: string };

/** The relay passes on a phone's claim, and the endpoint answers it (or refuses). */
export type ClaimPassed = { type: "claim"; pairing_id: string; claim: unknown };
export type Claimed =
  | { type: "claimed"; pairing_id: string; answer: unknown }
  | { type: "claimed"; pairing_id: string; refused: string };

export type Ping = { type: "ping" } | { type: "pong" };

export type RelayMessage = Hello | Ready | TunnelError | PairingGiven | ClaimPassed | Ping;
export type EndpointMessage = Auth | PairingAsk | Claimed | Ping;

/** A JSON control message, or null for anything that isn't one. */
export function parseMessage<T extends { type: string }>(text: string): T | null {
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && typeof value.type === "string" ? value : null;
  } catch {
    return null;
  }
}

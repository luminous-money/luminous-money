import { describe, expect, it } from "vitest";

import {
  b64url,
  INSTANCE_ID,
  instanceIdOf,
  randomBytes,
  tunnelChallenge,
  verifyTunnelAuth,
} from "../src/index.js";

async function endpointKey() {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { pair, raw };
}

describe("the tunnel's handshake", () => {
  it("names an instance by its key", async () => {
    const { raw } = await endpointKey();
    const id = await instanceIdOf(raw);
    expect(id).toMatch(INSTANCE_ID);
    expect(await instanceIdOf(raw)).toBe(id);
    expect(await instanceIdOf((await endpointKey()).raw)).not.toBe(id);
  });

  it("takes a signature of this relay's nonce, and no other", async () => {
    const { pair, raw } = await endpointKey();
    const nonce = randomBytes(32);
    const relay = "https://relay.example";
    const signature = b64url(
      new Uint8Array(
        await crypto.subtle.sign("Ed25519", pair.privateKey, tunnelChallenge(relay, nonce))
      )
    );
    expect(await verifyTunnelAuth(relay, nonce, b64url(raw), signature)).toBe(true);
    expect(await verifyTunnelAuth("https://other.example", nonce, b64url(raw), signature)).toBe(
      false
    );
    expect(await verifyTunnelAuth(relay, randomBytes(32), b64url(raw), signature)).toBe(false);
    expect(await verifyTunnelAuth(relay, nonce, b64url((await endpointKey()).raw), signature)).toBe(
      false
    );
    expect(await verifyTunnelAuth(relay, nonce, "not a key", signature)).toBe(false);
  });
});

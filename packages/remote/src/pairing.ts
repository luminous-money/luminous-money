/**
 * Pairing a device: the QR code's secret `s` (in the link's fragment, never sent to a server)
 * authenticates one X25519 exchange between the phone and the instance, and the device's key
 * comes from that exchange. The relay passes the claim and the answer along but, without `s`,
 * can make neither, so it can't put itself in the middle; and `s` alone, seen later, doesn't
 * give the key. docs/milestones/remote-access/PLAN.md, "Pairing".
 *
 *   phone                                  instance
 *   claim: p.public, mac(K_claim; id, p)  →
 *                                         ← answer: d.public, ids, mac(K_accept; transcript)
 *   root = HKDF(X25519(p, d), salt s, info "lm-pair/1" + transcript)
 */
import { b64url, buffer, concat, framed, fromB64url, randomBytes, same, utf8 } from "./bytes.js";

const LABEL = "lm-pair/1";

/** What the phone sends: its key for the exchange, what it is, and proof it knows `s`. */
export type Claim = { phone_key: string; device: string; mac: string };

/** What the instance answers: its key for the exchange, its ID, the device's, and proof. */
export type Answer = { instance_key: string; instance_id: string; device_id: string; mac: string };

export class PairingRefused extends Error {}

async function hkdf(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", buffer(ikm), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: buffer(salt), info: buffer(info) },
    key,
    256
  );
  return new Uint8Array(bits);
}

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey(
    "raw",
    buffer(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, buffer(data)));
}

const macKey = (secret: Uint8Array, role: "claim" | "accept") =>
  hkdf(secret, new Uint8Array(0), utf8(`${LABEL} ${role} key`));

const claimed = (pairingId: string, phoneKey: Uint8Array, device: string) =>
  concat(framed(`${LABEL} claim`), framed(pairingId), framed(phoneKey), framed(device));

const transcript = (
  pairingId: string,
  phoneKey: Uint8Array,
  device: string,
  instanceKey: Uint8Array,
  instanceId: string,
  deviceId: string
) =>
  concat(
    framed(LABEL),
    framed(pairingId),
    framed(phoneKey),
    framed(device),
    framed(instanceKey),
    framed(instanceId),
    framed(deviceId)
  );

async function exchangeKeys(): Promise<{ pair: CryptoKeyPair; public: Uint8Array }> {
  const pair = (await crypto.subtle.generateKey({ name: "X25519" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  return { pair, public: new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)) };
}

async function shared(own: CryptoKey, theirs: Uint8Array): Promise<Uint8Array> {
  const peer = await crypto.subtle.importKey("raw", buffer(theirs), { name: "X25519" }, false, []);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "X25519", public: peer }, own, 256));
}

/** A pairing's secret: 32 random bytes, for the QR code's fragment. */
export const pairingSecret = (): Uint8Array => randomBytes(32);

/**
 * The phone's side: a claim to send, and `finish`, which checks the instance's answer and gives
 * the device's key (raw: import it non-extractable at once, seal.ts's `importRoot`).
 */
export async function makeClaim(
  pairingId: string,
  secret: Uint8Array,
  device: string
): Promise<{ claim: Claim; finish: (answer: Answer) => Promise<Uint8Array> }> {
  const own = await exchangeKeys();
  const mac = await hmac(await macKey(secret, "claim"), claimed(pairingId, own.public, device));
  const claim: Claim = { phone_key: b64url(own.public), device, mac: b64url(mac) };
  return {
    claim,
    finish: async (answer) => {
      const instanceKey = fromB64url(answer.instance_key);
      const told = transcript(
        pairingId,
        own.public,
        device,
        instanceKey,
        answer.instance_id,
        answer.device_id
      );
      const expected = await hmac(await macKey(secret, "accept"), told);
      if (!same(expected, fromB64url(answer.mac)))
        throw new PairingRefused("the answer isn't the instance's");
      return hkdf(await shared(own.pair.privateKey, instanceKey), secret, told);
    },
  };
}

/**
 * The instance's side: checks a claim against the pairing's secret, and gives the answer to send
 * back and the device's key (raw, kept in devices.json). Throws PairingRefused for a claim made
 * without the secret.
 */
export async function answerClaim(
  pairingId: string,
  secret: Uint8Array,
  claim: Claim,
  instanceId: string,
  deviceId: string = b64url(randomBytes(12))
): Promise<{ answer: Answer; root: Uint8Array }> {
  if (
    !claim ||
    typeof claim.phone_key !== "string" ||
    typeof claim.device !== "string" ||
    typeof claim.mac !== "string" ||
    claim.device.length > 200
  )
    throw new PairingRefused("not a claim");
  const phoneKey = fromB64url(claim.phone_key);
  const expected = await hmac(
    await macKey(secret, "claim"),
    claimed(pairingId, phoneKey, claim.device)
  );
  if (!same(expected, fromB64url(claim.mac)))
    throw new PairingRefused("the claim wasn't made with this pairing's code");
  const own = await exchangeKeys();
  const told = transcript(pairingId, phoneKey, claim.device, own.public, instanceId, deviceId);
  const mac = await hmac(await macKey(secret, "accept"), told);
  return {
    answer: {
      instance_key: b64url(own.public),
      instance_id: instanceId,
      device_id: deviceId,
      mac: b64url(mac),
    },
    root: await hkdf(await shared(own.pair.privateKey, phoneKey), secret, told),
  };
}

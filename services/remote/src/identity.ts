/**
 * The instance's key: an Ed25519 key pair, made when remote access is first turned on and kept
 * in the data folder (mode 600). It never leaves the instance; the relay knows the instance by
 * its public key's hash (its ID), and the key proves it when the tunnel opens.
 */
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  type KeyObject,
} from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { b64url, fromB64url, instanceIdOf } from "@luminous-money/remote-protocol";

export type Identity = {
  id: string;
  /** The public key, raw, base64url (what the relay is told). */
  key: string;
  sign: (data: Uint8Array) => string;
};

function write(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

async function from(privateKey: KeyObject): Promise<Identity> {
  const jwk = createPublicKey(privateKey).export({ format: "jwk" });
  const raw = fromB64url(String(jwk.x));
  return {
    id: await instanceIdOf(raw),
    key: b64url(raw),
    sign: (data) => b64url(new Uint8Array(sign(null, data, privateKey))),
  };
}

const keyFile = (dir: string) => join(dir, "instance-key.pem");

/** The instance's key, made the first time. */
export async function loadIdentity(dir: string): Promise<Identity> {
  const file = keyFile(dir);
  if (!existsSync(file)) {
    const { privateKey } = generateKeyPairSync("ed25519");
    write(file, privateKey.export({ format: "pem", type: "pkcs8" }).toString());
  }
  return from(createPrivateKey(readFileSync(file)));
}

/** A new key, so a new ID: every device pairs again. */
export async function newIdentity(dir: string): Promise<Identity> {
  const { privateKey } = generateKeyPairSync("ed25519");
  write(keyFile(dir), privateKey.export({ format: "pem", type: "pkcs8" }).toString());
  return from(privateKey);
}

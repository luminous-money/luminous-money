import { describe, expect, it } from "vitest";

import {
  answerClaim,
  b64url,
  fromB64url,
  makeClaim,
  pairingSecret,
  PairingRefused,
} from "../src/index.js";

const INSTANCE = "abcdefghijklmnopqrstuvwxyz";

describe("pairing", () => {
  it("gives the phone and the instance the same key", async () => {
    const secret = pairingSecret();
    const phone = await makeClaim("pair-1", secret, "Chrome on Android");
    const { answer, root } = await answerClaim("pair-1", secret, phone.claim, INSTANCE);
    const phoneRoot = await phone.finish(answer);
    expect(b64url(phoneRoot)).toBe(b64url(root));
    expect(root.byteLength).toBe(32);
    expect(answer.instance_id).toBe(INSTANCE);
    expect(answer.device_id).toMatch(/^[A-Za-z0-9_-]{16}$/);
  });

  it("gives every pairing a key of its own", async () => {
    const secret = pairingSecret();
    const roots = [];
    for (let i = 0; i < 2; i++) {
      const phone = await makeClaim("pair-1", secret, "Phone");
      roots.push(b64url((await answerClaim("pair-1", secret, phone.claim, INSTANCE)).root));
    }
    expect(roots[0]).not.toBe(roots[1]);
  });

  it("refuses a claim made without the pairing's secret", async () => {
    const phone = await makeClaim("pair-1", pairingSecret(), "Phone");
    await expect(answerClaim("pair-1", pairingSecret(), phone.claim, INSTANCE)).rejects.toThrow(
      PairingRefused
    );
  });

  it("refuses a claim for another pairing, or with what it says changed", async () => {
    const secret = pairingSecret();
    const phone = await makeClaim("pair-1", secret, "Phone");
    await expect(answerClaim("pair-2", secret, phone.claim, INSTANCE)).rejects.toThrow(
      PairingRefused
    );
    await expect(
      answerClaim("pair-1", secret, { ...phone.claim, device: "Someone else" }, INSTANCE)
    ).rejects.toThrow(PairingRefused);
    const other = await makeClaim("pair-1", pairingSecret(), "Phone");
    await expect(
      answerClaim("pair-1", secret, { ...phone.claim, phone_key: other.claim.phone_key }, INSTANCE)
    ).rejects.toThrow(PairingRefused);
  });

  it("refuses an answer the instance didn't make (the relay in the middle)", async () => {
    const secret = pairingSecret();
    const phone = await makeClaim("pair-1", secret, "Phone");
    const { answer } = await answerClaim("pair-1", secret, phone.claim, INSTANCE);

    // Its own exchange key in place of the instance's
    const relay = await answerClaim("pair-1", pairingSecret(), phone.claim, INSTANCE).catch(
      () => null
    );
    expect(relay).toBeNull();
    const mallory = await makeClaim("pair-1", pairingSecret(), "x");
    await expect(
      phone.finish({ ...answer, instance_key: mallory.claim.phone_key })
    ).rejects.toThrow(PairingRefused);
    await expect(phone.finish({ ...answer, device_id: "another-device" })).rejects.toThrow(
      PairingRefused
    );
    const mac = fromB64url(answer.mac);
    mac[0] ^= 1;
    await expect(phone.finish({ ...answer, mac: b64url(mac) })).rejects.toThrow(PairingRefused);
  });

  it("refuses what isn't a claim", async () => {
    await expect(
      answerClaim("pair-1", pairingSecret(), { phone_key: 1 } as never, INSTANCE)
    ).rejects.toThrow(PairingRefused);
  });
});

/**
 * Pairing a device, the instance's side: one pairing at a time. A pairing ID comes from the
 * relay (good for 10 minutes and one claim); the secret is made here and never leaves but in the
 * QR code's link, in its fragment. The first claim spends it, whatever comes of it: a device
 * paired, or one that tried with the wrong code (which the dialog says, so it can be noticed).
 */
import {
  answerClaim,
  b64url,
  pairingSecret,
  PairingRefused,
  type Answer,
  type Claim,
} from "@luminous-money/remote-protocol";

import type { Devices, DeviceView } from "./devices.js";
import type { Tunnel } from "./tunnel.js";
import { relayOrigin } from "./tunnel.js";

export type PairingStatus = "waiting" | "paired" | "wrong_code" | "expired";

export type PairingView = {
  status: PairingStatus;
  /** The link to show as a QR code, while it's waiting. */
  link: string | null;
  expires_at: string;
  /** The device it paired. */
  device: DeviceView | null;
};

type Current = {
  id: string;
  secret: Uint8Array;
  expiresAt: number;
  status: PairingStatus;
  deviceId: string | null;
};

export class Pairing {
  private current: Current | null = null;

  constructor(
    private readonly relay: string,
    private readonly tunnel: Tunnel,
    private readonly devices: Devices,
    private readonly instanceId: () => string
  ) {}

  /** A new pairing (the last one, if any, ends). */
  async start(): Promise<PairingView> {
    const given = await this.tunnel.askPairing();
    this.current = {
      id: given.pairing_id,
      secret: pairingSecret(),
      expiresAt: Date.parse(given.expires_at),
      status: "waiting",
      deviceId: null,
    };
    return this.view()!;
  }

  view(): PairingView | null {
    const current = this.current;
    if (!current) return null;
    if (current.status === "waiting" && Date.now() > current.expiresAt) current.status = "expired";
    return {
      status: current.status,
      link:
        current.status === "waiting"
          ? `${relayOrigin(this.relay)}/pair/${current.id}#${b64url(current.secret)}`
          : null,
      expires_at: new Date(current.expiresAt).toISOString(),
      device: current.deviceId
        ? (this.devices.list().find((device) => device.id === current.deviceId) ?? null)
        : null,
    };
  }

  cancel(): void {
    this.current = null;
  }

  /** A phone's claim, passed on by the relay. */
  async claim(
    pairingId: string,
    claim: unknown
  ): Promise<{ answer: Answer } | { refused: string }> {
    const current = this.current;
    if (!current || current.id !== pairingId || current.status !== "waiting")
      return { refused: "this code was already used, or has ended" };
    if (Date.now() > current.expiresAt) {
      current.status = "expired";
      return { refused: "this code has ended: make a new one" };
    }
    try {
      const { answer, root } = await answerClaim(
        pairingId,
        current.secret,
        claim as Claim,
        this.instanceId()
      );
      const device = String((claim as Claim).device).trim() || "A device";
      this.devices.add(answer.device_id, device, device, root);
      current.status = "paired";
      current.deviceId = answer.device_id;
      return { answer };
    } catch (error) {
      current.status = "wrong_code";
      if (error instanceof PairingRefused) return { refused: error.message };
      throw error;
    }
  }
}

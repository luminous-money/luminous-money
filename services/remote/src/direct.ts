/**
 * Direct channels: a phone's WebRTC data channel straight to this endpoint, when the phone can
 * reach it (the same Wi-Fi, or a path through both routers), so its requests don't cross the
 * relay. docs/milestones/remote-access/PLAN.md, "Two paths".
 *
 * - **Set up through the relay, sealed:** the phone's offer is an ordinary sealed request to
 *   `/_remote/direct`, answered here (never sent to the gateway). The relay can't see the
 *   addresses in it, or put itself in the channel: the DTLS fingerprints travel inside the seal.
 * - **One UDP port** for every channel (libdatachannel's ICE UDP mux), on this machine's own
 *   addresses: a server's `remote` runs with host networking for that. With the relay's STUN, its
 *   public address too, for a path through both routers.
 * - **On the channel:** the tunnel's own streams (mux.ts), each a sealed request, handled as a
 *   relayed one is, but only for the device that set the channel up.
 * - **One channel per device** (a new one replaces it); closed after 5 minutes unused, or when
 *   the device is removed.
 */
import { RTCPeerConnection } from "node-datachannel/polyfill";

import { Mux, type MuxStream, type RequestHead } from "@luminous-money/remote-protocol";

import type { Origin, OwnRoute } from "./requests.js";
import { json } from "./requests.js";

const IDLE_MS = 5 * 60_000;
const GATHER_MS = 2_000;

type Channel = { pc: RTCPeerConnection; channel: RTCDataChannel; mux: Mux; idle: NodeJS.Timeout };

export type DirectOptions = {
  /** The UDP port every channel shares. */
  port: number;
  /** STUN servers (the relay's, if it runs one). */
  stun: () => Promise<string[]>;
  /** Answer a request that came over a channel. */
  handle: (
    input: ReadableStream<Uint8Array>,
    output: WritableStream<Uint8Array>,
    origin: Origin
  ) => Promise<void>;
  /** Whether a device is still paired. */
  paired: (device: string) => boolean;
};

/** Wait until ICE has gathered every local candidate (or `ms` has passed). */
function gathered(pc: RTCPeerConnection, ms: number): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    pc.onicegatheringstatechange = () => {
      if (pc.iceGatheringState === "complete") {
        clearTimeout(timer);
        resolve();
      }
    };
  });
}

export class Direct {
  private readonly channels = new Map<string, Channel>();
  private readonly sweeper: NodeJS.Timeout;

  constructor(private readonly options: DirectOptions) {
    this.sweeper = setInterval(() => {
      for (const device of this.channels.keys()) if (!options.paired(device)) this.close(device);
    }, 30_000);
    this.sweeper.unref();
  }

  /** How many channels are open (the status says). */
  get size(): number {
    return this.channels.size;
  }

  /** `/_remote/direct`: a phone's offer, answered with this endpoint's. */
  readonly route: OwnRoute = async (head: RequestHead, body, origin) => {
    if (head.method !== "POST") return json(405, { detail: "POST an offer" });
    let offer: { type?: string; sdp?: string };
    try {
      offer = JSON.parse(await new Response(body).text());
    } catch {
      return json(400, { detail: "not an offer" });
    }
    if (offer.type !== "offer" || typeof offer.sdp !== "string" || offer.sdp.length > 64_000)
      return json(400, { detail: "not an offer" });

    const pc = new RTCPeerConnection({
      iceServers: (await this.options.stun()).map((urls) => ({ urls })),
      // libdatachannel's own: every channel on the one UDP port.
      enableIceUdpMux: true,
      portRangeBegin: this.options.port,
      portRangeEnd: this.options.port,
    } as RTCConfiguration);
    pc.ondatachannel = (event) => this.attach(origin.device, pc, event.channel);
    const unused = setTimeout(() => {
      if (![...this.channels.values()].some((kept) => kept.pc === pc)) pc.close();
    }, 30_000);
    unused.unref();
    try {
      await pc.setRemoteDescription({ type: "offer", sdp: offer.sdp });
      await pc.setLocalDescription(await pc.createAnswer());
      await gathered(pc, GATHER_MS);
    } catch (error) {
      pc.close();
      return json(400, { detail: `couldn't answer the offer: ${error}` });
    }
    return json(200, { type: "answer", sdp: pc.localDescription!.sdp });
  };

  close(device: string): void {
    const kept = this.channels.get(device);
    if (!kept) return;
    this.channels.delete(device);
    clearTimeout(kept.idle);
    kept.mux.close();
    try {
      kept.channel.close();
    } catch {}
    kept.pc.close();
  }

  /** Close every channel (phones carry on through the relay, and try again later). */
  closeAll(): void {
    for (const device of [...this.channels.keys()]) this.close(device);
  }

  stop(): void {
    clearInterval(this.sweeper);
    this.closeAll();
  }

  private attach(device: string, pc: RTCPeerConnection, channel: RTCDataChannel): void {
    this.close(device);
    channel.binaryType = "arraybuffer";
    const address = () => {
      try {
        const pair = (
          pc as unknown as { selectedCandidatePair(): { remote?: { address?: string } } | null }
        ).selectedCandidatePair();
        return pair?.remote?.address ?? null;
      } catch {
        return null;
      }
    };
    const mux = new Mux(
      (frame) => channel.send(frame as Uint8Array<ArrayBuffer>),
      (stream: MuxStream) => {
        // Only the device that set the channel up: its seal is checked as any request's is.
        if (!this.options.paired(device)) return stream.reset();
        void this.options
          .handle(stream.readable, stream.writable, { device, address: address(), path: "direct" })
          .catch(() => stream.reset());
      },
      false
    );
    const kept: Channel = {
      pc,
      channel,
      mux,
      idle: setTimeout(() => this.close(device), IDLE_MS),
    };
    this.channels.set(device, kept);
    channel.onmessage = (event) => {
      clearTimeout(kept.idle);
      kept.idle = setTimeout(() => this.close(device), IDLE_MS);
      mux.receive(new Uint8Array(event.data as ArrayBuffer));
    };
    channel.onclose = () => {
      if (this.channels.get(device) === kept) this.close(device);
    };
    pc.onconnectionstatechange = () => {
      if (["failed", "closed"].includes(pc.connectionState) && this.channels.get(device) === kept)
        this.close(device);
    };
  }
}

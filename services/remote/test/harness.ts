/**
 * The relayed path end to end, in one process: a relay (services/relay), an endpoint, a gateway
 * that says what it was sent, and a phone made of the protocol's own functions (what the relay's
 * service worker does in a browser).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as netServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RTCPeerConnection } from "node-datachannel/polyfill";

import {
  fromB64url,
  importRoot,
  makeClaim,
  Mux,
  openResponse,
  sealRequest,
  type Answer,
  type Context,
  type Header,
} from "@luminous-money/remote-protocol";

import { createRelay } from "../../relay/src/relay.js";
import { createEndpoint } from "../src/endpoint.js";

export const LIMITS = {
  tunnelsPerAddress: 20,
  newTunnelsPerMinute: 100,
  requestsInFlight: 64,
  bytesPerSecond: 50_000_000,
  burstBytes: 50_000_000,
  requestBytes: 26_214_400,
  requestsPerSecond: 1000,
  claimsPerMinute: 100,
  pairingsPerHour: 100,
  stunPerSecond: 100,
};

export function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = netServer();
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      server.close(() => resolve(port));
    });
  });
}

export type Seen = {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
  body: string;
};

export type GatewayHandler = (seen: Seen, response: ServerResponse) => void | Promise<void>;

/** A gateway that keeps what it was sent and answers as told (by default, JSON of what it saw). */
export async function fakeGateway(handler?: GatewayHandler) {
  const seen: Seen[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const got = { method: request.method!, url: request.url!, headers: request.headers, body };
    seen.push(got);
    if (handler) return handler(got, response);
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(got));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    seen,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export async function startRelay(port: number) {
  return createRelay({
    port,
    host: "127.0.0.1",
    origin: `http://127.0.0.1:${port}`,
    stun: null,
    version: "1.0.0-test",
    abuseContact: "",
    trustedProxies: [],
    banned: new Set(),
    limits: LIMITS,
    web: { files: new Map(), hashes: {} },
  });
}

export async function world(handler?: GatewayHandler, options: { direct?: number } = {}) {
  const port = await freePort();
  let relay = await startRelay(port);
  const relayUrl = `http://127.0.0.1:${port}`;
  const gateway = await fakeGateway(handler);
  const dataDir = mkdtempSync(join(tmpdir(), "remote-test-"));
  const endpoint = await createEndpoint({
    dataDir,
    relay: relayUrl,
    gateway: gateway.url,
    version: "1.17.0-test",
    releases: "http://127.0.0.1:9/none",
    watch: false,
    direct: options.direct ?? null,
  });
  await endpoint.start();
  await until(() => endpoint.status().tunnel === "connected");
  return {
    relayUrl,
    gateway,
    endpoint,
    dataDir,
    get relay() {
      return relay;
    },
    async restartRelay() {
      await relay.close();
      relay = await startRelay(port);
    },
    async close() {
      endpoint.stop();
      await relay.close();
      await gateway.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

export async function until(check: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** A phone: pairs from a link, then sends sealed requests through the relay. */
export class Phone {
  root!: CryptoKey;
  context!: Context;

  constructor(private readonly relayUrl: string) {}

  /** Claim with the link's secret; the relay's answer as it came. */
  async claim(link: string, secret?: string) {
    const url = new URL(link);
    const pairingId = url.pathname.split("/").at(-1)!;
    const { claim, finish } = await makeClaim(
      pairingId,
      fromB64url(secret ?? url.hash.slice(1)),
      "Chrome on Android"
    );
    const response = await fetch(`${this.relayUrl}/_relay/v1/pairings/${pairingId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(claim),
    });
    const said = (await response.json()) as { answer?: Answer; code?: string; detail?: string };
    if (response.ok && said.answer) {
      this.root = await importRoot(await finish(said.answer));
      this.context = { instanceId: said.answer.instance_id, deviceId: said.answer.device_id };
    }
    return { status: response.status, ...said };
  }

  /** Seal a request; `send` carries it (again, if asked). */
  async seal(method: string, url: string, body?: string, headers: Header[] = [], sentAt?: Date) {
    const { r, bytes } = await sealRequest(
      this.root,
      this.context,
      { method, url, headers, sent_at: (sentAt ?? new Date()).toISOString() },
      body === undefined ? null : new TextEncoder().encode(body)
    );
    return { r, bytes };
  }

  async send(sealed: { r: Uint8Array; bytes: Uint8Array }, deviceId = this.context.deviceId) {
    const carried = await fetch(
      `${this.relayUrl}/_relay/v1/instances/${this.context.instanceId}/requests`,
      {
        method: "POST",
        body: sealed.bytes as Uint8Array<ArrayBuffer>,
        headers: { "content-type": "application/octet-stream", "x-relay-device": deviceId },
      }
    );
    if (!carried.ok) return { relay: carried.status, said: await carried.json() } as const;
    return { opened: await openResponse(this.root, this.context, sealed.r, carried.body!) };
  }

  private channel?: { pc: RTCPeerConnection; dc: RTCDataChannel; mux: Mux };

  /** A direct channel to the endpoint, its offer and answer sealed through the relay. */
  async direct(): Promise<void> {
    const pc = new RTCPeerConnection({ iceServers: [] });
    const dc = pc.createDataChannel("lm-remote");
    dc.binaryType = "arraybuffer";
    await pc.setLocalDescription(await pc.createOffer());
    await new Promise<void>((resolve) => {
      if (pc.iceGatheringState === "complete") return resolve();
      pc.onicegatheringstatechange = () => pc.iceGatheringState === "complete" && resolve();
      setTimeout(resolve, 2000);
    });
    const answered = await this.request(
      "POST",
      "/_remote/direct",
      JSON.stringify({ type: "offer", sdp: pc.localDescription!.sdp }),
      [["content-type", "application/json"]]
    );
    if (answered.status !== 200) throw new Error(`no answer: ${answered.status} ${answered.text}`);
    await pc.setRemoteDescription(JSON.parse(answered.text));
    await new Promise<void>((resolve, reject) => {
      dc.onopen = () => resolve();
      setTimeout(() => reject(new Error("the channel didn't open")), 10_000);
    });
    const mux = new Mux((frame) => dc.send(frame as Uint8Array<ArrayBuffer>));
    dc.onmessage = (event) => mux.receive(new Uint8Array(event.data as ArrayBuffer));
    this.channel = { pc, dc, mux };
  }

  /** Carry sealed bytes over the direct channel. */
  async sendDirect(sealed: { r: Uint8Array; bytes: Uint8Array }) {
    const stream = this.channel!.mux.open({});
    const writer = stream.writable.getWriter();
    await writer.write(sealed.bytes);
    await writer.close();
    return { opened: await openResponse(this.root, this.context, sealed.r, stream.readable) };
  }

  closeDirect(): void {
    this.channel?.mux.close();
    this.channel?.dc.close();
    this.channel?.pc.close();
    this.channel = undefined;
  }

  /** Seal and send; the answer's status, headers and text. */
  async request(method: string, url: string, body?: string, headers: Header[] = []) {
    const result = await this.send(await this.seal(method, url, body, headers));
    if (!("opened" in result))
      return { status: result.relay, headers: [], text: "", said: result.said };
    const opened = result.opened!;
    if (opened.kind === "refused")
      return { status: opened.status, headers: [], text: "", said: { code: opened.code } };
    return {
      status: opened.head.status,
      headers: opened.head.headers,
      text: await new Response(opened.body).text(),
      said: null,
    };
  }
}

import { generateKeyPairSync, sign } from "node:crypto";
import { createHash } from "node:crypto";
import { createServer, type AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";

import {
  b64url,
  randomBytes,
  fromB64url,
  instanceIdOf,
  Mux,
  parseMessage,
  TUNNEL_PROTOCOL,
  tunnelChallenge,
  type RelayMessage,
} from "@luminous-money/remote-protocol";

import { createRelay } from "../src/relay.js";
import { loadWeb } from "../src/web.js";

const LIMITS = {
  tunnelsPerAddress: 20,
  newTunnelsPerMinute: 100,
  requestsInFlight: 64,
  bytesPerSecond: 50_000_000,
  burstBytes: 50_000_000,
  requestBytes: 1_000_000,
  requestsPerSecond: 1000,
  claimsPerMinute: 100,
  pairingsPerHour: 100,
  stunPerSecond: 100,
  maxTunnels: 1000,
  totalBytesPerSecond: 0,
};

const web = loadWeb(join(dirname(fileURLToPath(import.meta.url)), "../dist/web"));

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      server.close(() => resolve(port));
    });
  });
}

let relay: Awaited<ReturnType<typeof createRelay>> | undefined;
const sockets: WebSocket[] = [];
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  await relay?.close();
  relay = undefined;
});

async function start(
  overrides: Partial<typeof LIMITS> = {},
  banned = new Set<string>(),
  trustedProxies: string[] = []
) {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  relay = await createRelay({
    port,
    host: "127.0.0.1",
    origin,
    stun: null,
    version: "1.17.0",
    abuseContact: "abuse@example.com",
    trustedProxies,
    banned,
    limits: { ...LIMITS, ...overrides },
    web,
  });
  return origin;
}

const key = () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const raw = fromB64url(String(publicKey.export({ format: "jwk" }).x));
  return { privateKey, raw, key: b64url(raw) };
};

type Endpoint = {
  socket: WebSocket;
  messages: RelayMessage[];
  closed: Promise<{ code: number; reason: string }>;
  ready: Promise<string>;
  mux: Mux;
};

/** An endpoint's side of the tunnel, made of the protocol's parts. */
function connect(
  origin: string,
  identity = key(),
  { signFor = origin, protocol = TUNNEL_PROTOCOL, version = "1.17.0" } = {}
): Endpoint {
  const socket = new WebSocket(`${origin.replace("http", "ws")}/_relay/v1/tunnel`, protocol);
  sockets.push(socket);
  socket.on("error", () => undefined); // a refused handshake is what some tests expect
  const messages: RelayMessage[] = [];
  let ready!: (id: string) => void;
  const mux = new Mux(
    (frame) => socket.send(frame),
    (stream) => void answer(stream),
    false
  );
  socket.on("message", (data, binary) => {
    if (binary) return mux.receive(new Uint8Array(data as Buffer));
    const message = parseMessage<RelayMessage>(data.toString())!;
    messages.push(message);
    if (message.type === "hello")
      socket.send(
        JSON.stringify({
          type: "auth",
          key: identity.key,
          signature: b64url(
            new Uint8Array(
              sign(null, tunnelChallenge(signFor, fromB64url(message.nonce)), identity.privateKey)
            )
          ),
          version,
          protocol: TUNNEL_PROTOCOL,
        })
      );
    if (message.type === "ready") ready(message.instance_id);
    if (message.type === "claim")
      socket.send(
        JSON.stringify({ type: "claimed", pairing_id: message.pairing_id, answer: { ok: true } })
      );
  });
  return {
    socket,
    messages,
    mux,
    closed: new Promise((resolve) =>
      socket.on("close", (code, reason) => resolve({ code, reason: reason.toString() }))
    ),
    ready: new Promise((resolve) => (ready = resolve)),
  };
}

/** Echo each stream's bytes back, as an endpoint would answer. */
async function answer(stream: import("@luminous-money/remote-protocol").MuxStream) {
  const body = await new Response(stream.readable).arrayBuffer();
  const writer = stream.writable.getWriter();
  await writer.write(new Uint8Array(body));
  await writer.close();
}

function control(endpoint: Endpoint, message: object) {
  endpoint.socket.send(JSON.stringify(message));
}

async function nextMessage(endpoint: Endpoint, type: string): Promise<RelayMessage> {
  for (let i = 0; i < 200; i++) {
    const found = endpoint.messages.find((m) => m.type === type);
    if (found) {
      endpoint.messages.splice(endpoint.messages.indexOf(found), 1);
      return found;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`no ${type}`);
}

describe("the tunnel's handshake", () => {
  it("lets in an instance that holds its key, by the key's hash", async () => {
    const origin = await start();
    const identity = key();
    const endpoint = connect(origin, identity);
    expect(await endpoint.ready).toBe(await instanceIdOf(identity.raw));
    expect(relay!.tunnels.size).toBe(1);
  });

  it("refuses a signature made for another relay, another protocol, and a banned key", async () => {
    const origin = await start();
    const other = connect(origin, key(), { signFor: "https://other.example" });
    expect((await other.closed).reason).toBe("bad_signature");

    const old = connect(origin, key(), { protocol: "luminous-relay.0" });
    expect((await old.closed).code).not.toBe(1000);

    await relay!.close();
    const banned = key();
    const origin2 = await start({}, new Set([banned.key]));
    expect((await connect(origin2, banned).closed).reason).toBe("banned");
  });

  it("refuses more connections at once than the relay's limit", async () => {
    const origin = await start({ maxTunnels: 2 });
    await connect(origin).ready;
    await connect(origin).ready;
    expect((await connect(origin).closed).code).toBe(4002);
  });

  it("lets a second tunnel for the same instance replace the first", async () => {
    const origin = await start();
    const identity = key();
    const first = connect(origin, identity);
    await first.ready;
    const second = connect(origin, identity);
    await second.ready;
    expect((await first.closed).reason).toBe("replaced");
    expect(relay!.tunnels.size).toBe(1);
  });
});

describe("requests", () => {
  it("pass sealed bytes down the instance's tunnel and back, with the device and address", async () => {
    const origin = await start();
    const endpoint = connect(origin);
    const id = await endpoint.ready;
    const response = await fetch(`${origin}/_relay/v1/instances/${id}/requests`, {
      method: "POST",
      body: "opaque bytes",
      headers: { "x-relay-device": "device-1" },
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("opaque bytes");
  });

  it("say the instance is offline when it has no tunnel", async () => {
    const origin = await start();
    const response = await fetch(`${origin}/_relay/v1/instances/${"a".repeat(26)}/requests`, {
      method: "POST",
      body: "x",
      headers: { "x-relay-device": "device-1" },
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "instance_offline" });
  });

  it("refuse one too big, and one without a device", async () => {
    const origin = await start();
    const id = await connect(origin).ready;
    const url = `${origin}/_relay/v1/instances/${id}/requests`;
    const big = await fetch(url, {
      method: "POST",
      body: "x".repeat(LIMITS.requestBytes + 1),
      headers: { "x-relay-device": "d" },
    });
    expect(big.status).toBe(413);
    expect((await fetch(url, { method: "POST", body: "x" })).status).toBe(400);
  });

  it("share the relay's bytes a second among every tunnel", async () => {
    const origin = await start({ totalBytesPerSecond: 200_000 });
    const ids = await Promise.all([connect(origin).ready, connect(origin).ready]);
    const body = "x".repeat(150_000);
    const started = Date.now();
    // 600 KB across both tunnels (each request and its echo), from a bucket of 200 KB at 200 KB/s.
    const answers = await Promise.all(
      ids.map((id) =>
        fetch(`${origin}/_relay/v1/instances/${id}/requests`, {
          method: "POST",
          body,
          headers: { "x-relay-device": "d" },
        }).then((response) => response.text())
      )
    );
    expect(answers).toEqual([body, body]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(1500);
  });

  it("refuse more at once than the limit", async () => {
    const origin = await start({ requestsInFlight: 1 });
    const endpoint = connect(origin);
    const id = await endpoint.ready;
    // An endpoint that never answers: the first request stays in flight.
    endpoint.mux.close();
    const url = `${origin}/_relay/v1/instances/${id}/requests`;
    const init = { method: "POST", body: "x", headers: { "x-relay-device": "d" } };
    const first = fetch(url, init).catch(() => null);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await fetch(url, init)).status).toBe(429);
    void first;
  });
});

describe("pairing IDs", () => {
  it("are handed out to an instance and spent by the first claim", async () => {
    const origin = await start();
    const endpoint = connect(origin);
    await endpoint.ready;
    control(endpoint, { type: "pairing" });
    const given = (await nextMessage(endpoint, "pairing")) as { pairing_id: string };
    const claim = () =>
      fetch(`${origin}/_relay/v1/pairings/${given.pairing_id}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ phone_key: "x", device: "Phone", mac: "y" }),
      });
    const first = await claim();
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ answer: { ok: true } });
    expect((await claim()).status).toBe(404);
  });

  it("limit claims from one address", async () => {
    const origin = await start({ claimsPerMinute: 2 });
    const statuses = [];
    for (let i = 0; i < 3; i++)
      statuses.push(
        (await fetch(`${origin}/_relay/v1/pairings/nope`, { method: "POST", body: "{}" })).status
      );
    expect(statuses).toEqual([404, 404, 429]);
  });

  it("count claims by the address the trusted front saw, whatever the phone sent", async () => {
    const origin = await start({ claimsPerMinute: 2 }, new Set(), ["127.0.0.0/8"]);
    // As nginx passes it on: what the phone sent, then the phone's own address.
    const claim = (forwardedFor: string) =>
      fetch(`${origin}/_relay/v1/pairings/nope`, {
        method: "POST",
        body: "{}",
        headers: { "x-forwarded-for": forwardedFor },
      }).then((response) => response.status);
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push(await claim(`198.51.100.${i}, 203.0.113.9`));
    expect(statuses).toEqual([404, 404, 429]);
    expect(await claim("203.0.113.10")).toBe(404);
  });
});

describe("what phones are served", () => {
  it("is the loader for any page, with a policy, and nothing for other files", async () => {
    const origin = await start();
    for (const path of ["/", "/pair/abc", "/ui/books/b1"]) {
      const response = await fetch(`${origin}${path}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/html");
      expect(response.headers.get("content-security-policy")).toContain("script-src 'self'");
      expect(await response.text()).toContain("/_relay/loader.js");
    }
    expect((await fetch(`${origin}/favicon.png`)).status).toBe(404);
    expect((await fetch(`${origin}/_relay/loader.js`)).headers.get("content-type")).toContain(
      "javascript"
    );
  });

  it("matches the hashes it lists (and the release publishes)", async () => {
    const origin = await start();
    const info = (await (await fetch(`${origin}/_relay/v1/info`)).json()) as {
      version: string;
      files: Record<string, string>;
      abuse_contact: string;
    };
    expect(info.version).toBe("1.17.0");
    expect(info.abuse_contact).toBe("abuse@example.com");
    expect(Object.keys(info.files).sort()).toEqual(
      [
        "/",
        "/_relay/connector.js",
        "/_relay/icon.svg",
        "/_relay/loader.css",
        "/_relay/loader.js",
        "/relay-sw.js",
      ].sort()
    );
    for (const [path, hash] of Object.entries(info.files)) {
      const bytes = new Uint8Array(await (await fetch(`${origin}${path}`)).arrayBuffer());
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(hash);
    }
  });

  it("names the paired instance's version in /ui/sw.js, so the app sees its upgrades", async () => {
    const origin = await start();
    const id = await connect(origin, key(), { version: "1.17.2" }).ready;
    const plain = await (await fetch(`${origin}/relay-sw.js`)).text();
    const named = await (
      await fetch(`${origin}/ui/sw.js`, { headers: { cookie: `lm_instance=${id}` } })
    ).text();
    expect(named).toBe(`${plain}\n// instance ${id} 1.17.2\n`);
    expect(await (await fetch(`${origin}/ui/sw.js`)).text()).toBe(plain);
  });
});

describe("STUN", () => {
  it("tells a sender the address and port its packets come from", async () => {
    const { createSocket } = await import("node:dgram");
    const { serveStun, bindingResponse } = await import("../src/stun.js");
    const port = await freePort();
    const server = await serveStun(port, 10);
    const client = createSocket("udp4");
    await new Promise<void>((resolve) => client.bind(0, "127.0.0.1", resolve));
    const request = Buffer.alloc(20);
    request.writeUInt16BE(0x0001, 0);
    request.writeUInt32BE(0x2112a442, 4);
    const transaction = randomBytes(12);
    Buffer.from(transaction).copy(request, 8);
    const answer = await new Promise<Buffer>((resolve) => {
      client.once("message", resolve);
      client.send(request, port, "127.0.0.1");
    });
    expect(answer.readUInt16BE(0)).toBe(0x0101);
    expect(answer.subarray(8, 20)).toEqual(Buffer.from(transaction));
    // XOR-MAPPED-ADDRESS: the client's port and 127.0.0.1, unmasked.
    expect(answer.readUInt16BE(20)).toBe(0x0020);
    expect(answer.readUInt16BE(26) ^ 0x2112).toBe(client.address().port);
    expect((answer.readUInt32BE(28) ^ 0x2112a442) >>> 0).toBe(0x7f000001);
    expect(bindingResponse(Buffer.from(transaction), "::1", 5).readUInt16BE(0)).toBe(0x0101);
    client.close();
    server.close();
  });
});

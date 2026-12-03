import { afterEach, describe, expect, it } from "vitest";

import { b64url, randomBytes } from "@luminous-money/remote-protocol";

import { Phone, until, world } from "./harness.js";

let current: Awaited<ReturnType<typeof world>> | undefined;
afterEach(async () => {
  await current?.close();
  current = undefined;
});

async function paired(handler?: Parameters<typeof world>[0]) {
  current = await world(handler);
  const phone = new Phone(current.relayUrl);
  const view = await current.endpoint.pairing.start();
  const claimed = await phone.claim(view.link!);
  expect(claimed.status).toBe(200);
  return { w: current, phone };
}

describe("pairing through the relay", () => {
  it("pairs a phone with the QR code's link, once", async () => {
    current = await world();
    const view = await current.endpoint.pairing.start();
    expect(view.link).toMatch(
      new RegExp(`^${current.relayUrl}/pair/[A-Za-z0-9_-]+#[A-Za-z0-9_-]{43}$`)
    );
    const phone = new Phone(current.relayUrl);
    expect((await phone.claim(view.link!)).status).toBe(200);
    expect(phone.context.instanceId).toBe(current.endpoint.status().instance_id);
    const after = current.endpoint.pairing.view()!;
    expect(after.status).toBe("paired");
    expect(after.device?.name).toBe("Chrome on Android");
    expect(current.endpoint.devices.list()).toHaveLength(1);

    // The same link again: spent.
    const again = await new Phone(current.relayUrl).claim(view.link!);
    expect(again.status).toBe(404);
    expect(again.code).toBe("pairing_unknown");
  });

  it("refuses a claim without the secret, and says a device tried", async () => {
    current = await world();
    const view = await current.endpoint.pairing.start();
    const claimed = await new Phone(current.relayUrl).claim(view.link!, b64url(randomBytes(32)));
    expect(claimed.status).toBe(403);
    expect(current.endpoint.pairing.view()!.status).toBe("wrong_code");
    expect(current.endpoint.devices.list()).toHaveLength(0);
  });
});

describe("a sealed request through the relay", () => {
  it("reaches the gateway as a plain request, with the phone's address and the relay's host", async () => {
    const { w, phone } = await paired();
    const answer = await phone.request("GET", "/api/app/v1/books?x=1", undefined, [
      ["accept", "application/json"],
      ["cookie", "__Host-lm_access=a1"],
      ["x-forwarded-for", "6.6.6.6"],
      ["connection", "close"],
      ["accept-encoding", "gzip"],
      ["origin", "https://relay.example"],
    ]);
    expect(answer.status).toBe(200);
    const seen = JSON.parse(answer.text);
    expect(seen.method).toBe("GET");
    expect(seen.url).toBe("/api/app/v1/books?x=1");
    expect(seen.headers["x-forwarded-for"]).toBe("127.0.0.1");
    expect(seen.headers["x-forwarded-proto"]).toBe("https");
    expect(seen.headers["x-forwarded-host"]).toBe(new URL(w.relayUrl).host);
    expect(seen.headers["accept-encoding"]).toBe("identity");
    expect(seen.headers.cookie).toBe("__Host-lm_access=a1");
    expect(seen.headers.accept).toBe("application/json");
    expect(seen.headers.origin).toBeUndefined();
    expect(w.endpoint.devices.list()[0]!.path).toBe("relayed");
  });

  it("carries a write's body, and its answer's cookies", async () => {
    const { w, phone } = await paired((seen, response) => {
      response.statusCode = 201;
      response.setHeader("set-cookie", ["a=1; Path=/", "b=2; Path=/api/auth/v1/token"]);
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ got: seen.body }));
    });
    const answer = await phone.request("POST", "/api/auth/v1/login", '{"email":"k@example.com"}', [
      ["content-type", "application/json"],
    ]);
    expect(answer.status).toBe(201);
    expect(JSON.parse(answer.text)).toEqual({ got: '{"email":"k@example.com"}' });
    const cookies = answer.headers.filter(([name]) => name.toLowerCase() === "set-cookie");
    expect(cookies.map(([, value]) => value)).toEqual([
      "a=1; Path=/",
      "b=2; Path=/api/auth/v1/token",
    ]);
    expect(w.gateway.seen).toHaveLength(1);
  });

  it("does a resent write once, answering the repeat with the kept answer", async () => {
    let runs = 0;
    const { w, phone } = await paired((_seen, response) => {
      runs++;
      response.end(`run ${runs}`);
    });
    const sealed = await phone.seal("POST", "/api/app/v1/books", "{}");
    const first = await phone.send(sealed);
    const second = await phone.send(sealed);
    const text = async (result: Awaited<ReturnType<Phone["send"]>>) =>
      result.opened?.kind === "sealed" ? new Response(result.opened.body).text() : null;
    expect(await text(first)).toBe("run 1");
    expect(await text(second)).toBe("run 1");
    expect(runs).toBe(1);
    expect(w.gateway.seen).toHaveLength(1);
  });

  it("answers a write's repeat that comes while the first still runs, once it's done", async () => {
    let runs = 0;
    const { phone } = await paired(async (_seen, response) => {
      runs++;
      await new Promise((resolve) => setTimeout(resolve, 300));
      response.end(`run ${runs}`);
    });
    const sealed = await phone.seal("POST", "/api/app/v1/books", "x".repeat(200_000));
    const [first, second] = await Promise.all([phone.send(sealed), phone.send(sealed)]);
    const text = async (result: Awaited<ReturnType<Phone["send"]>>) =>
      result.opened?.kind === "sealed" ? new Response(result.opened.body).text() : null;
    expect(await text(first)).toBe("run 1");
    expect(await text(second)).toBe("run 1");
    expect(runs).toBe(1);
  });

  it("refuses a repeated read (the phone seals a read afresh)", async () => {
    const { phone } = await paired();
    const sealed = await phone.seal("GET", "/api/app/v1/books");
    await phone.send(sealed).then((r) => r.opened?.kind === "sealed" && r.opened.body.cancel());
    const again = await phone.send(sealed);
    expect(again.opened).toMatchObject({ kind: "refused", status: 409, code: "replayed" });
  });

  it("refuses a device it doesn't know, and one removed", async () => {
    const { w, phone } = await paired();
    const unknown = await phone.send(await phone.seal("GET", "/"), "someone-else");
    expect(unknown.opened).toMatchObject({ kind: "refused", status: 410, code: "device_unknown" });

    const device = w.endpoint.devices.list()[0]!;
    w.endpoint.devices.remove(device.id, device.updated_at);
    const removed = await phone.request("GET", "/api/app/v1/books");
    expect(removed.status).toBe(410);
    expect(w.gateway.seen).toHaveLength(0);
  });

  it("refuses a request from a clock five minutes off", async () => {
    const { w, phone } = await paired();
    const sealed = await phone.seal("GET", "/", undefined, [], new Date(Date.now() - 6 * 60_000));
    const result = await phone.send(sealed);
    if (result.opened?.kind !== "sealed") throw new Error("expected a sealed answer");
    expect(result.opened.head.status).toBe(400);
    expect(await new Response(result.opened.body).text()).toContain("clock");
    expect(w.gateway.seen).toHaveLength(0);
  });

  it("streams an answer as the gateway writes it", async () => {
    let release!: () => void;
    const later = new Promise<void>((resolve) => (release = resolve));
    const { phone } = await paired(async (_seen, response) => {
      response.setHeader("content-type", "text/event-stream");
      response.write("event: one\n\n");
      await later;
      response.end("event: two\n\n");
    });
    const result = await phone.send(await phone.seal("GET", "/api/lu/v1/chats/1/stream"));
    if (result.opened?.kind !== "sealed") throw new Error("expected a sealed answer");
    const reader = result.opened.body.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("event: one\n\n");
    release();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("event: two\n\n");
    expect((await reader.read()).done).toBe(true);
  });

  it("carries a big answer whole", async () => {
    const big = "x".repeat(3_000_000);
    const { phone } = await paired((_seen, response) => response.end(big));
    const answer = await phone.request("GET", "/api/ledger/v1/books/b/export");
    expect(answer.text.length).toBe(big.length);
  });

  it("says the instance is offline when its tunnel is gone, and comes back with it", async () => {
    const { w, phone } = await paired();
    w.endpoint.tunnel.stop();
    await until(() => w.relay.tunnels.size === 0);
    const offline = await phone.request("GET", "/");
    expect(offline.status).toBe(503);
    expect(offline.said).toMatchObject({ code: "instance_offline" });

    w.endpoint.tunnel.start();
    await until(() => w.endpoint.status().tunnel === "connected");
    expect((await phone.request("GET", "/")).status).toBe(200);
  });

  it("reconnects by itself when the relay restarts", async () => {
    const { w, phone } = await paired();
    await w.restartRelay();
    await until(() => w.endpoint.status().tunnel === "connected", 15_000);
    expect((await phone.request("GET", "/")).status).toBe(200);
  });
});

describe("a new identity", () => {
  it("unpairs every device, under a new ID", async () => {
    const { w, phone } = await paired();
    const before = w.endpoint.status().instance_id;
    await w.endpoint.endpoint.newIdentity();
    await until(() => w.endpoint.status().tunnel === "connected");
    expect(w.endpoint.status().instance_id).not.toBe(before);
    expect(w.endpoint.devices.list()).toHaveLength(0);
    const old = await phone.request("GET", "/");
    expect(old.status).toBe(503); // nobody's at the old ID any more
  });
});

describe("a direct channel", () => {
  const text = async (result: { opened?: Awaited<ReturnType<Phone["sendDirect"]>>["opened"] }) =>
    result.opened?.kind === "sealed" ? new Response(result.opened.body).text() : null;

  it("is set up through the relay, sealed, and carries sealed requests straight to the endpoint", async () => {
    current = await world(undefined, { direct: 0 });
    const phone = new Phone(current.relayUrl);
    expect((await phone.claim((await current.endpoint.pairing.start()).link!)).status).toBe(200);
    await phone.direct();
    const result = await phone.sendDirect(await phone.seal("GET", "/api/app/v1/books"));
    expect(JSON.parse((await text(result))!).url).toBe("/api/app/v1/books");
    expect(current.endpoint.devices.list()[0]!.path).toBe("direct");
    expect(current.endpoint.status().direct).toMatchObject({ open: 1 });
    phone.closeDirect();
  });

  it("does a write once when it's resent through the relay after the channel failed", async () => {
    let runs = 0;
    current = await world(
      (_seen, response) => {
        runs++;
        response.end(`run ${runs}`);
      },
      { direct: 0 }
    );
    const phone = new Phone(current.relayUrl);
    await phone.claim((await current.endpoint.pairing.start()).link!);
    await phone.direct();
    const sealed = await phone.seal("POST", "/api/app/v1/books", "{}");
    expect(await text(await phone.sendDirect(sealed))).toBe("run 1");
    phone.closeDirect();
    const resent = await phone.send(sealed);
    expect(resent.opened?.kind === "sealed" && (await new Response(resent.opened.body).text())).toBe(
      "run 1"
    );
    expect(runs).toBe(1);
  });

  it("is refused when direct channels are off", async () => {
    current = await world();
    const phone = new Phone(current.relayUrl);
    await phone.claim((await current.endpoint.pairing.start()).link!);
    await expect(phone.direct()).rejects.toThrow(/no answer/);
  });
});

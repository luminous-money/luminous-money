/**
 * The relay's HTTP side. Plain HTTP behind any TLS front (one name, one certificate):
 *
 * | Route | What |
 * |---|---|
 * | `GET /_relay/v1/info` | version, protocols, limits, and the hashes of what it serves |
 * | `GET /_relay/v1/tunnel` | instances' WebSockets (main.ts upgrades them) |
 * | `POST /_relay/v1/pairings/:id` | a phone's claim, passed to its instance |
 * | `POST /_relay/v1/instances/:id/requests` | a sealed request down the tunnel, the answer back |
 * | `GET /relay-sw.js`, `GET /ui/sw.js` | the service worker |
 * | `GET /_relay/*` | the loader's files |
 * | `GET` anything else | the loader |
 * | `GET /health` | for uptime monitors |
 *
 * It keeps nothing, and what it carries it can't read: sealed bytes, streamed both ways, paced
 * per instance.
 */
import type { HttpBindings } from "@hono/node-server";
import { Hono, type Context } from "hono";

import { INSTANCE_ID, SEAL_VERSION, TUNNEL_PROTOCOL } from "@luminous-money/remote-protocol";

import type { Limits } from "./config.js";
import { addressGroup, trusted, type Tunnels } from "./tunnels.js";
import type { WebFile } from "./web.js";

export type RelayOptions = {
  /** Its public origin. */
  origin: string;
  /** Its STUN server's port, if it runs one. */
  stun: number | null;
  version: string;
  abuseContact: string;
  trustedProxies: string[];
  limits: Limits;
  web: { files: Map<string, WebFile>; hashes: Record<string, string> };
};

type Env = { Bindings: HttpBindings };

const PAGE_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "worker-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join("; ");

const json = (c: Context, status: number, code: string, detail: string) =>
  c.json({ code, detail }, status as 400);

export function relayApp(tunnels: Tunnels, options: RelayOptions): Hono<Env> {
  const app = new Hono<Env>();
  const isTrusted = trusted(options.trustedProxies);
  const { limits } = options;

  /** The phone's address: the TLS front's word for it, if the front is trusted. */
  const address = (c: Context<Env>): string => {
    const peer = (c.env?.incoming?.socket?.remoteAddress ?? "").replace(/^::ffff:/, "");
    if (peer && isTrusted(peer)) {
      const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
      if (forwarded) return forwarded.replace(/^::ffff:/, "");
    }
    return peer;
  };

  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Frame-Options", "DENY");
    if (c.req.header("x-forwarded-proto") === "https")
      c.header("Strict-Transport-Security", "max-age=31536000");
  });

  app.get("/health", (c) =>
    c.json({ status: "ok", service: "relay", version: options.version, tunnels: tunnels.size })
  );

  app.get("/_relay/v1/info", (c) =>
    c.json({
      service: "relay",
      version: options.version,
      url: options.origin,
      protocol: TUNNEL_PROTOCOL,
      seal: SEAL_VERSION,
      abuse_contact: options.abuseContact || null,
      files: options.web.hashes,
      limits: {
        request_bytes: limits.requestBytes,
        bytes_per_second: limits.bytesPerSecond,
        requests_in_flight: limits.requestsInFlight,
      },
      stun: options.stun ? { port: options.stun } : null,
    })
  );

  app.post("/_relay/v1/pairings/:id", async (c) => {
    if (!tunnels.claimsMade.allow(addressGroup(address(c)), limits.claimsPerMinute))
      return json(c, 429, "too_many", "Too many tries from here: wait a minute and try again.");
    const text = await c.req.text();
    if (text.length > 16_384) return json(c, 413, "too_big", "That isn't a claim.");
    let claim: unknown;
    try {
      claim = JSON.parse(text);
    } catch {
      return json(c, 400, "bad_claim", "That isn't a claim.");
    }
    const pairingId = c.req.param("id");
    const instanceId = tunnels.spend(pairingId);
    if (!instanceId)
      return json(
        c,
        404,
        "pairing_unknown",
        "This code was already used, or has ended: make a new one on your computer."
      );
    const tunnel = tunnels.get(instanceId);
    if (!tunnel)
      return json(c, 503, "instance_offline", "Your computer isn't connected to the relay.");
    try {
      const claimed = await tunnel.claim(pairingId, claim);
      if ("answer" in claimed) return c.json({ answer: claimed.answer });
      return json(c, 403, "refused", claimed.refused);
    } catch {
      return json(c, 504, "no_answer", "Your computer didn't answer: try again.");
    }
  });

  app.post("/_relay/v1/instances/:id/requests", async (c) => {
    const tunnel = tunnels.get(c.req.param("id"));
    if (!tunnel)
      return json(
        c,
        503,
        "instance_offline",
        "Couldn't reach your computer: it may be asleep, off or offline."
      );
    const device = c.req.header("x-relay-device") ?? "";
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(device))
      return json(c, 400, "no_device", "Which device? (X-Relay-Device)");
    const from = address(c);
    if (!tunnels.requestsMade.allow(addressGroup(from), limits.requestsPerSecond))
      return json(c, 429, "too_many", "Too many requests from here.");
    if (tunnel.inFlight >= limits.requestsInFlight)
      return json(c, 429, "too_many", "Too many requests to this computer at once.");
    const declared = Number(c.req.header("content-length"));
    if (declared > limits.requestBytes) return json(c, 413, "too_big", "That's too big to send.");
    const body = c.req.raw.body;
    if (!body) return json(c, 400, "no_body", "Nothing to send.");

    let stream;
    try {
      stream = tunnel.mux.open({ device, address: from });
    } catch {
      return json(c, 503, "instance_offline", "Couldn't reach your computer.");
    }
    tunnel.inFlight++;
    let finished = false;
    let sent = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      tunnel.inFlight--;
      // Answered before the request was all sent (refused): the rest isn't wanted.
      if (!sent) stream.reset();
    };

    // The phone's sealed request, down the tunnel as it comes.
    void (async () => {
      const reader = body.getReader();
      const writer = stream.writable.getWriter();
      let total = 0;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > limits.requestBytes) throw new Error("too big");
          await tunnel.pace(value.byteLength);
          await writer.write(value);
        }
        await writer.close();
        sent = true;
      } catch {
        stream.reset();
        await reader.cancel().catch(() => undefined);
      }
    })();

    // And the sealed answer back, as it comes.
    const answer = stream.readable.getReader();
    const out = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { value, done } = await answer.read();
          if (done) {
            finish();
            controller.close();
            return;
          }
          await tunnel.pace(value.byteLength);
          controller.enqueue(value);
        } catch (error) {
          finish();
          controller.error(error);
        }
      },
      cancel(reason) {
        finish();
        void answer.cancel(reason).catch(() => undefined);
      },
    });
    return new Response(out, {
      headers: {
        "content-type": "application/octet-stream",
        "cache-control": "no-store",
        "x-accel-buffering": "no",
      },
    });
  });

  const serve = (c: Context<Env>, file: WebFile | undefined, extra = "") => {
    if (!file) return c.notFound();
    const body = extra ? Buffer.concat([Buffer.from(file.body), Buffer.from(extra)]) : file.body;
    c.header("Content-Type", file.type);
    c.header("Cache-Control", "no-cache");
    if (file.type.startsWith("text/html")) c.header("Content-Security-Policy", PAGE_POLICY);
    return c.body(body as never);
  };

  app.get("/relay-sw.js", (c) => serve(c, options.web.files.get("/relay-sw.js")));

  // The PWA registers its own service worker here: under a relay, it gets the relay's, with a
  // last line naming the paired instance's version, so an instance's upgrade shows up as the
  // PWA's "new version" and is taken in at a quiet moment, as on a direct install.
  app.get("/ui/sw.js", (c) => {
    const instance = /(?:^|;\s*)lm_instance=([a-z2-7]{26})(?:;|$)/.exec(
      c.req.header("cookie") ?? ""
    )?.[1];
    const version = instance && INSTANCE_ID.test(instance) && tunnels.versions.get(instance);
    return serve(
      c,
      options.web.files.get("/relay-sw.js"),
      version ? `\n// instance ${instance} ${version.replace(/[^\w.+-]/g, "")}\n` : ""
    );
  });

  app.get("/_relay/*", (c) => serve(c, options.web.files.get(c.req.path)));

  // Anything else is the loader: pairing, and the page an unpaired browser (or one whose
  // service worker isn't in control yet) lands on. Files that aren't pages aren't here.
  app.get("*", (c) => {
    if (/\.[a-z0-9]+$/i.test(c.req.path) && !c.req.path.endsWith(".html")) return c.notFound();
    return serve(c, options.web.files.get("/"));
  });

  return app;
}

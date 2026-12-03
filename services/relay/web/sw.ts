/**
 * The relay's service worker: under a relay, everything the app asks for passes through here,
 * sealed with this device's key to its instance, and every answer is opened here. The app (the
 * PWA) doesn't know: it registers its own service worker at /ui/sw.js as always, and the relay
 * answers that path with this one.
 *
 * - **Routing:** /pair/…, /_relay/… and this file go to the relay as they are; everything else
 *   is sealed to the paired instance. Unpaired, a page gets the loader.
 * - **Cookies:** a response built here can't set cookies, so the instance's live in a jar of
 *   its own (IndexedDB), sent with each request by path, as a browser would.
 * - **Same origin only:** the jar doesn't do SameSite, so this does: a write that's a
 *   navigation (a form posted from another site) is refused, but for the share target. Other
 *   requests only reach this worker from this origin's own pages. So the endpoint passes no
 *   Origin on: to the services, a sealed request is like a script's.
 * - **Offline:** the app's shell is network-first (the cached one when the instance can't be
 *   reached), its hashed files cache-first, the APIs never cached.
 * - **Updates:** a waiting version is taken in when the app says (`SKIP_WAITING`, at a quiet
 *   moment), as the PWA's own worker is.
 */
/// <reference lib="webworker" />

// The PWA's share target (the installed app in the share sheet): its own listener, first.
import "../../app/public/share-target.js";

import {
  CookieJar,
  openResponse,
  sealRequest,
  type Context,
  type Header,
} from "@luminous-money/remote-protocol";

import { get, remove, set, type Pairing } from "./store.js";

declare const self: ServiceWorkerGlobalScope;

const CACHE = "luminous-relay-app";
const SHELL = "/ui/";
const NULL_BODY = new Set([101, 103, 204, 205, 304]);

const relays = (path: string) =>
  path.startsWith("/pair/") ||
  path.startsWith("/_relay/") ||
  path === "/relay-sw.js" ||
  path === "/ui/sw.js";

let pairing: Promise<Pairing | undefined> | null = null;
const paired = () => (pairing ??= get("pairing"));
let jar: Promise<CookieJar> | null = null;
const cookies = () => (jar ??= get("jar").then((kept) => new CookieJar(kept ?? [])));

self.addEventListener("install", () => {
  // The loader's registration (the whole origin) starts at once; the app's (/ui/) waits for
  // the app to take a new version in, as its own worker would.
  if (new URL(self.registration.scope).pathname === "/") void self.skipWaiting();
});

self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("message", (event) => {
  const data = (event.data ?? {}) as { type?: string; sdp?: string };
  if (data.type === "SKIP_WAITING") void self.skipWaiting();
  if (data.type === "pairing-changed") {
    pairing = null;
    jar = null;
    dropDirect();
    event.waitUntil(caches.delete(CACHE));
  }
  // The connector (connector.ts): its offer, sealed through the relay; its channel, ready or lost.
  if (data.type === "direct-offer" && event.ports[0])
    event.waitUntil(signal(String(data.sdp ?? ""), event.ports[0]));
  if (data.type === "direct-ready" && event.ports[0]) useDirect(event.ports[0]);
  if (data.type === "direct-down") dropDirect();
});

// --- The direct path (docs/milestones/remote-access/PLAN.md, "Two paths") -------------------

type Waiting = {
  got: boolean;
  started: boolean;
  chunk: (bytes: Uint8Array) => void;
  end: () => void;
  fail: (error: Error) => void;
};

/** The port to the page whose connector holds a direct channel, if one does. */
let direct: MessagePort | null = null;
const waiting = new Map<number, Waiting>();
let nextId = 1;
let greeted = false;

function useDirect(port: MessagePort): void {
  dropDirect();
  direct = port;
  port.onmessage = (event) => {
    const { id, got, chunk, end, error } = event.data as {
      id: number;
      got?: boolean;
      chunk?: ArrayBuffer;
      end?: boolean;
      error?: string;
    };
    const one = waiting.get(id);
    if (!one) return;
    if (got) one.got = true;
    if (chunk) one.chunk(new Uint8Array(chunk));
    if (end) one.end();
    if (error) one.fail(new Error(error));
  };
}

/** The channel's gone: what hasn't started answering goes through the relay instead. */
function dropDirect(): void {
  direct?.close();
  direct = null;
  for (const one of [...waiting.values()]) one.fail(new Error("the direct channel went"));
}

/** A sealed request over the direct channel: its answer as it comes, or an error before the
 * first byte (no page holding the channel answered, or the channel went), to send it again
 * through the relay. */
function carryDirect(bytes: Uint8Array): Promise<ReadableStream<Uint8Array>> {
  const port = direct!;
  const id = nextId++;
  return new Promise((resolve, reject) => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start: (c) => {
        controller = c;
      },
    });
    const one: Waiting = {
      got: false,
      started: false,
      chunk: (chunk) => {
        if (!one.started) {
          one.started = true;
          resolve(body);
        }
        controller.enqueue(chunk);
      },
      end: () => {
        waiting.delete(id);
        if (!one.started) {
          one.started = true;
          resolve(body);
        }
        controller.close();
      },
      fail: (error) => {
        waiting.delete(id);
        if (one.started) controller.error(error);
        else reject(error);
      },
    };
    waiting.set(id, one);
    // The page holding the channel says it has the request at once; if it doesn't, it's gone.
    setTimeout(() => {
      if (!one.got && waiting.get(id) === one) {
        if (direct === port) dropDirect();
        else one.fail(new Error("no answer from the direct channel's page"));
      }
    }, 1000);
    port.postMessage({ id, bytes: bytes.slice().buffer });
  });
}

/** The connector's offer, as a sealed request through the relay, and the instance's answer. */
async function signal(sdp: string, reply: MessagePort): Promise<void> {
  const own = await paired();
  if (!own) return reply.postMessage({ error: "not paired" });
  try {
    const url = new URL("/_remote/direct", self.location.origin);
    const response = await relayed(
      own,
      new Request(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ type: "offer", sdp }),
      }),
      url,
      false
    );
    reply.postMessage(response.ok ? await response.json() : { error: String(response.status) });
  } catch (error) {
    reply.postMessage({ error: String(error) });
  }
}

/** The connector's page, after this worker restarted (and forgot the channel), says it again. */
async function greet(): Promise<void> {
  if (greeted) return;
  greeted = true;
  for (const client of await self.clients.matchAll({ type: "window" }))
    client.postMessage({ type: "direct-hello" });
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || relays(url.pathname)) return;
  // share-target.js answers this one.
  if (event.request.method === "POST" && url.pathname === "/ui/share-receipt") return;
  event.respondWith(answer(event));
  event.waitUntil(greet());
});

const json = (status: number, value: unknown) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

async function answer(event: FetchEvent): Promise<Response> {
  const request = event.request;
  const url = new URL(request.url);
  const navigate = request.mode === "navigate";
  if (navigate && !["GET", "HEAD"].includes(request.method))
    return new Response("Refused: a write from another page.", { status: 403 });

  const own = await paired();
  if (!own)
    return navigate
      ? fetch(request) // the relay's loader
      : json(409, { code: "not_paired", detail: "This browser isn't paired with Luminous Money." });

  const cache = await caches.open(CACHE);
  const app = url.pathname.startsWith("/ui/");
  const hashed = url.pathname.startsWith("/ui/assets/");
  if (hashed && request.method === "GET") {
    const hit = await cache.match(request);
    if (hit) return hit;
  }
  try {
    let response = await relayed(own, request, url, !navigate);
    if (navigate && app) response = await withConnector(response);
    if (app && request.method === "GET" && response.status === 200) {
      if (navigate) event.waitUntil(keepShell(cache, response.clone()));
      else event.waitUntil(cache.put(request, response.clone()));
    }
    if (app && navigate && response.status === 503) return (await cache.match(SHELL)) ?? response;
    return response;
  } catch {
    if (app) {
      const kept = await cache.match(navigate ? SHELL : request);
      if (kept) return kept;
    }
    return Response.error();
  }
}

/**
 * Sealed to the instance, and its answer opened: over the direct channel when there's one (and
 * `mayGoDirect`: not for a page, which mustn't wait on a page that's going away), else through the
 * relay. A request whose direct path failed before its answer began goes through the relay: a
 * write as the same sealed bytes (the instance keeps its answer, so it's done once), a read
 * sealed afresh.
 */
async function relayed(
  own: Pairing,
  request: Request,
  url: URL,
  mayGoDirect: boolean
): Promise<Response> {
  const jarNow = await cookies();
  const headers: Header[] = [];
  request.headers.forEach((value, name) => {
    if (name !== "content-length") headers.push([name, value]);
  });
  const cookie = jarNow.header(url.pathname);
  if (cookie) headers.push(["cookie", cookie]);
  const write = !["GET", "HEAD"].includes(request.method);
  const body = write ? new Uint8Array(await request.arrayBuffer()) : null;
  if (write) headers.push(["content-length", String(body!.byteLength)]);

  const context: Context = { instanceId: own.instance_id, deviceId: own.device_id };
  const seal = () =>
    sealRequest(
      own.root,
      context,
      {
        method: request.method,
        url: url.pathname + url.search,
        headers,
        sent_at: new Date().toISOString(),
      },
      body
    );
  let sealed = await seal();
  let answer: ReadableStream<Uint8Array> | null = null;
  if (mayGoDirect && direct) {
    try {
      answer = await carryDirect(sealed.bytes);
    } catch {
      if (!write) sealed = await seal();
    }
  }
  if (!answer) {
    const carried = await fetch(`/_relay/v1/instances/${own.instance_id}/requests`, {
      method: "POST",
      body: sealed.bytes as Uint8Array<ArrayBuffer>,
      headers: { "content-type": "application/octet-stream", "x-relay-device": own.device_id },
      cache: "no-store",
    });
    if (!carried.ok || !carried.body) {
      // The relay's own word (the instance offline, too many requests): passed on as is.
      const said = (await carried.json().catch(() => ({}))) as { code?: string; detail?: string };
      return json(carried.status, said);
    }
    answer = carried.body;
  }

  const opened = await openResponse(own.root, context, sealed.r, answer);
  if (opened.kind === "refused") {
    if (opened.code === "device_unknown") {
      await unpair();
      // Unpaired now, so a page gets the loader ("This browser isn't paired yet").
      if (request.mode === "navigate") return fetch(request);
    }
    return json(opened.status, { code: opened.code, detail: opened.detail });
  }
  const out = new Headers();
  const setCookies: string[] = [];
  for (const [name, value] of opened.head.headers)
    if (name.toLowerCase() === "set-cookie") setCookies.push(value);
    else out.append(name, value);
  if (setCookies.length > 0 && jarNow.store(setCookies, url.pathname))
    await set("jar", jarNow.toJSON());

  const status = opened.head.status;
  const location = out.get("location");
  if (status >= 300 && status < 400 && location && [301, 302, 303, 307, 308].includes(status)) {
    await opened.body.cancel();
    return Response.redirect(new URL(location, self.location.origin).href, status);
  }
  if (NULL_BODY.has(status) || request.method === "HEAD") {
    await opened.body.cancel();
    return new Response(null, { status, headers: out });
  }
  return new Response(opened.body, { status, headers: out });
}

/** The app's page, with the connector added (one script tag, before </head>): the endcap's one
 * edit in flight, as only a page can hold a direct channel. */
async function withConnector(response: Response): Promise<Response> {
  if (response.status !== 200 || !response.headers.get("content-type")?.includes("text/html"))
    return response;
  const html = await response.text();
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(
    html.replace("</head>", '<script type="module" src="/_relay/connector.js"></script></head>'),
    { status: response.status, headers }
  );
}

/** The app's shell, kept for offline; the hashed files it no longer names are let go. */
async function keepShell(cache: Cache, shell: Response): Promise<void> {
  const text = await shell.clone().text();
  await cache.put(SHELL, shell);
  const named = new Set(text.match(/\/ui\/assets\/[^"'\s)]+/g) ?? []);
  for (const request of await cache.keys()) {
    const path = new URL(request.url).pathname;
    if (path.startsWith("/ui/assets/") && !named.has(path)) await cache.delete(request);
  }
}

/** The instance doesn't know this device any more: forget the pairing, and send every open page
 * to the loader. */
async function unpair(): Promise<void> {
  await remove("pairing");
  await remove("jar");
  pairing = null;
  jar = null;
  await caches.delete(CACHE);
  for (const client of await self.clients.matchAll({ type: "window" }))
    void (client as WindowClient).navigate("/").catch(() => undefined);
}

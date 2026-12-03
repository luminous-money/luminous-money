/**
 * Each sealed request, from the tunnel (or later a direct channel): opened with its device's
 * key, checked, sent to the gateway as plain HTTP (as any client's request), and its answer
 * sealed as it's read. The services can't tell it from any other request.
 *
 * **Replays and retries:** every request ID is remembered for 10 minutes. A repeat of a write
 * gets the kept answer (sealed already, so it's the same bytes), never a second run; a repeat
 * while the first still runs waits for it. A repeated read is refused (the phone seals a read
 * afresh when it tries again), as is a write whose answer was too big to keep. So the relay
 * can't have a recorded write done twice, and the phone can resend a write whose path failed.
 */
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";

import {
  ByteReader,
  collect,
  openRequest,
  plainRefusal,
  readRequestStart,
  SEAL_VERSION,
  sealResponse,
  streamOf,
  utf8,
  type Context,
  type Header,
  type MuxStream,
  type RequestHead,
} from "@luminous-money/remote-protocol";

import type { Devices } from "./devices.js";

const WINDOW_MS = 10 * 60_000;
const SKEW_MS = 5 * 60_000;
const KEEP_BYTES = 64 * 1024 + 4096;
const KEPT_TOTAL = 16 * 1024 * 1024;

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "forwarded",
  "accept-encoding",
]);

const READS = new Set(["GET", "HEAD", "OPTIONS"]);

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

type Seen = { at: number; done: Promise<Uint8Array | null>; size: number };

export type Path = "relayed" | "direct";

/** What a request was made over: its device, the phone's address, and the path. */
export type Origin = { device: string; address: string | null; path: Path };

/** A request this endpoint answers itself, not the gateway (a direct channel's setup). */
export type OwnRoute = (
  head: RequestHead,
  body: ReadableStream<Uint8Array>,
  origin: Origin
) => Promise<{ status: number; headers: Header[]; body: Uint8Array }>;

export class Requests {
  private readonly seen = new Map<string, Seen>();
  private kept = 0;
  private readonly sweeper: NodeJS.Timeout;

  constructor(
    private readonly devices: Devices,
    private readonly instanceId: () => string,
    private readonly gateway: string,
    /** The relay's host, as the services should see the request's (X-Forwarded-Host). */
    private readonly publicHost: string,
    private readonly own: Record<string, OwnRoute> = {}
  ) {
    this.sweeper = setInterval(() => this.sweep(), 60_000);
    this.sweeper.unref();
  }

  stop(): void {
    clearInterval(this.sweeper);
  }

  /** A relayed request's stream: the meta the relay gave it says the device and address. */
  relayed(stream: MuxStream): void {
    const meta = (stream.meta ?? {}) as { device?: unknown; address?: unknown };
    void this.handle(stream.readable, stream.writable, {
      device: String(meta.device ?? ""),
      address: typeof meta.address === "string" ? meta.address : null,
      path: "relayed",
    }).catch(() => stream.reset());
  }

  /** Answer one request: its stream in, its answer out. */
  async handle(
    input: ReadableStream<Uint8Array>,
    output: WritableStream<Uint8Array>,
    origin: Origin
  ): Promise<void> {
    const reader = new ByteReader(input);
    // A request answered without reading it (refused, or a repeat) is still read to its end, and
    // let go: cancelling a stream's reading side would end its answer too (mux.ts).
    const drain = () =>
      void (async () => {
        while (await reader.next().catch(() => null));
      })();
    const refuse = (status: number, code: string, detail?: string) => {
      drain();
      return streamOf(plainRefusal(status, code, detail)).pipeTo(output);
    };

    const { version, r } = await readRequestStart(reader);
    if (version !== SEAL_VERSION)
      return refuse(426, "protocol", "this instance and the relay's app don't match: upgrade");
    const root = this.devices.root(origin.device);
    if (!root) return refuse(410, "device_unknown", "this device isn't paired any more");
    const key = await root;
    const context: Context = { instanceId: this.instanceId(), deviceId: origin.device };
    const id = `${origin.device}:${hex(r)}`;

    const repeat = this.seen.get(id);
    if (repeat) {
      const kept = await repeat.done;
      if (kept) {
        drain();
        return streamOf(kept).pipeTo(output);
      }
      return refuse(409, "replayed", "this request was made already");
    }

    // Noted at once, so a copy arriving meanwhile (resent on another path) waits for this one.
    let settle!: (kept: Uint8Array | null) => void;
    const entry: Seen = {
      at: Date.now(),
      done: new Promise((resolve) => (settle = resolve)),
      size: 0,
    };
    this.seen.set(id, entry);

    let head: RequestHead;
    let body: ReadableStream<Uint8Array>;
    try {
      ({ head, body } = await openRequest(key, context, r, reader));
    } catch {
      // Not sealed by this device (or not whole): nothing it could read, so nothing sealed, and
      // nothing noted (the real one may yet come).
      if (this.seen.get(id) === entry) this.seen.delete(id);
      settle(null);
      return refuse(400, "unsealed", "this request wasn't sealed by this device");
    }
    this.devices.used(origin.device, origin.path, origin.address);

    let answer: {
      status: number;
      headers: Header[];
      body: ReadableStream<Uint8Array> | Uint8Array;
    };
    const skew = Math.abs(Date.now() - Date.parse(head.sent_at));
    const path = head.url.split("?")[0]!;
    // The endpoint's own paths are never the gateway's: one it doesn't have is answered 404.
    const own =
      this.own[path] ??
      (path.startsWith("/_remote/")
        ? async () => json(404, { detail: "not here (direct connections may be off)" })
        : undefined);
    if (!(skew <= SKEW_MS)) {
      drain();
      answer = json(400, {
        detail: "This device's clock is more than five minutes off: set it right and try again.",
      });
    } else if (own) {
      answer = await own(head, body, origin).catch((error) =>
        json(502, { detail: String(error?.message ?? error) })
      );
    } else {
      answer = await this.forward(head, body, origin).catch(() => {
        void body.cancel().catch(() => undefined);
        return json(502, { detail: "The instance's gateway isn't answering." });
      });
    }

    const sealed = await sealResponse(
      key,
      context,
      r,
      { status: answer.status, headers: answer.headers },
      answer.body
    );
    if (READS.has(head.method.toUpperCase())) {
      settle(null);
      return sealed.pipeTo(output);
    }
    // A write's answer is kept (if it's small), so a repeat gets it rather than a second run.
    const [toPhone, toKeep] = sealed.tee();
    void collect(toKeep, KEEP_BYTES).then(
      (bytes) => {
        entry.size = bytes.byteLength;
        this.kept += bytes.byteLength;
        settle(bytes);
        this.trim();
      },
      () => settle(null)
    );
    await toPhone.pipeTo(output);
  }

  private forward(
    head: RequestHead,
    body: ReadableStream<Uint8Array>,
    origin: Origin
  ): Promise<{ status: number; headers: Header[]; body: ReadableStream<Uint8Array> }> {
    const gateway = new URL(this.gateway);
    const headers: Record<string, string | string[]> = {};
    for (const [name, value] of head.headers) {
      const lower = name.toLowerCase();
      // No Origin: the phone's service worker already keeps writes to the app's own pages, so to
      // the services a sealed request is like a script's (auth's Origin check is a browser's).
      if (
        HOP_BY_HOP.has(lower) ||
        lower.startsWith("x-forwarded-") ||
        lower === "x-real-ip" ||
        lower === "origin"
      )
        continue;
      const before = headers[lower];
      headers[lower] = before === undefined ? value : ([] as string[]).concat(before, value);
    }
    if (origin.address) headers["x-forwarded-for"] = origin.address;
    headers["x-forwarded-proto"] = "https";
    headers["x-forwarded-host"] = this.publicHost;
    // Bytes as they are: a response a service worker builds isn't decompressed by the browser.
    headers["accept-encoding"] = "identity";

    return new Promise((resolve, reject) => {
      const request = (gateway.protocol === "https:" ? httpsRequest : httpRequest)({
        hostname: gateway.hostname,
        port: gateway.port || (gateway.protocol === "https:" ? 443 : 80),
        method: head.method,
        path: head.url,
        headers,
      });
      request.on("error", reject);
      request.on("response", (response: IncomingMessage) =>
        resolve({
          status: response.statusCode ?? 502,
          headers: pairs(response.rawHeaders),
          body: Readable.toWeb(response) as ReadableStream<Uint8Array>,
        })
      );
      if (READS.has(head.method.toUpperCase())) {
        void body.cancel().catch(() => undefined);
        request.end();
      } else
        Readable.fromWeb(body as never)
          .on("error", (error) => request.destroy(error))
          .pipe(request);
    });
  }

  private sweep(): void {
    const old = Date.now() - WINDOW_MS;
    for (const [id, seen] of this.seen)
      if (seen.at < old) {
        this.seen.delete(id);
        this.kept -= seen.size;
      }
  }

  /** Kept answers above 16 MB: the oldest are let go. */
  private trim(): void {
    for (const [id, seen] of this.seen) {
      if (this.kept <= KEPT_TOTAL) return;
      if (seen.size === 0) continue;
      this.seen.set(id, { ...seen, done: Promise.resolve(null), size: 0 });
      this.kept -= seen.size;
    }
  }
}

function pairs(raw: string[]): Header[] {
  const out: Header[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const name = raw[i]!;
    if (!HOP_BY_HOP.has(name.toLowerCase())) out.push([name, raw[i + 1]!]);
  }
  return out;
}

export const json = (status: number, value: unknown) => ({
  status,
  headers: [["content-type", "application/json"]] as Header[],
  body: utf8(JSON.stringify(value)),
});

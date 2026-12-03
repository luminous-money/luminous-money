/**
 * Sealed requests and answers, between a paired device and its instance. Whatever carries them
 * (the relay, or a direct channel) sees sizes and nothing else.
 *
 * - **Keys:** each request has an ID `r` (16 random bytes); the request's key and its answer's
 *   come from the device's key by HKDF (salt `r`). Each key seals one message, so the nonces are
 *   the chunks' numbers.
 * - **Chunks:** at most 64 KB, AES-256-GCM, each bound (additional data) to the protocol, the
 *   instance, the device, `r`, the direction, its number and whether it's the last. A message is
 *   its head (JSON), its body's chunks as they come, and an empty last chunk, so nothing can be
 *   reordered, dropped, cut short or swapped between messages unnoticed.
 * - **On the wire:** a frame is `u32 length | u8 last | ciphertext`. A request is
 *   `u8 version | r | frames`; an answer is `u8 kind | frames` (kind 0), or `u8 kind | JSON`
 *   (kind 1: the endpoint's plain refusal, such as a device it doesn't know).
 */
import { buffer, concat, framed, fromUtf8, readU32, u32, utf8 } from "./bytes.js";
import { SEAL_VERSION } from "./protocol.js";
import { ByteReader } from "./streams.js";

const LABEL = "lm-remote/1";
export const CHUNK = 64 * 1024;
const TAG = 16;

export type Direction = "request" | "response";

/** Who a message is between. */
export type Context = { instanceId: string; deviceId: string };

/** A header as sent: a name and a value, in order (an answer may set several cookies). */
export type Header = [string, string];

export type RequestHead = { method: string; url: string; headers: Header[]; sent_at: string };
export type ResponseHead = { status: number; headers: Header[] };

export class SealBroken extends Error {}

/** A device's key, from its raw bytes: non-extractable, good only for deriving messages' keys. */
export const importRoot = (raw: Uint8Array): Promise<CryptoKey> =>
  crypto.subtle.importKey("raw", buffer(raw), "HKDF", false, ["deriveKey"]);

const messageKey = (root: CryptoKey, r: Uint8Array, direction: Direction) =>
  crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: buffer(r), info: buffer(utf8(`${LABEL} ${direction}`)) },
    root,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );

const bound = (context: Context, r: Uint8Array, direction: Direction) =>
  concat(
    framed(LABEL),
    framed(context.instanceId),
    framed(context.deviceId),
    framed(r),
    framed(direction)
  );

function nonce(index: number): ArrayBuffer {
  const out = new Uint8Array(12);
  out.set(u32(index), 8);
  return out.buffer;
}

const additional = (base: Uint8Array, index: number, last: boolean) =>
  buffer(concat(base, u32(index), Uint8Array.of(last ? 1 : 0)));

class Sealer {
  private index = 0;
  constructor(
    private readonly key: CryptoKey,
    private readonly base: Uint8Array
  ) {}

  async frame(plain: Uint8Array, last: boolean): Promise<Uint8Array> {
    const index = this.index++;
    const sealed = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: "AES-GCM", iv: nonce(index), additionalData: additional(this.base, index, last) },
        this.key,
        buffer(plain)
      )
    );
    return concat(u32(sealed.byteLength), Uint8Array.of(last ? 1 : 0), sealed);
  }
}

class Opener {
  private index = 0;
  constructor(
    private readonly key: CryptoKey,
    private readonly base: Uint8Array,
    private readonly reader: ByteReader
  ) {}

  /** The next chunk, or throws: cut short, oversized or tampered with. */
  async next(): Promise<{ plain: Uint8Array; last: boolean }> {
    const header = await this.reader.exactly(5);
    if (!header) throw new SealBroken("the message was cut short");
    const length = readU32(header);
    const last = header[4] === 1;
    if (length < TAG || length > CHUNK + TAG || header[4]! > 1)
      throw new SealBroken("not a sealed chunk");
    const sealed = await this.reader.exactly(length);
    if (!sealed) throw new SealBroken("the message was cut short");
    const index = this.index++;
    try {
      const plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: nonce(index), additionalData: additional(this.base, index, last) },
        this.key,
        buffer(sealed)
      );
      return { plain: new Uint8Array(plain), last };
    } catch {
      throw new SealBroken("a chunk isn't what was sealed");
    }
  }
}

/** A generator's values as a stream, read as they're asked for. */
function pulled(generator: AsyncGenerator<Uint8Array>): ReadableStream<Uint8Array> {
  return new ReadableStream({
    async pull(controller) {
      try {
        const { value, done } = await generator.next();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (error) {
        controller.error(error);
      }
    },
    async cancel() {
      await generator.return(undefined);
    },
  });
}

async function* sealFrames(
  sealer: Sealer,
  head: object,
  body: ReadableStream<Uint8Array> | Uint8Array | null
): AsyncGenerator<Uint8Array> {
  yield await sealer.frame(utf8(JSON.stringify(head)), false);
  if (body instanceof Uint8Array) {
    for (let at = 0; at < body.byteLength; at += CHUNK)
      yield await sealer.frame(body.subarray(at, at + CHUNK), false);
  } else if (body) {
    const reader = body.getReader();
    let finished = false;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        // Each piece as it comes (Lu's events go out at once), at most a chunk at a time.
        for (let at = 0; at < value.byteLength; at += CHUNK)
          yield await sealer.frame(value.subarray(at, at + CHUNK), false);
      }
      finished = true;
    } finally {
      if (!finished) await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }
  yield await sealer.frame(new Uint8Array(0), true);
}

async function openFrames(
  opener: Opener
): Promise<{ head: unknown; body: ReadableStream<Uint8Array> }> {
  const first = await opener.next();
  if (first.last) throw new SealBroken("a message ends after its head");
  let head: unknown;
  try {
    head = JSON.parse(fromUtf8(first.plain));
  } catch {
    throw new SealBroken("a message's head isn't JSON");
  }
  let ended = false;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        for (;;) {
          if (ended) return;
          const { plain, last } = await opener.next();
          if (last) {
            if (plain.byteLength > 0) throw new SealBroken("the last chunk isn't empty");
            ended = true;
            controller.close();
            return;
          }
          if (plain.byteLength > 0) {
            controller.enqueue(plain);
            return;
          }
        }
      } catch (error) {
        controller.error(error);
      }
    },
  });
  return { head, body };
}

/**
 * The phone's side: a request, sealed whole (it's resent as is if its path fails), and the ID
 * its answer will be opened with.
 */
export async function sealRequest(
  root: CryptoKey,
  context: Context,
  head: RequestHead,
  body: Uint8Array | null
): Promise<{ r: Uint8Array; bytes: Uint8Array }> {
  const r = crypto.getRandomValues(new Uint8Array(16));
  const sealer = new Sealer(await messageKey(root, r, "request"), bound(context, r, "request"));
  const parts: Uint8Array[] = [Uint8Array.of(SEAL_VERSION), r];
  for await (const frame of sealFrames(sealer, head, body)) parts.push(frame);
  return { r, bytes: concat(...parts) };
}

/** The request's version and ID, read from the start of its stream (the endpoint's side). */
export async function readRequestStart(
  reader: ByteReader
): Promise<{ version: number; r: Uint8Array }> {
  const start = await reader.exactly(17);
  if (!start) throw new SealBroken("not a sealed request");
  return { version: start[0]!, r: start.slice(1) };
}

/** The endpoint's side: the request's head and its body, opened as it's read. */
export async function openRequest(
  root: CryptoKey,
  context: Context,
  r: Uint8Array,
  reader: ByteReader
): Promise<{ head: RequestHead; body: ReadableStream<Uint8Array> }> {
  const opener = new Opener(
    await messageKey(root, r, "request"),
    bound(context, r, "request"),
    reader
  );
  const { head, body } = await openFrames(opener);
  const h = head as RequestHead;
  if (
    !h ||
    typeof h.method !== "string" ||
    typeof h.url !== "string" ||
    !h.url.startsWith("/") ||
    !Array.isArray(h.headers) ||
    typeof h.sent_at !== "string"
  )
    throw new SealBroken("not a request's head");
  return { head: h, body };
}

/** The endpoint's side: the answer, sealed as its body is read. */
export async function sealResponse(
  root: CryptoKey,
  context: Context,
  r: Uint8Array,
  head: ResponseHead,
  body: ReadableStream<Uint8Array> | Uint8Array | null
): Promise<ReadableStream<Uint8Array>> {
  const sealer = new Sealer(await messageKey(root, r, "response"), bound(context, r, "response"));
  return pulled(
    (async function* () {
      yield Uint8Array.of(0);
      yield* sealFrames(sealer, head, body);
    })()
  );
}

/** A refusal the endpoint can't seal (it doesn't know the device): kind 1, JSON. */
export const plainRefusal = (status: number, code: string, detail?: string): Uint8Array =>
  concat(Uint8Array.of(1), utf8(JSON.stringify({ status, code, detail })));

export type Opened =
  | { kind: "sealed"; head: ResponseHead; body: ReadableStream<Uint8Array> }
  | { kind: "refused"; status: number; code: string; detail?: string };

/** The phone's side: the answer to a request it sealed with `r`. */
export async function openResponse(
  root: CryptoKey,
  context: Context,
  r: Uint8Array,
  stream: ReadableStream<Uint8Array>
): Promise<Opened> {
  const reader = new ByteReader(stream);
  const kind = await reader.exactly(1);
  if (!kind) throw new SealBroken("no answer");
  if (kind[0] === 1) {
    const parts: Uint8Array[] = [];
    for (let part = await reader.next(); part; part = await reader.next()) parts.push(part);
    const refusal = JSON.parse(fromUtf8(concat(...parts)));
    return {
      kind: "refused",
      status: Number(refusal.status) || 502,
      code: String(refusal.code),
      detail: refusal.detail,
    };
  }
  if (kind[0] !== 0) throw new SealBroken("not an answer");
  const opener = new Opener(
    await messageKey(root, r, "response"),
    bound(context, r, "response"),
    reader
  );
  const { head, body } = await openFrames(opener);
  const h = head as ResponseHead;
  if (!h || typeof h.status !== "number" || !Array.isArray(h.headers))
    throw new SealBroken("not an answer's head");
  return { kind: "sealed", head: h, body };
}

import { describe, expect, it } from "vitest";

import {
  ByteReader,
  collect,
  concat,
  fromUtf8,
  importRoot,
  openRequest,
  openResponse,
  plainRefusal,
  randomBytes,
  readRequestStart,
  readU32,
  SealBroken,
  sealRequest,
  sealResponse,
  streamOf,
  utf8,
  type Context,
  type RequestHead,
} from "../src/index.js";

const context: Context = { instanceId: "abcdefghijklmnopqrstuvwxyz", deviceId: "device-1" };
const head: RequestHead = {
  method: "POST",
  url: "/api/app/v1/books",
  headers: [["content-type", "application/json"]],
  sent_at: new Date().toISOString(),
};

async function keys() {
  const raw = randomBytes(32);
  return { phone: await importRoot(raw), instance: await importRoot(raw) };
}

/** A sealed message's frames, split apart (the bytes after `skip`). */
function frames(bytes: Uint8Array, skip: number): Uint8Array[] {
  const out: Uint8Array[] = [];
  let at = skip;
  while (at < bytes.byteLength) {
    const length = readU32(bytes, at);
    out.push(bytes.slice(at, at + 5 + length));
    at += 5 + length;
  }
  return out;
}

async function openSealed(root: CryptoKey, bytes: Uint8Array, ctx = context) {
  const reader = new ByteReader(streamOf(bytes));
  const { r } = await readRequestStart(reader);
  const opened = await openRequest(root, ctx, r, reader);
  return { ...opened, text: fromUtf8(await collect(opened.body)) };
}

describe("sealed requests", () => {
  it("open as they were sealed: the head and the body", async () => {
    const { phone, instance } = await keys();
    const body = utf8(JSON.stringify({ name: "Household" }));
    const { bytes } = await sealRequest(phone, context, head, body);
    const opened = await openSealed(instance, bytes);
    expect(opened.head).toEqual(head);
    expect(opened.text).toBe('{"name":"Household"}');
  });

  it("carry a body of many chunks, and none", async () => {
    const { phone, instance } = await keys();
    const big = randomBytes(200_000);
    const { bytes } = await sealRequest(phone, context, head, big);
    const reader = new ByteReader(streamOf(bytes));
    const { r } = await readRequestStart(reader);
    const opened = await openRequest(instance, context, r, reader);
    expect(await collect(opened.body)).toEqual(big);

    const empty = await sealRequest(phone, context, { ...head, method: "GET" }, null);
    expect((await openSealed(instance, empty.bytes)).text).toBe("");
  });

  it("show the carrier only sizes", async () => {
    const { phone } = await keys();
    const { bytes } = await sealRequest(phone, context, head, utf8("a secret payee"));
    const text = fromUtf8(bytes);
    expect(text).not.toContain("secret");
    expect(text).not.toContain("/api/app");
  });

  it("don't open for another device, instance or key", async () => {
    const { phone, instance } = await keys();
    const { bytes } = await sealRequest(phone, context, head, utf8("x"));
    await expect(openSealed(instance, bytes, { ...context, deviceId: "device-2" })).rejects.toThrow(
      SealBroken
    );
    await expect(
      openSealed(instance, bytes, { ...context, instanceId: "zzzzzzzzzzzzzzzzzzzzzzzzzz" })
    ).rejects.toThrow(SealBroken);
    await expect(openSealed(await importRoot(randomBytes(32)), bytes)).rejects.toThrow(SealBroken);
  });

  it("refuse chunks reordered, dropped, cut short or swapped from another request", async () => {
    const { phone, instance } = await keys();
    const big = randomBytes(150_000);
    const one = await sealRequest(phone, context, head, big);
    const start = one.bytes.slice(0, 17);
    const parts = frames(one.bytes, 17); // head, three body chunks, the empty last
    expect(parts.length).toBe(5);

    const reordered = concat(start, parts[0]!, parts[2]!, parts[1]!, parts[3]!, parts[4]!);
    await expect(openSealed(instance, reordered)).rejects.toThrow(SealBroken);

    const dropped = concat(start, parts[0]!, parts[1]!, parts[3]!, parts[4]!);
    await expect(openSealed(instance, dropped)).rejects.toThrow(SealBroken);

    const cut = concat(start, ...parts.slice(0, 4));
    await expect(openSealed(instance, cut)).rejects.toThrow(/cut short/);

    const two = await sealRequest(phone, context, head, big);
    const swapped = concat(start, parts[0]!, frames(two.bytes, 17)[1]!, ...parts.slice(2));
    await expect(openSealed(instance, swapped)).rejects.toThrow(SealBroken);

    const flipped = one.bytes.slice();
    flipped[flipped.byteLength - 30] ^= 1;
    await expect(openSealed(instance, flipped)).rejects.toThrow(SealBroken);
  });
});

describe("sealed answers", () => {
  it("open as they were sealed, streaming as the body comes", async () => {
    const { phone, instance } = await keys();
    const { r } = await sealRequest(phone, context, head, null);
    let release!: () => void;
    const later = new Promise<void>((resolve) => (release = resolve));
    const source = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(utf8("event: one\n\n"));
        await later;
        controller.enqueue(utf8("event: two\n\n"));
        controller.close();
      },
    });
    const sealed = await sealResponse(
      instance,
      context,
      r,
      { status: 200, headers: [["content-type", "text/event-stream"]] },
      source
    );
    const opened = await openResponse(phone, context, r, sealed);
    if (opened.kind !== "sealed") throw new Error("refused");
    expect(opened.head.status).toBe(200);
    const reader = opened.body.getReader();
    // The first event arrives before the source has finished.
    expect(fromUtf8((await reader.read()).value!)).toBe("event: one\n\n");
    release();
    expect(fromUtf8((await reader.read()).value!)).toBe("event: two\n\n");
    expect((await reader.read()).done).toBe(true);
  });

  it("aren't opened with the request's key (the directions differ)", async () => {
    const { phone, instance } = await keys();
    const { r } = await sealRequest(phone, context, head, null);
    const sealed = await sealResponse(instance, context, r, { status: 200, headers: [] }, null);
    const bytes = await collect(sealed);
    await expect(openResponse(phone, context, randomBytes(16), streamOf(bytes))).rejects.toThrow(
      SealBroken
    );
  });

  it("can be a plain refusal, when the endpoint can't seal one", async () => {
    const { phone } = await keys();
    const opened = await openResponse(
      phone,
      context,
      randomBytes(16),
      streamOf(plainRefusal(410, "device_unknown"))
    );
    expect(opened).toEqual({ kind: "refused", status: 410, code: "device_unknown" });
  });
});

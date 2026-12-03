import { describe, expect, it } from "vitest";

import { collect, fromUtf8, Mux, MuxStream, randomBytes, utf8, WINDOW } from "../src/index.js";

/** Two connected sides, frames passed on a later tick (as a socket would). */
function pair() {
  const incoming: MuxStream[] = [];
  let waiting: ((stream: MuxStream) => void) | undefined;
  let b!: Mux;
  const a = new Mux((frame) => setTimeout(() => b.receive(frame)), undefined, true);
  b = new Mux(
    (frame) => setTimeout(() => a.receive(frame)),
    (stream) => {
      if (waiting) {
        waiting(stream);
        waiting = undefined;
      } else incoming.push(stream);
    },
    false
  );
  const accepted = () =>
    incoming.length > 0
      ? Promise.resolve(incoming.shift()!)
      : new Promise<MuxStream>((resolve) => (waiting = resolve));
  return { a, b, accepted };
}

async function send(stream: MuxStream, bytes: Uint8Array) {
  const writer = stream.writable.getWriter();
  await writer.write(bytes);
  await writer.close();
}

describe("streams in a connection", () => {
  it("carry bytes both ways, with what the stream is", async () => {
    const { a, accepted } = pair();
    const out = a.open({ device: "phone", address: "203.0.113.7" });
    const sending = send(out, utf8("a request"));
    const into = await accepted();
    expect(into.meta).toEqual({ device: "phone", address: "203.0.113.7" });
    expect(fromUtf8(await collect(into.readable))).toBe("a request");
    await sending;
    await send(into, utf8("its answer"));
    expect(fromUtf8(await collect(out.readable))).toBe("its answer");
  });

  it("carry much more than a window, in order", async () => {
    const { a, accepted } = pair();
    const out = a.open(null);
    const big = randomBytes(WINDOW * 4 + 12345);
    const sending = send(out, big);
    const into = await accepted();
    expect(await collect(into.readable)).toEqual(big);
    await sending;
  });

  it("stall a stream nobody reads, and only that one", async () => {
    const { a, accepted } = pair();
    const slow = a.open("slow");
    let slowDone = false;
    const slowSending = send(slow, randomBytes(WINDOW * 2)).then(() => (slowDone = true));
    const slowInto = await accepted();

    const fast = a.open("fast");
    const big = randomBytes(WINDOW * 3);
    const fastSending = send(fast, big);
    const fastInto = await accepted();
    expect(await collect(fastInto.readable)).toEqual(big);
    await fastSending;

    // The slow one has sent its window and waits for credit.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(slowDone).toBe(false);
    expect((await collect(slowInto.readable)).byteLength).toBe(WINDOW * 2);
    await slowSending;
  });

  it("end both ways at a reset", async () => {
    const { a, accepted } = pair();
    const out = a.open(null);
    const writer = out.writable.getWriter();
    await writer.write(utf8("partial"));
    const into = await accepted();
    out.reset();
    await expect(collect(into.readable)).rejects.toThrow(/reset/);
    await expect(writer.write(utf8("more"))).rejects.toThrow();
  });

  it("end every stream when the connection goes", async () => {
    const { a, accepted } = pair();
    const out = a.open(null);
    void out.writable.getWriter().write(utf8("x"));
    await accepted();
    a.close();
    await expect(collect(out.readable)).rejects.toThrow(/reset/);
    expect(() => a.open(null)).toThrow();
  });

  it("refuse a stream the other side can't take", async () => {
    let back!: Mux;
    const sent: number[] = [];
    const lonely = new Mux((frame) => setTimeout(() => back.receive(frame)));
    back = new Mux((frame) => {
      sent.push(frame[0]!);
      setTimeout(() => lonely.receive(frame));
    }); // no handler for streams
    const out = lonely.open(null);
    await expect(collect(out.readable)).rejects.toThrow(/reset/);
    expect(sent).toContain(5);
  });
});

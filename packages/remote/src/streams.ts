/** Reading a byte stream a measured piece at a time, and collecting one whole. */

export class ByteReader {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private held: Uint8Array = new Uint8Array(0);
  private done = false;

  constructor(stream: ReadableStream<Uint8Array>) {
    this.reader = stream.getReader();
  }

  /** Whether there's at least one more byte (waiting for one if need be). */
  async more(): Promise<boolean> {
    while (this.held.byteLength === 0 && !this.done) await this.fill();
    return this.held.byteLength > 0;
  }

  /** Exactly `length` bytes, or null if the stream ends first (after any it had). */
  async exactly(length: number): Promise<Uint8Array | null> {
    while (this.held.byteLength < length && !this.done) await this.fill();
    if (this.held.byteLength < length) return null;
    const out = this.held.slice(0, length);
    this.held = this.held.subarray(length);
    return out;
  }

  /** Whatever comes, as it comes: what's held, then the rest of the stream. */
  async next(): Promise<Uint8Array | null> {
    if (this.held.byteLength > 0) {
      const out = this.held;
      this.held = new Uint8Array(0);
      return out;
    }
    if (this.done) return null;
    const { value, done } = await this.reader.read();
    if (done) {
      this.done = true;
      return null;
    }
    return value;
  }

  async cancel(reason?: unknown): Promise<void> {
    await this.reader.cancel(reason).catch(() => undefined);
  }

  private async fill(): Promise<void> {
    const { value, done } = await this.reader.read();
    if (done) {
      this.done = true;
      return;
    }
    if (value.byteLength === 0) return;
    if (this.held.byteLength === 0) this.held = value;
    else {
      const joined = new Uint8Array(this.held.byteLength + value.byteLength);
      joined.set(this.held);
      joined.set(value, this.held.byteLength);
      this.held = joined;
    }
  }
}

/** All of a stream, as one array (at most `limit` bytes: more is an error). */
export async function collect(
  stream: ReadableStream<Uint8Array>,
  limit = Infinity
): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let total = 0;
  const reader = stream.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new Error(`more than ${limit} bytes`);
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
}

/** A stream of the given bytes. */
export const streamOf = (...parts: Uint8Array[]): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      controller.close();
    },
  });

/**
 * Streams inside one connection (the relay's tunnel, and later a direct channel): each request
 * is a stream of its own, both ways. A frame is `u8 type | u32 stream | payload`:
 *
 * | Type     | Payload                                                     |
 * |----------|-------------------------------------------------------------|
 * | `OPEN`   | JSON: what the stream is (the device, the phone's address)  |
 * | `DATA`   | bytes, at most 64 KB                                        |
 * | `WINDOW` | u32: more credit, in bytes                                  |
 * | `FIN`    | none: this side is done sending                             |
 * | `RESET`  | none: the stream is over, abruptly                          |
 *
 * **Flow control is by credit:** each side may send a stream at most what the other has granted
 * (256 KB to start, topped up as it's read), so one big download can't starve the rest, and a
 * slow reader can't make the other side buffer without limit.
 */
import { concat, fromUtf8, readU32, u32, utf8 } from "./bytes.js";

export const FRAME = { OPEN: 1, DATA: 2, WINDOW: 3, FIN: 4, RESET: 5 } as const;
export const MAX_PAYLOAD = 64 * 1024;
export const WINDOW = 256 * 1024;

export type Frame = { type: number; stream: number; payload: Uint8Array };

export const encodeFrame = (
  type: number,
  stream: number,
  payload: Uint8Array = new Uint8Array(0)
): Uint8Array => concat(Uint8Array.of(type), u32(stream), payload);

export function decodeFrame(bytes: Uint8Array): Frame | null {
  if (bytes.byteLength < 5) return null;
  return { type: bytes[0]!, stream: readU32(bytes, 1), payload: bytes.subarray(5) };
}

export class StreamReset extends Error {
  constructor() {
    super("the stream was reset");
  }
}

export class MuxStream {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  private controller!: ReadableStreamDefaultController<Uint8Array>;
  private credit = WINDOW;
  private waiting: (() => void)[] = [];
  private received = 0;
  private acked = 0;
  private readDone = false;
  private writeDone = false;
  private broken = false;

  constructor(
    readonly id: number,
    readonly meta: unknown,
    private readonly mux: Mux
  ) {
    this.readable = new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          this.controller = controller;
        },
        pull: () => this.grant(),
        cancel: () => {
          this.readDone = true;
          this.reset();
        },
      },
      { highWaterMark: WINDOW, size: (chunk) => chunk.byteLength }
    );
    this.writable = new WritableStream<Uint8Array>({
      write: (chunk) => this.write(chunk),
      close: () => {
        if (this.broken) throw new StreamReset();
        this.mux.send(encodeFrame(FRAME.FIN, this.id));
        this.writeDone = true;
        this.forgetIfDone();
      },
      abort: () => this.reset(),
    });
  }

  /** End it abruptly, both ways. */
  reset(): void {
    if (this.broken) return;
    this.mux.send(encodeFrame(FRAME.RESET, this.id), true);
    this.fail(new StreamReset());
  }

  /** @internal The connection's frames for this stream. */
  take(frame: Frame): void {
    switch (frame.type) {
      case FRAME.DATA:
        if (this.readDone || this.broken) return;
        this.received += frame.payload.byteLength;
        // More than it was granted: the other side isn't keeping to the protocol.
        if (this.received - this.acked > WINDOW) return this.reset();
        this.controller.enqueue(frame.payload.slice());
        return;
      case FRAME.WINDOW:
        if (frame.payload.byteLength < 4) return;
        this.credit += readU32(frame.payload);
        this.wake();
        return;
      case FRAME.FIN:
        if (this.readDone) return;
        this.readDone = true;
        try {
          this.controller.close();
        } catch {
          // already closed or cancelled
        }
        this.forgetIfDone();
        return;
      case FRAME.RESET:
        this.fail(new StreamReset());
        return;
    }
  }

  /** @internal Ended without a word to the other side (the connection went). */
  fail(error: Error): void {
    if (this.broken) return;
    this.broken = true;
    try {
      this.controller.error(error);
    } catch {
      // already closed
    }
    this.wake();
    this.mux.forget(this.id);
  }

  private async write(chunk: Uint8Array): Promise<void> {
    let at = 0;
    while (at < chunk.byteLength) {
      if (this.broken) throw new StreamReset();
      if (this.credit === 0) {
        await new Promise<void>((resolve) => this.waiting.push(resolve));
        continue;
      }
      const length = Math.min(this.credit, MAX_PAYLOAD, chunk.byteLength - at);
      this.mux.send(encodeFrame(FRAME.DATA, this.id, chunk.subarray(at, at + length)));
      this.credit -= length;
      at += length;
    }
  }

  /** Give back what's been read, a quarter window at a time (or all, once all's read). */
  private grant(): void {
    if (this.broken || this.readDone) return;
    const queued = Math.max(0, WINDOW - (this.controller.desiredSize ?? WINDOW));
    const owed = this.received - queued - this.acked;
    if (owed > 0 && (owed >= WINDOW / 4 || queued === 0)) {
      this.acked += owed;
      this.mux.send(encodeFrame(FRAME.WINDOW, this.id, u32(owed)));
    }
  }

  private wake(): void {
    const waiting = this.waiting;
    this.waiting = [];
    for (const resolve of waiting) resolve();
  }

  private forgetIfDone(): void {
    if (this.readDone && this.writeDone) this.mux.forget(this.id);
  }
}

/**
 * One connection's streams. `send` puts a frame on the connection; `receive` takes one off it.
 * The initiator numbers its streams odd and the other side even, so both can open streams.
 */
export class Mux {
  private readonly streams = new Map<number, MuxStream>();
  private nextId: number;
  private closed = false;

  constructor(
    private readonly sendFrame: (frame: Uint8Array) => void,
    private readonly onStream?: (stream: MuxStream) => void,
    initiator = true
  ) {
    this.nextId = initiator ? 1 : 2;
  }

  get size(): number {
    return this.streams.size;
  }

  open(meta: unknown): MuxStream {
    if (this.closed) throw new StreamReset();
    const id = this.nextId;
    this.nextId += 2;
    const stream = new MuxStream(id, meta, this);
    this.streams.set(id, stream);
    this.send(encodeFrame(FRAME.OPEN, id, utf8(JSON.stringify(meta ?? null))));
    return stream;
  }

  receive(bytes: Uint8Array): void {
    const frame = decodeFrame(bytes);
    if (!frame || this.closed) return;
    if (frame.type === FRAME.OPEN) {
      if (this.streams.has(frame.stream) || !this.onStream)
        return this.send(encodeFrame(FRAME.RESET, frame.stream), true);
      let meta: unknown = null;
      try {
        meta = JSON.parse(fromUtf8(frame.payload));
      } catch {
        return this.send(encodeFrame(FRAME.RESET, frame.stream), true);
      }
      const stream = new MuxStream(frame.stream, meta, this);
      this.streams.set(frame.stream, stream);
      this.onStream(stream);
      return;
    }
    const stream = this.streams.get(frame.stream);
    if (stream) stream.take(frame);
    else if (frame.type === FRAME.DATA) this.send(encodeFrame(FRAME.RESET, frame.stream), true);
  }

  /** @internal */
  send(frame: Uint8Array, quiet = false): void {
    if (this.closed) {
      if (quiet) return;
      throw new StreamReset();
    }
    try {
      this.sendFrame(frame);
    } catch (error) {
      this.close();
      if (!quiet) throw error;
    }
  }

  /** @internal */
  forget(id: number): void {
    this.streams.delete(id);
  }

  /** The connection is gone: every stream ends. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const stream of [...this.streams.values()]) stream.fail(new StreamReset());
    this.streams.clear();
  }
}

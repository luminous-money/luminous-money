/**
 * The relay's STUN server (RFC 8489, binding requests only): it tells a phone or an endpoint the
 * address and port its packets come from, so WebRTC can try a direct path through both routers.
 * It answers binding requests and nothing else, keeps nothing, and limits each address.
 */
import { createSocket, type RemoteInfo, type Socket } from "node:dgram";
import { isIPv6 } from "node:net";

const MAGIC = 0x2112a442;
const BINDING_REQUEST = 0x0001;
const BINDING_SUCCESS = 0x0101;
const XOR_MAPPED_ADDRESS = 0x0020;
const SOFTWARE = 0x8022;

/** A binding request's transaction ID, or null for anything else. */
export function bindingRequest(packet: Buffer): Buffer | null {
  if (packet.length < 20 || (packet[0]! & 0xc0) !== 0) return null;
  if (packet.readUInt16BE(0) !== BINDING_REQUEST) return null;
  if (packet.readUInt32BE(4) !== MAGIC) return null;
  if (packet.readUInt16BE(2) + 20 !== packet.length) return null;
  return packet.subarray(8, 20);
}

/** The success response: the sender's address, XORed as the RFC says. */
export function bindingResponse(transaction: Buffer, address: string, port: number): Buffer {
  const v6 = isIPv6(address) && !address.startsWith("::ffff:");
  const plain = address.replace(/^::ffff:/, "");
  const xport = port ^ (MAGIC >>> 16);
  let addressBytes: Buffer;
  if (v6) {
    const parts = expand(plain);
    addressBytes = Buffer.alloc(16);
    parts.forEach((part, i) => addressBytes.writeUInt16BE(part, i * 2));
    const key = Buffer.concat([Buffer.alloc(4), transaction]);
    key.writeUInt32BE(MAGIC, 0);
    for (let i = 0; i < 16; i++) addressBytes[i]! ^= key[i]!;
  } else {
    addressBytes = Buffer.from(plain.split(".").map(Number));
    addressBytes.writeUInt32BE((addressBytes.readUInt32BE(0) ^ MAGIC) >>> 0, 0);
  }
  const value = Buffer.alloc(4 + addressBytes.length);
  value[1] = v6 ? 0x02 : 0x01;
  value.writeUInt16BE(xport, 2);
  addressBytes.copy(value, 4);
  const software = Buffer.from("luminous-relay");
  const attributes = Buffer.concat([
    attribute(XOR_MAPPED_ADDRESS, value),
    attribute(SOFTWARE, software),
  ]);
  const header = Buffer.alloc(20);
  header.writeUInt16BE(BINDING_SUCCESS, 0);
  header.writeUInt16BE(attributes.length, 2);
  header.writeUInt32BE(MAGIC, 4);
  transaction.copy(header, 8);
  return Buffer.concat([header, attributes]);
}

function attribute(type: number, value: Buffer): Buffer {
  const padded = Buffer.alloc(4 + Math.ceil(value.length / 4) * 4);
  padded.writeUInt16BE(type, 0);
  padded.writeUInt16BE(value.length, 2);
  value.copy(padded, 4);
  return padded;
}

function expand(address: string): number[] {
  const [head, tail] = address.split("::");
  const a = head ? head.split(":") : [];
  const b = tail !== undefined && tail ? tail.split(":") : [];
  const missing = 8 - a.length - b.length;
  return [...a, ...Array(tail !== undefined ? missing : 0).fill("0"), ...b].map((h) =>
    parseInt(h || "0", 16)
  );
}

export function serveStun(
  port: number,
  perSecond: number
): Promise<{ socket: Socket; close: () => void }> {
  const socket = createSocket({ type: "udp6", ipv6Only: false });
  const counts = new Map<string, number>();
  const reset = setInterval(() => counts.clear(), 1000);
  reset.unref();
  socket.on("message", (packet: Buffer, from: RemoteInfo) => {
    const transaction = bindingRequest(packet);
    if (!transaction) return;
    const seen = (counts.get(from.address) ?? 0) + 1;
    counts.set(from.address, seen);
    if (seen > perSecond) return;
    socket.send(bindingResponse(transaction, from.address, from.port), from.port, from.address);
  });
  return new Promise((resolve, reject) => {
    socket.once("error", reject);
    socket.bind(port, () =>
      resolve({
        socket,
        close: () => {
          clearInterval(reset);
          socket.close();
        },
      })
    );
  });
}

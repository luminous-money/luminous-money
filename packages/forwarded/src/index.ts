/**
 * Who a request came from, behind proxies (auth's limits on guessing, the relay's per address).
 *
 * Each proxy appends the address it was reached from to `X-Forwarded-For`, so the header reads
 * from the client on the left to the last proxy's client on the right, after whatever the client
 * sent itself. Only what a trusted proxy added can be believed. So, from the right (the peer
 * first, then each entry), the first address that isn't a trusted proxy's is the client's: one a
 * client can't forge, since anything it sent is further left.
 *
 * Behind nginx and the gateway, auth sees `<anything sent>, <client>, <Docker's gateway>` from
 * the gateway: the gateway and Docker's address are trusted (private networks), so the answer is
 * the client. The last entry alone is Docker's address, the same for everyone; the first is
 * whatever the client sent.
 */
import { BlockList, isIP, isIPv6 } from "node:net";

/** Loopback and the private networks, where a stack's gateway and a proxy on its machine are.
 * The gateway's own default (deploy/gateway/entrypoint.sh) is the same list. */
export const DEFAULT_TRUSTED_PROXIES = [
  "127.0.0.0/8",
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "::1/128",
  "fc00::/7",
];

/** A setting's comma-separated addresses and CIDRs. */
export function proxyList(text: string | undefined): string[] {
  return (text ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

/** An entry as an address: without a port, brackets, or IPv4's IPv6 form. */
function plain(entry: string): string {
  let address = entry.trim();
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(address);
  if (bracketed) address = bracketed[1]!;
  else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(address))
    address = address.slice(0, address.lastIndexOf(":"));
  return address.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "");
}

/** Whether an address is a trusted proxy's (one of `cidrs`: networks, or single addresses).
 * Anything that isn't an address isn't trusted. */
export function trusted(cidrs: string[]): (address: string) => boolean {
  const list = new BlockList();
  for (const cidr of cidrs) {
    const [network, bits] = cidr.split("/");
    const family = isIPv6(network!) ? "ipv6" : "ipv4";
    if (bits) list.addSubnet(network!, Number(bits), family);
    else list.addAddress(network!, family);
  }
  return (address) => {
    const ip = plain(address);
    const family = isIP(ip);
    return family !== 0 && list.check(ip, family === 6 ? "ipv6" : "ipv4");
  };
}

/**
 * The client's address: from the right of `X-Forwarded-For` and then `peer` (the connection's
 * own address, if known), the first that isn't a trusted proxy's. If every one is (a request from
 * the machine, or the home network), the leftmost. Empty if there's nothing to go by.
 */
export function clientAddress(
  forwardedFor: string | undefined,
  peer: string | undefined,
  isTrusted: (address: string) => boolean
): string {
  const chain = [...(forwardedFor ?? "").split(","), peer ?? ""].map(plain).filter(Boolean);
  for (let i = chain.length - 1; i >= 0; i--) if (!isTrusted(chain[i]!)) return chain[i]!;
  return chain[0] ?? "";
}

/** An address's group for limits: itself (IPv4), or its /64 (IPv6, where one home has many). */
export function addressGroup(address: string): string {
  const ip = plain(address);
  if (!isIPv6(ip)) return ip;
  const parts = ip.split("::");
  const head = parts[0]!.split(":").filter(Boolean);
  const tail = parts.length > 1 ? parts[1]!.split(":").filter(Boolean) : [];
  const full = [...head, ...Array(8 - head.length - tail.length).fill("0"), ...tail];
  // One spelling per network: 2001:DB8:0:0 and 2001:db8:: are the same /64.
  const hextets = full.slice(0, 4).map((part) => parseInt(part, 16).toString(16));
  return `${hextets.join(":")}::/64`;
}

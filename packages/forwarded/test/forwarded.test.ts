import { describe, expect, it } from "vitest";

import {
  addressGroup,
  clientAddress,
  DEFAULT_TRUSTED_PROXIES,
  proxyList,
  trusted,
} from "../src/index.js";

const isTrusted = trusted(DEFAULT_TRUSTED_PROXIES);

describe("the client's address", () => {
  it("behind nginx and the gateway, is the one nginx saw, whatever the client sent", () => {
    // What auth gets on Emmer: nginx appends the client, the gateway appends Docker's address,
    // and auth's peer is the gateway's container.
    expect(clientAddress("6.6.6.6, 203.0.113.9, 172.18.0.1", "172.18.0.5", isTrusted)).toBe(
      "203.0.113.9"
    );
  });

  it("straight from the client, is the peer, and anything it sent is ignored", () => {
    expect(clientAddress("6.6.6.6", "203.0.113.9", isTrusted)).toBe("203.0.113.9");
    expect(clientAddress(undefined, "203.0.113.9", isTrusted)).toBe("203.0.113.9");
  });

  it("from the home network or the machine itself, is the leftmost", () => {
    expect(clientAddress("192.168.4.4, 172.18.0.1", "172.18.0.5", isTrusted)).toBe("192.168.4.4");
    expect(clientAddress(undefined, "127.0.0.1", isTrusted)).toBe("127.0.0.1");
  });

  it("reads ports, brackets and IPv4 written as IPv6", () => {
    expect(clientAddress("203.0.113.9:5123, 10.0.0.2", "::ffff:10.0.0.3", isTrusted)).toBe(
      "203.0.113.9"
    );
    expect(clientAddress("[2001:db8::7]:443", "::1", isTrusted)).toBe("2001:db8::7");
  });

  it("is empty with nothing to go by", () => {
    expect(clientAddress(undefined, undefined, isTrusted)).toBe("");
    expect(clientAddress(" , ", "", isTrusted)).toBe("");
  });

  it("trusts only what's listed, and never something that isn't an address", () => {
    const only = trusted(proxyList(" 198.51.100.7 , 10.1.0.0/16"));
    expect(only("198.51.100.7")).toBe(true);
    expect(only("10.1.200.3")).toBe(true);
    expect(only("10.2.0.1")).toBe(false);
    expect(only("unknown")).toBe(false);
    expect(clientAddress("203.0.113.9, 10.2.0.1", "198.51.100.7", only)).toBe("10.2.0.1");
  });
});

describe("an address's group", () => {
  it("is the address for IPv4, and the /64 for IPv6, however it's written", () => {
    expect(addressGroup("203.0.113.9")).toBe("203.0.113.9");
    expect(addressGroup("::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(addressGroup("2001:db8:0:5::1")).toBe("2001:db8:0:5::/64");
    expect(addressGroup("2001:0DB8:0000:0005:abcd::2")).toBe("2001:db8:0:5::/64");
    expect(addressGroup("2001:db8::")).toBe("2001:db8:0:0::/64");
  });
});

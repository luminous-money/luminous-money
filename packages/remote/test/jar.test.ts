import { describe, expect, it } from "vitest";

import { CookieJar } from "../src/index.js";

describe("the cookie jar", () => {
  it("sends each cookie only where its path says, longest path first", () => {
    const jar = new CookieJar();
    const now = 1_000_000;
    jar.store(
      [
        "__Host-lm_access=a1; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=600",
        "__Secure-lm_refresh=r1; Path=/api/auth/v1/token; HttpOnly; Secure; SameSite=Strict",
      ],
      "/api/auth/v1/login",
      now
    );
    expect(jar.header("/api/ledger/v1/books", now)).toBe("__Host-lm_access=a1");
    expect(jar.header("/api/auth/v1/token", now)).toBe(
      "__Secure-lm_refresh=r1; __Host-lm_access=a1"
    );
    expect(jar.header("/api/auth/v1/tokens", now)).toBe("__Host-lm_access=a1");
    expect(jar.header("/api/auth/v1/token?x=1", now)).toContain("lm_refresh");
  });

  it("replaces a cookie set again, and forgets one that's expired or deleted", () => {
    const jar = new CookieJar();
    const now = 1_000_000;
    jar.store(["a=1; Path=/; Max-Age=60"], "/", now);
    jar.store(["a=2; Path=/; Max-Age=60"], "/", now);
    expect(jar.header("/", now)).toBe("a=2");
    expect(jar.header("/", now + 61_000)).toBeUndefined();
    jar.store(["a=3; Path=/"], "/", now);
    jar.store(["a=; Path=/; Max-Age=0"], "/", now);
    expect(jar.header("/", now)).toBeUndefined();
    jar.store(["b=1; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT"], "/", now);
    expect(jar.header("/", now)).toBeUndefined();
  });

  it("takes the request's directory as a cookie's path when it names none", () => {
    const jar = new CookieJar();
    jar.store(["c=1"], "/api/auth/v1/login");
    expect(jar.header("/api/auth/v1/me")).toBe("c=1");
    expect(jar.header("/api/app/v1/books")).toBeUndefined();
  });

  it("keeps across a restart (as JSON)", () => {
    const jar = new CookieJar();
    jar.store(["a=1; Path=/"], "/");
    const again = new CookieJar(JSON.parse(JSON.stringify(jar)));
    expect(again.header("/")).toBe("a=1");
  });
});

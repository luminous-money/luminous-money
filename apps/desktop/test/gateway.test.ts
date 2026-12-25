import { readFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import yaml from "js-yaml";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { compile, startGateway, type RoutesFile } from "../src/gateway.js";
import { SERVICES } from "../src/services.js";

const REPO = join(import.meta.dirname, "../../..");
const released = () =>
  yaml.load(readFileSync(join(REPO, "deploy/gateway/routes.yml"), "utf8")) as RoutesFile;

const listen = (server: Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port))
  );

describe("the gateway's routes", () => {
  it("are the released routes.yml's, every one understood and at a service the desktop runs", () => {
    const ports = Object.fromEntries(SERVICES.map((service, i) => [service.name, 41000 + i]));
    const routes = compile(released(), ports);
    expect(routes.map((route) => route.name).sort()).toEqual(
      Object.keys(released().http.routers).sort()
    );
    // The longest rule first: /api/health before nothing broader, `/` last but one.
    expect(routes.at(-1)!.matches("/")).toBe(true);
  });

  it("refuse what the desktop can't do, rather than passing it over", () => {
    const file = (patch: object): RoutesFile => {
      const routes = released();
      Object.assign(routes.http, patch);
      return routes;
    };
    const ports = Object.fromEntries(SERVICES.map((service) => [service.name, 1]));
    expect(() => compile(released(), { auth: 1 })).toThrow(/doesn't run/);
    expect(() =>
      compile(file({ routers: { x: { rule: "Host(`a`)", service: "app" } } }), ports)
    ).toThrow(/rule the desktop can't read/);
    expect(() =>
      compile(
        file({
          routers: { x: { rule: "Path(`/x`)", service: "app", middlewares: ["slow"] } },
          middlewares: { slow: { rateLimit: { average: 1 } } },
        }),
        ports
      )
    ).toThrow(/rateLimit/);
    expect(() =>
      compile(
        file({
          routers: { x: { rule: "Path(`/x`)", service: "app", middlewares: ["h"] } },
          middlewares: { h: { headers: { customResponseHeaders: { a: "b" } } } },
        }),
        ports
      )
    ).toThrow(/customResponseHeaders/);
  });
});

describe("the gateway", () => {
  // Every service is this echo, which also plays auth's verify: "Bearer good" is someone.
  const verified: IncomingHttpHeaders[] = [];
  const echo = createServer((req, res) => {
    if (req.url!.startsWith("/api/auth/v1/verify")) {
      verified.push(req.headers);
      if (req.headers.authorization !== "Bearer good") {
        res.writeHead(401, { "content-type": "application/json", "www-authenticate": "Bearer" });
        return res.end('{"detail":"log in"}');
      }
      res.writeHead(200, { "x-user-id": "u1", "x-user-email": "a%40b", "x-acting-via": "app" });
      return res.end();
    }
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json", "x-frame-options": "SAMEORIGIN" });
      res.end(JSON.stringify({ method: req.method, url: req.url, headers: req.headers, body }));
    });
  });
  let gateway: Server;
  let down: Server;
  let base = "";

  beforeAll(async () => {
    const port = await listen(echo);
    const ports = Object.fromEntries(SERVICES.map((service) => [service.name, port]));
    // A port nothing listens on: app, gone.
    const closed = createServer();
    const free = await listen(closed);
    closed.close();
    gateway = await startGateway(released(), ports, 0);
    base = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
    down = await startGateway(released(), { ...ports, app: free }, 0);
  });
  afterAll(() => {
    gateway.close();
    down.close();
    echo.close();
  });

  const get = (path: string, headers: Record<string, string> = {}, init: RequestInit = {}) =>
    fetch(`${base}${path}`, { headers, redirect: "manual", ...init });

  it("asks auth first, and passes on only who auth says, whatever the client sent", async () => {
    const response = await get("/api/ledger/v1/books?x=1", {
      authorization: "Bearer good",
      "x-user-id": "someone-else",
      "x-user-name": "someone else",
    });
    const seen = (await response.json()) as { url: string; headers: IncomingHttpHeaders };
    expect(seen.url).toBe("/api/ledger/v1/books?x=1");
    expect(seen.headers["x-user-id"]).toBe("u1");
    expect(seen.headers["x-user-email"]).toBe("a%40b");
    // Not in auth's answer: gone, not the client's.
    expect(seen.headers["x-user-name"]).toBeUndefined();
    expect(seen.headers["x-forwarded-for"]).toBe("127.0.0.1");
    expect(verified.at(-1)!["x-forwarded-uri"]).toBe("/api/ledger/v1/books?x=1");
    expect(verified.at(-1)!["x-forwarded-method"]).toBe("GET");
  });

  it("answers with auth's refusal as auth gave it", async () => {
    const response = await get("/api/mcp/v1");
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe("Bearer");
    expect(await response.json()).toEqual({ detail: "log in" });
    expect(response.headers.get("x-frame-options")).toBe("DENY");
  });

  it("passes a write's body, and leaves auth's own routes to auth", async () => {
    const response = await get(
      "/api/auth/v1/login",
      { "content-type": "application/json" },
      { method: "POST", body: '{"a":1}' }
    );
    const seen = (await response.json()) as { method: string; body: string };
    expect(seen).toMatchObject({ method: "POST", body: '{"a":1}' });
  });

  it("sets the security headers over the service's, the PWA's policy on its pages only", async () => {
    const ui = await get("/ui/");
    expect(ui.headers.get("x-frame-options")).toBe("DENY");
    expect(ui.headers.get("x-content-type-options")).toBe("nosniff");
    expect(ui.headers.get("referrer-policy")).toBe("same-origin");
    expect(ui.headers.get("content-security-policy")).toMatch(/^default-src 'self'; /);
    expect(ui.headers.get("strict-transport-security")).toBeNull();
    const api = await get("/api/health");
    expect(api.headers.get("content-security-policy")).toBeNull();
    // HTTPS by a trusted proxy's word (remote access): HSTS.
    const https = await get("/ui/", { "x-forwarded-proto": "https" });
    expect(https.headers.get("strict-transport-security")).toBe("max-age=31536000");
  });

  it("sends / to the PWA, says 404 for no route, and 502 for a service that isn't there", async () => {
    const root = await get("/");
    expect(root.status).toBe(302);
    expect(root.headers.get("location")).toBe("/ui/"); // a path, as Traefik sends it
    expect((await get("/elsewhere")).status).toBe(404);
    const port = (down.address() as AddressInfo).port;
    const gone = await fetch(`http://127.0.0.1:${port}/ui/`);
    expect(gone.status).toBe(502);
  });
});

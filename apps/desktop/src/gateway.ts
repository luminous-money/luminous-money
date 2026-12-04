/**
 * The gateway, in the host: what a server's Traefik does with deploy/gateway/routes.yml, done in
 * Node, from that same file (staged as JSON, stage/gateway/routes.json), so the routes, the
 * session check, the security headers and the PWA's policy are the server's. Plain HTTP on the
 * kept port, on this computer's loopback only.
 *
 * Only what routes.yml uses: `Path` and `PathPrefix` rules, the longest rule first (Traefik's
 * default priority); `forwardAuth`, `headers` (the options it sets) and `redirectRegex`
 * middlewares; one server per service. Anything else in the file stops it at start, so a route
 * added for the server can't be passed over here unnoticed (the desktop's tests read routes.yml).
 * How it forwards follows Traefik's: the entry point's X-Forwarded-* (everyone is trusted: only
 * this computer reaches it), forwardAuth's request and the response headers it copies (replacing
 * anything the client sent), X-Forwarded-For appended by the proxy, 404 for no route, and 502 for
 * a service that doesn't answer.
 */
import { createWriteStream, type WriteStream } from "node:fs";
import {
  Agent,
  createServer,
  request,
  STATUS_CODES,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
  type ServerResponse,
} from "node:http";
import { hostname } from "node:os";

import type { Ports } from "./services.js";

type Router = { rule: string; service: string; middlewares?: string[] };
type ForwardAuth = {
  address: string;
  trustForwardHeader?: boolean;
  authResponseHeaders?: string[];
};
type Headers = {
  stsSeconds?: number;
  sslProxyHeaders?: Record<string, string>;
  contentTypeNosniff?: boolean;
  frameDeny?: boolean;
  referrerPolicy?: string;
  contentSecurityPolicy?: string;
};
type RedirectRegex = { regex: string; replacement: string; permanent?: boolean };
type Middleware = { forwardAuth?: ForwardAuth; headers?: Headers; redirectRegex?: RedirectRegex };

/** routes.yml, as parsed. */
export type RoutesFile = {
  http: {
    routers: Record<string, Router>;
    middlewares: Record<string, Middleware>;
    services: Record<string, { loadBalancer: { servers: { url: string }[] } }>;
  };
};

type Step =
  | { kind: "headers"; headers: (req: IncomingMessage) => Record<string, string> }
  | { kind: "auth"; address: URL; trust: boolean; copy: string[] }
  | { kind: "redirect"; regex: RegExp; replacement: string; permanent: boolean };

type Route = { name: string; matches: (path: string) => boolean; target: URL; steps: Step[] };

const HEADER_OPTIONS = new Set([
  "stsSeconds",
  "sslProxyHeaders",
  "contentTypeNosniff",
  "frameDeny",
  "referrerPolicy",
  "contentSecurityPolicy",
]);

/** A service's `http://<name>:<port>`, pointed at that service's local port. */
function local(url: string, ports: Ports): URL {
  const parsed = new URL(url);
  const port = ports[parsed.hostname];
  if (!port) throw new Error(`routes.yml names ${url}, which the desktop doesn't run`);
  return new URL(`http://127.0.0.1:${port}${parsed.pathname === "/" ? "" : parsed.pathname}`);
}

function headersStep(name: string, options: Headers): Step {
  for (const option of Object.keys(options))
    if (!HEADER_OPTIONS.has(option))
      throw new Error(`routes.yml's ${name} sets headers' ${option}, which the desktop can't`);
  return {
    kind: "headers",
    headers: (req) => {
      const set: Record<string, string> = {};
      const ssl = Object.entries(options.sslProxyHeaders ?? {}).some(
        ([header, value]) => req.headers[header.toLowerCase()] === value
      );
      // In lower case, as Node keeps a response's: each replaces the service's own.
      if (options.stsSeconds && ssl)
        set["strict-transport-security"] = `max-age=${options.stsSeconds}`;
      if (options.contentTypeNosniff) set["x-content-type-options"] = "nosniff";
      if (options.frameDeny) set["x-frame-options"] = "DENY";
      if (options.referrerPolicy) set["referrer-policy"] = options.referrerPolicy;
      if (options.contentSecurityPolicy)
        set["content-security-policy"] = options.contentSecurityPolicy.trim();
      return set;
    },
  };
}

function middlewareStep(name: string, middleware: Middleware | undefined, ports: Ports): Step {
  if (!middleware) throw new Error(`routes.yml has no middleware ${name}`);
  const kinds = Object.keys(middleware);
  if (kinds.length !== 1) throw new Error(`routes.yml's ${name} isn't one middleware`);
  if (middleware.headers) return headersStep(name, middleware.headers);
  if (middleware.forwardAuth) {
    const { address, trustForwardHeader, authResponseHeaders, ...rest } = middleware.forwardAuth;
    if (Object.keys(rest).length > 0)
      throw new Error(`routes.yml's ${name} sets forwardAuth's ${Object.keys(rest).join(", ")}`);
    return {
      kind: "auth",
      address: local(address, ports),
      trust: !!trustForwardHeader,
      copy: authResponseHeaders ?? [],
    };
  }
  if (middleware.redirectRegex) {
    const { regex, replacement, permanent } = middleware.redirectRegex;
    return { kind: "redirect", regex: new RegExp(regex), replacement, permanent: !!permanent };
  }
  throw new Error(`routes.yml's ${name} is a ${kinds[0]}, which the desktop can't run`);
}

function matcher(name: string, rule: string): (path: string) => boolean {
  const match = /^(Path|PathPrefix)\(`([^`]+)`\)$/.exec(rule.trim());
  if (!match) throw new Error(`routes.yml's ${name} has a rule the desktop can't read: ${rule}`);
  const [, kind, value] = match;
  return kind === "Path" ? (path) => path === value : (path) => path.startsWith(value!);
}

/** routes.yml's routers, each with its service's local address and its steps, longest rule first. */
export function compile(file: RoutesFile, ports: Ports): Route[] {
  const { routers, middlewares, services } = file.http;
  return Object.entries(routers)
    .sort(([, a], [, b]) => b.rule.length - a.rule.length)
    .map(([name, router]) => {
      const servers = services[router.service]?.loadBalancer?.servers ?? [];
      if (servers.length !== 1)
        throw new Error(`routes.yml's ${name} goes to ${router.service}, which isn't one server`);
      return {
        name,
        matches: matcher(name, router.rule),
        target: local(servers[0]!.url, ports),
        steps: (router.middlewares ?? []).map((m) => middlewareStep(m, middlewares[m], ports)),
      };
    });
}

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

function withoutHops(headers: IncomingHttpHeaders): OutgoingHttpHeaders {
  const kept: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers))
    if (value !== undefined && !HOP_BY_HOP.has(name)) kept[name] = value;
  return kept;
}

const peer = (req: IncomingMessage) => (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");

/** The entry point's X-Forwarded-*, as Traefik's sets those a trusted client didn't. */
function entryHeaders(req: IncomingMessage, port: number): void {
  const h = req.headers;
  h["x-forwarded-proto"] ??= "http";
  h["x-forwarded-host"] ??= h.host ?? "";
  h["x-forwarded-port"] ??= h.host?.match(/:(\d+)$/)?.[1] ?? String(port);
  h["x-forwarded-server"] ??= hostname();
  h["x-real-ip"] ??= peer(req);
}

/** X-Forwarded-For with this hop's client added, as Traefik's proxy and forwardAuth add it. */
const forwardedFor = (req: IncomingMessage) => {
  const prior = req.headers["x-forwarded-for"];
  return prior ? `${prior}, ${peer(req)}` : peer(req);
};

const agent = new Agent({ keepAlive: true });

/** forwardAuth: the request's headers to auth's verify, without its body. Its answer, read. */
function verify(
  step: Extract<Step, { kind: "auth" }>,
  req: IncomingMessage
): Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }> {
  const headers = withoutHops(req.headers);
  // Its own Host (auth's address), as a request of its own.
  delete headers["content-length"];
  delete headers.host;
  headers["x-forwarded-for"] = forwardedFor(req);
  const trusted = (name: string) => (step.trust ? req.headers[name] : undefined);
  headers["x-forwarded-method"] = trusted("x-forwarded-method") ?? req.method;
  headers["x-forwarded-proto"] = trusted("x-forwarded-proto") ?? "http";
  headers["x-forwarded-host"] = trusted("x-forwarded-host") ?? req.headers.host;
  headers["x-forwarded-uri"] = trusted("x-forwarded-uri") ?? req.url;
  return new Promise((resolve, reject) => {
    const asked = request(step.address, { method: "GET", headers, agent }, (answer) => {
      const chunks: Buffer[] = [];
      answer.on("data", (chunk: Buffer) => chunks.push(chunk));
      answer.on("end", () =>
        resolve({
          status: answer.statusCode ?? 502,
          headers: answer.headers,
          body: Buffer.concat(chunks),
        })
      );
      answer.on("error", reject);
    });
    asked.on("error", reject);
    asked.end();
  });
}

/** Run the gateway on `port` (127.0.0.1) with `file`'s routes; its access log to `log`. */
export function startGateway(
  file: RoutesFile,
  ports: Ports,
  port: number,
  log: WriteStream | NodeJS.WritableStream = createWriteStream("/dev/null")
): Promise<Server> {
  const routes = compile(file, ports);

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const began = Date.now();
    const path = (req.url ?? "/").split("?")[0]!;
    const route = routes.find((candidate) => candidate.matches(path));
    res.on("finish", () =>
      log.write(
        `${peer(req)} "${req.method} ${req.url}" ${res.statusCode} ${route?.name ?? "-"} ${Date.now() - began}ms\n`
      )
    );
    const added: Record<string, string> = {};
    const send = (status: number, headers: OutgoingHttpHeaders, body: string | Buffer) => {
      const length = Buffer.byteLength(body);
      res.writeHead(status, { ...headers, ...added, "content-length": length });
      res.end(body);
    };
    if (!route)
      return send(
        404,
        { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" },
        "404 page not found\n"
      );
    entryHeaders(req, port);

    for (const step of route.steps) {
      if (step.kind === "headers") Object.assign(added, step.headers(req));
      else if (step.kind === "redirect") {
        const url = `${req.headers["x-forwarded-proto"]}://${req.headers.host}${req.url}`;
        if (!step.regex.test(url)) continue;
        const to = url.replace(step.regex, step.replacement.replace(/\$\{(\d+)\}/g, "$$$1"));
        const status = step.permanent
          ? req.method === "GET"
            ? 301
            : 308
          : req.method === "GET"
            ? 302
            : 307;
        return send(status, { location: to }, STATUS_CODES[status]!);
      } else {
        let answer;
        try {
          answer = await verify(step, req);
        } catch {
          return send(
            500,
            { "content-type": "text/plain; charset=utf-8" },
            "Internal Server Error"
          );
        }
        if (answer.status < 200 || answer.status >= 300) {
          const headers = withoutHops(answer.headers);
          delete headers["content-length"];
          return send(answer.status, headers, answer.body);
        }
        // Replacing whatever the client sent: only what auth answered is passed on.
        for (const name of step.copy) {
          const key = name.toLowerCase();
          delete req.headers[key];
          if (answer.headers[key] !== undefined) req.headers[key] = answer.headers[key];
        }
      }
    }

    const headers = withoutHops(req.headers);
    headers["x-forwarded-for"] = forwardedFor(req);
    const upstream = request(
      route.target,
      { method: req.method, path: req.url, headers, agent },
      (answer) => {
        res.writeHead(answer.statusCode ?? 502, { ...withoutHops(answer.headers), ...added });
        // At once: a stream (Lu's chats) starts with its headers.
        res.flushHeaders();
        answer.pipe(res);
      }
    );
    upstream.on("error", () => {
      if (res.headersSent) res.destroy();
      else send(502, { "content-type": "text/plain; charset=utf-8" }, "Bad Gateway");
    });
    res.on("close", () => {
      if (!res.writableFinished) upstream.destroy();
    });
    req.pipe(upstream);
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      console.error(`the gateway: ${error}`);
      if (!res.headersSent) res.writeHead(500).end();
      else res.destroy();
    });
  });
  // Lu's chats stream for as long as they take.
  server.requestTimeout = 0;
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

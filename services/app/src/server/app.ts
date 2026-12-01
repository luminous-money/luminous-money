/**
 * The app service's HTTP surface: the PWA under /ui and the app API under /api/app/v1. Traefik
 * routes both prefixes here without stripping them.
 */
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

import { health } from "@luminous-money/db";

import { createApi, type SimplefinServices } from "./api.js";
import type { AppDb } from "./db.js";
import type { Categorizer } from "./categorize/types.js";
import type { LedgerPort } from "./ledger.js";
import type { AiPort } from "./ai.js";
import type { ShopsPort } from "./shops.js";
import { stackHealth, type Peers } from "./health.js";
import { UPLOAD_LIMIT } from "./images.js";
import type { System } from "./system.js";
import type { LuPort } from "./lu.js";

export function createApp(
  webRoot: string,
  services: {
    db: AppDb;
    ledgerFor: (userId: string) => LedgerPort;
    categorizers?: Categorizer[];
    simplefin?: SimplefinServices;
    aiFor?: (userId: string) => AiPort;
    /** The shops service as the user (Amazon orders): its login notifications. */
    shopsFor?: (userId: string) => ShopsPort;
    /** The other services, for the stack's public health (`/api/health`). */
    peers?: Peers;
    /** The system page's facts and its admins. */
    system?: { facts: System; admins: Set<string> };
    /** Lu, the in-app assistant: told what happens, for its routines. */
    lu?: LuPort;
  }
) {
  const app = new Hono();

  // Its own health (not routed outside), and the stack's (public, for uptime monitors).
  app.get("/health", (c) => c.json(health("app", services.db.db)));
  const { peers } = services;
  if (peers)
    app.get("/api/health", async (c) => {
      const stack = await stackHealth(peers);
      c.header("Cache-Control", "no-store");
      return c.json(stack, stack.status === "down" ? 503 : 200);
    });

  // A body is at most an upload (a receipt, an attachment, a bank's CSV, another system's
  // history: 25 MB) and its form's fields; nothing reads more (scale readiness, S4).
  app.use(
    "/api/*",
    bodyLimit({
      maxSize: UPLOAD_LIMIT + 1024 * 1024,
      onError: (c) => c.json({ detail: "a request is at most 25 MB" }, 413),
    })
  );
  app.route("/", createApi(services));

  app.get("/ui", (c) => c.redirect("/ui/"));
  // A share to the installed app is the service worker's (public/share-target.js); one that
  // reaches here (no service worker yet) opens Capture receipt, which says the file didn't arrive.
  app.post("/ui/share-receipt", (c) => c.redirect("/ui/receipt?shared=1", 303));

  // Content-hashed build assets never change; everything else (index.html, the service worker,
  // the manifest) must be revalidated so a new release is picked up.
  app.use("/ui/*", async (c, next) => {
    await next();
    const immutable = c.req.path.startsWith("/ui/assets/");
    c.header("Cache-Control", immutable ? "public, max-age=31536000, immutable" : "no-cache");
  });

  app.use(
    "/ui/*",
    serveStatic({ root: webRoot, rewriteRequestPath: (path) => path.replace(/^\/ui/, "") })
  );

  // Client-side routes: any other page under /ui gets the app shell. Missing assets stay 404s.
  app.get("/ui/*", async (c, next) => {
    if (/\.[a-z0-9]+$/i.test(c.req.path)) return c.notFound();
    return serveStatic({ root: webRoot, path: "index.html" })(c, next);
  });

  return app;
}

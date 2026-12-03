/**
 * The endpoint's control API, on a Unix socket in its data folder (the user's alone): the
 * desktop's Settings and a server's `luminous-money remote …` commands both use it, so neither
 * repeats the other's logic. Status, pairing, devices (edits versioned), a new identity, and
 * reconnecting.
 */
import { createAdaptorServer } from "@hono/node-server";
import { Hono } from "hono";
import { chmodSync, existsSync, rmSync } from "node:fs";

import QRCode from "qrcode";

import { StaleDevice, UnknownDevice, type Devices } from "./devices.js";
import type { Pairing, PairingView } from "./pairing.js";

export interface Endpoint {
  status: () => unknown;
  devices: Devices;
  pairing: Pairing;
  newIdentity: () => Promise<void>;
  reconnect: () => void;
  /** Close the direct channels (phones carry on through the relay). */
  closeDirect: () => void;
}

export function controlApp(endpoint: Endpoint): Hono {
  const app = new Hono();
  const body = async (c: { req: { json: () => Promise<unknown> } }) =>
    ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;

  app.onError((error, c) => {
    if (error instanceof StaleDevice) return c.json({ detail: error.message }, 409);
    if (error instanceof UnknownDevice) return c.json({ detail: error.message }, 404);
    return c.json({ detail: error instanceof Error ? error.message : String(error) }, 503);
  });

  app.get("/status", (c) => c.json(endpoint.status() as object));

  // With its link as a QR code (an SVG) while it waits, for the desktop's Settings to show.
  const withCode = async (view: PairingView) => ({
    ...view,
    qr: view.link ? await QRCode.toString(view.link, { type: "svg", margin: 1 }) : null,
  });
  app.post("/pairing", async (c) => c.json(await withCode(await endpoint.pairing.start())));
  app.get("/pairing", async (c) => {
    const view = endpoint.pairing.view();
    return view ? c.json(await withCode(view)) : c.json({ detail: "no pairing" }, 404);
  });
  app.delete("/pairing", (c) => {
    endpoint.pairing.cancel();
    return c.body(null, 204);
  });

  app.get("/devices", (c) => c.json(endpoint.devices.list()));
  app.patch("/devices/:id", async (c) => {
    const { name, updated_at } = await body(c);
    const trimmed = String(name ?? "").trim();
    if (!trimmed || trimmed.length > 80)
      return c.json({ detail: "a name, 80 characters at most" }, 422);
    return c.json(endpoint.devices.rename(c.req.param("id"), trimmed, String(updated_at ?? "")));
  });
  app.delete("/devices/:id", async (c) => {
    const { updated_at } = await body(c);
    endpoint.devices.remove(
      c.req.param("id"),
      updated_at === undefined ? undefined : String(updated_at)
    );
    return c.body(null, 204);
  });
  app.delete("/devices", (c) => {
    endpoint.devices.removeAll();
    return c.body(null, 204);
  });

  app.post("/identity", async (c) => {
    await endpoint.newIdentity();
    return c.json(endpoint.status() as object);
  });
  app.delete("/direct", (c) => {
    endpoint.closeDirect();
    return c.body(null, 204);
  });
  app.post("/reconnect", (c) => {
    endpoint.reconnect();
    return c.body(null, 204);
  });
  return app;
}

/** Serve the control API on its socket (mode 600). Returns the closer. */
export async function serveControl(socket: string, app: Hono): Promise<() => void> {
  if (existsSync(socket)) rmSync(socket);
  const server = createAdaptorServer({ fetch: app.fetch });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socket, () => resolve());
  });
  chmodSync(socket, 0o600);
  return () => server.close();
}

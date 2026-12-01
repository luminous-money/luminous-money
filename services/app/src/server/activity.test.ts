import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { actorName, parseVia } from "../shared/attribution.js";
import { actingVia, viaHeader } from "./acting.js";
import { changeOf } from "./activity.js";
import { createApi } from "./api.js";
import { AppDb } from "./db.js";
import { FakeLedger } from "./testing.js";

function setup() {
  const db = new AppDb(join(mkdtempSync(join(tmpdir(), "app-")), "app.sqlite"));
  const ledger = new FakeLedger();
  ledger.addBook("b");
  const app = createApi({ db, ledgerFor: () => ledger });
  const as = (via?: string) => ({
    "x-user-id": "u1",
    "x-user-name": "Kael",
    "x-user-email": "kael%40example.com",
    ...(via ? { "x-acting-via": via } : {}),
    "content-type": "application/json",
  });
  return { db, ledger, app, as };
}

describe("attribution", () => {
  it("records who changed the book's settings, and through what", async () => {
    const { db, app, as } = setup();
    db.setTimeZone("b", "America/Chicago", "u1");
    const settings = (await (
      await app.request("/api/app/v1/books/b/settings", { headers: as() })
    ).json()) as { updated_at: string };
    const changed = await app.request("/api/app/v1/books/b/settings", {
      method: "PATCH",
      headers: as("lu;chat=c1"),
      body: JSON.stringify({ week_start: 0, updated_at: settings.updated_at }),
    });
    expect(changed.status).toBe(200);

    const activity = (await (
      await app.request("/api/app/v1/books/b/activity?kind=settings", { headers: as() })
    ).json()) as { op: string; name: string; via: string }[];
    expect(activity).toMatchObject([{ op: "changed", name: "Kael", via: "lu;chat=c1" }]);
    expect(actorName(parseVia(activity[0]!.via), activity[0]!.name)).toBe("Lu for Kael");
  });

  it("names who added and changed a transaction, from the ledger's history", async () => {
    const { ledger, app, as } = setup();
    // The profile is remembered from the request's headers.
    await app.request("/api/app/v1/books/b/activity?kind=settings", { headers: as() });
    ledger.histories.set("t1", [
      { seq: 1, op: "put", at: "2026-11-01T00:00:00Z", user_id: "u1", via: "app" },
      { seq: 2, op: "put", at: "2026-11-02T00:00:00Z", user_id: "u1", via: "mcp;name=Claude" },
    ]);
    const history = await (
      await app.request("/api/app/v1/books/b/transactions/t1/history", { headers: as() })
    ).json();
    expect(history).toEqual([
      { op: "added", at: "2026-11-01T00:00:00Z", user_id: "u1", name: "Kael", via: "app" },
      {
        op: "changed",
        at: "2026-11-02T00:00:00Z",
        user_id: "u1",
        name: "Kael",
        via: "mcp;name=Claude",
      },
    ]);
  });

  it("knows which paths change what app keeps", () => {
    const at = (path: string) => `/api/app/v1/books/b/${path}`;
    expect(changeOf("POST", at("rules"))).toEqual({ kind: "rule", item: null, op: "added" });
    expect(changeOf("PATCH", at("rules/r1"))).toEqual({ kind: "rule", item: "r1", op: "changed" });
    expect(changeOf("DELETE", at("loans/l1"))).toEqual({ kind: "loan", item: "l1", op: "deleted" });
    expect(changeOf("POST", at("loans/l1/extra"))).toEqual({
      kind: "loan",
      item: "l1",
      op: "changed",
    });
    expect(changeOf("PUT", at("profiles/Assets%3ABank"))).toEqual({
      kind: "profiles",
      item: "Assets:Bank",
      op: "changed",
    });
    // Actions on the ledger, which records them itself.
    expect(changeOf("POST", at("rules/r1/apply"))).toBeNull();
    expect(changeOf("POST", at("schedules/run"))).toBeNull();
    expect(changeOf("POST", at("loans/read"))).toBeNull();
    expect(changeOf("GET", at("rules/r1"))).toBeNull();
  });

  it("passes the request's via on to the ledger, and nothing outside a request", () => {
    expect(viaHeader()).toEqual({});
    expect(actingVia("lu;chat=c1", () => viaHeader())).toEqual({ "X-Acting-Via": "lu;chat=c1" });
  });

  it("reads every kind of via", () => {
    expect(parseVia("mcp;client=abc;name=Claude%20Code")).toEqual({
      kind: "mcp",
      client: "abc",
      name: "Claude Code",
    });
    expect(actorName(parseVia("token;name=backups"), "Kael")).toBe("Kael's backups token");
    expect(actorName(parseVia("app"), "Kael")).toBe("Kael");
    expect(actorName(null, null)).toBe("someone");
  });
});

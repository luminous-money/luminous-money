import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import { bookCovers, coversNotification } from "./covers.js";
import { AppDb } from "./db.js";
import { FakeLedger } from "./testing.js";

const day = (ago: number) => new Date(Date.now() - ago * 864e5).toISOString().slice(0, 10);
const usd = (number: string) => ({ number, currency: "USD" });
const cover = (fund: string, date: string, unallocated = "80.00") => ({
  fund,
  date,
  short: usd("80.00"),
  unallocated: usd(unallocated),
  moves: [],
});

describe("covers", () => {
  let path: string;
  let db: AppDb;
  let ledger: FakeLedger;
  const waiting = async () =>
    (await bookCovers(ledger, db, "b")).filter((c) => c.unconfirmed).map((c) => c.fund);

  beforeEach(() => {
    path = join(mkdtempSync(join(tmpdir(), "covers-")), "app.db");
    db = new AppDb(path);
    ledger = new FakeLedger();
    ledger.fundList = [
      { name: "Groceries", kind: "budget" },
      { name: "Fun", kind: "budget" },
      { name: "Escrow", muted: true },
    ];
  });

  it("wait until confirmed: not a muted fund's, one other funds covered, or one from before", async () => {
    ledger.coverList = [
      cover("Groceries", day(60)),
      cover("Groceries", day(5)),
      cover("Escrow", day(4)),
      cover("Fun", day(3), "0.00"),
      cover("Fun", day(2)),
    ];
    expect(await waiting()).toEqual(["Groceries", "Fun"]);
    expect(await bookCovers(ledger, db, "b")).toHaveLength(5);
    db.confirmCovers("u", "b", [{ fund: "Groceries", date: day(5), amount: "80.00" }]);
    expect(await waiting()).toEqual(["Fun"]);
    // It came to something else since: it waits again.
    ledger.coverList[1] = cover("Groceries", day(5), "95.00");
    expect(await waiting()).toEqual(["Groceries", "Fun"]);
  });

  it("are one notification, until none waits", async () => {
    ledger.coverList = [cover("Groceries", day(5)), cover("Fun", day(2), "20.00")];
    const told = async () => coversNotification("b", await bookCovers(ledger, db, "b"));
    expect(await told()).toEqual([
      {
        id: "covers",
        kind: "covers",
        added: `${day(5)}T23:59:59Z`,
        dismissable: false,
        title: "2 covers to confirm",
        detail: "Unallocated covered Groceries and Fun by $100.00 in all.",
        href: "/books/b/covers",
        count: 2,
      },
    ]);
    db.confirmCovers("u", "b", [
      { fund: "Groceries", date: day(5), amount: "80.00" },
      { fund: "Fun", date: day(2), amount: "20.00" },
    ]);
    expect(await told()).toEqual([]);
  });

  it("dismissed as notifications, before the queue, are confirmed", () => {
    db.dismiss("u", "b", "cover:Food: fresh:2026-11-24:80.00");
    db.dismiss("u", "b", "bank-feed:x");
    // As it was before migration 34.
    const raw = new DatabaseSync(path);
    raw.exec("DROP TABLE cover_confirmation; DROP TABLE cover_start; PRAGMA user_version = 33");
    raw.close();
    const after = new AppDb(path);
    expect([...after.confirmedCovers("b")]).toEqual([["Food: fresh:2026-11-24", "80.00"]]);
    expect([...after.dismissed("u", "b")]).toEqual(["bank-feed:x"]);
    expect(after.coversStart()).toBe(day(45));
  });
});

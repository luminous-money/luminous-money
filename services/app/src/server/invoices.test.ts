import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { AppDb } from "./db.js";
import {
  fetchInvoices,
  invoiceProblem,
  resumeInvoiceFetches,
  startInvoiceFetch,
} from "./invoices.js";
import type { ShopsPort } from "./shops.js";
import { FakeLedger } from "./testing.js";

const PDF = new TextEncoder().encode("%PDF-1.4 made up");

/** A book with an Amazon order's transaction (made up), and a shops reader whose answers wait
 * until a test lets them go. */
function setUp() {
  const ledger = new FakeLedger();
  ledger.addBook("b");
  const t = ledger.addTransaction({
    date: "2026-03-10",
    flag: "!",
    payee: "Amazon",
    narration: "",
    links: [],
    meta: { source: "order", order: "Amazon 111-0000001-0000001" },
    postings: [
      { account: "Liabilities:Example-Visa", units: { number: "-20.00", currency: "USD" } },
      {
        account: "Expenses:Medicine",
        units: { number: "20.00", currency: "USD" },
        tags: ["hsa-fsa-eligible"],
      },
    ],
  } as never);
  const db = new AppDb(join(mkdtempSync(join(tmpdir(), "app-")), "app.sqlite"));
  const asked: string[] = [];
  let answer: (outcome: "ok" | Error) => void = () => {};
  const shops: ShopsPort = {
    amazon: async () => null,
    sync: async () => undefined,
    invoice: async () => null,
    forgetUser: async () => undefined,
    fetchInvoice: (_book, _shop, order) => {
      asked.push(order);
      return new Promise((resolve, reject) => {
        answer = (outcome) =>
          outcome === "ok"
            ? resolve({ name: `Amazon order ${order}.pdf`, type: "application/pdf", bytes: PDF })
            : reject(outcome);
      });
    },
  };
  const deps = { db, ledgerFor: () => ledger, shopsFor: () => shops };
  const settle = async (outcome: "ok" | Error) => {
    answer(outcome);
    await new Promise((r) => setTimeout(r, 10));
  };
  return { ledger, db, deps, t, asked, settle };
}

describe("Attach invoice (invoices fetched on demand)", () => {
  it("says fetching until it's attached, then is gone", async () => {
    const { ledger, db, deps, t, asked, settle } = setUp();
    expect(invoiceProblem(deps, t.meta, 0)).toEqual({ orders: ["111-0000001-0000001"] });

    expect(startInvoiceFetch(deps, "b", t.id, "u", ["111-0000001-0000001"])).toBe(true);
    await new Promise((r) => setTimeout(r, 10));
    expect(db.invoiceFetches("b")).toMatchObject([{ transaction_id: t.id, state: "fetching" }]);
    // Asked again while it's fetching, it isn't started twice.
    expect(startInvoiceFetch(deps, "b", t.id, "u", ["111-0000001-0000001"])).toBe(false);

    await settle("ok");
    expect(ledger.attachments.map((a) => [a.transaction, a.name])).toEqual([
      [t.id, "Amazon order 111-0000001-0000001.pdf"],
    ]);
    expect(db.invoiceFetches("b")).toEqual([]);
    expect(asked).toEqual(["111-0000001-0000001"]);
  });

  it("keeps why it failed, until it's tried again", async () => {
    const { ledger, db, deps, t, settle } = setUp();
    startInvoiceFetch(deps, "b", t.id, "u", ["111-0000001-0000001"]);
    await new Promise((r) => setTimeout(r, 10));
    await settle(new Error("Amazon wants you to log in again"));
    expect(db.invoiceFetches("b")).toMatchObject([
      { state: "failed", detail: "Amazon wants you to log in again" },
    ]);

    expect(startInvoiceFetch(deps, "b", t.id, "u", ["111-0000001-0000001"])).toBe(true);
    expect(db.invoiceFetches("b")).toMatchObject([{ state: "fetching", detail: null }]);
    await new Promise((r) => setTimeout(r, 10));
    await settle("ok");
    expect(ledger.attachments).toHaveLength(1);
  });

  it("carries on after a restart, unless a file came meanwhile", async () => {
    const { ledger, db, deps, t, asked, settle } = setUp();
    db.startInvoiceFetch("b", t.id, "u", ["111-0000001-0000001"]); // cut off by a restart
    resumeInvoiceFetches(deps);
    await new Promise((r) => setTimeout(r, 10));
    await settle("ok");
    expect([asked, ledger.attachments.length, db.invoiceFetches("b")]).toEqual([
      ["111-0000001-0000001"],
      1,
      [],
    ]);

    db.startInvoiceFetch("b", t.id, "u", ["111-0000001-0000001"]);
    await fetchInvoices(deps, "b", t.id, "u", ["111-0000001-0000001"]);
    expect([asked.length, ledger.attachments.length, db.invoiceFetches("b")]).toEqual([1, 1, []]);
  });

  it("isn't for one from no Amazon order, or holding a file", () => {
    const { deps } = setUp();
    expect(invoiceProblem(deps, { source: "simplefin" }, 0)).toEqual({
      problem: "it wasn't read from an Amazon order",
    });
    expect(invoiceProblem(deps, { order: "Amazon 111-1" }, 1)).toEqual({
      problem: "it has a file already",
    });
  });
});

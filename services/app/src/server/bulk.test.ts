import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { guessProfile } from "@luminous-money/csv-import";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { BulkChange } from "../shared/bulk.js";
import { tagsOf } from "../shared/tags.js";
import { bulkEdit, bulkEditFrom, BulkProblem } from "./bulk.js";
import { AppDb } from "./db.js";
import { importFile } from "./imports.js";
import { proposedMatches } from "./matches.js";
import { FakeLedger } from "./testing.js";

const CHECKING = "Assets:Bank:Checking";
const HEADER = "Date,Description,Amount,Balance\n";

let db: AppDb;
let ledger: FakeLedger;

const spend = (narration: string, extra: { tags?: string[]; flag?: string; date?: string } = {}) =>
  ledger.addTransaction({
    date: extra.date ?? "2024-03-05",
    flag: extra.flag ?? "!",
    narration,
    postings: [
      { account: CHECKING, units: { number: "-5.00", currency: "USD" } },
      { account: "Expenses:Food", units: { number: "5.00", currency: "USD" }, tags: extra.tags },
    ],
  });

const picked = (...ids: string[]) =>
  ids.map((id) => {
    const t = ledger.transactions.find((x) => x.id === id)!;
    return { id, updated_at: t.updated_at };
  });

const run = (ids: string[], change: BulkChange) =>
  bulkEdit(db, ledger, "b", { ...change, transactions: picked(...ids) });

const tags = (id: string) => tagsOf(ledger.transactions.find((t) => t.id === id)!.postings);

beforeEach(() => {
  db = new AppDb(join(mkdtempSync(join(tmpdir(), "app-")), "app.sqlite"));
  ledger = new FakeLedger();
  ledger.addBook("b");
  ledger.addAccount(CHECKING, { open: "2024-01-01", currencies: ["USD"] });
});

describe("bulk edits", () => {
  it("edit tags: adds and removes, leaving a tag in neither list as it was on each", async () => {
    const a = spend("A", { tags: ["trip", "work"] }).id;
    const b = spend("B", { tags: ["work"] }).id;
    const c = spend("C").id;
    const writes = vi.spyOn(ledger, "applyChanges");

    const result = await run([a, b, c], { op: "tags", add: ["italy"], remove: ["work"] });

    expect([tags(a), tags(b), tags(c)]).toEqual([["italy", "trip"], ["italy"], ["italy"]]);
    expect(result).toEqual({ changed: 3, unchanged: 0, skipped: 0, matches: 0 });
    expect(writes).toHaveBeenCalledTimes(1); // all of them in one write
  });

  it("counts the ones already that way, and writes nothing when they all are", async () => {
    const a = spend("A", { tags: ["trip"] }).id;
    const writes = vi.spyOn(ledger, "applyChanges");
    expect(await run([a], { op: "tags", add: ["trip"], remove: ["work"] })).toMatchObject({
      changed: 0,
      unchanged: 1,
    });
    expect(writes).not.toHaveBeenCalled();
  });

  it("refuses all of it when one has changed since it was read", async () => {
    const a = spend("A").id;
    const b = spend("B").id;
    const transactions = picked(a, b);
    ledger.transactions.find((t) => t.id === b)!.updated_at = "v9"; // edited elsewhere since

    await expect(
      bulkEdit(db, ledger, "b", { op: "tags", add: ["x"], remove: [], transactions })
    ).rejects.toThrow(
      new BulkProblem(409, "1 transaction changed since they were read: nothing was changed")
    );
    expect(tags(a)).toEqual([]);
  });

  it("confirms, skipping one that needs a fund, and confirms their proposed matches", async () => {
    db.replaceProfiles("b", CHECKING, [guessProfile(`${HEADER}03/05/2024,CAFE,-5.00,1\n`)!]);
    const matched = spend("Coffee").id;
    // Months away: nothing the bank's row could match.
    const plain = spend("Lunch", { date: "2024-01-05" }).id;
    const short = spend("Shares", { date: "2024-01-05" }).id;
    ledger.shortList = [{ id: short } as (typeof ledger.shortList)[number]];
    await importFile({
      db,
      ledger,
      book: "b",
      account: CHECKING,
      filename: "cafe.csv",
      text: `${HEADER}03/05/2024,CAFE,-5.00,1\n`,
      userId: "u",
    });
    expect((await proposedMatches(db, ledger, "b")).map((m) => m.transaction_id)).toEqual([
      matched,
    ]);

    const result = await run([matched, plain, short], { op: "confirm", matches: true });

    const flag = (id: string) => ledger.transactions.find((t) => t.id === id)!.flag;
    expect(result).toEqual({ changed: 2, unchanged: 0, skipped: 1, matches: 1 });
    expect([flag(matched), flag(plain), flag(short)]).toEqual(["*", "*", "!"]);
    expect(await proposedMatches(db, ledger, "b")).toEqual([]);
  });

  it("categorizes two-split ones, relative to the ledger's account when given", async () => {
    const a = spend("A").id;
    await run([a], { op: "categorize", account: "Expenses:Travel" });
    expect(ledger.transactions.find((t) => t.id === a)!.postings[1]!.account).toBe(
      "Expenses:Travel"
    );
    await run([a], { op: "categorize", account: "Assets:Savings", own: "Expenses:Travel" });
    expect(ledger.transactions.find((t) => t.id === a)!.postings.map((p) => p.account)).toEqual([
      "Assets:Savings",
      "Expenses:Travel",
    ]);
  });

  it("names a fund on what each one paid for, or clears it", async () => {
    ledger.fundList = [{ name: "Travel", kind: "budget" }];
    const a = spend("A").id;
    const funds = () =>
      ledger.transactions.find((t) => t.id === a)!.postings.map((p) => p.fund ?? null);
    expect(await run([a], { op: "fund", fund: null })).toMatchObject({ unchanged: 1 });
    await run([a], { op: "fund", fund: "Travel" });
    expect(funds()).toEqual([null, "Travel"]);
    await run([a], { op: "fund", fund: "unallocated" });
    expect(funds()).toEqual([null, "Unallocated"]);
    await run([a], { op: "fund", fund: null });
    expect(funds()).toEqual([null, null]);
    await expect(run([a], { op: "fund", fund: "Nope" })).rejects.toThrow(
      "there's no active fund called Nope"
    );
  });
});

describe("merge", () => {
  const imported = async (rows: string) => {
    db.replaceProfiles("b", CHECKING, [guessProfile(`${HEADER}03/05/2024,CAFE,-5.00,1\n`)!]);
    return importFile({
      db,
      ledger,
      book: "b",
      account: CHECKING,
      filename: "bank.csv",
      text: HEADER + rows,
      userId: "u",
    });
  };
  const find = (id: string) => ledger.transactions.find((t) => t.id === id);

  it("keeps the one typed in, at the bank's date and amount, and its row holds it as a match", async () => {
    // Beyond the matcher's window, and not the same amount: the bank's row staged its own.
    const typed = spend("Groceries", { date: "2024-03-20" }).id;
    const batch = await imported("03/05/2024,SHOP,-5.25,1\n");
    const staged = batch.rows[0]!.transaction_id!;

    const result = await run([staged, typed], { op: "merge" });

    expect(result).toEqual({ changed: 1, unchanged: 0, skipped: 0, matches: 1 });
    expect(find(staged)).toBeUndefined();
    expect(find(typed)).toMatchObject({ date: "2024-03-05", narration: "Groceries", flag: "!" });
    expect(find(typed)!.postings.map((p) => p.units?.number)).toEqual(["-5.25", "5.25"]);
    const [match] = await proposedMatches(db, ledger, "b");
    expect(match).toMatchObject({ outcome: "matched", transaction_id: typed });
    expect(match!.candidates[0]).toMatchObject({ transaction_id: typed, days: 0, score: 1 });
  });

  it("is final when either was confirmed, and the one kept is confirmed", async () => {
    const typed = spend("Groceries", { date: "2024-03-20" }).id;
    const batch = await imported("03/05/2024,SHOP,-5.00,1\n");
    const staged = batch.rows[0]!.transaction_id!;
    find(staged)!.flag = "*";

    await run([typed, staged], { op: "merge" });

    expect(find(typed)!.flag).toBe("*");
    expect(await proposedMatches(db, ledger, "b")).toEqual([]);
    expect(db.row("b", batch.batch.id, 2)).toMatchObject({
      outcome: "matched",
      match: "confirmed",
      transaction_id: typed,
    });
  });

  it("of imports alone, keeps the confirmed one", async () => {
    const batch = await imported("03/05/2024,SHOP,-5.00,1\n03/06/2024,SHOP AGAIN,-5.00,1\n");
    const [first, second] = batch.rows.map((r) => r.transaction_id!);
    find(second!)!.flag = "*";

    await run([first!, second!], { op: "merge" });

    expect(find(first!)).toBeUndefined();
    expect(db.row("b", batch.batch.id, 2)).toMatchObject({ transaction_id: second });
  });

  it("refuses what it can't make one, changing nothing", async () => {
    const a = spend("A").id;
    const b = spend("B").id;
    await expect(run([a, b], { op: "merge" })).rejects.toThrow(/delete the extra ones instead/);

    const batch = await imported("03/05/2024,SHOP,-5.25,1\n");
    const staged = batch.rows[0]!.transaction_id!;
    await ledger.attach("b", staged, {
      name: "r.pdf",
      type: "application/pdf",
      bytes: new Uint8Array(1),
    });
    await expect(run([a, staged], { op: "merge" })).rejects.toThrow(/attachments/);

    const elsewhere = ledger.addTransaction({
      date: "2024-03-05",
      flag: "!",
      narration: "Cash",
      postings: [
        { account: "Assets:Cash", units: { number: "-5.25", currency: "USD" } },
        { account: "Expenses:Food", units: { number: "5.25", currency: "USD" } },
      ],
    }).id;
    const other = (await imported("03/09/2024,SHOP,-7.00,1\n")).rows[0]!.transaction_id!;
    await expect(run([elsewhere, other], { op: "merge" })).rejects.toThrow(
      `Cash has no split in ${CHECKING}`
    );
    expect(ledger.transactions).toHaveLength(5);
    expect(bulkEditFrom({ op: "merge", transactions: [{ id: "t1", updated_at: "v1" }] })).toBe(
      "choose at least two to merge"
    );
  });

  it("refuses a different amount with nowhere for the difference to go", async () => {
    const typed = ledger.addTransaction({
      date: "2024-03-20",
      flag: "!",
      narration: "Split",
      postings: [
        { account: CHECKING, units: { number: "-5.00", currency: "USD" } },
        { account: "Expenses:Food", units: { number: "3.00", currency: "USD" } },
        { account: "Expenses:Home", units: { number: "2.00", currency: "USD" } },
      ],
    }).id;
    const staged = (await imported("03/05/2024,SHOP,-5.25,1\n")).rows[0]!.transaction_id!;
    await expect(run([typed, staged], { op: "merge" })).rejects.toThrow(
      /leave one of its splits blank/
    );
  });
});

describe("a bulk edit's request", () => {
  const transactions = [{ id: "t1", updated_at: "v1" }];

  it("normalizes tags, and refuses one both added and removed", () => {
    expect(bulkEditFrom({ op: "tags", add: ["#Trip to Italy"], transactions })).toEqual({
      op: "tags",
      add: ["trip-to-italy"],
      remove: [],
      transactions,
    });
    expect(bulkEditFrom({ op: "tags", add: ["a"], remove: ["#A"], transactions })).toBe(
      "a tag can't be both added and removed"
    );
  });

  it("needs a selection with versions, and an op", () => {
    expect(bulkEditFrom({ op: "confirm", transactions: [] })).toMatch(/send the transactions/);
    expect(bulkEditFrom({ op: "confirm", transactions: [{ id: "t1" }] })).toMatch(/updated_at/);
    expect(bulkEditFrom({ op: "delete", transactions })).toMatch(/op is/);
    expect(bulkEditFrom({ op: "categorize", transactions })).toMatch(/account/);
  });
});

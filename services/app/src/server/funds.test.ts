import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { AppDb } from "./db.js";

const fresh = () => new AppDb(join(mkdtempSync(join(tmpdir(), "app-")), "app.sqlite"));

describe("starred funds", () => {
  it("are each user's own, in the order they were starred, once each", () => {
    const db = fresh();
    db.starFund("u", "b", "Wedding");
    db.starFund("u", "b", "Emergency");
    db.starFund("u", "b", "Wedding");
    db.starFund("v", "b", "Roof");
    db.starFund("u", "other", "Roof");

    expect(db.fundStars("u", "b")).toEqual(["Wedding", "Emergency"]);
    expect(db.fundStars("v", "b")).toEqual(["Roof"]);

    db.unstarFund("u", "b", "Wedding");
    expect(db.fundStars("u", "b")).toEqual(["Emergency"]);
  });
});

describe("renaming a fund", () => {
  it("follows into the rules, schedules and stars that name it", () => {
    const db = fresh();
    const rule = db.addRule("b", {
      name: "Kroger",
      conditions: { account: null, payee: null, contains: "kroger", min: null, max: null },
      account: "Expenses:Groceries",
      payee: null,
      fund: "Household",
      auto_confirm: false,
    });
    const schedule = db.addSchedule({
      user_id: "u",
      book_id: "b",
      name: "Savings",
      rule: {
        every: 1,
        unit: "month",
        days: [],
        start: "2026-01-01",
        until: null,
        weekend: "keep",
      },
      template: {
        payee: null,
        narration: "To savings",
        links: [],
        meta: {},
        postings: [
          { account: "Assets:PNC", units: { number: "-200.00", currency: "USD" } },
          { account: "Assets:Savings", units: null, fund: "Household" },
        ],
      },
      paused: false,
      auto_confirm: false,
    });

    db.starFund("u", "b", "Household");
    db.starFund("u", "b", "Emergency");

    db.confirmCovers("u", "b", [{ fund: "Household", date: "2026-11-24", amount: "80.00" }]);

    db.renameFund("b", "Household", "Home and Family");

    expect([...db.confirmedCovers("b")]).toEqual([["Home and Family:2026-11-24", "80.00"]]);
    expect(db.fundStars("u", "b")).toEqual(["Home and Family", "Emergency"]);
    expect(db.rule("b", rule)!.fund).toBe("Home and Family");
    expect(db.schedule("b", schedule)!.template.postings.map((p) => p.fund)).toEqual([
      undefined,
      "Home and Family",
    ]);
  });
});

describe("deleting a fund", () => {
  it("leaves the rules and schedules that named it with none, and takes its stars", () => {
    const db = fresh();
    const rule = db.addRule("b", {
      name: "Roofer",
      conditions: { account: null, payee: null, contains: "roof", min: null, max: null },
      account: "Expenses:Home:Repairs",
      payee: null,
      fund: "Roof",
      auto_confirm: false,
    });
    const schedule = db.addSchedule({
      user_id: "u",
      book_id: "b",
      name: "Roof savings",
      rule: {
        every: 1,
        unit: "month",
        days: [],
        start: "2026-01-01",
        until: null,
        weekend: "keep",
      },
      template: {
        payee: null,
        narration: "To savings",
        links: [],
        meta: {},
        postings: [
          { account: "Assets:PNC", units: { number: "-200.00", currency: "USD" } },
          { account: "Assets:Savings", units: null, fund: "Roof" },
        ],
      },
      paused: false,
      auto_confirm: false,
    });
    db.starFund("u", "b", "Roof");
    db.starFund("u", "b", "Emergency");
    db.starFund("u", "other", "Roof");

    db.forgetFund("b", "Roof");

    expect(db.fundStars("u", "b")).toEqual(["Emergency"]);
    expect(db.fundStars("u", "other")).toEqual(["Roof"]);
    expect(db.rule("b", rule)!.fund).toBeNull();
    const postings = db.schedule("b", schedule)!.template.postings;
    expect(postings.map((p) => p.fund)).toEqual([undefined, undefined]);
    expect("fund" in postings[1]!).toBe(false);
  });
});

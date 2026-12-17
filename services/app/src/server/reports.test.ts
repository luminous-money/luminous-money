import { beforeEach, describe, expect, it } from "vitest";

import type { BudgetStatus } from "./ledger.js";
import {
  breakdownReport,
  cashFlowReport,
  cashFlowSplits,
  largestReport,
  netWorthReport,
  spendingReport,
  typicalReport,
} from "./reports.js";
import { FakeLedger } from "./testing.js";

const BANK = "Assets:Bank";
let ledger: FakeLedger;
const usd = (number: string) => ({ number, currency: "USD" });
/** A purchase from the bank, its expense split tagged, and paid by a fund if one's named. */
const spend = (date: string, account: string, amount: string, fund?: string, tags: string[] = []) =>
  ledger.addTransaction({
    date,
    flag: "*",
    payee: null,
    narration: account,
    links: [],
    meta: {},
    postings: [
      { account: BANK, units: usd(`-${amount}`) },
      { account, units: usd(amount), tags, ...(fund ? { fund } : {}) },
    ],
  });

beforeEach(() => {
  ledger = new FakeLedger();
  ledger.addBook("b");
  ledger.addAccount(BANK);
  ledger.addAccount("Expenses", { type: "expense", kind: "node" });
  ledger.addAccount("Expenses:Food", { type: "expense" });
  ledger.addAccount("Expenses:Home", { type: "expense" });
});

/** Budget status with a monthly total (or none). */
const status = (total: string | null): BudgetStatus => ({
  on: "2026-10-15",
  basis: "month",
  lens: "outflows",
  lines: [],
  summary: {
    month_start: "2026-10-01",
    total: total ? usd(total) : null,
    budgets: usd("0"),
    spent: usd("0"),
    other: { budget: null, spent: usd("0") },
  },
});

describe("reports", () => {
  it("count only what has every tag asked for, the largest and All time from the start", async () => {
    spend("2025-04-03", "Expenses:Home", "600.00", undefined, ["italy-2025", "reimbursable"]);
    spend("2025-04-09", "Expenses:Food", "90.00", undefined, ["italy-2025"]);
    spend("2026-10-03", "Expenses:Food", "40.00");

    const all = await breakdownReport(ledger, "b", "2026-10-15", {
      side: "expenses",
      from: "start",
      total: true,
      tags: ["italy-2025"],
    });
    expect(all.slices.map((s) => [s.label, s.amount])).toEqual([
      ["Home", 600],
      ["Food", 90],
    ]);
    const both = await breakdownReport(ledger, "b", "2026-10-15", {
      side: "expenses",
      from: "start",
      total: true,
      tags: ["italy-2025", "reimbursable"],
    });
    expect(both.total).toBe(600);

    const largest = await largestReport(ledger, "b", "2026-10-15", 8, ["italy-2025"]);
    expect(largest.transactions.map((t) => t.amount)).toEqual([600, 90]);
    const thisMonth = await largestReport(ledger, "b", "2026-10-15");
    expect(thisMonth.transactions.map((t) => t.amount)).toEqual([40]);

    const flow = await cashFlowReport(ledger, "b", "2026-10-15", 6, ["italy-2025"]);
    expect(flow.totals.out).toBe(0); // the trip was more than 6 months ago
  });

  it("count only the splits with the tags, not the rest of their transactions", async () => {
    // A receipt: groceries, and a gift beside them.
    ledger.addTransaction({
      date: "2026-10-03",
      flag: "*",
      payee: "Megamart",
      narration: "",
      links: [],
      meta: {},
      postings: [
        { account: BANK, units: usd("-75.00") },
        { account: "Expenses:Food", units: usd("50.00") },
        { account: "Expenses:Home", units: usd("25.00"), tags: ["gift"] },
      ],
    });

    const breakdown = await breakdownReport(ledger, "b", "2026-10-15", {
      side: "expenses",
      from: "start",
      total: true,
      tags: ["gift"],
    });
    expect(breakdown.slices.map((s) => [s.label, s.amount])).toEqual([["Home", 25]]);
    const largest = await largestReport(ledger, "b", "2026-10-15", 8, ["gift"]);
    expect(largest.transactions.map((t) => t.amount)).toEqual([25]);
    const flow = await cashFlowReport(ledger, "b", "2026-10-15", 6, ["gift"]);
    expect(flow.totals.out).toBe(25);
  });

  it("average the breakdown over the months asked for, with each month's amounts", async () => {
    spend("2026-04-10", "Expenses:Food", "300.00");
    spend("2026-07-10", "Expenses:Food", "90.00");
    spend("2026-09-10", "Expenses:Home", "60.00");
    spend("2026-10-03", "Expenses:Food", "40.00"); // this month

    const three = await breakdownReport(ledger, "b", "2026-10-15", {
      side: "expenses",
      from: "2026-07",
      through: "2026-09",
    });
    expect([three.from, three.through, three.months]).toEqual(["2026-07", "2026-09", 3]);
    expect(three.slices.map((s) => [s.label, s.amount])).toEqual([
      ["Food", 30],
      ["Home", 20],
    ]);
    expect(three.byMonth).toEqual([
      { month: "2026-07", partial: false, amounts: [90, 0], other: 0, total: 90 },
      { month: "2026-08", partial: false, amounts: [0, 0], other: 0, total: 0 },
      { month: "2026-09", partial: false, amounts: [0, 60], other: 0, total: 60 },
    ]);
    // Through a year ahead: it stops at today, this month counting as the half of it gone.
    const ahead = await breakdownReport(ledger, "b", "2026-10-15", {
      side: "expenses",
      from: "2026-09",
      through: "2027-09",
    });
    expect([ahead.through, ahead.months]).toEqual(["2026-10", 1 + 15 / 31]);
    expect(ahead.total).toBeCloseTo(100 / (1 + 15 / 31));
    expect(ahead.byMonth.map((m) => [m.month, m.total])).toEqual([
      ["2026-09", 60],
      ["2026-10", 40],
    ]);
    // One month: what it came to.
    const october = await breakdownReport(ledger, "b", "2026-10-15", {
      side: "expenses",
      from: "2026-10",
      through: "2026-10",
    });
    expect([october.months, october.total]).toEqual([1, 40]);
    await expect(
      breakdownReport(ledger, "b", "2026-10-15", {
        side: "expenses",
        from: "2026-10",
        through: "2026-09",
      })
    ).rejects.toThrow(/after through/);
  });

  it("leave out accounts (with what's under them) and transactions, the rest as if they weren't there", async () => {
    ledger.addAccount("Expenses:Food:Coffee", { type: "expense" });
    ledger.addAccount("Expenses:Travel", { type: "expense" });
    spend("2026-10-02", "Expenses:Food", "60.00");
    spend("2026-10-03", "Expenses:Food:Coffee", "40.00");
    spend("2026-10-04", "Expenses:Home", "200.00");
    const flight = spend("2026-10-05", "Expenses:Travel", "300.00");
    spend("2026-10-06", "Expenses:Travel", "100.00");
    for (const lens of ["cashflow", "actual"] as const) {
      const options = { side: "expenses", from: "2026-10", through: "2026-10", lens } as const;
      const all = await breakdownReport(ledger, "b", "2026-10-15", options);
      expect(all.total).toBe(700);
      const left = await breakdownReport(ledger, "b", "2026-10-15", {
        ...options,
        exclude: ["Expenses:Food"],
        excludeTransactions: [flight.id],
      });
      // Food and its Coffee gone, the flight too: the total and the shares are the rest's.
      expect(left.total).toBe(300);
      expect(left.slices.map((s) => [s.account, s.amount, s.share])).toEqual([
        ["Expenses:Home", 200, 2 / 3],
        ["Expenses:Travel", 100, 1 / 3],
      ]);
      // The level's every account, left out or not: what can be left out there.
      expect(left.level.map((a) => a.account)).toEqual([
        "Expenses:Travel",
        "Expenses:Home",
        "Expenses:Food",
      ]);
      // Each transaction left out, as the selector lists it; one with nothing here, as unknown.
      const listed = await breakdownReport(ledger, "b", "2026-10-15", {
        ...options,
        excludeTransactions: [flight.id, "elsewhere"],
      });
      expect(listed.left_out).toEqual([
        { transaction: flight.id, date: "2026-10-05", payee: "Expenses:Travel", amount: 300 },
        { transaction: "elsewhere", date: null, payee: null, amount: null },
      ]);
    }
    // Income reads as earned, positive, as booked too.
    ledger.addAccount("Income:Salary", { type: "income" });
    const pay = ledger.addTransaction({
      date: "2026-10-01",
      flag: "*",
      payee: "Employer",
      narration: null,
      links: [],
      meta: {},
      postings: [
        { account: BANK, units: usd("1000.00") },
        { account: "Income:Salary", units: usd("-1000.00") },
      ],
    });
    for (const lens of ["cashflow", "actual"] as const) {
      const income = await breakdownReport(ledger, "b", "2026-10-15", {
        side: "income",
        from: "2026-10",
        through: "2026-10",
        lens,
        excludeTransactions: [pay.id],
      });
      expect(income.left_out).toEqual([
        { transaction: pay.id, date: "2026-10-01", payee: "Employer", amount: 1000 },
      ]);
    }
  });

  it("show as many categories as asked, the rest as Other", async () => {
    for (const [i, name] of ["A", "B", "C", "D", "E", "F", "G", "H", "I"].entries()) {
      ledger.addAccount(`Expenses:${name}`, { type: "expense" });
      spend("2026-10-02", `Expenses:${name}`, `${100 - i}.00`);
    }
    const options = { side: "expenses", from: "2026-10", through: "2026-10" } as const;
    const six = await breakdownReport(ledger, "b", "2026-10-15", options);
    expect([six.slices.length, six.other?.accounts.length]).toEqual([6, 3]);
    const twelve = await breakdownReport(ledger, "b", "2026-10-15", { ...options, slices: 12 });
    expect([twelve.slices.length, twelve.other]).toEqual([9, null]);
    expect(twelve.level).toHaveLength(9);
  });

  it("count what goals paid for unless asked to leave it out", async () => {
    ledger.fundList = [
      { name: "Roof", kind: "goal" },
      { name: "Food", kind: "budget" },
    ];
    spend("2026-10-02", "Expenses:Home", "9000.00", "Roof"); // a new roof, from its goal
    spend("2026-10-03", "Expenses:Food", "40.00", "Food");

    const all = await breakdownReport(ledger, "b", "2026-10-15", {
      side: "expenses",
      from: "2026-10",
    });
    expect(all.total).toBe(9040);
    const without = await breakdownReport(ledger, "b", "2026-10-15", {
      side: "expenses",
      from: "2026-10",
      noGoals: true,
    });
    expect(without.slices.map((s) => [s.label, s.amount])).toEqual([["Food", 40]]);
    const largest = await largestReport(ledger, "b", "2026-10-15", 8, [], "outflows", true);
    expect(largest.transactions.map((t) => t.amount)).toEqual([40]);
    // Cash flow is what left the cashflow accounts, whoever's money it was (Kael, 2026-12-05).
    const flow = await cashFlowReport(ledger, "b", "2026-10-15");
    expect(flow.totals.out).toBe(9040);
  });

  it("break spending down by the fund that paid, muted ones together", async () => {
    ledger.fundList = [
      { name: "Groceries", kind: "budget" },
      { name: "Escrow", kind: "goal", muted: true },
      { name: "Home", kind: "goal", muted: true },
    ];
    ledger.links = [{ account: "Expenses:Food", fund: "Groceries", date: "2020-01-01" }];
    spend("2026-10-02", "Expenses:Food", "60.00");
    spend("2026-10-03", "Expenses:Home", "25.00");
    spend("2026-10-04", "Expenses:Home", "300.00", "Escrow");
    spend("2026-10-05", "Expenses:Home", "100.00", "Home");

    const byFund = await breakdownReport(ledger, "b", "2026-10-15", {
      side: "funds",
      from: "2026-10",
      total: true,
    });
    expect(byFund.slices.map((s) => [s.label, s.amount])).toEqual([
      ["Muted", 400],
      ["Groceries", 60],
      ["Unallocated", 25],
    ]);
    await expect(
      breakdownReport(ledger, "b", "2026-10-15", { side: "funds", of: "Expenses:Food" })
    ).rejects.toThrow(/no accounts under it/);
  });

  it("break cash flow down as the card counts it, and Actual as booked", async () => {
    ledger.addAccount("Income", { type: "income", kind: "node" });
    ledger.addAccount("Income:Salary", { type: "income" });
    ledger.addAccount("Expenses:Insurance", { type: "expense" });
    ledger.addAccount("Assets:Retirement");
    ledger.addAccount("Assets:College-529");
    ledger.addAccount("Assets:Escrow", { outflow: "Expenses:Home" });
    const add = (date: string, payee: string, postings: [string, string][]) =>
      ledger.addTransaction({
        date,
        flag: "*",
        payee,
        narration: "",
        links: [],
        meta: {},
        postings: postings.map(([account, number]) => ({ account, units: usd(number) })),
      });
    // A paycheck: net pay to the bank; a 401(k) deferral and premiums straight from gross pay.
    add("2026-10-01", "Employer", [
      ["Income:Salary", "-5000.00"],
      [BANK, "3700.00"],
      ["Assets:Retirement", "800.00"],
      ["Expenses:Insurance", "500.00"],
    ]);
    add("2026-10-02", "Grocer", [
      [BANK, "-120.00"],
      ["Expenses:Food", "120.00"],
    ]);
    add("2026-10-03", "Savings", [
      [BANK, "-400.00"],
      ["Assets:College-529", "400.00"],
    ]);
    add("2026-10-04", "Lender", [
      [BANK, "-300.00"],
      ["Assets:Escrow", "300.00"],
    ]);
    add("2026-10-05", "Grocer", [
      [BANK, "20.00"],
      ["Expenses:Food", "-20.00"],
    ]);
    add("2026-10-06", "County", [
      ["Assets:Escrow", "-1200.00"],
      ["Expenses:Home", "1200.00"],
    ]);
    const month = { from: "2026-10", through: "2026-10", total: true } as const;

    const flow = await cashFlowReport(ledger, "b", "2026-10-15", 1);
    const out = await breakdownReport(ledger, "b", "2026-10-15", { side: "expenses", ...month });
    const into = await breakdownReport(ledger, "b", "2026-10-15", { side: "income", ...month });
    expect(out.total).toBe(flow.totals.out);
    expect(into.total).toBe(flow.totals.in);
    expect(out.of).toBe("Out");
    expect(out.slices.map((s) => [s.account, s.label, s.amount])).toEqual([
      ["Assets:College-529", "To College-529", 400],
      ["Expenses:Home", "Home", 300], // escrow, as what it counts as; not the tax it paid
      ["Expenses:Food", "Food", 120],
    ]);
    expect(into.slices.map((s) => [s.label, s.amount])).toEqual([
      ["Salary", 3700],
      ["Food refunds", 20],
    ]);
    const drilled = await breakdownReport(ledger, "b", "2026-10-15", {
      side: "expenses",
      of: "Assets:College-529",
      ...month,
    });
    expect(drilled.of).toBe("Assets:College-529");
    expect(drilled.total).toBe(400);

    const splits = await cashFlowSplits(ledger, "b", "2026-10-15", {
      side: "income",
      from: "2026-10",
      through: "2026-10",
    });
    expect(splits.splits.map((s) => [s.date, s.payee, s.account, s.amount])).toEqual([
      ["2026-10-05", "Grocer", "Expenses:Food", "20.00"],
      ["2026-10-01", "Employer", "Income:Salary", "3700.00"],
    ]);
    const largest = await largestReport(ledger, "b", "2026-10-15");
    expect(largest.transactions.map((t) => [t.payee, t.account, t.amount])).toEqual([
      ["Savings", "Assets:College-529", 400],
      ["Lender", "Expenses:Home", 300],
      ["Grocer", "Expenses:Food", 120],
    ]);

    // Actual: the books as booked.
    const booked = await breakdownReport(ledger, "b", "2026-10-15", {
      side: "expenses",
      lens: "actual",
      ...month,
    });
    expect(booked.slices.map((s) => [s.label, s.amount])).toEqual([
      ["Home", 1200],
      ["Insurance", 500],
      ["Food", 100],
    ]);
    const earned = await breakdownReport(ledger, "b", "2026-10-15", {
      side: "income",
      lens: "actual",
      ...month,
    });
    expect(earned.total).toBe(5000);
  });

  it("read spending as outflows; cash flow and net worth as the books are", async () => {
    ledger.lenses = [];
    await cashFlowReport(ledger, "b", "2026-10-15");
    await spendingReport(ledger, "b", "2026-10-15");
    await netWorthReport(ledger, "b", "2026-10-15");
    expect(ledger.lenses).toEqual([undefined, "outflows", undefined]);
  });

  it("measure what budgets and Unallocated paid for against the monthly total", async () => {
    ledger.fundList = [{ name: "Roof", kind: "goal" }];
    spend("2026-09-03", "Expenses:Food", "100.00");
    spend("2026-10-03", "Expenses:Food", "40.00");
    spend("2026-10-04", "Expenses:Home", "500.00");
    spend("2026-10-05", "Expenses:Home", "900.00", "Roof"); // a goal's: not this month's spending
    ledger.budgets = status("4000.00");

    const report = await spendingReport(ledger, "b", "2026-10-15");

    expect(report).toMatchObject({ spent: 540, budget: 4000, month: "2026-10" });
    expect(report.projection).toHaveLength(31);

    ledger.budgets = null; // no monthly total: everything spent, and no line
    expect(await spendingReport(ledger, "b", "2026-10-15")).toMatchObject({
      spent: 540,
      budget: null,
    });
  });

  it("break down the last six months, and as booked refuse drilling outside the side asked for", async () => {
    spend("2026-04-30", "Expenses:Food", "500.00"); // before them
    spend("2026-09-03", "Expenses:Food", "120.00");
    const report = await breakdownReport(ledger, "b", "2026-10-15", { side: "expenses" });
    expect([report.from, report.through]).toEqual(["2026-05", "2026-10"]);
    // 120 over May to September and half of October.
    expect(report.total).toBeCloseTo(120 / (5 + 15 / 31));
    await expect(
      breakdownReport(ledger, "b", "2026-10-15", {
        side: "income",
        of: "Expenses:Food",
        lens: "actual",
      })
    ).rejects.toThrow(/isn't under Income/);
  });

  it("value net worth from today's balances", async () => {
    spend("2026-10-03", "Expenses:Food", "40.00");
    const report = await netWorthReport(ledger, "b", "2026-10-15", 2);
    expect(report.months.map((m) => m.net)).toEqual([40, 0]);
  });

  it("read every commodity's prices for net worth in one call", async () => {
    ledger.addAccount("Assets:Brokerage:VTI", { type: "asset" });
    ledger.addTransaction({
      date: "2026-09-02",
      flag: "*",
      payee: null,
      narration: "Bought",
      links: [],
      meta: {},
      postings: [
        { account: "Assets:Brokerage:VTI", units: { number: "2", currency: "VTI" } },
        { account: BANK, units: usd("-400.00") },
      ],
    });
    const price = (date: string, number: string) => ({
      id: date,
      date,
      commodity: "VTI",
      price: usd(number),
    });
    ledger.priceHistories = { VTI: [price("2026-10-01", "250.00"), price("2026-09-02", "200.00")] };
    let calls = 0;
    const read = ledger.priceHistory.bind(ledger);
    ledger.priceHistory = (book, commodity) => (calls++, read(book, commodity));
    const report = await netWorthReport(ledger, "b", "2026-10-15", 2);
    expect(calls).toBe(1);
    expect(report.unpriced).toEqual([]);
  });

  it("give typical periods for expense and income accounts only", async () => {
    spend("2026-09-03", "Expenses:Food", "100.00");
    expect((await typicalReport(ledger, "b", "2026-10-15", "Expenses:Food")).month.median).toBe(0);
    await expect(typicalReport(ledger, "b", "2026-10-15", BANK)).rejects.toThrow(
      /expense and income/
    );
  });
});

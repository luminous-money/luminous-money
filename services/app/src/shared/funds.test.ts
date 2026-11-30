import { describe, expect, it } from "vitest";

import {
  effectsOf,
  forWhole,
  fundName,
  inheritingFund,
  ownerOf,
  wholeFundOf,
  withFund,
  type FundBook,
} from "./funds.js";

const usd = (number: string) => ({ number, currency: "USD" });

// The ledger's `tests/test_fundbook.py` book, as far as these cases need it: the same answers.
const book: FundBook = {
  operating: "USD",
  accounts: [
    { name: "Assets", type: "asset" },
    { name: "Liabilities", type: "liability" },
    { name: "Income", type: "income" },
    { name: "Expenses", type: "expense" },
    { name: "Equity", type: "equity" },
    { name: "Assets:Escrow", type: "asset", outflow: "Expenses:Housing:Escrow" },
    { name: "Liabilities:Mortgage", type: "liability", outflow: "Expenses:Housing:Principal" },
  ],
  links: [
    { account: "Expenses:Groceries", fund: "Groceries", date: "2026-01-01" },
    { account: "Expenses:Baby", fund: "Baby", date: "2026-01-01" },
    { account: "Expenses:Healthcare", fund: "Healthcare", date: "2026-01-01" },
    { account: "Expenses:Healthcare:Pediatrician", fund: "Baby", date: "2026-01-01" },
    { account: "Expenses:Housing", fund: "Housing", date: "2026-01-01" },
    { account: "Income:Dividends:Brokerage", fund: "Emergency", date: "2026-01-01" },
    { account: "Assets:IRA", fund: "Retirement", date: "2026-01-01" },
    { account: "Assets:Retirement-401k", fund: "Retirement", date: "2026-01-01" },
    { account: "Assets:HSA", fund: "Retirement", date: "2026-01-01" },
    { account: "Assets:Home", fund: "Home", date: "2026-01-01" },
    { account: "Liabilities:Mortgage", fund: "Home", date: "2026-01-01" },
    { account: "Assets:Escrow", fund: "Escrow", date: "2026-01-01" },
  ],
};

type P = { account: string; units?: { number: string; currency: string } | null; fund?: string };

const effects = (postings: P[]) =>
  Object.fromEntries(
    (effectsOf(postings, book, "2026-02-01") ?? [])
      .sort((a, b) => a.fund.localeCompare(b.fund))
      .map((e) => [e.currency === "USD" ? e.fund : `${e.fund} ${e.currency}`, e.number])
  );

describe("effectsOf", () => {
  it("pays spending from the budget its account belongs to, and a refund back", () => {
    expect(
      effects([
        { account: "Liabilities:Card", units: usd("-100.00") },
        { account: "Expenses:Groceries" },
      ])
    ).toEqual({
      Groceries: "-100.00",
    });
    expect(
      effects([
        { account: "Liabilities:Card", units: usd("30.00") },
        { account: "Expenses:Groceries" },
      ])
    ).toEqual({
      Groceries: "30.00",
    });
  });

  it("pays each item from its own fund, and what no fund owns from Unallocated", () => {
    expect(
      effects([
        { account: "Liabilities:Card", units: usd("-100.00") },
        { account: "Expenses:Groceries", units: usd("33.33") },
        { account: "Expenses:Baby:Toys", units: usd("33.33") },
        { account: "Expenses:Haircuts", units: usd("33.34") },
      ])
    ).toEqual({ Baby: "-33.33", Groceries: "-33.33", Unallocated: "-33.34" });
  });

  it("sets money aside by split", () => {
    expect(
      effects([
        { account: "Assets:Bank:Checking", units: usd("-2200.00") },
        { account: "Assets:Bank:Savings", units: usd("1000.00"), fund: "Emergency" },
        { account: "Assets:Bank:Savings", units: usd("1000.00"), fund: "Wedding" },
        { account: "Assets:Bank:Savings", units: usd("200.00"), fund: "Special Home Improvement" },
      ])
    ).toEqual({
      Emergency: "1000.00",
      "Special Home Improvement": "200.00",
      Unallocated: "-2200.00",
      Wedding: "1000.00",
    });
  });

  it("lands a paycheck in Unallocated, its 401(k) in Retirement and its insurance on its budget", () => {
    expect(
      effects([
        { account: "Income:Salary", units: usd("-1200.00") },
        { account: "Assets:Bank:Checking", units: usd("1000.00") },
        { account: "Assets:Retirement-401k", units: usd("200.00") },
      ])
    ).toEqual({ Retirement: "200.00", Unallocated: "1000.00" });
    expect(
      effects([
        { account: "Income:Salary", units: usd("-1200.00") },
        { account: "Assets:Bank:Checking", units: usd("1100.00") },
        { account: "Expenses:Healthcare:Insurance", units: usd("100.00") },
      ])
    ).toEqual({ Healthcare: "-100.00", Unallocated: "1200.00" });
  });

  it("gives income that belongs to a goal to it", () => {
    expect(
      effects([
        { account: "Income:Dividends:Brokerage", units: usd("-91.54") },
        { account: "Assets:Brokerage:Cash" },
      ])
    ).toEqual({
      Emergency: "91.54",
    });
  });

  it("makes the mortgage Housing's spending and Home's and Escrow's money", () => {
    expect(
      effects([
        { account: "Assets:Bank:Checking", units: usd("-2800.00") },
        { account: "Expenses:Housing:Interest", units: usd("1000.00") },
        { account: "Liabilities:Mortgage", units: usd("1200.00") },
        { account: "Assets:Escrow", units: usd("600.00") },
      ])
    ).toEqual({ Escrow: "600.00", Home: "1200.00", Housing: "-2800.00" });
    expect(
      effects([
        { account: "Assets:Escrow", units: usd("-6000.00") },
        { account: "Expenses:Housing:Property-Tax" },
      ])
    ).toEqual({
      Escrow: "-6000.00",
    });
  });

  it("keeps an HSA charge its owner's unless the expense names another fund", () => {
    const charge: P[] = [
      { account: "Assets:HSA", units: usd("-50.00") },
      { account: "Expenses:Healthcare:Pharmacy" },
    ];
    expect(effects(charge)).toEqual({ Retirement: "-50.00" });
    expect(effects([charge[0]!, { ...charge[1]!, fund: "Healthcare" }])).toEqual({
      Healthcare: "-50.00",
    });
  });

  it("lets the nearest link up the tree win, and a split name Unallocated", () => {
    expect(
      effects([
        { account: "Liabilities:Card", units: usd("-80.00") },
        { account: "Expenses:Healthcare:Pediatrician", units: usd("40.00") },
        { account: "Expenses:Healthcare:Pharmacy", units: usd("40.00") },
      ])
    ).toEqual({ Baby: "-40.00", Healthcare: "-40.00" });
    expect(
      effects([
        { account: "Liabilities:Card", units: usd("-10.00") },
        { account: "Expenses:Groceries", fund: "unallocated" },
      ])
    ).toEqual({
      Unallocated: "-10.00",
    });
  });

  it("moves no fund for a card payment, and reads a buy named on both sides as one goal's", () => {
    expect(
      effects([
        { account: "Assets:Bank:Checking", units: usd("-500.00") },
        { account: "Liabilities:Card", units: usd("500.00") },
      ])
    ).toEqual({});
    expect(
      effectsOf(
        [
          { account: "Assets:Brokerage:Cash", units: usd("-3000.00"), fund: "Emergency" },
          {
            account: "Assets:Brokerage:FSELX",
            units: { number: "10", currency: "FSELX" },
            cost: { number: "300.00", currency: "USD" },
            fund: "Emergency",
          },
        ],
        book,
        "2026-02-13"
      )
    ).toEqual([
      { fund: "Emergency", currency: "USD", number: "-3000.00" },
      { fund: "Emergency", currency: "FSELX", number: "10" },
    ]);
  });

  it("can't read two blank amounts", () => {
    expect(
      effectsOf(
        [{ account: "Assets:Bank:Checking" }, { account: "Expenses:Groceries" }],
        book,
        "2026-02-01"
      )
    ).toBeNull();
  });
});

describe("the whole transaction's fund", () => {
  const spent: P[] = [
    { account: "Liabilities:Card", units: usd("-40.00") },
    { account: "Expenses:Fun" },
  ];
  const transfer: P[] = [
    { account: "Assets:Bank:Checking", units: usd("-500.00") },
    { account: "Assets:Bank:Savings" },
  ];

  it("goes on the expense and income splits, or a transfer's receiving side", () => {
    expect(forWhole(spent, book)).toEqual([1]);
    expect(forWhole(transfer, book)).toEqual([1]);
    expect(withFund(spent, "Wedding", book).map((p) => p.fund)).toEqual([undefined, "Wedding"]);
    expect(
      withFund(withFund(spent, "Wedding", book), null, book).map((p) => p.fund ?? null)
    ).toEqual([null, null]);
    expect(wholeFundOf(withFund(transfer, "Emergency", book), book)).toBe("Emergency");
    expect(wholeFundOf(spent, book)).toBe("");
    expect(
      wholeFundOf(
        [
          { account: "Assets:Bank:Checking", units: usd("-20.00") },
          { account: "Expenses:A", units: usd("10.00"), fund: "X" },
          { account: "Expenses:B", units: usd("10.00") },
        ],
        book
      )
    ).toBeNull();
  });

  it("is inherited by the items that replace the split that named it", () => {
    expect(
      inheritingFund(
        [{ account: "Expenses:A" }, { account: "Expenses:B", fund: "Y" }],
        [{ account: "Expenses:Fun", fund: "X" }]
      ).map((p) => p.fund)
    ).toEqual(["X", "Y"]);
  });
});

describe("ownerOf and fundName", () => {
  it("finds the nearest link in force", () => {
    expect(ownerOf(book.links, "Expenses:Healthcare:Pediatrician:Visits", "2026-02-01")).toEqual({
      fund: "Baby",
      from: "Expenses:Healthcare:Pediatrician",
    });
    expect(ownerOf(book.links, "Expenses:Groceries", "2025-12-31")).toBeNull();
    expect(
      ownerOf(
        [...book.links, { account: "Expenses:Groceries", fund: null, date: "2026-03-01" }],
        "Expenses:Groceries",
        "2026-03-02"
      )
    ).toBeNull();
  });

  it("checks names as the ledger does", () => {
    expect(fundName("  Rainy   Day ")).toEqual({ name: "Rainy Day" });
    expect(fundName("unallocated")).toEqual({
      problem: "Unallocated is what isn't in a fund: it can't be a fund's name",
    });
  });
});

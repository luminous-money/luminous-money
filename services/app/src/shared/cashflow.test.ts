import { describe, expect, it } from "vitest";

import { cashFlow, cashflowAccounts, flowOf, flowShares, type FlowPosting } from "./cashflow.js";

/** Kael's cases (2026-12-04/05), each a transaction and what cash flow makes of it. */
const accounts = [
  { name: "Assets:Bank", type: "asset" },
  { name: "Assets:Bank:Checking", type: "asset" },
  { name: "Assets:Brokerage", type: "asset", cashflow: true },
  { name: "Assets:HSA:Cash", type: "asset", cashflow: true },
  { name: "Assets:HSA:Investments", type: "asset" },
  { name: "Assets:Retirement:401k", type: "asset" },
  { name: "Assets:College-529", type: "asset" },
  { name: "Assets:Escrow", type: "asset" },
  { name: "Assets:Receivable", type: "asset" },
  { name: "Assets:Car", type: "asset" },
  { name: "Liabilities:Credit-Cards:Visa", type: "liability" },
  { name: "Liabilities:Loans:Mortgage", type: "liability" },
  { name: "Liabilities:Loans:Car", type: "liability" },
  { name: "Liabilities:Loans:Personal", type: "liability" },
];
const counted = cashflowAccounts(accounts);
const usd = (number: string) => ({ number, currency: "USD" });
const p = (account: string, number: string, extra: Partial<FlowPosting> = {}): FlowPosting => ({
  account,
  amount: usd(number),
  ...extra,
});
const flow = (...postings: FlowPosting[]) =>
  flowOf(
    { date: "2026-10-01", postings },
    "USD",
    (a) => counted(a).on,
    (a) => a.startsWith("Equity")
  ) / 100;

describe("cashflow accounts", () => {
  it("are as set, else as the nearest parent set, else banks, cash and cards, or one with a card", () => {
    expect(counted("Assets:Bank:Checking")).toEqual({ on: true, from: null });
    expect(counted("Liabilities:Credit-Cards:Visa")).toEqual({ on: true, from: null });
    expect(counted("Assets:Brokerage:VTI")).toEqual({ on: true, from: "Assets:Brokerage" });
    expect(counted("Assets:Retirement:401k")).toEqual({ on: false, from: null });
    expect(counted("Liabilities:Loans:Mortgage").on).toBe(false);
    const off = cashflowAccounts([...accounts, { name: "Assets:Bank", cashflow: false }]);
    expect(off("Assets:Bank:Checking")).toEqual({ on: false, from: "Assets:Bank" });
    const card = cashflowAccounts([{ name: "Assets:Wallet", type: "asset", cards: [{}] }]);
    expect(card("Assets:Wallet").on).toBe(true);
    const income = cashflowAccounts([{ name: "Assets:Bank", type: "income" }]);
    expect(income("Assets:Bank").on).toBe(false);
  });
});

describe("a transaction's cash flow", () => {
  it("1, 4, 5, 6, 15, 16: a paycheck brings in what lands in a cashflow account", () => {
    expect(
      flow(
        p("Income:Salary", "-6648.49"),
        p("Assets:Bank:Checking", "4743.81"),
        p("Assets:Retirement:401k", "858.34"),
        p("Assets:HSA:Cash", "729.17"),
        p("Expenses:Insurance", "317.17")
      )
    ).toBe(5472.98);
  });

  it("2: an opening balance isn't a flow", () => {
    expect(
      flow(p("Assets:Bank:Checking", "5000.00"), p("Equity:Opening-Balances", "-5000.00"))
    ).toBe(0);
    expect(
      flow(p("Assets:Retirement:401k", "9813.14"), p("Equity:Opening-Balances", "-9813.14"))
    ).toBe(0);
  });

  it("3: a lamp on the shared card for one of us is out", () => {
    expect(
      flow(p("Liabilities:Credit-Cards:Visa", "-40.00"), p("Assets:Receivable", "40.00"))
    ).toBe(-40);
  });

  it("7, 33: dinner and the card's fee are out; a refund is in", () => {
    expect(flow(p("Liabilities:Credit-Cards:Visa", "-62.10"), p("Expenses:Dining", "62.10"))).toBe(
      -62.1
    );
    expect(flow(p("Liabilities:Credit-Cards:Visa", "20.00"), p("Expenses:Dining", "-20.00"))).toBe(
      20
    );
  });

  it("8, 9, 32, 41: moves among cashflow accounts, buying a fund, paying the card aren't flows", () => {
    expect(flow(p("Assets:Bank:Checking", "-2000.00"), p("Assets:Brokerage", "2000.00"))).toBe(0);
    const fund = { amount: { number: "10", currency: "FSELX" }, weight: usd("1000.00") };
    expect(
      flow(p("Assets:Brokerage", "-1000.00"), { account: "Assets:Brokerage:FSELX", ...fund })
    ).toBe(0);
    expect(
      flow(p("Assets:Bank:Checking", "-500.00"), p("Liabilities:Credit-Cards:Visa", "500.00"))
    ).toBe(0);
  });

  it("10, 30: the mortgage's principal, interest and escrow are out; escrow paying the tax isn't", () => {
    expect(
      flow(
        p("Assets:Bank:Checking", "-1839.35"),
        p("Liabilities:Loans:Mortgage", "451.85"),
        p("Expenses:Interest", "937.50"),
        p("Assets:Escrow", "450.00")
      )
    ).toBe(-1839.35);
    expect(flow(p("Assets:Escrow", "-2550.00"), p("Expenses:Property-Tax", "2550.00"))).toBe(0);
  });

  it("11, 34, 36, 37: dividends, fees and gains inside retirement aren't flows", () => {
    expect(flow(p("Assets:Retirement:401k", "12.32"), p("Income:Dividends", "-12.32"))).toBe(0);
    expect(flow(p("Assets:Retirement:401k", "-21.39"), p("Expenses:Fund-Fees", "21.39"))).toBe(0);
  });

  it("12, 21: a dividend into the brokerage is in, as cash or reinvested", () => {
    expect(flow(p("Assets:Brokerage", "4.12"), p("Income:Dividends", "-4.12"))).toBe(4.12);
    const shares = { amount: { number: "0.1", currency: "VTI" }, weight: usd("4.12") };
    expect(
      flow({ account: "Assets:Brokerage:VTI", ...shares }, p("Income:Dividends", "-4.12"))
    ).toBe(4.12);
  });

  it("13, 14: a sale is in by its gain, out by its loss, the lot's cost known or not", () => {
    const sold = (weight: string | null) => ({
      account: "Assets:Brokerage:FSELX",
      amount: { number: "-60", currency: "FSELX" },
      weight: weight ? usd(weight) : null,
    });
    expect(
      flow(sold("-6000.00"), p("Assets:Brokerage", "8000.00"), p("Income:Gains", "-2000.00"))
    ).toBe(2000);
    expect(flow(sold(null), p("Assets:Brokerage", "8000.00"), p("Income:Gains", "-2000.00"))).toBe(
      2000
    );
    expect(
      flow(sold("-6000.00"), p("Assets:Brokerage", "4000.00"), p("Expenses:Losses", "2000.00"))
    ).toBe(-2000);
  });

  it("18, 27: a tax refund is in; the HSA's card paying a bill is out", () => {
    expect(flow(p("Assets:Bank:Checking", "812.00"), p("Expenses:Taxes", "-812.00"))).toBe(812);
    expect(flow(p("Assets:HSA:Cash", "-400.00"), p("Expenses:Medical", "400.00"))).toBe(-400);
  });

  it("the HSA's cash moving to its investments, the 529, a 401(k) contribution are out", () => {
    expect(flow(p("Assets:HSA:Cash", "-729.17"), p("Assets:HSA:Investments", "729.17"))).toBe(
      -729.17
    );
    expect(flow(p("Assets:Bank:Checking", "-400.00"), p("Assets:College-529", "400.00"))).toBe(
      -400
    );
  });

  it("29: the 529 paying tuition isn't a flow (it was out going in); a withdrawal is in", () => {
    expect(flow(p("Assets:College-529", "-5000.00"), p("Expenses:Tuition", "5000.00"))).toBe(0);
    expect(
      flow(p("Assets:Retirement:401k", "-1000.00"), p("Assets:Bank:Checking", "1000.00"))
    ).toBe(1000);
  });

  it("38, 39, 40: a car bought outright is out, sold is in; a car loan paying the dealer isn't", () => {
    expect(flow(p("Assets:Bank:Checking", "-30000.00"), p("Assets:Car", "30000.00"))).toBe(-30000);
    expect(flow(p("Assets:Car", "-10000.00"), p("Assets:Bank:Checking", "10000.00"))).toBe(10000);
    expect(flow(p("Liabilities:Loans:Car", "-30000.00"), p("Assets:Car", "30000.00"))).toBe(0);
  });

  it("a personal loan deposited is in; what it buys is out", () => {
    expect(
      flow(p("Liabilities:Loans:Personal", "-5000.00"), p("Assets:Bank:Checking", "5000.00"))
    ).toBe(5000);
  });

  it("26, 46: equity on either side isn't a flow", () => {
    expect(flow(p("Equity:External", "-1000.00"), p("Assets:Bank:Checking", "1000.00"))).toBe(0);
  });

  it("with tags, only the tagged splits outside the cashflow accounts", () => {
    const receipt = {
      date: "2026-10-03",
      postings: [
        p("Assets:Bank:Checking", "-75.00"),
        p("Expenses:Food", "50.00"),
        p("Expenses:Gifts", "25.00", { tags: ["gift"] }),
      ],
    };
    const isEquity = () => false;
    expect(flowOf(receipt, "USD", (a) => counted(a).on, isEquity, ["gift"])).toBe(-2500);
  });
});

describe("cash flow over months", () => {
  it("sums each month's in and out, this one so far, and the totals", () => {
    const found = cashFlow({
      transactions: [
        {
          date: "2026-09-15",
          postings: [p("Income:Salary", "-3000.00"), p("Assets:Bank:Checking", "3000.00")],
        },
        {
          date: "2026-09-20",
          postings: [p("Assets:Bank:Checking", "-1000.00"), p("Expenses:Rent", "1000.00")],
        },
        {
          date: "2026-10-02",
          postings: [p("Assets:Bank:Checking", "-400.00"), p("Assets:College-529", "400.00")],
        },
        {
          date: "2026-10-30",
          postings: [p("Assets:Bank:Checking", "-50.00"), p("Expenses:Food", "50.00")],
        },
      ],
      currency: "USD",
      today: "2026-10-15",
      months: 2,
      cashflow: (a) => counted(a).on,
      isEquity: (a) => a.startsWith("Equity"),
    });
    expect(found.months).toEqual([
      { month: "2026-09", in: 3000, out: 1000, net: 2000, partial: false },
      { month: "2026-10", in: 0, out: 400, net: -400, partial: true },
    ]);
    expect(found.totals).toEqual({ in: 3000, out: 1400, net: 1600, average_net: 800 });
  });
});

describe("a transaction's cash flow, by the splits it came from or went to", () => {
  const shares = (postings: FlowPosting[], tags: string[] = []) =>
    flowShares(
      { date: "2026-10-01", postings },
      "USD",
      (a) => counted(a).on,
      (a) => a.startsWith("Equity"),
      tags,
      (a) => (a.startsWith("Liabilities:Loans:Mortgage") ? "Expenses:Housing:Principal" : undefined)
    ).map((s) => [s.side, s.account, s.cents / 100]);

  it("a paycheck's net pay is its income's; what gross pay paid straight for isn't anything", () => {
    expect(
      shares([
        p("Income:Salary", "-6648.49"),
        p("Assets:Bank:Checking", "4743.81"),
        p("Assets:Retirement:401k", "858.34"),
        p("Assets:HSA:Investments", "300.00"),
        p("Expenses:Insurance", "746.34"),
      ])
    ).toEqual([["in", "Income:Salary", 4743.81]]);
  });

  it("a receipt's charge is its items', in proportion, a reward on it netted away", () => {
    expect(
      shares([
        p("Liabilities:Credit-Cards:Visa", "-95.00"),
        p("Expenses:Groceries", "80.00"),
        p("Expenses:Taxes", "20.00"),
        p("Income:Rewards", "-5.00"),
      ])
    ).toEqual([
      ["out", "Expenses:Groceries", 76],
      ["out", "Expenses:Taxes", 19],
    ]);
  });

  it("a mortgage payment's principal is what it counts as; escrow and moves out are To them", () => {
    expect(
      shares([
        p("Assets:Bank:Checking", "-1839.35"),
        p("Liabilities:Loans:Mortgage", "451.85"),
        p("Expenses:Housing:Interest", "937.50"),
        p("Assets:Escrow", "450.00"),
      ])
    ).toEqual([
      ["out", "Expenses:Housing:Principal", 451.85],
      ["out", "Expenses:Housing:Interest", 937.5],
      ["out", "Assets:Escrow", 450],
    ]);
    expect(
      shares([p("Assets:Bank:Checking", "-400.00"), p("Assets:College-529", "400.00")])
    ).toEqual([["out", "Assets:College-529", 400]]);
  });

  it("money back is in: a refund, a withdrawal; nothing inside or between, nor equity", () => {
    expect(shares([p("Assets:Bank:Checking", "30.00"), p("Expenses:Food", "-30.00")])).toEqual([
      ["in", "Expenses:Food", 30],
    ]);
    expect(
      shares([p("Assets:College-529", "-500.00"), p("Assets:Bank:Checking", "500.00")])
    ).toEqual([["in", "Assets:College-529", 500]]);
    expect(shares([p("Assets:College-529", "-9000.00"), p("Expenses:Tuition", "9000.00")])).toEqual(
      []
    );
    expect(
      shares([p("Assets:Bank:Checking", "-200.00"), p("Liabilities:Credit-Cards:Visa", "200.00")])
    ).toEqual([]);
    expect(shares([p("Assets:Bank:Checking", "1000.00"), p("Equity:Opening", "-1000.00")])).toEqual(
      []
    );
  });

  it("a sale's unbooked gain is the account it came out of; tags count only the tagged", () => {
    const sold = {
      account: "Assets:Brokerage:FSELX",
      amount: { number: "-60", currency: "FSELX" },
      weight: usd("-6000.00"),
    };
    expect(shares([sold, p("Assets:Brokerage", "8000.00")])).toEqual([
      ["in", "Assets:Brokerage:FSELX", 2000],
    ]);
    expect(
      shares(
        [
          p("Assets:Bank:Checking", "-75.00"),
          p("Expenses:Food", "50.00"),
          p("Expenses:Home", "25.00", { tags: ["gift"] }),
        ],
        ["gift"]
      )
    ).toEqual([["out", "Expenses:Home", 25]]);
  });

  it("shares in cents add up to the flow, the last taking what rounding left", () => {
    const found = shares([
      p("Assets:Bank:Checking", "-10.00"),
      p("Expenses:A", "3.33"),
      p("Expenses:B", "3.33"),
      p("Expenses:C", "3.34"),
    ]);
    expect(found.reduce((n, [, , amount]) => n + (amount as number), 0)).toBeCloseTo(10, 10);
  });
});

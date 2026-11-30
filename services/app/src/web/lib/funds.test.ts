import { describe, expect, it } from "vitest";

import type { FundBook } from "../../shared/funds.js";
import {
  effects,
  effectsInWords,
  holdingsOf,
  inherited,
  pickable,
  shortOf,
  signedMoney,
  suggestedFund,
} from "./funds.js";

const usd = (number: string) => ({ number, currency: "USD" });
const book: FundBook = {
  operating: "USD",
  accounts: [],
  links: [
    { account: "Expenses:Baby", fund: "Baby", date: "2026-01-01" },
    { account: "Assets:IRA", fund: "Retirement", date: "2026-01-01" },
  ],
};

describe("what a transaction does", () => {
  it("lists each fund, Unallocated last, in words", () => {
    const found = effects(
      [
        { account: "Assets:Checking", units: usd("-100.00") },
        { account: "Expenses:Baby:Toys", units: usd("60.00") },
        { account: "Expenses:Fun", units: usd("40.00") },
      ],
      book,
      "2026-02-01"
    );
    expect(found).toEqual([
      { fund: "Baby", amounts: [usd("-60.00")] },
      { fund: "Unallocated", amounts: [usd("-40.00")] },
    ]);
    expect(effectsInWords(found)).toBe("Baby −$60.00 · Unallocated −$40.00");
    expect(signedMoney("0", "USD")).toBe("+$0.00");
  });

  it("says what a blank split inherits", () => {
    expect(inherited(book, "Expenses:Baby", "2026-02-01")).toBe("Baby");
    expect(inherited(book, "Expenses:Baby:Toys", "2026-02-01")).toBe("Baby, from Expenses:Baby");
    expect(inherited(book, "Expenses:Fun", "2026-02-01")).toBeNull();
  });
});

describe("pickers", () => {
  const listing = {
    currency: "USD",
    funds: [
      { name: "Escrow", kind: "goal" as const, muted: true, holdings: [] },
      { name: "Groceries", kind: "budget" as const, holdings: [] },
      { name: "Old", kind: "goal" as const, archived: "2026-01-01", holdings: [] },
      { name: "Wedding", kind: "goal" as const, holdings: [] },
    ],
  };

  it("offer active funds, muted ones last, by kind", () => {
    expect(pickable(listing).map((f) => f.name)).toEqual(["Groceries", "Wedding", "Escrow"]);
    expect(pickable(listing, "goal").map((f) => f.name)).toEqual(["Wedding", "Escrow"]);
    expect(pickable(listing, "goal", "Old").map((f) => f.name)).toEqual([
      "Old",
      "Wedding",
      "Escrow",
    ]);
  });
});

describe("shares (Funds B)", () => {
  const listing = {
    currency: "USD",
    funds: [
      {
        name: "Wedding",
        kind: "goal" as const,
        holdings: [{ amount: { number: "20", currency: "VTI" } }],
      },
      { name: "Emergency", kind: "goal" as const, holdings: [] },
    ],
    unallocated_holdings: [],
  };

  it("finds a share a fund doesn't have, and the one fund that could have given it", () => {
    const holdings = holdingsOf(listing);
    const now = [
      { fund: "Unallocated", amounts: [{ number: "-10", currency: "VTI" }, usd("3000.00")] },
    ];
    const short = shortOf(now, null, holdings);
    expect(short).toEqual([
      { fund: "Unallocated", currency: "VTI", number: "-10", had: "0", takes: "10" },
    ]);
    expect(suggestedFund(short, holdings, ["Wedding", "Emergency"])).toBe("Wedding");
    // What it did as saved is given back first.
    expect(shortOf(now, now, holdings)).toEqual([]);
  });
});

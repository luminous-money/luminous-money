import { expect, it } from "vitest";

import {
  drilledInto,
  EMPTY,
  leftOut,
  levelsQuery,
  parseLevels,
  toggled,
  withLevel,
} from "./breakdownLevels.js";

it("reads each level's page size and what it leaves out from the address, and writes it back", () => {
  const query = [
    "side=expenses",
    "breakdown[expenses][pg][size]=12",
    "breakdown[expenses][exclude][accounts][]=Expenses%3AFood",
    "breakdown[expenses][exclude][accounts][]=Expenses%3AHome",
    "breakdown[Expenses:Food][exclude][transactions][]=t1",
  ].join("&");
  const levels = parseLevels(query);
  expect(levels.get("expenses")).toEqual({
    size: 12,
    accounts: ["Expenses:Food", "Expenses:Home"],
    transactions: [],
  });
  expect(levels.get("Expenses:Food")).toEqual({ size: 6, accounts: [], transactions: ["t1"] });
  expect(parseLevels(levelsQuery(levels).join("&"))).toEqual(levels);
});

it("ignores what isn't a level's, and a page smaller than the first", () => {
  expect(parseLevels("breakdown[x][pg][size]=3&breakdown[x][other][size]=9&of=A").size).toBe(0);
});

it("keeps only levels that differ from the start, and drilling starts a level afresh", () => {
  const one = withLevel(new Map(), "expenses", { ...EMPTY, accounts: ["Expenses:Food"] });
  const two = withLevel(one, "Expenses:Home", { ...EMPTY, size: 12 });
  const three = withLevel(two, "Expenses:Home:Repairs", { ...EMPTY, transactions: ["t"] });
  expect([...drilledInto(three, "Expenses:Home").keys()]).toEqual(["expenses"]);
  expect(withLevel(three, "expenses", EMPTY).has("expenses")).toBe(false);
  expect(levelsQuery(withLevel(new Map(), "expenses", EMPTY))).toEqual([]);
});

it("toggles, and leaves out an account's children with it", () => {
  expect(toggled(["a"], "b")).toEqual(["a", "b"]);
  expect(toggled(["a", "b"], "a")).toEqual(["b"]);
  expect(leftOut(["Expenses:Food"], "Expenses:Food:Coffee")).toBe(true);
  expect(leftOut(["Expenses:Food"], "Expenses:Foodstuffs")).toBe(false);
});

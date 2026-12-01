import { describe, expect, it } from "vitest";

import { inline, linkTarget, markdown, pageFromPath } from "./luText.js";

describe("Lu's links", () => {
  it("open what they name in the app", () => {
    expect(linkTarget("lu://account/b1/Expenses:Food:Groceries")).toEqual({
      path: "/books/b1/accounts/Expenses:Food:Groceries",
      kind: "account",
    });
    expect(linkTarget("lu://fund/b1/Dining%20Out")).toEqual({
      path: "/books/b1/funds/Dining%20Out",
      kind: "fund",
    });
    expect(linkTarget("lu://tag/b1/kitchen")!.path).toBe("/books/b1/transactions?tag=kitchen");
    expect(linkTarget("lu://page/b1/budgets")!.path).toBe("/books/b1/budgets");
  });

  it("go nowhere outside the app", () => {
    expect(linkTarget("https://evil.example/")).toBeNull();
    expect(linkTarget("lu://page/b1/https://evil.example")).toBeNull();
    expect(linkTarget("lu://page/b1/../../ui")).toBeNull();
    expect(linkTarget("lu://nothing/b1/x")).toBeNull();
  });
});

describe("Lu's Markdown", () => {
  it("reads bold, italic, code and app links; other links stay text", () => {
    expect(
      inline("**Moved** 3 to [Groceries](lu://account/b1/Expenses:Groceries), see `x`")
    ).toEqual([
      { type: "strong", children: [{ type: "text", text: "Moved" }] },
      { type: "text", text: " 3 to " },
      {
        type: "link",
        text: "Groceries",
        path: "/books/b1/accounts/Expenses:Groceries",
        kind: "account",
      },
      { type: "text", text: ", see " },
      { type: "code", text: "x" },
    ]);
    expect(inline("[click](https://evil.example)")).toEqual([
      { type: "text", text: "click (https://evil.example)" },
    ]);
  });

  it("reads paragraphs, headings, lists and code", () => {
    expect(
      markdown("## Done\n\nFirst\nsecond\n\n- one\n- two\n1. a\n\n```\n<b>x</b>\n```").map(
        (b) => b.type
      )
    ).toEqual(["h", "p", "ul", "ol", "pre"]);
  });
});

describe("the page a path is", () => {
  it("names the page, its book and what it's about", () => {
    expect(
      pageFromPath("/books/b1/accounts/Assets:Checking", "", [{ id: "b1", name: "Household" }])
    ).toEqual({
      book: "b1",
      book_name: "Household",
      title: "an account's ledger",
      path: "/books/b1/accounts/Assets:Checking",
      subject: { kind: "account", ref: "Assets:Checking" },
    });
    expect(pageFromPath("/books/b1/transactions", "tag=kitchen", []).path).toBe(
      "/books/b1/transactions?tag=kitchen"
    );
  });
});

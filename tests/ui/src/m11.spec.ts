/** M11: budgets, on their page, an account's ledger and editor, and home. */
import { expect, type Page } from "@playwright/test";

import { test } from "./fixtures.js";
import { openMore, setUpUser, stored } from "./support.js";

const GROCERIES = "Expenses:Food:Groceries";
const today = () => new Date().toLocaleDateString("en-CA");
const thisMonth = () => `${today().slice(0, 7)}-01`;

/** A user whose checking account paid for groceries today, and their book. */
async function withGroceries(page: Page, spent: string) {
  const { session, book, account } = await setUpUser(page);
  const ledger = session.ledger;
  const path = { book_id: book.id };
  await ledger.POST("/api/ledger/v1/books/{book_id}/accounts", {
    params: { path },
    body: { name: GROCERIES, kind: "leaf" },
  });
  const spend = (number: string, flag = "*") =>
    ledger.POST("/api/ledger/v1/books/{book_id}/transactions", {
      params: { path },
      body: {
        date: today(),
        flag,
        payee: "Grocer",
        narration: "",
        postings: [
          { account, units: { number: `-${number}`, currency: "USD" } },
          { account: GROCERIES },
        ],
      },
    });
  await spend(spent);
  const budget = (name: string, amount: string, unit: "week" | "month" = "month") =>
    ledger.PUT("/api/ledger/v1/books/{book_id}/budgets/{account}", {
      params: { path: { book_id: book.id, account: name } },
      body: { start: thisMonth(), amount, unit, every: 1 },
    });
  return { book: book.id, spend, budget };
}

test("a budget is added on Budgets, and its bar moves as money's spent", async ({ page }) => {
  const { book, spend } = await withGroceries(page, "100.00");
  await page.goto(`/ui/books/${book}/budgets`);
  await expect(page.getByText("No budgets yet")).toBeVisible();

  await page.getByRole("button", { name: "+ Add" }).click();
  await page.getByRole("button", { name: /Budget for/ }).click();
  await page.getByRole("combobox", { name: "Budget for" }).fill("Groceries");
  await page.getByRole("option", { name: GROCERIES }).click();
  await page.getByRole("textbox", { name: "Amount" }).fill("400");
  await page.getByRole("button", { name: "Save" }).click();

  const bar = page.getByRole("meter", { name: `${GROCERIES}'s budget` });
  await expect(bar).toHaveAttribute("aria-valuetext", "$100.00 of $400.00");
  await spend("50.00");
  await page.reload();
  await expect(bar).toHaveAttribute("aria-valuetext", "$150.00 of $400.00");
  await expect(page.getByRole("region", { name: "Expenses" })).toContainText("$250.00 left");

  // A new budget is starred for whoever set it: it's on their home page.
  await expect(page.getByRole("button", { name: `Star ${GROCERIES}'s budget` })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  await page.goto(`/ui/books/${book}`);
  await expect(page.getByRole("region", { name: "Budgets" })).toContainText("Groceries");
});

test("starred budgets are on home, in a card of their own; with none starred, there's none", async ({
  page,
}) => {
  const { book, budget } = await withGroceries(page, "100.00");
  await budget(GROCERIES, "400"); // set elsewhere (the API): not starred
  await page.goto(`/ui/books/${book}`);
  const card = page.getByRole("region", { name: "Budgets" });
  await expect(page.getByRole("region", { name: "Accounts" })).toBeVisible();
  await expect(card).toHaveCount(0);

  await page.goto(`/ui/books/${book}/budgets`);
  const star = page.getByRole("button", { name: `Star ${GROCERIES}'s budget` });
  await expect(star).toHaveAttribute("aria-pressed", "false");
  await star.click();
  await expect(star).toHaveAttribute("aria-pressed", "true");

  await page.goto(`/ui/books/${book}`);
  await expect(card.getByRole("heading", { name: "Budgets" })).toBeVisible();
  // Under the month's spending, above recent transactions.
  const top = async (name: string) => (await page.getByRole("region", { name }).boundingBox())!.y;
  await expect(page.getByRole("region", { name: "Recent transactions" })).toBeVisible();
  expect(await top("Spent this month")).toBeLessThan(await top("Budgets"));
  expect(await top("Budgets")).toBeLessThan(await top("Recent transactions"));
  await expect(card.getByRole("meter", { name: "Groceries's budget" })).toHaveAttribute(
    "aria-valuetext",
    "$100.00 of $400.00"
  );
  await expect(card).toContainText("$300.00 left");
  // A row opens Reports, drilled into its account.
  await card.getByRole("link", { name: /^Groceries/ }).click();
  await expect(page.getByRole("heading", { name: "Reports" })).toBeVisible();
  await expect(page).toHaveURL(/reports\?of=Expenses%3AFood%3AGroceries/);
  const breakdown = page.getByRole("region", { name: "Breakdown" });
  await expect(breakdown.getByRole("navigation", { name: "Drilled into" })).toContainText(
    "Groceries"
  );
  await expect(breakdown.getByRole("list", { name: "Transactions under Groceries" })).toBeVisible();

  await page.goto(`/ui/books/${book}/budgets`);
  await star.click();
  await expect(star).toHaveAttribute("aria-pressed", "false");
  await page.goto(`/ui/books/${book}`);
  await expect(page.getByRole("region", { name: "Accounts" })).toBeVisible();
  await expect(card).toHaveCount(0);
});

test("a node's budget keeps what's not under its accounts' as Other, and restates per month", async ({
  page,
}) => {
  const { book, budget } = await withGroceries(page, "100.00");
  await budget("Expenses", "1000");
  await budget(GROCERIES, "100", "week");
  await page.goto(`/ui/books/${book}/budgets`);

  await expect(page.getByRole("meter", { name: "Other in Expenses" })).toBeVisible();
  await page.getByRole("radio", { name: "Per month" }).click();
  await expect(page.getByRole("meter", { name: `${GROCERIES}'s budget` })).toHaveAttribute(
    "aria-valuetext",
    "$100.00 of $434.82" // $100 a week, per month
  );
  await expect(page.getByRole("meter", { name: "Other in Expenses" })).toHaveAttribute(
    "aria-valuetext",
    "$0.00 of $565.18"
  );
});

test("the ledger and home show how it's going, and the editor changes it", async ({ page }) => {
  const { book, budget } = await withGroceries(page, "100.00");
  await budget(GROCERIES, "400");

  await page.goto(`/ui/books/${book}`);
  await expect(page.getByRole("region", { name: "Spent this month" })).toContainText(
    "of $400 budgeted"
  );

  await page.goto(`/ui/books/${book}/accounts/${encodeURIComponent(GROCERIES)}`);
  await expect(page.getByRole("link", { name: "Budget" })).toContainText("this month");

  await page.goto(`/ui/books/${book}/accounts/${encodeURIComponent(GROCERIES)}/edit`);
  const card = page.getByRole("region", { name: "Budget" });
  await card.getByRole("textbox", { name: "Amount" }).fill("500");
  await card.getByRole("button", { name: "Save" }).click();
  await expect(card.getByRole("meter")).toHaveAttribute("aria-valuetext", "$100.00 of $500.00");

  await card.getByRole("button", { name: "Remove" }).click();
  await expect(card.getByRole("meter")).toHaveCount(0);
});

test("a transaction excluded from budgets still counts, but not against them", async ({ page }) => {
  const { book, budget, spend } = await withGroceries(page, "100.00");
  await budget(GROCERIES, "400");
  await page.goto(`/ui/books/${book}/accounts/${encodeURIComponent(GROCERIES)}`);
  await page
    .getByRole("list", { name: "Transactions" })
    .getByRole("button", { name: /Grocer/ })
    .click();
  await openMore(page);
  await page.getByRole("checkbox", { name: "Exclude from budget" }).check();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved")).toBeVisible();

  await page.goto(`/ui/books/${book}/budgets`);
  const bar = page.getByRole("meter", { name: `${GROCERIES}'s budget` });
  await expect(bar).toHaveAttribute("aria-valuetext", "$0.00 of $400.00");

  // In review, straight from the card.
  const { data } = await spend("30.00", "!");
  await page.goto(`/ui/books/${book}/review`);
  await openMore(page.getByRole("article"));
  await page.getByRole("article").getByRole("checkbox", { name: "Exclude from budget" }).check();
  await expect.poll(async () => (await stored(book, data!.id)).meta?.budget).toBe(false);
});

test("a spending budget's target is a tick on its bar, where it turns amber", async ({ page }) => {
  const { book, spend } = await withGroceries(page, "500.00");
  await page.goto(`/ui/books/${book}/budgets`);
  await page.getByRole("button", { name: "+ Add" }).click();
  await page.getByRole("button", { name: /Budget for/ }).click();
  await page.getByRole("combobox", { name: "Budget for" }).fill("Groceries");
  await page.getByRole("option", { name: GROCERIES }).click();
  await page.getByRole("textbox", { name: "Amount" }).fill("1000");
  await page.getByRole("textbox", { name: "Target" }).fill("1200");
  await expect(page.getByText("A target is no more than the budget.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save" })).toBeDisabled();
  await page.getByRole("textbox", { name: "Target" }).fill("600");
  await page.getByRole("button", { name: "Save" }).click();

  const bar = page.getByRole("meter", { name: `${GROCERIES}'s budget` });
  await expect(bar).toHaveAttribute("aria-valuetext", "$500.00 of $1,000.00, target $600.00");
  await expect(bar).not.toHaveClass(/near/);
  await expect(bar.locator(".budget-tick")).toHaveAttribute("style", /left: 60%/);
  // What's left is still against the whole budget.
  await expect(page.getByRole("region", { name: "Expenses" })).toContainText("$500.00 left");

  await spend("100.00");
  await page.reload();
  await expect(bar).toHaveClass(/near/);

  // Cleared, it's as before: amber only past 90%.
  await page.getByRole("button", { name: `Change the budget for ${GROCERIES}` }).click();
  await page.getByRole("textbox", { name: "Target" }).fill("");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(bar).toHaveAttribute("aria-valuetext", "$600.00 of $1,000.00");
  await expect(bar).not.toHaveClass(/near/);
  await expect(bar.locator(".budget-tick")).toHaveCount(0);
});

test("an income budget has no target", async ({ page }) => {
  const { session, book } = await setUpUser(page);
  await session.ledger.POST("/api/ledger/v1/books/{book_id}/accounts", {
    params: { path: { book_id: book.id } },
    body: { name: "Income:Salary", kind: "leaf" },
  });
  await page.goto(`/ui/books/${book.id}/budgets`);
  await page.getByRole("button", { name: "+ Add" }).click();
  await page.getByRole("button", { name: /Budget for/ }).click();
  await page.getByRole("combobox", { name: "Budget for" }).fill("Salary");
  await page.getByRole("option", { name: "Income:Salary" }).click();
  await expect(page.getByRole("textbox", { name: "Amount" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Target" })).toHaveCount(0);
});

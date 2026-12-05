/** Budgets and goals: budgets on their page (New budget, the bar and its target, the monthly
 * total and Other), on home and an account's ledger, and a cover told in Notifications and
 * replaced by a move. */
import { expect, type Page } from "@playwright/test";

import { test } from "./fixtures.js";
import { setUpUser } from "./support.js";

const GROCERIES = "Expenses:Food:Groceries";
const today = () => new Date().toLocaleDateString("en-CA");
const thisMonth = () => `${today().slice(0, 7)}-01`;
const usd = (number: string) => ({ number, currency: "USD" });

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
        postings: [{ account, units: usd(`-${number}`) }, { account: GROCERIES }],
      },
    });
  await spend(spent);
  /** A budget by the API: the fund, its amount from this month, and its account. */
  const budget = async (name: string, amount: string) => {
    await ledger.POST("/api/ledger/v1/books/{book_id}/funds", {
      params: { path },
      body: { name, kind: "budget", muted: false },
    });
    await ledger.PUT("/api/ledger/v1/books/{book_id}/funds/{name}/budget", {
      params: { path: { book_id: book.id, name } },
      body: { start: thisMonth(), amount, unit: "month", every: 1, rollover: false, top_up: false },
    });
    await ledger.POST("/api/ledger/v1/books/{book_id}/fund-accounts", {
      params: { path },
      body: { account: GROCERIES, fund: name, date: thisMonth() },
    });
  };
  return { session, book: book.id, account, spend, budget };
}

test("New budget pays for its account, its bar moves as money's spent, and it's on home", async ({
  page,
}) => {
  const { book, spend } = await withGroceries(page, "100.00");
  await page.goto(`/ui/books/${book}/budgets`);
  await expect(page.getByRole("region", { name: "About budgets" })).toBeVisible();

  await page.getByRole("button", { name: "New budget" }).click();
  const dialog = page.getByRole("dialog", { name: "New budget" });
  await dialog.getByRole("textbox", { name: "Name" }).fill("Groceries");
  await dialog.getByRole("combobox", { name: "Pays for" }).selectOption(GROCERIES);
  await dialog.getByRole("textbox", { name: "Amount" }).fill("400");
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(dialog).toBeHidden();

  const bar = page.getByRole("meter", { name: "Groceries's budget" });
  await expect(bar).toHaveAttribute("aria-valuetext", "$100.00 of $400.00");
  await spend("50.00");
  await page.reload();
  await expect(bar).toHaveAttribute("aria-valuetext", "$150.00 of $400.00");
  await expect(page.getByRole("listitem").filter({ has: bar })).toContainText("$250.00 left");

  // Starred when it was made: on home, opening its page.
  await page.goto(`/ui/books/${book}`);
  const card = page.getByRole("region", { name: "Budgets" });
  await expect(card.getByRole("meter", { name: "Groceries's budget" })).toHaveAttribute(
    "aria-valuetext",
    "$150.00 of $400.00"
  );
  await card.getByRole("link", { name: /Groceries/ }).click();
  await expect(page).toHaveURL(/\/funds\/Groceries$/);
  await expect(page.getByRole("region", { name: "Accounts" })).toContainText(GROCERIES);

  // The account's ledger shows how its budget's going.
  await page.goto(`/ui/books/${book}/accounts/${encodeURIComponent(GROCERIES)}`);
  await expect(page.getByRole("link", { name: "Budget" })).toContainText("$150.00 of $400.00");
});

test("a budget's target is a tick on its bar, set from its page; the monthly total makes Other", async ({
  page,
}) => {
  const { book, budget } = await withGroceries(page, "100.00");
  await budget("Groceries", "400");
  await page.goto(`/ui/books/${book}/funds/Groceries`);
  await page.getByRole("button", { name: "Budget…" }).click();
  const form = page.getByRole("form", { name: "Budget for Groceries" });
  await form.getByRole("textbox", { name: "Target" }).fill("300");
  await form
    .getByRole("combobox", { name: "What's left" })
    .selectOption({ label: "Stays (rolls over)" });
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();

  await page.goto(`/ui/books/${book}/budgets`);
  await expect(page.getByRole("meter", { name: "Groceries's budget" })).toHaveAttribute(
    "aria-valuetext",
    "$100.00 of $400.00, target $300.00"
  );

  const month = page.getByRole("region", { name: "This month" });
  await expect(month).toContainText("No monthly total yet");
  await month.getByRole("button", { name: "Set…" }).click();
  await month.getByRole("textbox", { name: "Monthly total" }).fill("1000");
  await month.getByRole("button", { name: "Save" }).click();
  await expect(month).toContainText("Budgets $400.00 a month · Other $0.00 of $600.00");
  await expect(month.getByRole("meter", { name: "This month's spending" })).toHaveAttribute(
    "aria-valuetext",
    "$100.00 of $1,000.00"
  );
});

test("rolling over, a budget can top up to its amount; the choice is only there rolling over", async ({
  page,
}) => {
  const { session, book, budget } = await withGroceries(page, "100.00");
  await budget("Groceries", "400");
  await page.goto(`/ui/books/${book}/funds/Groceries`);
  await page.getByRole("button", { name: "Budget…" }).click();
  const form = page.getByRole("form", { name: "Budget for Groceries" });
  const topUp = form.getByRole("radio", { name: /Top up to the amount/ });
  await expect(topUp).toHaveCount(0);
  await form
    .getByRole("combobox", { name: "What's left" })
    .selectOption({ label: "Stays (rolls over)" });
  await expect(form.getByRole("radio", { name: /Add the whole amount/ })).toBeChecked();
  await topUp.check();
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden();

  const { data } = await session.ledger.GET("/api/ledger/v1/books/{book_id}/funds", {
    params: { path: { book_id: book } },
  });
  const version = (data?.budgets ?? []).find((b) => b.fund === "Groceries");
  expect([version?.rollover, version?.top_up]).toEqual([true, true]);
  // Opened again, it says so.
  await page.getByRole("button", { name: "Budget…" }).click();
  await expect(topUp).toBeChecked();
});

test("overspending is covered by Unallocated, told in Notifications, and a move takes its place", async ({
  page,
}) => {
  const { session, book, budget } = await withGroceries(page, "500.00");
  await budget("Groceries", "400");
  const path = { book_id: book };
  await session.ledger.POST("/api/ledger/v1/books/{book_id}/funds", {
    params: { path },
    body: { name: "Emergency", kind: "goal", muted: false },
  });
  await session.ledger.POST("/api/ledger/v1/books/{book_id}/fund-moves", {
    params: { path },
    body: {
      date: thisMonth(),
      from_fund: "Unallocated",
      to_fund: "Emergency",
      amount: usd("300.00"),
    },
  });

  await page.goto(`/ui/books/${book}/budgets`);
  await expect(
    page
      .getByRole("listitem")
      .filter({ has: page.getByRole("meter", { name: "Groceries's budget" }) })
  ).toContainText("Unallocated covered $100.00");

  await page.goto(`/ui/books/${book}/notifications`);
  const notice = page.getByRole("listitem").filter({ hasText: "Unallocated covered Groceries" });
  await expect(notice).toContainText("Groceries went $100.00 below zero");
  await notice.getByRole("button", { name: "Take it from…" }).click();
  const dialog = page.getByRole("dialog", { name: "Move money" });
  await expect(dialog.getByRole("combobox", { name: "From" })).toHaveValue("Emergency");
  await expect(dialog.getByRole("combobox", { name: "To" })).toHaveValue("Groceries");
  await dialog.getByRole("button", { name: "Move" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Nothing needs you right now.")).toBeVisible();
});

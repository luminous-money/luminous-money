/** Budgets and goals: budgets on their page (New budget, the bar and its target, the monthly
 * total and Other), on home and an account's ledger, and the Covers page: confirming,
 * taking one from another fund, and changing past ones. */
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

test("covers wait on their page, told once in Notifications: confirmed, or taken from another fund, and changed later", async ({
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

  // One notification, leading to Covers.
  await page.goto(`/ui/books/${book}/notifications`);
  const notice = page.getByRole("listitem").filter({ hasText: "A cover to confirm" });
  await expect(notice).toContainText("Unallocated covered Groceries by $100.00");
  await expect(notice.getByRole("button", { name: "Dismiss" })).toHaveCount(0);
  await notice.getByRole("link", { name: /See the cover/ }).click();
  await expect(page.getByRole("heading", { name: "Covers", level: 1 })).toBeVisible();

  // Taken from Emergency instead: it's a past cover, by Emergency.
  const waiting = page.getByRole("region", { name: "To confirm" });
  const past = page.getByRole("region", { name: "Past covers" });
  await expect(waiting).toContainText("Went $100.00 below zero");
  await waiting.getByRole("button", { name: "Take it from…" }).click();
  const dialog = page.getByRole("dialog", { name: "Move money" });
  await expect(dialog.getByRole("combobox", { name: "From" })).toHaveValue("Emergency");
  await expect(dialog.getByRole("combobox", { name: "To" })).toHaveValue("Groceries");
  await dialog.getByRole("button", { name: "Move", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(waiting).toContainText("Nothing to confirm.");
  await expect(past).toContainText("From Emergency");

  // Changed to cover some of it, Unallocated covers the rest, to be confirmed.
  await past.getByRole("button", { name: "Change…" }).click();
  const change = page.getByRole("dialog", { name: "Change the move" });
  await change.getByRole("textbox", { name: /Amount|USD/ }).fill("60.00");
  await change.getByRole("button", { name: "Save" }).click();
  await expect(change).toBeHidden();
  await expect(waiting).toContainText("From Unallocated");
  await expect(waiting).toContainText("$40.00");
  await waiting.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(waiting).toContainText("Nothing to confirm.");
  // Kept, and still there to change; the bell has nothing.
  await page.reload();
  await expect(past).toContainText("From Unallocated");
  await expect(past.getByRole("button", { name: "Take it from…" })).toBeEnabled();
  await page.goto(`/ui/books/${book}/notifications`);
  await expect(page.getByText("Nothing needs you right now.")).toBeVisible();
});

test("notifications are dismissed each on its own, several at once", async ({ page }) => {
  const { book } = await withGroceries(page, "5.00");
  const note = (id: string) => ({
    id,
    kind: "bank-feed",
    added: "2026-12-01T00:00:00Z",
    dismissable: true,
    title: `Bank ${id}`,
    detail: "A problem",
  });
  // The server's queue, and dismissals that wait until they're let go, out of order.
  let queue = ["one", "two", "three"].map(note);
  const held = new Map<string, () => void>();
  await page.route(`**/api/app/v1/books/${book}/notifications`, (route) =>
    route.fulfill({ json: queue })
  );
  await page.route(`**/api/app/v1/books/${book}/notifications/*/dismissed`, async (route) => {
    const id = route.request().url().split("/").at(-2)!;
    // Answered with the queue as it was when asked, still holding the others being dismissed.
    const stale = queue.filter((n) => n.id !== id);
    await new Promise<void>((go) => held.set(id, go));
    queue = queue.filter((n) => n.id !== id);
    await route.fulfill({ json: stale });
  });
  await page.goto(`/ui/books/${book}/notifications`);
  const card = (id: string) => page.getByRole("listitem").filter({ hasText: `Bank ${id}` });
  await card("one").getByRole("button", { name: "Dismiss" }).click();
  await expect(card("one").getByRole("button", { name: "Dismissing…" })).toBeDisabled();
  await expect(card("one").getByText("Dismiss", { exact: true })).toBeHidden();
  await expect(card("three").getByRole("button", { name: "Dismiss" })).toBeEnabled();
  await card("two").getByRole("button", { name: "Dismiss" }).click();
  await expect(card("two").getByRole("button", { name: "Dismissing…" })).toBeDisabled();
  await expect.poll(() => held.size).toBe(2);
  held.get("two")!();
  await expect(card("two")).toHaveCount(0);
  await expect(card("one").getByRole("button", { name: "Dismissing…" })).toBeDisabled();
  held.get("one")!();
  await expect(card("one")).toHaveCount(0);
  await expect(card("two")).toHaveCount(0);
  await expect(card("three").getByRole("button", { name: "Dismiss" })).toBeEnabled();
});

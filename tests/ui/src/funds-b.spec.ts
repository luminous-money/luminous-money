/**
 * Shares in goals (Funds B, kept by Budgets and goals). Move money with two amounts (one typed in
 * dollars) and the holdings it leaves; a review card's From fund and To fund on a trade; a sale
 * that needs a fund, from the bell through Notifications to review (the only fund that could
 * have sold, suggested); an IRA joining Retirement, previewed in the account editor; and a goal
 * held in shares spending dollars (quiet), then overspent (red, and told in Notifications).
 */
import { expect, type Page } from "@playwright/test";

import { test } from "./fixtures.js";
import { importText, logIn, openMore, stored } from "./support.js";

const CASH = "Assets:Brokerage:Fidelity:Cash";
const VTI = "Assets:Brokerage:Fidelity:VTI";
const IRA = "Assets:Retirement:Roth-IRA";
const TEXT = `option "operating_currency" "USD"
2026-01-01 open Assets:Bank:Checking USD
2026-01-01 open ${CASH} USD
2026-01-01 open Assets:Brokerage:Fidelity:FXAIX
2026-01-01 open ${VTI}
2026-01-01 open ${IRA}:Cash USD
2026-01-01 open ${IRA}:FXAIX
2026-01-01 open Income:Capital-Gains
2026-01-01 open Equity:Opening-Balances

2026-01-01 * "Opening balance"
  ${CASH}  6000.00 USD
  Assets:Brokerage:Fidelity:FXAIX  200 FXAIX {150.00 USD}
  ${VTI}  50 VTI {250.00 USD}
  Equity:Opening-Balances

2026-01-01 * "Opening balance"
  ${IRA}:Cash  500.00 USD
  ${IRA}:FXAIX  20 FXAIX {100.00 USD}
  Equity:Opening-Balances

2026-11-01 price FXAIX 200.00 USD
2026-11-01 price VTI 300.00 USD
`;
const amount = (number: string, currency = "USD") => ({ number, currency });

/** A new user's book holding the brokerage and the IRA, with the funds named. */
async function sharesBook(page: Page, funds: string[]) {
  const session = await logIn(page);
  const { data } = await session.ledger.POST("/api/ledger/v1/books", { body: { name: "Ours" } });
  const book = data!.id;
  await importText(book, TEXT);
  for (const name of funds)
    await session.ledger.POST("/api/ledger/v1/books/{book_id}/funds", {
      params: { path: { book_id: book } },
      body: { name, kind: "goal", muted: false, description: null, target: null },
    });
  const move = (to: string, number: string, currency = "USD") =>
    session.ledger.POST("/api/ledger/v1/books/{book_id}/fund-moves", {
      params: { path: { book_id: book } },
      body: {
        date: "2026-11-02",
        from_fund: "Unallocated",
        to_fund: to,
        amount: amount(number, currency),
        note: null,
      },
    });
  return { session, book, move };
}

test("Move money with two amounts, one typed in dollars; the Funds page shows holdings", async ({
  page,
}) => {
  const { book } = await sharesBook(page, ["Emergency", "Wedding"]);
  await page.goto(`/ui/books/${book}/goals`);
  await page.getByRole("button", { name: "Move money" }).click();
  const dialog = page.getByRole("dialog", { name: "Move money" });
  await dialog.getByRole("combobox", { name: "To" }).selectOption("Emergency");
  await dialog.getByRole("textbox", { name: "Amount of Cash" }).fill("4000");
  await dialog.getByRole("button", { name: "+ Another amount" }).click();
  await dialog
    .getByRole("group", { name: "FXAIX in" })
    .getByRole("button", { name: "Dollars" })
    .click();
  await dialog.getByRole("textbox", { name: "Amount of FXAIX" }).fill("8000");
  await expect(dialog).toContainText("$8,000.00 is 40 FXAIX at $200.00");
  await expect(dialog).toContainText(
    "Unallocated −$4,000.00 and −40 FXAIX → Emergency +$4,000.00 and +40 FXAIX"
  );
  await dialog.getByRole("button", { name: "Move", exact: true }).click();
  await expect(dialog).toHaveCount(0);

  const emergency = page.getByRole("link", { name: /Emergency/ }).first();
  await expect(emergency).toContainText("$12,000.00");
  await expect(emergency).toContainText("$4,000.00 · 40 FXAIX");

  // More shares than a fund has: Move waits.
  await page.getByRole("button", { name: "Move money" }).click();
  await dialog.getByRole("combobox", { name: "From" }).selectOption("Emergency");
  await dialog.getByRole("combobox", { name: "To" }).selectOption("Wedding");
  await dialog.getByRole("combobox", { name: "Of" }).selectOption("FXAIX");
  await dialog.getByRole("textbox", { name: "Amount of FXAIX" }).fill("41");
  await expect(dialog).toContainText("Emergency has 40 FXAIX");
  await expect(dialog.getByRole("button", { name: "Move", exact: true })).toBeDisabled();
});

test("a trade's From fund and To fund on its review card: To follows From", async ({ page }) => {
  const { session, book, move } = await sharesBook(page, ["Emergency"]);
  await move("Emergency", "3000.00");
  const { data: t } = await session.ledger.POST("/api/ledger/v1/books/{book_id}/transactions", {
    params: { path: { book_id: book } },
    body: {
      date: "2026-11-03",
      flag: "!",
      payee: "Fidelity",
      narration: "Bought 10 VTI",
      postings: [
        { account: CASH, units: amount("-3000.00") },
        { account: VTI, units: amount("10", "VTI"), cost: { number: "300.00", currency: "USD" } },
      ],
    },
  });
  await page.goto(`/ui/books/${book}/review`);
  const card = page.getByRole("article", { name: /Bought 10 VTI/ });
  await openMore(card);
  await card.getByRole("combobox", { name: "From fund" }).selectOption("Emergency");
  await expect(card.getByRole("combobox", { name: "To fund" })).toHaveValue("Emergency");
  await expect
    .poll(async () => (await stored(book, t!.id)).postings.map((p) => p.fund ?? null))
    .toEqual(["Emergency", "Emergency"]);

  // Its page reads out what it does.
  await page.goto(`/ui/books/${book}/transactions/${t!.id}`);
  await openMore(page);
  await expect(page.getByRole("region", { name: "Funds" })).toContainText("Emergency");
  await expect(page.getByRole("region", { name: "Funds" })).toContainText("−$3,000.00 and +10 VTI");
});

test("a sale that needs a fund: the bell, Notifications, and review's suggestion", async ({
  page,
}) => {
  const { session, book, move } = await sharesBook(page, ["Emergency", "Wedding"]);
  await move("Wedding", "50", "VTI");
  await session.ledger.POST("/api/ledger/v1/books/{book_id}/transactions", {
    params: { path: { book_id: book }, query: { staging: true } },
    body: {
      date: "2026-11-04",
      flag: "!",
      payee: "Fidelity",
      narration: "Sold 20 VTI",
      postings: [
        { account: VTI, units: amount("-20", "VTI"), cost: { number: "250.00", currency: "USD" } },
        { account: CASH, units: amount("6100.00") },
        { account: "Income:Capital-Gains" },
      ],
    },
  });

  await page.goto(`/ui/books/${book}/goals`);
  await expect(page.getByRole("alert")).toContainText(
    "Your funds hold 20 VTI more than your accounts do."
  );
  await page.getByRole("link", { name: "Notifications: 1 needs attention" }).click();
  await expect(page.getByRole("heading", { name: "A sale needs a fund" })).toBeVisible();
  await expect(page.getByRole("listitem")).toContainText("takes 20 VTI from Unallocated");
  await page.getByRole("link", { name: "Give it a fund in review ›" }).click();

  const card = page.getByRole("article", { name: /Sold 20 VTI/ });
  await expect(card).toContainText("Needs a fund");
  await expect(card.getByRole("combobox", { name: "Fund" })).toHaveValue("Wedding");
  await card.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByText("Nothing needs you right now.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Notifications", exact: true })).toBeVisible();
});

test("an IRA joins Retirement from its editor, said before it's saved", async ({ page }) => {
  const { book } = await sharesBook(page, ["Retirement"]);
  await page.goto(`/ui/books/${book}/accounts/${encodeURIComponent(IRA)}/edit`);
  const card = page.getByRole("region", { name: `What ${IRA} belongs to` });
  await card.getByRole("combobox", { name: "Belongs to" }).selectOption("Retirement");
  await card.getByLabel("From", { exact: true }).fill("2026-01-01");
  await expect(card).toContainText("Retirement +$500.00 and +20 FXAIX (+$4,500.00)");
  await card.getByRole("button", { name: "Save" }).click();
  await expect(card).toContainText("Retirement from Jan 1");

  await page.goto(`/ui/books/${book}/funds/Retirement`);
  await expect(page.getByRole("region", { name: "Accounts" })).toContainText(IRA);
  await expect(page.getByRole("table", { name: "Holdings" })).toContainText("20 FXAIX");
});

test("a goal in shares spends its dollars quietly; overspent, it's red and told in Notifications", async ({
  page,
}) => {
  const { session, book, move } = await sharesBook(page, ["Repairs"]);
  const path = { book_id: book };
  await move("Repairs", "20", "VTI"); // $6,000 at $300
  await session.ledger.POST("/api/ledger/v1/books/{book_id}/accounts", {
    params: { path },
    body: { name: "Expenses:Home:Repairs", kind: "leaf" },
  });
  // The ledger's day (UTC): after the goal was made, so it isn't covered as saved for first.
  const today = new Date().toISOString().slice(0, 10);
  const spend = (number: string, payee: string) =>
    session.ledger.POST("/api/ledger/v1/books/{book_id}/transactions", {
      params: { path },
      body: {
        date: today,
        flag: "*",
        payee,
        narration: "",
        postings: [
          { account: CASH, units: amount(`-${number}`) },
          { account: "Expenses:Home:Repairs", fund: "Repairs" },
        ],
      },
    });

  await spend("1000.00", "Plumber");
  await page.goto(`/ui/books/${book}/funds/Repairs`);
  const balance = page.getByRole("region", { name: "Balance" });
  await expect(balance.locator(".balance")).toHaveText("$5,000.00");
  await expect(balance.locator(".balance")).not.toHaveClass(/negative/);
  const cash = page
    .getByRole("table", { name: "Holdings" })
    .getByRole("cell", { name: "Cash −$1,000.00" });
  await expect(cash).toBeVisible();
  await expect(cash).not.toHaveClass(/negative/);
  await page.goto(`/ui/books/${book}/notifications`);
  await expect(page.getByText("Nothing needs you right now.")).toBeVisible();

  await spend("5500.00", "Roofer");
  await page.goto(`/ui/books/${book}/funds/Repairs`);
  await expect(balance.locator(".balance")).toHaveText("−$500.00");
  await expect(balance.locator(".balance")).toHaveClass(/negative/);
  await page.goto(`/ui/books/${book}/notifications`);
  // Only the Roofer: the Plumber's spend, the same day, left it at $5,000.
  const notice = page.getByRole("listitem").filter({ hasText: "Repairs is overspent" });
  await expect(notice).toHaveCount(1);
  await expect(notice).toContainText("Roofer took $5,500.00 from it and left it at −$500.00");
  await notice.getByRole("button", { name: "Move money in…" }).click();
  const dialog = page.getByRole("dialog", { name: "Move money" });
  await expect(dialog.getByRole("combobox", { name: "From" })).toHaveValue("Unallocated");
  await expect(dialog.getByRole("combobox", { name: "To" })).toHaveValue("Repairs");
  await dialog.getByRole("button", { name: "Move", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Nothing needs you right now.")).toBeVisible();
});

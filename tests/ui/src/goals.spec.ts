/**
 * Budgets and goals: goals on their page (New goal, starred to home, Move money, where
 * Unallocated sits, archiving), a split's Fund in the split editor and the transaction's Funds
 * read-out, a review card's Fund, Select mode's Fund…, and a writer, who names funds and moves
 * money but doesn't set them up.
 */
import { expect, type Page } from "@playwright/test";

import { test } from "./fixtures.js";
import { addAccount, app, logIn, openMore, splitRows, stored, toasts } from "./support.js";

const PNC = "Assets:Bank:PNC";
const FIDELITY = "Assets:Fidelity:Cash";
const REPAIRS = "Expenses:Home:Maintenance";
const usd = (number: string) => ({ number, currency: "USD" });
const BASE_URL = process.env.LUMINOUS_MONEY_URL ?? "http://localhost:8080";

/** A new user's book: PNC (with $10,000), the brokerage's cash, a repairs account, and the goals
 * named. */
async function goalsBook(page: Page, goals: string[] = []) {
  const session = await logIn(page);
  const { data } = await session.ledger.POST("/api/ledger/v1/books", { body: { name: "Ours" } });
  const book = data!.id;
  await addAccount(book, PNC, "10000.00");
  await addAccount(book, FIDELITY, null);
  await session.ledger.POST("/api/ledger/v1/books/{book_id}/accounts", {
    params: { path: { book_id: book } },
    body: { name: REPAIRS, kind: "leaf" },
  });
  for (const name of goals)
    await session.ledger.POST("/api/ledger/v1/books/{book_id}/funds", {
      params: { path: { book_id: book } },
      body: { name, kind: "goal", muted: false },
    });
  /** A transaction from one account to another (confirmed unless `flag` says). */
  const add = async (
    from: string,
    to: string,
    amount: string,
    { flag = "*", payee = `${from} to ${to}` } = {}
  ) => {
    const { data: t } = await session.ledger.POST("/api/ledger/v1/books/{book_id}/transactions", {
      params: { path: { book_id: book } },
      body: {
        date: "2024-03-01",
        flag,
        payee,
        narration: "",
        postings: [
          { account: from, units: usd(`-${amount}`) },
          { account: to, units: usd(amount) },
        ],
      },
    });
    return t!.id;
  };
  const funds = async (id: string) => (await stored(book, id)).postings.map((p) => p.fund ?? null);
  return { session, book, add, funds };
}

test("a goal made with New goal is starred to home; Move money fills it; Unallocated says where it sits", async ({
  page,
}) => {
  const { book } = await goalsBook(page);
  await page.goto(`/ui/books/${book}/goals`);
  await expect(page.getByRole("region", { name: "About goals" })).toBeVisible();
  await page.getByRole("button", { name: "New goal" }).click();
  const dialog = page.getByRole("dialog", { name: "New goal" });
  await dialog.getByRole("textbox", { name: "Name" }).fill("Emergency");
  await dialog.getByRole("textbox", { name: /Target/ }).fill("30000");
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(dialog).toHaveCount(0);

  await page.getByRole("button", { name: "Move money" }).click();
  const move = page.getByRole("dialog", { name: "Move money" });
  await expect(move.getByRole("combobox", { name: "From" })).toHaveValue("Unallocated");
  await expect(move.getByRole("combobox", { name: "To" })).toHaveValue("Emergency");
  await move.getByRole("textbox", { name: "Amount", exact: true }).fill("2000");
  await move.getByRole("button", { name: "Move", exact: true }).click();
  await expect(move).toHaveCount(0);

  const emergency = page.getByRole("link", { name: /Emergency/ }).first();
  await expect(emergency).toContainText("$2,000.00");
  const totals = page.getByRole("region", { name: "Totals" });
  await expect(totals).toContainText("$8,000.00");
  await totals.getByText("Where Unallocated sits").click();
  await expect(totals).toContainText("Assets:Bank");
  await expect(totals).toContainText("Less what funds set aside there");

  await page.goto(`/ui/books/${book}`);
  const card = page.getByRole("region", { name: "Goals" });
  await expect(card.getByRole("meter", { name: "Emergency's target" })).toHaveAttribute(
    "aria-valuetext",
    "$2,000.00 of $30,000.00"
  );
});

test("a split's Fund is set in the split editor, read out in Funds, and on the rows", async ({
  page,
}) => {
  const { book, add, funds } = await goalsBook(page, ["Emergency"]);
  const id = await add(PNC, FIDELITY, "2000.00", { payee: "To the brokerage" });
  await page.goto(`/ui/books/${book}/transactions/${id}`);
  await splitRows(page).nth(1).click();
  const editor = page.getByRole("dialog", { name: "Split", exact: true });
  await editor.getByRole("combobox", { name: "Fund" }).selectOption("Emergency");
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(editor).toBeHidden();

  await openMore(page);
  const readout = page.getByRole("region", { name: "Funds" });
  await expect(readout).toContainText("Emergency+$2,000.00");
  await expect(readout).toContainText("Unallocated−$2,000.00");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  expect(await funds(id)).toEqual([null, "Emergency"]);

  await page.goto(`/ui/books/${book}/accounts/${encodeURIComponent(PNC)}`);
  await expect(
    page
      .getByRole("list", { name: "Transactions" })
      .getByRole("button", { name: /To the brokerage/ })
  ).toContainText("to Emergency");
});

test("a review card's Fund names it on the category split; Select mode's Fund… does several", async ({
  page,
}) => {
  const { book, add, funds } = await goalsBook(page, ["Emergency"]);
  const id = await add(PNC, REPAIRS, "80.00", { flag: "!", payee: "Hardware" });
  await page.goto(`/ui/books/${book}/review`);
  const card = page.getByRole("article").filter({ hasText: "Hardware" });
  await openMore(card);
  const fund = card.getByRole("combobox", { name: "Fund" });
  await expect(fund).toHaveValue("");
  await fund.selectOption("Emergency");
  await expect.poll(() => funds(id)).toEqual([null, "Emergency"]);
  await fund.selectOption("");
  await expect.poll(() => funds(id)).toEqual([null, null]);

  const a = await add(PNC, REPAIRS, "20.00", { payee: "Shop A" });
  const b = await add(PNC, REPAIRS, "30.00", { payee: "Shop B" });
  await page.goto(`/ui/books/${book}/transactions`);
  const rows = page.getByRole("list", { name: "Transactions" });
  await expect(rows.getByRole("button", { name: /Shop B/ })).toBeVisible();
  const bar = page.getByRole("toolbar", { name: "Selected" });
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await rows.getByRole("checkbox", { name: /Shop A/ }).click();
  await rows.getByRole("checkbox", { name: /Shop B/ }).click();
  await bar.getByRole("button", { name: "Actions ▾" }).click();
  await page.getByRole("menuitem", { name: "Fund…" }).click();
  await bar.getByRole("combobox", { name: "Fund" }).selectOption("Emergency");
  await expect(toasts(page)).toContainText("Set the fund of 2 transactions to Emergency.");
  expect(await funds(a)).toEqual([null, "Emergency"]);
  expect(await funds(b)).toEqual([null, "Emergency"]);
  await expect(rows.getByLabel("from Emergency")).toHaveCount(2);

  await bar.getByRole("button", { name: "Actions ▾" }).click();
  await page.getByRole("menuitem", { name: "Fund…" }).click();
  await bar
    .getByRole("combobox", { name: "Fund" })
    .selectOption({ label: "By their accounts (clear what they name)" });
  await expect(toasts(page)).toContainText("Cleared the funds of 2 transactions.");
  await expect(rows.getByLabel("from Emergency")).toHaveCount(0);
});

test("archiving a goal moves what's left, and folds it away", async ({ page }) => {
  const { session, book } = await goalsBook(page, ["Wedding", "Vacation"]);
  await session.ledger.POST("/api/ledger/v1/books/{book_id}/fund-moves", {
    params: { path: { book_id: book } },
    body: {
      date: "2024-03-01",
      from_fund: "Unallocated",
      to_fund: "Wedding",
      amount: usd("250.00"),
    },
  });
  await page.goto(`/ui/books/${book}/funds/Wedding`);
  await page.getByRole("button", { name: "Archive…" }).click();
  const dialog = page.getByRole("dialog", { name: "Archive Wedding" });
  await dialog.getByRole("combobox").selectOption("Vacation");
  await dialog.getByRole("button", { name: "Archive" }).click();
  await expect(dialog).toHaveCount(0);
  await page.goto(`/ui/books/${book}/goals`);
  await expect(page.getByRole("link", { name: /Vacation/ }).first()).toContainText("$250.00");
  await expect(page.getByText("Archived (1)")).toBeVisible();
});

test("a goal's account is found by searching, the form holding until it shows; Delete… asks, then takes the goal", async ({
  page,
}) => {
  const { session, book, funds } = await goalsBook(page, ["Emergency"]);
  const { data: t } = await session.ledger.POST("/api/ledger/v1/books/{book_id}/transactions", {
    params: { path: { book_id: book } },
    body: {
      date: "2024-03-01",
      flag: "*",
      payee: "To the brokerage",
      narration: "",
      postings: [
        { account: PNC, units: usd("-500.00") },
        { account: FIDELITY, units: usd("500.00"), fund: "Emergency" },
      ],
    },
  });
  expect((await app(`/books/${book}/fund-stars/Emergency`, { method: "PUT" })).status).toBe(200);
  await page.goto(`/ui/books/${book}/funds/Emergency`);
  const accounts = page.getByRole("region", { name: "Accounts" });
  await accounts.getByRole("button", { name: "Add…" }).click();
  const form = accounts.getByRole("form", { name: "Add an account" });
  await form.getByRole("button", { name: "Account: none" }).click();
  await form.getByRole("combobox", { name: "Account" }).fill("fidel");
  // Only what's there to choose (the node and its leaf): no making an account from here.
  await expect(form.getByRole("option")).toHaveText(["Assets:Fidelity", FIDELITY]);
  await form.getByRole("option", { name: FIDELITY }).click();
  const add = form.getByRole("button", { name: "Add", exact: true });
  await expect(add).toBeEnabled(); // what it does is worked out
  await add.click();
  await expect(form).toHaveCount(0);
  // Once the form goes, the account is already there.
  expect(await accounts.getByRole("list").textContent()).toContain(FIDELITY);

  // Delete… asks first, Cancel focused; cancelling keeps it.
  await page.getByRole("button", { name: "Delete…" }).click();
  const confirm = page.getByRole("dialog", { name: "Delete Emergency?" });
  await expect(confirm).toContainText("Its history goes with it");
  await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /Emergency/ })).toBeVisible();
  await page.getByRole("button", { name: "Delete…" }).click();
  await confirm.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/books/${book}/goals$`));
  await expect(page.getByRole("link", { name: /Emergency/ })).toHaveCount(0);
  expect(await funds(t!.id)).toEqual([null, null]);
  expect(await (await app(`/books/${book}/fund-stars`)).json()).toEqual([]);
});

test("a writer names funds and moves money, but doesn't set goals up", async ({
  page,
  browser,
}) => {
  const { session, book, add, funds } = await goalsBook(page, ["Emergency"]);
  const id = await add(PNC, REPAIRS, "50.00", { payee: "Hardware" });
  const context = await browser.newContext({ baseURL: BASE_URL });
  const writer = await context.newPage();
  const { email } = await logIn(writer);
  // The owner invites them; they accept (`app` acts as the last one logged in).
  const invite = (await (
    await fetch(`${BASE_URL}/api/app/v1/books/${book}/invites`, {
      method: "POST",
      headers: { authorization: `Bearer ${session.token}`, "content-type": "application/json" },
      body: JSON.stringify({ role: "write", email, label: "Writer" }),
    })
  ).json()) as { token: string };
  expect((await app(`/invites/${invite.token}/accept`, { method: "POST" })).status).toBe(200);

  await writer.goto(`/ui/books/${book}/goals`);
  await expect(writer.getByRole("button", { name: "Move money" })).toBeVisible();
  await expect(writer.getByRole("button", { name: "New goal" })).toHaveCount(0);
  await writer.goto(`/ui/books/${book}/transactions/${id}`);
  await splitRows(writer).nth(1).click();
  const editor = writer.getByRole("dialog", { name: "Split", exact: true });
  await editor.getByRole("combobox", { name: "Fund" }).selectOption("Emergency");
  await editor.getByRole("button", { name: "Save" }).click();
  await writer.getByRole("button", { name: "Save", exact: true }).click();
  await expect(writer.getByText("Saved", { exact: true })).toBeVisible();
  expect(await funds(id)).toEqual([null, "Emergency"]);
  await writer.goto(`/ui/books/${book}/funds/Emergency`);
  await expect(writer.getByRole("button", { name: "Settings" })).toHaveCount(0);
  await expect(writer.getByRole("list", { name: "History" })).toContainText("Hardware");
  await context.close();
});

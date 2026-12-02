/** Select mode's Merge: one event in the books twice (a bank row, and one typed in after it)
 * made one, as the matcher would have linked them. */
import { expect } from "@playwright/test";

import { test } from "./fixtures.js";
import { app, setUpUser, stored, toasts } from "./support.js";

const PROFILE = {
  delimiter: ",",
  skip: 0,
  header: true,
  columns: ["Date", "Description", "Amount"],
  date: { column: 0, format: "MM/DD/YYYY" },
  amount: { kind: "signed", column: 2, negate: false },
  description: 1,
  payee: null,
  id: null,
  balance: null,
};

test("Merge keeps the one typed in, at the bank's date, and the bank's row matches it", async ({
  page,
}) => {
  const { session, book, account } = await setUpUser(page);
  await app(`/books/${book.id}/profiles/${encodeURIComponent(account)}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify([PROFILE]),
  });
  const form = new FormData();
  form.set("account", account);
  form.set(
    "file",
    new Blob(["Date,Description,Amount\n10/27/2024,ACME PAYROLL,2000.00\n"]),
    "f.csv"
  );
  await app(`/books/${book.id}/imports`, { method: "POST", body: form });
  // Typed in after the bank's row came in, so nothing matched them.
  await session.ledger.POST("/api/ledger/v1/books/{book_id}/accounts", {
    params: { path: { book_id: book.id } },
    body: { name: "Income:Salary", kind: "leaf" },
  });
  const { data: typed } = await session.ledger.POST("/api/ledger/v1/books/{book_id}/transactions", {
    params: { path: { book_id: book.id } },
    body: {
      date: "2024-10-30",
      flag: "!",
      payee: "Acme",
      narration: "Paycheck",
      postings: [
        { account, units: { number: "2000.00", currency: "USD" } },
        { account: "Income:Salary" },
      ],
    },
  });

  await page.goto(`/ui/books/${book.id}/transactions`);
  const transactions = page.getByRole("list", { name: "Transactions" });
  await expect(transactions.getByRole("button", { name: /ACME PAYROLL/ })).toBeVisible();
  const bar = page.getByRole("toolbar", { name: "Selected" });
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await transactions.getByRole("checkbox", { name: /ACME PAYROLL/ }).click();
  await bar.getByRole("button", { name: "Actions ▾" }).click();
  await expect(page.getByRole("menuitem", { name: "Merge 1 into one" })).toBeDisabled();
  await bar.getByRole("button", { name: "Actions ▾" }).click();
  await transactions.getByRole("checkbox", { name: /Acme Income:Salary/ }).click();
  await bar.getByRole("button", { name: "Actions ▾" }).click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("menuitem", { name: "Merge 2 into one" }).click();

  await expect(toasts(page)).toContainText("Merged 2 into one: 1 bank row matches it now.");
  await expect(transactions.getByRole("checkbox", { name: /ACME PAYROLL/ })).toHaveCount(0);
  await expect(transactions.getByRole("checkbox", { name: /Acme Income:Salary/ })).toBeVisible();
  expect(await stored(book.id, typed!.id)).toMatchObject({ date: "2024-10-27", flag: "!" });

  // In review, as a match the bank's row proposes.
  await page.goto(`/ui/books/${book.id}/review`);
  await expect(page.getByRole("article")).toHaveCount(1);
  await expect(page.getByRole("article")).toContainText("ACME PAYROLL");
});

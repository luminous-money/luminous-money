import { expect, type Page } from "@playwright/test";

import { test } from "./fixtures.js";

import {
  editSplit,
  problems,
  seedBook,
  splitRows,
  stageMany,
  stored,
  toasts,
  type Seeded,
  crumb,
} from "./support.js";

let seeded: Seeded;

test.beforeEach(async ({ page }) => {
  seeded = await seedBook(page);
});

const queue = (page: Page) => page.getByRole("article");
const item = (page: Page, payee: string) =>
  page.getByRole("article", { name: new RegExp(`^${payee}`) });

async function openQueue(page: Page) {
  await page.goto(`/ui/books/${seeded.book}/review`);
  await expect(queue(page)).toHaveCount(3);
}

test("the queue is newest first", async ({ page }) => {
  await openQueue(page);
  await expect(queue(page)).toContainText(["Costco", "Grocer", "Corner Cafe"]);
});

test("skip moves an item to the end without changing it", async ({ page }) => {
  await openQueue(page);
  await expect(queue(page).first()).toContainText("Costco");

  await item(page, "Costco").getByRole("button", { name: "Skip" }).click();

  await expect(queue(page).first()).toContainText("Grocer");
  await expect(queue(page).last()).toContainText("Costco");
  const costco = await stored(seeded.book, seeded.ids["Costco"]!);
  expect(costco.flag).toBe("!");
  expect(costco.postings[1]?.account).toBe("Expenses:Uncategorized");

  await page.reload();
  await expect(queue(page).last()).toContainText("Costco");
});

test("an uncategorized item can be confirmed only once it has a category", async ({ page }) => {
  await openQueue(page);
  const coffee = item(page, "Corner Cafe");
  const confirm = coffee.getByRole("button", { name: "Confirm" });
  await expect(confirm).toBeDisabled();

  await coffee.getByRole("button", { name: /^Category:/ }).click();
  await coffee.getByRole("combobox", { name: "Category" }).fill("rest");
  await page.keyboard.press("Enter");

  await expect(coffee.getByRole("button", { name: /^Category:/ })).toContainText("Food:Restaurant");
  await expect
    .poll(async () => (await stored(seeded.book, seeded.ids["Corner Cafe"]!)).postings[1]?.account)
    .toBe("Expenses:Food:Restaurant");
  expect((await stored(seeded.book, seeded.ids["Corner Cafe"]!)).flag).toBe("!");

  await confirm.click();

  await expect(queue(page)).toHaveCount(2);
  await expect
    .poll(async () => (await stored(seeded.book, seeded.ids["Corner Cafe"]!)).flag)
    .toBe("*");
});

test("the menu's Review shows how many wait, and a confirm counts down", async ({ page }) => {
  await openQueue(page);
  const menu = page.getByRole("button", { name: "Menu", exact: true });
  const count = page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: /^Review/ })
    .locator(".nav-count");

  await menu.click();
  await expect(count).toHaveText("3");
  await expect(count).toHaveAttribute("aria-label", "3 waiting");
  await page.keyboard.press("Escape");

  await item(page, "Grocer").getByRole("button", { name: "Confirm" }).click();
  await expect(queue(page)).toHaveCount(2);

  await menu.click();
  await expect(count).toHaveText("2");
});

test("the description is editable in the queue", async ({ page }) => {
  await openQueue(page);
  const description = item(page, "Grocer").getByRole("textbox", { name: "Description" });

  await description.fill("Weekly shop and snacks");
  await description.press("Enter");

  await expect
    .poll(async () => (await stored(seeded.book, seeded.ids["Grocer"]!)).narration)
    .toBe("Weekly shop and snacks");
  expect((await stored(seeded.book, seeded.ids["Grocer"]!)).flag).toBe("!");
});

test("a transaction can be split in the detail view, with one amount left to balance", async ({
  page,
}) => {
  await openQueue(page);
  await item(page, "Costco").getByRole("link", { name: "Split…" }).click();
  await expect(page.getByRole("heading", { name: "Transaction" })).toBeVisible();

  // The category's split, opened in the split editor: Enter saves it back to the page.
  await splitRows(page).nth(1).click();
  const editor = page.getByRole("dialog", { name: "Split", exact: true });
  await editor.getByRole("button", { name: /^Account:/ }).click();
  await editor.getByRole("combobox", { name: "Account" }).fill("groc");
  await page.keyboard.press("Enter");
  await editor.getByRole("textbox", { name: "Amount" }).fill("100.00");
  await page.keyboard.press("Enter");
  await expect(editor).toBeHidden();
  await expect(splitRows(page).nth(1)).toContainText("Expenses:Food:Groceries");

  // A new one starts blank, searching for its account.
  await page.getByRole("button", { name: "+ Add split" }).click();
  const added = page.getByRole("dialog", { name: "New split" });
  await added.getByRole("combobox", { name: "Account" }).fill("supplies");
  await page.keyboard.press("Enter");
  await added.getByRole("button", { name: "Save" }).click();

  await expect(page.getByText("Balanced. The blank amount will be $50.00.")).toBeVisible();
  await expect(splitRows(page).nth(2)).toContainText("$50.00 auto");
  await page.getByRole("button", { name: "Confirm" }).click();

  await expect(page).toHaveURL(new RegExp(`/ui/books/${seeded.book}/review$`));
  await expect(queue(page)).toHaveCount(2);
  const costco = await stored(seeded.book, seeded.ids["Costco"]!);
  expect(costco.flag).toBe("*");
  expect(costco.postings.map((p) => [p.account, p.units?.number ?? null])).toEqual([
    ["Liabilities:Card", "-150.00"],
    ["Expenses:Food:Groceries", "100.00"],
    ["Expenses:Home:Supplies", null],
  ]);
  expect(await problems(seeded.book)).toEqual([]);
});

test("unbalanced splits can't be saved", async ({ page }) => {
  await openQueue(page);
  await item(page, "Grocer").getByRole("link", { name: "Split…" }).click();

  await editSplit(page, 1, { amount: "80.00" });

  await expect(page.getByText("Off by -2.10 USD")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Confirm" })).toBeDisabled();
});

/** Where a card's top is on screen. */
const topOf = async (page: Page, payee: string) => (await item(page, payee).boundingBox())!.y;

test("Back or Confirm on a transaction opened from the queue comes back to where it was", async ({
  page,
}) => {
  await stageMany(seeded.book, 20);
  await page.goto(`/ui/books/${seeded.book}/review`);
  await expect(queue(page)).toHaveCount(23);
  // Two skipped go to the end, as they did when Back came out at the bottom.
  await item(page, "Shop 20").getByRole("button", { name: "Skip" }).click();
  await item(page, "Shop 19").getByRole("button", { name: "Skip" }).click();
  await expect(queue(page).last()).toContainText("Shop 19");

  await item(page, "Shop 8").scrollIntoViewIfNeeded();
  const before = await topOf(page, "Shop 8");
  await item(page, "Shop 8").getByRole("link", { name: "Split…" }).click();
  await expect(page.getByRole("heading", { name: "Transaction" })).toBeVisible();
  await crumb(page, "Review").click();
  await expect(item(page, "Shop 8")).toBeInViewport();
  expect(Math.abs((await topOf(page, "Shop 8")) - before)).toBeLessThan(4);

  // Confirmed there, the one after it comes back in its place.
  await item(page, "Shop 8").getByRole("link", { name: "Split…" }).click();
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(queue(page)).toHaveCount(22);
  await expect(item(page, "Shop 7")).toBeInViewport();
  await expect.poll(async () => Math.abs((await topOf(page, "Shop 7")) - before)).toBeLessThan(4);
});

test("Select mode's bar stays at the top all the way down, and edits them all at once", async ({
  page,
}) => {
  await stageMany(seeded.book, 20);
  await page.goto(`/ui/books/${seeded.book}/review`);
  await expect(queue(page)).toHaveCount(23);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const bar = page.getByRole("toolbar", { name: "Selected" });
  await bar.getByRole("button", { name: "Select all" }).click();
  await expect(bar).toContainText("23 selected");

  await queue(page).last().scrollIntoViewIfNeeded();
  await expect(queue(page).first()).not.toBeInViewport();
  await expect(bar).toBeInViewport();

  await bar.getByRole("button", { name: "Actions ▾" }).click();
  await page.getByRole("menuitem", { name: "Edit tags…" }).click();
  const search = bar.getByRole("searchbox", { name: "Find or add a tag" });
  await search.fill("errands");
  await search.press("Enter");
  await bar.getByRole("button", { name: "Save" }).click();
  await expect(toasts(page)).toContainText("Added #errands: 23 transactions changed.");
  expect(
    (await stored(seeded.book, seeded.ids["Costco"]!)).postings.flatMap((p) => p.tags ?? [])
  ).toContain("errands");
});

test("a search and a filter by accounts narrow the queue, and Back keeps them", async ({
  page,
}) => {
  await openQueue(page);
  const search = page.getByRole("searchbox", { name: "Search" });

  // Payees and descriptions, every word.
  await search.fill("weekly shop");
  await expect(queue(page)).toHaveCount(1);
  await expect(queue(page)).toContainText("Grocer");
  await expect(page).toHaveURL(/q=weekly/);
  await expect(page.getByText("1 of 3 left")).toBeVisible();
  await search.fill("bulk nothing");
  await expect(
    page.getByText("No transactions matching “bulk nothing” waiting for review.")
  ).toBeVisible();
  await search.fill("");
  await expect(queue(page)).toHaveCount(3);

  // Accounts: any of them, nodes taking in what's under them.
  await page.getByRole("button", { name: "Filter" }).click();
  await page.getByRole("button", { name: "Filter by account: none" }).click();
  await page.getByRole("combobox", { name: "Filter by account" }).fill("liabilities card");
  await page.keyboard.press("Enter");
  await expect(queue(page)).toHaveCount(2);
  await expect(queue(page)).toContainText(["Costco", "Corner Cafe"]);
  await page.getByRole("button", { name: "Filter by account: none" }).click();
  await page.getByRole("combobox", { name: "Filter by account" }).fill("expenses food");
  await page.getByRole("option", { name: "Expenses:Food", exact: true }).click();
  await expect(queue(page)).toHaveCount(3);
  await page.getByRole("button", { name: "Remove Liabilities:Card" }).click();
  await expect(queue(page)).toHaveCount(1);
  await expect(queue(page)).toContainText("Grocer");
  await expect(page).toHaveURL(/account=Expenses(%3A|:)Food/);

  // Back from a transaction keeps the filter.
  await item(page, "Grocer").getByRole("link", { name: "Split…" }).click();
  await crumb(page, "Review").click();
  await expect(page).toHaveURL(/account=Expenses(%3A|:)Food/);
  await expect(queue(page)).toHaveCount(1);
  // What's on, as a pill that takes it off.
  await page.getByRole("button", { name: "Remove account: Expenses:Food" }).click();
  await expect(queue(page)).toHaveCount(3);
});

test("a card is tagged where it is, on what the money was for", async ({ page }) => {
  await openQueue(page);
  const tags = item(page, "Grocer").getByRole("combobox", { name: "Tags" });
  await tags.fill("Weekly Run");
  await tags.press("Enter");
  await expect(
    item(page, "Grocer").getByRole("button", { name: "Remove #weekly-run" })
  ).toBeVisible();
  // The split being categorized, not the card's side.
  await expect
    .poll(async () =>
      (await stored(seeded.book, seeded.ids["Grocer"]!)).postings.map((p) => p.tags)
    )
    .toEqual([[], ["weekly-run"]]);
  expect((await stored(seeded.book, seeded.ids["Grocer"]!)).flag).toBe("!");
});

test("a chosen account's name can be edited into a new account's", async ({ page }) => {
  await openQueue(page);
  const grocer = item(page, "Grocer");
  await grocer.getByRole("button", { name: /^Category:/ }).click();
  const search = grocer.getByRole("combobox", { name: "Category" });
  await expect(search).toHaveValue("Expenses:Food:Groceries");
  // Listed as it was, the chosen one first.
  await expect(grocer.getByRole("option").first()).toHaveText("Expenses:Food:Groceries");

  await search.press("End");
  for (const _ of "Groceries") await search.press("Backspace");
  await search.pressSequentially("Snacks");
  await expect(
    grocer.getByRole("option", { name: "+ Create account “Expenses:Food:Snacks”" })
  ).toBeVisible();
  await search.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Create account" });
  await expect(dialog.getByRole("combobox")).toHaveValue("Expenses:Food:Snacks");
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(grocer.getByRole("button", { name: /^Category:/ })).toContainText("Food:Snacks");
  await expect
    .poll(async () => (await stored(seeded.book, seeded.ids["Grocer"]!)).postings[1]?.account)
    .toBe("Expenses:Food:Snacks");

  // Tab fills in the account searched for, to edit from.
  const cafe = item(page, "Corner Cafe");
  await cafe.getByRole("button", { name: /^Category:/ }).click();
  const other = cafe.getByRole("combobox", { name: "Category" });
  await expect(other).toHaveValue("");
  await other.fill("restaurant");
  await other.press("Tab");
  await expect(other).toHaveValue("Expenses:Food:Restaurant");
  await expect(other).toBeFocused();
});

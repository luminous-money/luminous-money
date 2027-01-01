/** Lu, the in-app assistant: the circle, the panel (docked, or full screen on a phone), the
 * working set from a selection, the app's own data in the chat, the page it sees, and what it
 * changes said to be Lu's. Lu runs on the fake provider here, which plays scripts. */
import { expect, type Page } from "@playwright/test";

import { test } from "./fixtures.js";
import { importText, setUpUser } from "./support.js";

/** Lu on the fake provider: no key needed. */
async function luReady(page: Page) {
  const set = await page.request.patch("/api/ai/v1/me/lu", {
    data: { updated_at: null, provider: "fake" },
  });
  expect(set.ok()).toBe(true);
}

const circle = (page: Page) => page.getByRole("button", { name: /^Lu/ });

/** A wide screen, where Lu docks beside the page (the suite's default is a phone). */
const wide = (page: Page) => page.setViewportSize({ width: 1280, height: 900 });

async function withBook(page: Page) {
  const { book } = await setUpUser(page);
  await importText(
    book.id,
    `2024-01-01 open Expenses:Food:Groceries
2024-01-01 open Expenses:Food:Restaurant
2024-03-01 * "Corner Market" ""
  Assets:Bank:PNC-Checking  -38.10 USD
  Expenses:Food:Restaurant
2024-03-02 * "Taqueria Sol" ""
  Assets:Bank:PNC-Checking  -22.75 USD
  Expenses:Food:Restaurant
`
  );
  return book.id;
}

/** Send a message and wait for Lu's turn to end. */
async function say(page: Page, text: string) {
  const panel = page
    .getByRole("complementary", { name: "Lu" })
    .or(page.getByRole("dialog", { name: "Lu" }));
  await panel.getByLabel("Message Lu").fill(text);
  await panel.getByRole("button", { name: "Send", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Stop" })).toHaveCount(0, { timeout: 15_000 });
  return panel;
}

test("Lu is nowhere without a key; with one, the circle opens it docked beside the page", async ({
  page,
}) => {
  await wide(page);
  const book = await withBook(page);
  const status = page.waitForResponse("**/api/lu/v1/status");
  await page.goto(`/ui/books/${book}`);
  expect(((await (await status).json()) as { ready: boolean }).ready).toBe(false);
  await expect(page.locator("main").first()).toBeVisible();
  await expect(circle(page)).toHaveCount(0);

  await luReady(page);
  await page.reload();
  await circle(page).click();
  const panel = page.getByRole("complementary", { name: "Lu" });
  await expect(panel).toBeVisible();
  // The page narrows beside it: nothing of it under the panel.
  const main = await page.locator(".app-main").boundingBox();
  const side = await panel.boundingBox();
  expect(main!.x + main!.width).toBeLessThanOrEqual(side!.x + 1);
  await expect(circle(page)).toHaveCount(0);
});

test("on a phone, the circle stays clear of Save and Confirm, and Lu opens full screen", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const book = await withBook(page);
  await luReady(page);
  await page.goto(`/ui/books/${book}/transactions/new`);
  const confirm = page.locator(".actions.pinned").getByRole("button").last();
  await expect(confirm).toBeVisible();
  await expect(circle(page)).toBeVisible();
  // The circle rises above the bar once it's measured it (a frame after the page settles).
  const overlapping = async () => {
    const c = (await circle(page).boundingBox())!;
    for (const button of await page.locator(".actions.pinned button").all()) {
      const b = await button.boundingBox();
      if (
        b &&
        c.x < b.x + b.width &&
        b.x < c.x + c.width &&
        c.y < b.y + b.height &&
        b.y < c.y + c.height
      )
        return true;
    }
    return false;
  };
  await expect.poll(overlapping, { message: "the circle over an action bar's button" }).toBe(false);
  await circle(page).click();
  const dialog = page.getByRole("dialog", { name: "Lu" });
  await expect(dialog).toBeVisible();
  const box = (await dialog.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(389);
  await dialog.getByRole("button", { name: "Close Lu" }).click();
  await expect(dialog).toHaveCount(0);
});

test("what's selected becomes a chat's working set, to add to or take from", async ({ page }) => {
  await wide(page);
  const book = await withBook(page);
  await luReady(page);
  await page.goto(`/ui/books/${book}/transactions`);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.getByRole("checkbox", { name: /Corner Market/ }).click();
  await page.getByRole("checkbox", { name: /Taqueria Sol/ }).click();
  await page.getByRole("button", { name: "Actions" }).click();
  await page.getByRole("menuitem", { name: "Ask Lu…" }).click();
  const panel = page.getByRole("complementary", { name: "Lu" });
  const tray = panel.getByRole("region", { name: "Working set" });
  await expect(tray).toContainText("2 transactions");
  await tray.getByRole("button", { name: /Working set/ }).click();
  await tray.getByRole("button", { name: /Remove Corner Market/ }).click();
  await expect(tray).toContainText("1 transaction");
  // Lu is told, with the working set, at the next turn.
  await say(page, "which were groceries?");
  await expect(panel).toContainText("You said: which were groceries?");
});

test("Lu's links are chips into the app, and it sees the page you're on", async ({ page }) => {
  await wide(page);
  const book = await withBook(page);
  await luReady(page);
  await page.goto(`/ui/books/${book}/budgets`);
  await circle(page).click();
  const panel = page.getByRole("complementary", { name: "Lu" });
  await panel.getByRole("button", { name: "New chat" }).click();
  await say(page, "hello");
  await expect(panel).toContainText(/I see: .* is on Budgets/);

  await say(
    page,
    `/text Look at [Groceries](lu://account/${book}/Expenses:Food:Groceries), not [this](https://evil.example).`
  );
  await expect(panel.getByText("this (https://evil.example)")).toBeVisible();
  await panel.getByRole("link", { name: "Groceries" }).click();
  await expect(page).toHaveURL(new RegExp(`/books/${book}/accounts/Expenses:Food:Groceries$`));
  await expect(panel).toBeVisible();
});

test("what Lu changes is said to be Lu's, for you, and its answers say what they cost", async ({
  page,
}) => {
  await wide(page);
  const book = await withBook(page);
  await luReady(page);
  await page.goto(`/ui/books/${book}`);
  await circle(page).click();
  const panel = page.getByRole("complementary", { name: "Lu" });
  await panel.getByRole("button", { name: "New chat" }).click();
  const transaction = {
    date: "2024-03-05",
    payee: "Farm Stand",
    postings: [
      { account: "Expenses:Food:Groceries", units: { number: "12.00", currency: "USD" } },
      { account: "Assets:Bank:PNC-Checking" },
    ],
  };
  await say(page, `/tool write_add_transaction ${JSON.stringify({ book, transaction })}`);
  await expect(panel.getByText("$0.0084")).toBeVisible();
  await panel.getByRole("link", { name: "Added transaction" }).click();
  await expect(page.getByText(/Added by Lu for you/)).toBeVisible();
});

test("the AI page's Lu: on only with a key, its settings shown while on; its chats under Costs, a chat counted once", async ({
  page,
}) => {
  await wide(page);
  const book = await withBook(page);
  await page.goto(`/ui/books/${book}/ai`);
  const lu = page.getByRole("region", { name: "Lu" });
  const enabled = lu.getByRole("checkbox", { name: "Enabled" });
  // No key: off, and it can't be turned on; the rest stays hidden.
  await expect(enabled).not.toBeChecked();
  await expect(enabled).toBeDisabled();
  await expect(lu.getByLabel("Lu's model")).toHaveCount(0);
  await expect(lu.getByRole("status")).toHaveText("Lu needs a key to be turned on.");

  // The fake provider needs none: on, with its settings.
  await lu.getByLabel("Lu runs on").selectOption("fake");
  await expect(enabled).toBeChecked();
  await expect(enabled).toBeEnabled();
  await expect(lu.getByLabel("Lu's model")).toBeVisible();
  await expect(lu.getByLabel(/Lu's limit a month/)).toBeVisible();

  // Off: the settings go, and so does Lu.
  await enabled.click();
  await expect(enabled).not.toBeChecked();
  await expect(lu.getByLabel("Lu's model")).toHaveCount(0);
  await expect(lu.getByRole("status")).toHaveText("Lu is off: it isn't offered anywhere.");
  await expect(circle(page)).toHaveCount(0);

  // On again, two messages in one chat are one chat under Costs.
  await enabled.click();
  await expect(enabled).toBeChecked();
  await circle(page).click();
  const panel = page.getByRole("complementary", { name: "Lu" });
  await panel.getByRole("button", { name: "New chat" }).click();
  await say(page, "hello");
  // The chat is titled after its first turn, which redraws the composer: send once it has.
  await expect(panel.getByRole("button", { name: /^hello/ })).toBeVisible();
  await say(page, "again");
  await expect(panel).toContainText("You said: again");
  await page.reload();
  const costs = page.getByRole("region", { name: "Costs" });
  await expect(costs.getByRole("row", { name: /^Chats/ })).toHaveText(/Chats\s*1 chat\s*\$/);
  await expect(costs).toContainText("Lu (yours, in every book)");
});

test("Enter is a new line in a message; Ctrl+Enter sends it, as the button says on a desktop", async ({
  page,
}) => {
  await wide(page);
  const book = await withBook(page);
  await luReady(page);
  await page.goto(`/ui/books/${book}`);
  await circle(page).click();
  const panel = page.getByRole("complementary", { name: "Lu" });
  await panel.getByRole("button", { name: "New chat" }).first().click();
  const box = panel.getByLabel("Message Lu");
  await box.fill("First line");
  await box.press("Enter");
  await box.pressSequentially("second line");
  await expect(box).toHaveValue("First line\nsecond line");
  await expect(panel.getByRole("button", { name: "Send", exact: true })).toContainText("Ctrl+↵");
  await box.press("Control+Enter");
  await expect(box).toHaveValue("");
  await expect(panel.getByText("second line").first()).toBeVisible();
});

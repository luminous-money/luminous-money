/** HSA tracking: an Amazon item marked FSA or HSA eligible is tagged, review says the tag came
 * from Amazon's order, and one tagged in review fetches its order's invoice there; the book's AI page has "Suggest tags", on by default. (Made-up orders.) */
import { expect } from "@playwright/test";

import { test } from "./fixtures.js";
import { addAccount, addTransactions, app, JPEG, setUpUser } from "./support.js";

const CARD = "Liabilities:Example-Visa";

test("an item Amazon marks eligible is tagged, and review says it came from Amazon", async ({
  page,
}) => {
  const { session, book } = await setUpUser(page);
  await addAccount(book.id, CARD, null);
  const { data: accounts } = await session.ledger.GET("/api/ledger/v1/books/{book_id}/accounts", {
    params: { path: { book_id: book.id } },
  });
  await session.ledger.PATCH("/api/ledger/v1/books/{book_id}/accounts/{account}", {
    params: { path: { book_id: book.id, account: CARD } },
    body: {
      updated_at: accounts!.find((a) => a.name === CARD)!.updated_at!,
      cards: [{ brand: "visa", last_four: "4242" }] as never,
    },
  });
  const sent = await app(`/books/${book.id}/orders`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      charges: [
        {
          id: "c1",
          shop: "amazon",
          date: "2026-03-10",
          amount: "-32.00",
          card: { last_four: "4242" },
          orders: [
            {
              number: "111-0000000-0000001",
              url: "https://www.amazon.com/gp/css/summary/edit.html?orderID=111-0000000-0000001",
            },
          ],
          lines: [
            { text: "Digital thermometer", amount: "20.00", hsa_fsa_eligible: true },
            { text: "Coffee beans", amount: "12.00" },
          ],
          note: null,
        },
      ],
    }),
  });
  expect(sent.status).toBe(202);
  await expect
    .poll(async () => {
      const list = (await (await app(`/books/${book.id}/orders?shop=amazon`)).json()) as {
        state: string;
      }[];
      return list[0]?.state;
    })
    .toBe("read");

  await page.goto(`/ui/books/${book.id}/review`);
  const card = page.getByRole("article", { name: /^Amazon/ });
  await expect(card.getByRole("list", { name: "Where its tags came from" })).toHaveText(
    "#hsa-fsa-eligible on Digital thermometer from Amazon's order"
  );
  // Its order, linked to Amazon's page for it, here and on its page.
  const order = (where: typeof card) => where.getByLabel("The order").getByRole("link");
  await expect(order(card)).toHaveText("Amazon 111-0000000-0000001");
  await expect(order(card)).toHaveAttribute("href", /orderID=111-0000000-0000001$/);
  await card.getByRole("link", { name: "Open" }).click();
  await expect(order(page.locator("main"))).toHaveText("Amazon 111-0000000-0000001");
  await page.goBack();

  // No invoice came with it (this stack's shops has none), so it says it needs a receipt, and
  // lists every one without.
  await expect(card.getByText("HSA or FSA eligible, without a receipt")).toBeVisible();
  await card.getByRole("link", { name: "All without one" }).click();
  await expect(page).toHaveURL(/\/transactions\?tag=hsa-fsa-eligible&receipt=no/);
  await expect(page.getByRole("button", { name: "Remove no receipt" })).toBeVisible();
  const rows = page.getByRole("list", { name: "Transactions" }).getByRole("listitem");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Amazon");

  // Its page offers its order's invoice too.
  await rows.first().click();
  await expect(
    page
      .getByRole("region", { name: "Attachments" })
      .getByRole("button", { name: "Attach invoice" })
  ).toBeVisible();

  // Attach one attaches from the card, which stays in review (it doesn't open its page).
  await page.goto(`/ui/books/${book.id}/review`);
  await card.getByRole("button", { name: "Attach one" }).click();
  const chooser = page.waitForEvent("filechooser");
  await card.getByRole("group", { name: "Attach" }).getByRole("button", { name: "Upload" }).click();
  await (await chooser).setFiles({ name: "receipt.jpg", mimeType: "image/jpeg", buffer: JPEG });
  await expect(card.getByText("HSA or FSA eligible, without a receipt")).toBeHidden();
  await expect(page).toHaveURL(/\/review$/);
});

test("the AI page's Suggest tags is on by default, and can be turned off", async ({ page }) => {
  const { book } = await setUpUser(page);
  await page.goto(`/ui/books/${book.id}/ai`);
  const use = page.getByLabel("Use AI in this book");
  await use.click();
  await expect(use).toBeChecked();
  await page.getByRole("combobox", { name: "Provider" }).selectOption("fake");

  const suggest = page.getByLabel("Suggest tags");
  await expect(suggest).toBeChecked();
  await suggest.click();
  await expect(suggest).not.toBeChecked();
  await page.reload();
  await expect(page.getByLabel("Suggest tags")).not.toBeChecked();
});

test("an account's ledger filters by receipt too, its balances the account's", async ({ page }) => {
  const { session, book, account } = await setUpUser(page);
  await addTransactions(book.id, account, 2);
  const { data } = await session.ledger.GET("/api/ledger/v1/books/{book_id}/journal", {
    params: { path: { book_id: book.id } },
  });
  const shop2 = data!.rows.find((r) => r.payee === "Shop 2")!;
  const attached = await app(
    `/books/${book.id}/transactions/${shop2.id}/attachments?filename=r.jpg`,
    {
      method: "POST",
      headers: { "content-type": "image/jpeg" },
      // A white pixel, as m16's.
      body: Buffer.from(
        "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k=",
        "base64"
      ),
    }
  );
  expect(attached.ok).toBe(true);

  await page.goto(`/ui/books/${book.id}/accounts/${encodeURIComponent(account)}`);
  const rows = page.getByRole("list", { name: "Transactions" }).getByRole("listitem");
  await expect(rows).toHaveCount(3); // the opening balance, and both shops
  await page.getByRole("button", { name: "Filter" }).click();
  await page
    .getByRole("radiogroup", { name: "Receipt" })
    .getByRole("radio", { name: "Has one" })
    .click();
  await expect(page).toHaveURL(/receipt=yes/);
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Shop 2");
  await expect(rows.first()).toContainText("998.00"); // the running balance stays the account's
});

test("an Amazon order tagged eligible in review fetches its invoice there, saying so", async ({
  page,
}) => {
  const { session, book } = await setUpUser(page);
  await addAccount(book.id, CARD, null);
  const { data: accounts } = await session.ledger.GET("/api/ledger/v1/books/{book_id}/accounts", {
    params: { path: { book_id: book.id } },
  });
  await session.ledger.PATCH("/api/ledger/v1/books/{book_id}/accounts/{account}", {
    params: { path: { book_id: book.id, account: CARD } },
    body: {
      updated_at: accounts!.find((a) => a.name === CARD)!.updated_at!,
      cards: [{ brand: "visa", last_four: "4242" }] as never,
    },
  });
  // Amazon doesn't mark it (made up): nothing's tagged, and no invoice comes with it.
  await app(`/books/${book.id}/orders`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      charges: [
        {
          id: "c1",
          shop: "amazon",
          date: "2026-03-10",
          amount: "-19.56",
          card: { last_four: "4242" },
          orders: [{ number: "111-0000000-0000002", url: null }],
          lines: [{ text: "Infant fever drops", amount: "19.56" }],
          note: null,
        },
      ],
    }),
  });
  let made = "";
  await expect
    .poll(async () => {
      const list = (await (await app(`/books/${book.id}/orders?shop=amazon`)).json()) as {
        state: string;
        transaction_id: string;
      }[];
      made = list[0]?.transaction_id ?? "";
      return list[0]?.state;
    })
    .toBe("read");

  await page.goto(`/ui/books/${book.id}/review`);
  const card = page.getByRole("article", { name: /^Amazon/ });
  const button = card.getByRole("button", { name: /Attach invoice|Fetching invoice/ });
  await expect(button).toHaveCount(0);
  const tags = card.getByRole("combobox", { name: "Tags" });
  await tags.fill("hsa-fsa-eligible");
  await tags.press("Enter");
  await expect(button).toHaveText("Attach invoice");

  // While the server says it's fetching, the button says so and waits, across a reload.
  const fetching = JSON.stringify([{ transaction_id: made, state: "fetching", detail: null }]);
  await page.route(`**/api/app/v1/books/${book.id}/invoice-fetches`, (route) =>
    route.fulfill({ contentType: "application/json", body: fetching })
  );
  await page.reload();
  await expect(button).toHaveText("Fetching invoice…");
  await expect(button).toBeDisabled();
  await page.unroute(`**/api/app/v1/books/${book.id}/invoice-fetches`);

  // Fetched for real, it fails (this stack runs no Amazon reader): it says why, and is back.
  await expect(button).toHaveText("Attach invoice");
  await button.click();
  await expect(card.getByRole("alert")).toHaveText(
    /The invoice couldn't be fetched: Amazon's reader couldn't be reached/
  );
  await expect(button).toBeEnabled();
  await page.reload();
  await expect(card.getByRole("alert")).toContainText("Amazon's reader couldn't be reached");
});

/** M16: setting a book's AI up, capturing receipts (several at once, numbered, each shown full
 * size to remove, with a prompt for them all; capture goes back at once and they're read in the
 * background), and reviewing them (their splits too; a new one saved unconfirmed, or cancelled);
 * a receipt read into the bank's copy, or into a transaction from its page; an iPhone's photo
 * kept as a JPEG; an account's payment cards. Receipts shared to the installed app are
 * share.spec.ts's. */
import { readFileSync } from "node:fs";

import { expect, type Page } from "@playwright/test";

import { test } from "./fixtures.js";
import { accounts, JPEG, readFromReceipts, setUpUser, stored, toasts } from "./support.js";

// A synthetic HEIC (as an iPhone's photos are), the app's own test fixture.
const HEIC = readFileSync(
  new URL("../../../services/app/src/server/fixtures/receipt.heic", import.meta.url)
);

/** Turn the book's AI on with the fake provider: it reads every receipt as Fake Store's, 12.34
 * today, in two lines. */
async function fakeAi(page: Page, book: string, { itemize = false } = {}) {
  await page.goto(`/ui/books/${book}/ai`);
  // Saved as it's ticked: checked once the service has it.
  const use = page.getByLabel("Use AI in this book");
  await use.click();
  await expect(use).toBeChecked();
  await page.getByRole("combobox", { name: "Provider" }).selectOption("fake");
  await expect(page.getByText(/Ready: the camera/)).toBeVisible();
  if (itemize) {
    const each = page.getByLabel("Itemize receipts: a split for each line");
    await each.click();
    await expect(each).toBeChecked();
  }
}

/** On Capture receipt: upload these photos, say this about them, and send them. */
async function send(page: Page, names: string[], prompt?: string) {
  await page
    .getByLabel("Upload receipts")
    .setInputFiles(names.map((name) => ({ name, mimeType: "image/jpeg", buffer: JPEG })));
  await expect(
    page.getByRole("list", { name: "Receipts to send" }).getByRole("listitem")
  ).toHaveCount(names.length);
  if (prompt) await page.getByLabel("Prompt").fill(prompt);
  await page.getByRole("button", { name: /^Send/ }).click();
}

/** A confirmed purchase already in the account, as if imported and categorized. */
async function bankCopy(
  session: Awaited<ReturnType<typeof setUpUser>>["session"],
  book: string,
  account: string,
  { date, amount }: { date: string; amount: string }
) {
  const { data } = await session.ledger.POST("/api/ledger/v1/books/{book_id}/transactions", {
    params: { path: { book_id: book } },
    body: {
      date,
      flag: "*",
      payee: "FAKE STORE 0042",
      narration: "",
      postings: [
        { account, units: { number: amount, currency: "USD" } },
        { account: "Expenses:Food:Groceries" },
      ],
    },
  });
  return data!;
}

const yesterday = () => new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

test("a receipt sent from an account's page goes back there, saying it's being read; then it's in review", async ({
  page,
}) => {
  const { session, book, account } = await setUpUser(page);
  await session.ledger.POST("/api/ledger/v1/books/{book_id}/accounts", {
    params: { path: { book_id: book.id } },
    body: { name: "Expenses:Food:Groceries", kind: "leaf" },
  });
  await fakeAi(page, book.id);

  await page.goto(`/ui/books/${book.id}/accounts/${encodeURIComponent(account)}`);
  await page.getByRole("link", { name: "Capture a receipt" }).click();
  await send(page, ["jewel.jpg"]);

  // Back where it started at once, told where it'll be.
  await expect(page).toHaveURL((url) =>
    decodeURIComponent(url.pathname).endsWith(`/accounts/${account}`)
  );
  await expect(toasts(page)).toContainText("Receipt received");
  await expect(toasts(page)).toContainText("being read, and will be in Review when it's ready");

  const [made] = await readFromReceipts(book.id, 1);
  expect(made!.postings[0]!.account).toBe(account); // the page's account: the fake's card isn't
  await page.goto(`/ui/books/${book.id}/review`);
  const item = page.getByRole("article").filter({ hasText: "Fake Store" });
  await expect(item).toBeVisible();
  await item.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByText("All caught up. Nothing is waiting for review.")).toBeVisible();
});

test("several receipts at once: numbered, shown full size to remove one, with a prompt for them all", async ({
  page,
}) => {
  const { session, book, account } = await setUpUser(page);
  await session.ledger.POST("/api/ledger/v1/books/{book_id}/accounts", {
    params: { path: { book_id: book.id } },
    body: { name: "Expenses:Food:Groceries", kind: "leaf" },
  });
  // The fake's card (••4242) is this account's.
  const { data: chart } = await session.ledger.GET("/api/ledger/v1/books/{book_id}/accounts", {
    params: { path: { book_id: book.id } },
  });
  await session.ledger.PATCH("/api/ledger/v1/books/{book_id}/accounts/{account}", {
    params: { path: { book_id: book.id, account } },
    body: {
      updated_at: chart!.find((a) => a.name === account)!.updated_at!,
      cards: [{ brand: "visa", last_four: "4242" }] as never,
    },
  });
  await fakeAi(page, book.id, { itemize: true });

  await page.goto(`/ui/books/${book.id}`);
  await page.getByRole("link", { name: "Capture a receipt" }).click();
  await page.getByLabel("Upload receipts").setInputFiles(
    // The fake reads by name: two receipts (each a split tender) in the first, the second carried
    // on in the last.
    ["two-split.jpg", "gone.jpg", "continued.jpg"].map((name) => ({
      name,
      mimeType: "image/jpeg",
      buffer: JPEG,
    }))
  );
  const strip = page.getByRole("list", { name: "Receipts to send" });
  await expect(strip.getByRole("listitem")).toHaveText(["1", "2", "3"]);

  // The 2nd, full size: × goes back to the form, the trash takes it out.
  await strip.getByRole("button", { name: "Receipt 2: show it" }).click();
  const full = page.getByRole("dialog", { name: "Receipt 2 of 3" });
  await expect(full.getByRole("img", { name: "Receipt 2" })).toBeVisible();
  await full.getByRole("button", { name: "Close" }).click();
  await expect(full).toHaveCount(0);
  await strip.getByRole("button", { name: "Receipt 2: show it" }).click();
  await full.getByRole("button", { name: "Remove receipt 2" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(strip.getByRole("listitem")).toHaveText(["1", "2"]);

  // Told so, the (fake) categorizer keeps only the book's card's part.
  await page.getByLabel("Prompt").fill("only my card's part");
  await page.getByRole("button", { name: "Send 2 receipts" }).click();
  await expect(toasts(page)).toContainText("2 receipts received");
  await expect(page).toHaveURL((url) => url.pathname.endsWith(`/books/${book.id}`));

  const made = await readFromReceipts(book.id, 2);
  expect(made.map((t) => t.payee).sort()).toEqual(["Fake Store", "Second Fake Store"]);
  // The first: the book's card's half, with its item; the other card's left out.
  const first = made.find((t) => t.payee === "Fake Store")!;
  expect(
    (await stored(book.id, first.id)).postings.map((p) => [
      p.account,
      p.units?.number,
      p.meta?.memo ?? null,
    ])
  ).toEqual([
    [account, "-6.17", "Visa ••4242"],
    ["Expenses:Food:Groceries", "6.17", "FIRST ITEM"],
  ]);
  // The second, carried on into the last photo: all three items, both photos.
  const second = made.find((t) => t.payee === "Second Fake Store")!;
  const carried = await stored(book.id, second.id);
  expect(carried.postings.map((p) => p.units?.number)).toEqual(["-15.34", "6.17", "6.17", "3.00"]);
  expect(carried.attachments).toBe(2);
});

test("a receipt's new transaction is saved unconfirmed, or cancelled, in review", async ({
  page,
}) => {
  const { session, book, account } = await setUpUser(page);
  await fakeAi(page, book.id);
  await page.goto(`/ui/books/${book.id}/receipt?account=${encodeURIComponent(account)}`);
  await send(page, ["kept.jpg", "gone.jpg"]);
  const made = await readFromReceipts(book.id, 2);
  await page.goto(`/ui/books/${book.id}/review`);

  // Saved: still unconfirmed, with the description typed (not left first).
  const first = page.getByRole("article").filter({ hasText: "Fake Store" }).first();
  await expect(first.getByRole("button", { name: "Skip" })).toHaveCount(0);
  await first.getByLabel("Description").fill("Snacks");
  await first.getByRole("button", { name: "Save" }).click();
  await expect
    .poll(async () => {
      const both = await Promise.all(made.map((t) => stored(book.id, t.id)));
      return both.filter((t) => t.narration === "Snacks").map((t) => t.flag);
    })
    .toEqual(["!"]);

  // Cancelled: asked first, then it's gone. (Saved, the first went to the end of the queue.)
  const asked: string[] = [];
  page.once("dialog", (dialog) => (asked.push(dialog.message()), void dialog.accept()));
  const other = page.getByRole("article").first();
  await expect(other.getByLabel("Description")).toHaveValue("");
  await other.getByRole("button", { name: "Cancel" }).click();
  await expect.poll(() => asked).toEqual(["Delete this new transaction and its receipt?"]);
  await expect
    .poll(async () =>
      (
        await Promise.all(
          made.map(
            async (t) =>
              (
                await session.ledger.GET(
                  "/api/ledger/v1/books/{book_id}/transactions/{directive_id}",
                  { params: { path: { book_id: book.id, directive_id: t.id } } }
                )
              ).response.status
          )
        )
      ).sort()
    )
    .toEqual([200, 404]);
});

test("a receipt that isn't read waits in review for the account it was paid from", async ({
  page,
}) => {
  const { session, book } = await setUpUser(page);
  await session.ledger.POST("/api/ledger/v1/books/{book_id}/accounts", {
    params: { path: { book_id: book.id } },
    body: { name: "Expenses:Food:Groceries", kind: "leaf" },
  });
  // The book has no AI: it's made as it is, paid from an account still to choose.
  await page.goto(`/ui/books/${book.id}/receipt`);
  await expect(page.getByText("The book's AI isn't set up")).toBeVisible();
  await send(page, ["cafe.jpg"], "Cafe, 8.50");
  await readFromReceipts(book.id, 1);

  await page.goto(`/ui/books/${book.id}/review`);
  const item = page.getByRole("article").filter({ hasText: "You said: Cafe, 8.50" });
  await expect(item.getByLabel("About the receipt")).toHaveText(
    "Receipt: The book's AI isn't set up, so it wasn't read. You said: Cafe, 8.50."
  );
  const confirm = item.getByRole("button", { name: "Confirm" });
  await expect(confirm).toBeDisabled();
  await item.getByRole("button", { name: /^Paid from/ }).click();
  await item.getByRole("combobox", { name: "Paid from" }).fill("pnc");
  await page.keyboard.press("Enter");
  await expect(item.getByRole("button", { name: /^Paid from/ })).toHaveCount(0);
  await item.getByRole("button", { name: /^Category/ }).click();
  await item.getByRole("combobox", { name: "Category" }).fill("groc");
  await page.keyboard.press("Enter");
  await expect(confirm).toBeEnabled();
});

test("an account's payment cards are added and removed in its editor", async ({ page }) => {
  const { book, account } = await setUpUser(page);
  await page.goto(`/ui/books/${book.id}/accounts/${encodeURIComponent(account)}/edit`);
  const cards = page.getByRole("region", { name: "Payment cards" });
  await cards.getByRole("combobox", { name: "Brand" }).selectOption("visa");
  await cards.getByLabel("Last four").fill("4242");
  await cards.getByRole("button", { name: "Add card" }).click();
  await expect(cards.getByRole("listitem")).toHaveText([/Visa ending 4242/]);
  await expect
    .poll(async () => (await accounts(book.id)).find((a) => a.name === account)?.cards)
    .toEqual([{ brand: "visa", last_four: "4242" }]);

  await cards.getByRole("button", { name: "Remove the Visa ending 4242" }).click();
  await expect(cards.getByRole("listitem")).toHaveCount(0);
});

test("an itemized receipt's splits are each placed in review", async ({ page }) => {
  const { session, book, account } = await setUpUser(page);
  for (const name of ["Expenses:Food:Groceries", "Expenses:Food:Restaurant"])
    await session.ledger.POST("/api/ledger/v1/books/{book_id}/accounts", {
      params: { path: { book_id: book.id } },
      body: { name, kind: "leaf" },
    });
  await fakeAi(page, book.id, { itemize: true });

  await page.goto(`/ui/books/${book.id}/receipt?account=${encodeURIComponent(account)}`);
  await send(page, ["jewel.jpg"]);
  const [made] = await readFromReceipts(book.id, 1);
  const id = made!.id;
  await page.goto(`/ui/books/${book.id}/review?only=${id}`);

  // Each line is a split, placed by the (fake) AI, to change as you like.
  const item = page.getByRole("article").filter({ hasText: "Fake Store" });
  await expect(item.getByRole("button", { name: /^FIRST ITEM/ })).toContainText("Groceries");
  await expect(item.getByRole("button", { name: /^SECOND ITEM/ })).toContainText("Groceries");
  await item.getByRole("button", { name: /^FIRST ITEM/ }).click();
  await item.getByRole("combobox", { name: "FIRST ITEM" }).fill("rest");
  await page.keyboard.press("Enter");
  // Chosen, it's yours: no longer a split to confirm. The other still is.
  await expect
    .poll(async () => (await stored(book.id, id)).postings.map((p) => [p.account, p.flag ?? null]))
    .toEqual([
      [account, null],
      ["Expenses:Food:Restaurant", null],
      ["Expenses:Food:Groceries", "!"],
    ]);
  // Placed, it's still a pick with its memo above it, to change again.
  await expect(item.locator(".split-memo").filter({ hasText: "FIRST ITEM" })).toBeVisible();
  await expect(item.getByRole("button", { name: /^FIRST ITEM/ })).toContainText("Restaurant");
  await item.getByRole("button", { name: /^FIRST ITEM/ }).click();
  await item.getByRole("combobox", { name: "FIRST ITEM" }).fill("groc");
  await page.keyboard.press("Enter");
  await expect(item.getByRole("button", { name: /^FIRST ITEM/ })).toContainText("Groceries");
  await expect
    .poll(async () => (await stored(book.id, id)).postings[1].account)
    .toBe("Expenses:Food:Groceries");
  await item.getByRole("button", { name: "Confirm" }).click();
  // Opened without a way back, it goes to Review.
  await expect(page).toHaveURL((url) => url.pathname.endsWith(`/books/${book.id}/review`));
});

test("a long account fits its split's field on a phone: its start gives way, not its leaf", async ({
  page,
}) => {
  const LONG = "Expenses:Healthcare:Medical-Supplies:Braces-and-Supports";
  const { session, book, account } = await setUpUser(page);
  const path = { book_id: book.id };
  await session.ledger.POST("/api/ledger/v1/books/{book_id}/accounts", {
    params: { path },
    body: { name: LONG, kind: "leaf" },
  });
  // Two lines of a receipt, both still to place, one of them long-winded.
  const memo = "Bauerfeind - EpiPoint - Elbow Strap - Stabilizing Supports for Elbow Injury";
  await session.ledger.POST("/api/ledger/v1/books/{book_id}/transactions", {
    params: { path },
    body: {
      date: yesterday(),
      flag: "!",
      payee: "Amazon",
      narration: "",
      postings: [
        { account, units: { number: "-31.40", currency: "USD" } },
        { account: LONG, units: { number: "29.99", currency: "USD" }, flag: "!", meta: { memo } },
        {
          account: LONG,
          units: { number: "1.41", currency: "USD" },
          flag: "!",
          meta: { memo: "Tax" },
        },
      ],
    },
  });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(`/ui/books/${book.id}/review`);

  const item = page.getByRole("article").filter({ hasText: "Amazon" });
  const card = (await item.boundingBox())!;
  for (const name of [/^Bauerfeind/, /^Tax/]) {
    const field = item.getByRole("button", { name });
    const box = (await field.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width);
    // Cut at its start, with its leaf in view.
    const text = field.locator(".picker-text");
    await expect(text).toHaveCSS("direction", "rtl");
    expect(await text.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true);
  }
  // Its amount is still on the card.
  const amount = (await item.getByText("$29.99").boundingBox())!;
  expect(amount.x + amount.width).toBeLessThanOrEqual(card.x + card.width);
});

test("a long memo wraps on the transaction's page, keeping its split on the card", async ({
  page,
}) => {
  const { session, book, account } = await setUpUser(page);
  const memo =
    "Toddler Kids Sunglasses for Boys Girls Age 2-6 Polarized UV400 with Strap | Kids Gifts,TAC " +
    "Polarized Lenses,UV400 Protection,Flexible TPEE Rubber Frame,Square Everyday Shades";
  const { data } = await session.ledger.POST("/api/ledger/v1/books/{book_id}/transactions", {
    params: { path: { book_id: book.id } },
    body: {
      date: yesterday(),
      flag: "!",
      payee: "Amazon",
      narration: "",
      postings: [
        { account, units: { number: "-17.39", currency: "USD" } },
        {
          account: "Expenses:Uncategorized",
          units: { number: "15.99", currency: "USD" },
          meta: { memo },
        },
        {
          account: "Expenses:Uncategorized",
          units: { number: "1.40", currency: "USD" },
          meta: { memo: "Tax" },
        },
      ],
    },
  });
  await page.setViewportSize({ width: 1376, height: 900 });
  await page.goto(`/ui/books/${book.id}/transactions/${data!.id}`);

  const row = page.getByRole("button", { name: /^Split: Toddler/ });
  const list = (await page.locator(".split-list").boundingBox())!;
  const memoBox = (await row.locator(".split-memo").boundingBox())!;
  expect(memoBox.x + memoBox.width).toBeLessThanOrEqual(list.x + list.width);
  // On more than one line.
  const line = await row
    .locator(".split-memo")
    .evaluate((e) => parseFloat(getComputedStyle(e).lineHeight));
  expect(memoBox.height).toBeGreaterThan(line * 1.5);
});

test("a receipt for a purchase already here is read into it, which is back in review", async ({
  page,
}) => {
  const { session, book, account } = await setUpUser(page);
  await session.ledger.POST("/api/ledger/v1/books/{book_id}/accounts", {
    params: { path: { book_id: book.id } },
    body: { name: "Expenses:Food:Groceries", kind: "leaf" },
  });
  const date = yesterday();
  const bank = await bankCopy(session, book.id, account, { date, amount: "-12.34" });
  await fakeAi(page, book.id, { itemize: true });

  await page.goto(`/ui/books/${book.id}/receipt?account=${encodeURIComponent(account)}`);
  await send(page, ["fake.jpg"]);
  const [made] = await readFromReceipts(book.id, 1);
  expect(made!.id).toBe(bank.id);

  await page.goto(`/ui/books/${book.id}/review`);
  const item = page.getByRole("article").filter({ hasText: "FAKE STORE 0042" });
  await expect(item.getByLabel("About the receipt")).toHaveText(
    `Receipt: It was read into the transaction already here from ${date}, which is back in review. Read by the fake provider.`
  );
  await expect(item.getByRole("button", { name: /^FIRST ITEM/ })).toBeVisible();
  // It isn't new, so it's skipped, not cancelled: cancelling would delete the bank's copy.
  await expect(item.getByRole("button", { name: "Skip" })).toBeVisible();
  await expect(item.getByRole("button", { name: "Cancel" })).toHaveCount(0);
  const t = await stored(book.id, bank.id);
  expect([t.flag, t.postings.length, t.date]).toEqual(["!", 3, date]);
});

test("an iPhone's photo is kept as a JPEG, and read into its transaction as the receipt", async ({
  page,
}) => {
  const { session, book, account } = await setUpUser(page);
  await session.ledger.POST("/api/ledger/v1/books/{book_id}/accounts", {
    params: { path: { book_id: book.id } },
    body: { name: "Expenses:Food:Groceries", kind: "leaf" },
  });
  // Paid with a tip the receipt doesn't show.
  const t0 = await bankCopy(session, book.id, account, { date: yesterday(), amount: "-15.00" });
  await fakeAi(page, book.id);

  await page.goto(`/ui/books/${book.id}/transactions/${t0.id}`);
  await page.getByLabel("Upload a file").setInputFiles({
    name: "IMG_0001.HEIC",
    mimeType: "image/heic",
    buffer: HEIC,
  });
  const photo = page.getByRole("img", { name: "IMG_0001.jpg" });
  await expect(photo).toBeVisible();
  await expect
    .poll(() => photo.evaluate((img) => (img as unknown as { naturalWidth: number }).naturalWidth))
    .toBe(600);

  await page.getByRole("button", { name: "Read IMG_0001.jpg as its receipt" }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get("only") === t0.id);
  const item = page.getByRole("article").filter({ hasText: "FAKE STORE 0042" });
  await expect(item.getByLabel("About the receipt")).toContainText(
    "The receipt says 12.34; the transaction's amount was kept."
  );
  const t = await stored(book.id, t0.id);
  expect(t.flag).toBe("!");
  expect(t.postings[0]!.units?.number).toBe("-15.00");
});

test("an attached web page is downloaded, never opened as part of the app", async ({ page }) => {
  const { session, book, account } = await setUpUser(page);
  await session.ledger.POST("/api/ledger/v1/books/{book_id}/accounts", {
    params: { path: { book_id: book.id } },
    body: { name: "Expenses:Food:Groceries", kind: "leaf" },
  });
  const t0 = await bankCopy(session, book.id, account, { date: yesterday(), amount: "-15.00" });

  await page.goto(`/ui/books/${book.id}/transactions/${t0.id}`);
  await page.getByLabel("Upload a file").setInputFiles({
    name: "page.html",
    mimeType: "text/html",
    buffer: Buffer.from("<script>document.title = 'ran as the app'</script>"),
  });
  const link = page.getByRole("link", { name: "page.html" });
  await expect(link).toBeVisible();

  // Opened, it's a download: no page of the app's origin runs what it holds.
  const download = page.waitForEvent("download");
  await page.goto((await link.getAttribute("href"))!).catch(() => {});
  expect((await download).suggestedFilename()).toBe("page.html");
  expect(await page.title()).not.toBe("ran as the app");
});

test("what the AI cost reading a receipt, this month under the AI page's Costs", async ({
  page,
}) => {
  const { session, book, account } = await setUpUser(page);
  await session.ledger.POST("/api/ledger/v1/books/{book_id}/accounts", {
    params: { path: { book_id: book.id } },
    body: { name: "Expenses:Food:Groceries", kind: "leaf" },
  });
  await fakeAi(page, book.id);
  await expect(page.getByRole("region", { name: "Costs" })).toContainText("Nothing yet");

  await page.goto(`/ui/books/${book.id}/receipt?account=${encodeURIComponent(account)}`);
  await send(page, ["jewel.jpg"]);
  await readFromReceipts(book.id, 1);

  // The fake provider's calls are made up, $0.0042 each: reading it, then categorizing it.

  await page.goto(`/ui/books/${book.id}/ai`);
  const costs = page.getByRole("region", { name: "Costs" });
  await expect(costs.getByRole("row", { name: /^Reading receipts/ })).toHaveText(
    /Reading receipts\s*1 receipt\s*\$0\.0042/
  );
  await expect(costs.getByRole("row", { name: /^Categorizing/ })).toHaveText(
    /Categorizing\s*1 request\s*\$0\.0042/
  );
  await expect(costs.getByRole("row", { name: /^Total/ })).toHaveText(/Total\s*\$0\.0084/);
});

test("a batch that fails waits in Notifications, kept, to try again or discard", async ({
  page,
}) => {
  const { book } = await setUpUser(page);
  await fakeAi(page, book.id);
  const nonce = crypto.randomUUID();
  const bell = page.getByRole("link", { name: "Notifications: 1 needs attention" });
  const waitForBell = () =>
    expect(async () => {
      await page.reload();
      await expect(bell).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 30_000 });

  // The fake can't read this one the first two times: tried, and tried again at once.
  await page.goto(`/ui/books/${book.id}/receipt`);
  await send(page, [`fails-2-${nonce}.jpg`]);
  await expect(toasts(page)).toContainText("Receipt received");
  await waitForBell();
  await bell.click();
  await expect(page.getByRole("heading", { name: "A receipt couldn't be made" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Dismiss" })).toHaveCount(0);
  // Kept: tried again, it's made from the photo sent.
  await page.getByRole("button", { name: "Try again" }).click();
  expect(await readFromReceipts(book.id, 1)).toHaveLength(1);
  await expect(page.getByText("Nothing needs you right now.")).toBeVisible();

  // One that never reads is discarded, asked first.
  await page.goto(`/ui/books/${book.id}/receipt`);
  // (Not `fails-${nonce}`: one starting with a lone 0 or 1 reads as "fails-1", and is made.)
  await send(page, [`fails-always-${nonce}.jpg`]);
  // Sent, before waitForBell reloads: a reload part way would cancel the upload.
  await expect(toasts(page)).toContainText("Receipt received");
  await waitForBell();
  await bell.click();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(page.getByText("Nothing needs you right now.")).toBeVisible();
});

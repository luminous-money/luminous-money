/**
 * A card Amazon shows that the book neither includes nor excludes, while it includes some (a
 * replacement card, say): its charges are left out, so the bell says so and the Amazon page marks
 * it, until it's chosen about (2026-12-18). The stack's shops can't sign in to Amazon, so what
 * a sync would have seen is served here: the connection, and the notification app makes of it
 * (its making is app's orders.test.ts). Made-up cards.
 */
import { expect } from "@playwright/test";

import { test } from "./fixtures.js";
import { setUpUser } from "./support.js";

test("a new card Amazon shows: the bell says so, and the Amazon page marks it left out", async ({
  page,
}) => {
  const { book } = await setUpUser(page);
  const card = (last4: string, label: string) => ({
    last4,
    label,
    charges: 2,
    last_seen: "2026-03-05",
    first_seen: "2026-03-05T15:00:00Z",
  });
  const connection = {
    login: null,
    has_password: true,
    sync_from: "2026-01-01",
    other_payments: "Income:Gifts",
    rewards: null,
    status: "ok",
    status_detail: "4 charges (2 on other cards left out) and 2 orders read.",
    last_sync_at: "2026-03-05T15:00:00Z",
    updated_at: "2026-03-01T00:00:00Z",
    sealing: true,
    include_cards: ["4242"],
    exclude_cards: [],
    cards: [card("4242", "Visa ****4242"), card("9999", "MasterCard ****9999")],
  };
  // The stack runs no shops, so it's all served here.
  const shops: Record<string, unknown> = {
    "/api/shops/v1/health": { status: "ok", version: "test" },
    "/api/shops/v1/amazon/logins": [],
    [`/api/shops/v1/books/${book.id}/amazon`]: connection,
    [`/api/shops/v1/books/${book.id}/amazon/sync`]: { state: "none" },
    [`/api/shops/v1/books/${book.id}/amazon/charges`]: [],
  };
  await page.route("**/api/shops/v1/**", (route) => {
    const json = shops[new URL(route.request().url()).pathname];
    return json === undefined ? route.fallback() : route.fulfill({ json });
  });
  await page.route(`**/api/app/v1/books/${book.id}/notifications`, (route) =>
    route.fulfill({
      json: [
        {
          id: "shop-card:amazon:9999",
          kind: "shop-card",
          added: "2026-03-05T15:00:00Z",
          dismissable: false,
          title: "Amazon shows a new card: MasterCard ****9999",
          detail:
            "Its charges (the latest on 2026-03-05) aren't read into the book: only the cards " +
            "included are. Include it if it's this book's (a replacement card, say), and add it to the " +
            "card account it's paid from; or exclude it.",
          href: `/books/${book.id}/amazon`,
        },
      ],
    })
  );

  await page.goto(`/ui/books/${book.id}`);
  await page.getByRole("link", { name: "Notifications: 1 needs attention" }).click();
  await expect(
    page.getByRole("heading", { name: "Amazon shows a new card: MasterCard ****9999" })
  ).toBeVisible();
  await expect(page.getByText("Goes once it's fixed.")).toBeVisible();
  await page.getByRole("link", { name: "Include or exclude it ›" }).click();

  const cards = page.getByRole("group", { name: "Which charges are this book's" });
  const row = (label: string) => cards.getByRole("listitem").filter({ hasText: label });
  await expect(row("MasterCard ****9999")).toContainText("left out");
  await expect(row("Visa ****4242")).not.toContainText("left out");
  await cards.getByRole("combobox", { name: "MasterCard ****9999" }).selectOption("include");
  await expect(row("MasterCard ****9999")).not.toContainText("left out");
});

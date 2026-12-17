/** The breakdown's leaving out (Kael, 2026-12-15): Cmd- or Ctrl-click (a long press on a phone) a
 * category, Other or a transaction to break the rest down without it; Other's tap shows 6 more;
 * each level's choices in the address, kept by its breadcrumb; what's left out in a dropdown
 * (2026-12-17), its accounts to tick and its transactions as lines, a tap bringing one back. */
import { expect, type Locator, type Page } from "@playwright/test";

import { test } from "./fixtures.js";
import { setUpUser } from "./support.js";

const CATEGORIES = [
  "Books",
  "Coffee",
  "Dining",
  "Fuel",
  "Gifts",
  "Hobbies",
  "Insurance",
  "Jewelry",
  "Kids",
];
const today = () => new Date().toLocaleDateString("en-CA");

/** Nine categories this month, $900 down to $100 (Books the most), and a second, smaller Dining. */
async function withNine(page: Page) {
  const { session, book, account } = await setUpUser(page);
  const path = { book_id: book.id };
  for (const name of CATEGORIES)
    await session.ledger.POST("/api/ledger/v1/books/{book_id}/accounts", {
      params: { path },
      body: { name: `Expenses:${name}`, kind: "leaf" },
    });
  const spend = (to: string, number: string, payee: string) => ({
    date: today(),
    flag: "*",
    payee,
    narration: "",
    postings: [
      { account, units: { number: `-${number}`, currency: "USD" } },
      { account: `Expenses:${to}`, units: { number, currency: "USD" } },
    ],
  });
  await session.ledger.POST("/api/ledger/v1/books/{book_id}/transactions/batch", {
    params: { path },
    body: [
      ...CATEGORIES.map((name, i) => spend(name, `${(9 - i) * 100}.00`, `${name} shop`)),
      spend("Dining", "50.00", "Taqueria"),
    ],
  });
  const month = today().slice(0, 7);
  return `/ui/books/${book.id}/reports?from=${month}&through=${month}`;
}

const parts = (page: Page) => {
  const breakdown = page.getByRole("region", { name: "Breakdown" });
  return {
    breakdown,
    categories: breakdown.getByRole("list", { name: "Categories" }),
    leaveOut: breakdown.getByRole("region", { name: "Leave out" }),
    donut: breakdown.getByRole("img", { name: /this month/ }),
  };
};

/** The Leave out dropdown, opened. */
const opened = async (leaveOut: Locator) => {
  const button = leaveOut.getByRole("button", { name: /^Left out:/ });
  if ((await button.getAttribute("aria-expanded")) !== "true") await button.click();
  return leaveOut;
};

const row = (list: Locator, name: string) =>
  list.getByRole("button", { name: new RegExp(`^${name}`) });
const address = (page: Page) => decodeURIComponent(page.url());
/** Waits out the chart's animation: its drawing the same twice, a moment apart. */
const settled = async (chart: Locator) => {
  let last = "";
  await expect
    .poll(
      async () => {
        const now = await chart.evaluate((el) => el.innerHTML);
        const same = now === last;
        last = now;
        return same;
      },
      { intervals: [250] }
    )
    .toBe(true);
};

test("Cmd- or Ctrl-click leaves a category out, and Other pages through the rest", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const reports = await withNine(page);
  await page.goto(reports);
  const { breakdown, categories, leaveOut, donut } = parts(page);
  await expect(donut).toHaveAccessibleName(/^\$4,550 this month/);
  await expect(categories.getByRole("listitem")).toHaveCount(7);
  await expect(leaveOut).toHaveCount(0);

  // Other's tap: 6 more (all 9 here), in the address.
  await row(categories, "Other \\(3\\)").click();
  await expect(categories.getByRole("listitem")).toHaveCount(9);
  expect(address(page)).toContain("breakdown[expenses][pg][size]=12");

  // Back to 6; Other's Cmd-click leaves out what's in it, the rest as if it weren't there.
  await page.goto(reports);
  await row(categories, "Other \\(3\\)").click({ modifiers: ["ControlOrMeta"] });
  await expect(categories.getByRole("listitem")).toHaveCount(6);
  await expect(donut).toHaveAccessibleName(/^\$3,950 this month/);
  // Closed, the dropdown says what's left out; open, it's ticked.
  await expect(leaveOut.getByRole("button", { name: /^Left out:/ })).toHaveText(
    /Insurance, Jewelry \+1/
  );
  await opened(leaveOut);
  await expect(leaveOut.getByRole("checkbox", { checked: true })).toHaveCount(3);
  await expect(leaveOut.getByRole("checkbox", { name: "Kids" })).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(leaveOut.getByRole("checkbox")).toHaveCount(0);

  // A category's Cmd-click in the list; the selector brings it back.
  await row(categories, "Books").click({ modifiers: ["ControlOrMeta"] });
  await expect(donut).toHaveAccessibleName(/^\$3,050 this month/);
  await (await opened(leaveOut)).getByRole("checkbox", { name: "Books" }).uncheck();
  await expect(donut).toHaveAccessibleName(/^\$3,950 this month/);
  await page.keyboard.press("Escape");

  // On the donut: Books, the largest, starts at the top, going clockwise.
  await settled(donut);
  const box = (await donut.boundingBox())!;
  const r = (Math.min(box.width, 240) / 2) * 0.74;
  const angle = (0.1 * 2 * Math.PI * 4550) / 3950; // the middle of its slice
  await page.keyboard.down("ControlOrMeta");
  await page.mouse.click(
    box.x + box.width / 2 + r * Math.sin(angle),
    box.y + 120 - r * Math.cos(angle)
  );
  await page.keyboard.up("ControlOrMeta");
  await expect(donut).toHaveAccessibleName(/^\$3,050 this month/);
  expect(address(page)).toContain("breakdown[expenses][exclude][accounts][]=Expenses:Books");
  await expect((await opened(leaveOut)).getByRole("checkbox", { name: "Books" })).toBeChecked();
  await page.keyboard.press("Escape");

  // Drilling in starts that level afresh; its breadcrumb finds the top as it was.
  await row(categories, "Dining").click();
  await expect(breakdown.getByRole("navigation", { name: "Drilled into" })).toContainText("Dining");
  await expect(leaveOut).toHaveCount(0);
  await breakdown.getByRole("navigation", { name: "Drilled into" }).getByRole("button").click();
  await expect((await opened(leaveOut)).getByRole("checkbox", { checked: true })).toHaveCount(4);
  await expect(donut).toHaveAccessibleName(/^\$3,050 this month/);
  // And the address alone does too.
  await page.goto(page.url());
  await expect(donut).toHaveAccessibleName(/^\$3,050 this month/);
});

test("a transaction is a link; Cmd-click leaves it out, faded, and a tap brings it back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const reports = await withNine(page);
  await page.goto(reports);
  const { breakdown, donut } = parts(page);
  const window = breakdown.getByRole("list", { name: /^Transactions under/ });
  const taqueria = window.getByRole("link", { name: /Taqueria/ });
  await expect(taqueria).toHaveAttribute("href", /\/transactions\/[^?]+\?back=/);

  await taqueria.click({ modifiers: ["ControlOrMeta"] });
  await expect(donut).toHaveAccessibleName(/^\$4,500 this month/);
  await expect(window.getByRole("listitem").filter({ hasText: "Taqueria" })).toHaveClass(
    /left-out/
  );
  await expect(taqueria).toContainText("left out");
  const leaveOut = breakdown.getByRole("region", { name: "Leave out" });
  await expect(leaveOut).toContainText("1 transaction");
  // A tap on it brings it back, staying here.
  await taqueria.click();
  await expect(donut).toHaveAccessibleName(/^\$4,550 this month/);
  await expect(page).toHaveURL(/\/reports/);
  // Left out again, it's a line in the dropdown: a tap there brings it back too.
  await taqueria.click({ modifiers: ["ControlOrMeta"] });
  await expect(donut).toHaveAccessibleName(/^\$4,500 this month/);
  const line = (await opened(leaveOut))
    .getByRole("list", { name: "Transactions left out" })
    .getByRole("button");
  await expect(line).toHaveText(`${today()} | Taqueria | $50.00`);
  await line.click();
  await expect(donut).toHaveAccessibleName(/^\$4,550 this month/);
  await expect(leaveOut).toHaveCount(0);
  // A tap on one that isn't left out opens it.
  await taqueria.click();
  await expect(page).toHaveURL(/\/transactions\/[^/?]+\?back=/);
});

test("on a phone, a long press leaves a category or a transaction out", async ({ page }) => {
  const reports = await withNine(page);
  await page.goto(reports);
  const { breakdown, categories, leaveOut, donut } = parts(page);
  const longPress = async (target: Locator) => {
    const box = (await target.boundingBox())!;
    const at = { clientX: box.x + 10, clientY: box.y + box.height / 2, pointerType: "touch" };
    // The element itself, not the locator: a category left out leaves the list mid-press.
    const element = await target.elementHandle();
    await element!.dispatchEvent("pointerdown", { ...at, bubbles: true, isPrimary: true });
    await page.waitForTimeout(700);
    await element!.dispatchEvent("pointerup", { ...at, bubbles: true, isPrimary: true });
  };
  await longPress(row(categories, "Books"));
  await expect(leaveOut.getByRole("button", { name: /^Left out:/ })).toHaveText(/Books/);
  await expect(donut).toHaveAccessibleName(/^\$3,650 this month/);
  // Not drilled into: the press isn't a tap.
  await expect(breakdown.getByRole("navigation", { name: "Drilled into" })).toHaveCount(0);

  const taqueria = breakdown.getByRole("link", { name: /Taqueria/ });
  await longPress(taqueria);
  await expect(taqueria).toContainText("left out");
  await expect(donut).toHaveAccessibleName(/^\$3,600 this month/);
});

/** Budgets and goals through the real stack: a budget refilling and paying for what its accounts
 * spend, the monthly total and Other, a cover in the notifications and a move taking its place,
 * goals owning accounts and splits naming funds, a rule's fund on an import and a rename reaching
 * it, shares, and who may do what. */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { BASE_URL, newUser, stackIsUp } from "./support.ts";

const PNC = "Assets:Bank:PNC";
const SAVINGS = "Assets:Bank:Savings";
const IRA = "Assets:IRA";
const BROKERAGE = "Assets:Brokerage";
const TEXT = `option "operating_currency" "USD"
2026-01-01 open ${PNC} USD
2026-01-01 open ${SAVINGS} USD
2026-01-01 open ${IRA} USD
2026-01-01 open ${BROKERAGE}:Cash USD
2026-01-01 open ${BROKERAGE}:VTI
2026-01-01 open Expenses:Groceries
2026-01-01 open Expenses:Home:Maintenance
2026-01-01 open Expenses:Fun
2026-01-01 open Income:Salary
2026-01-01 open Income:Capital-Gains

2026-01-02 * "Opening"
  ${PNC}  10000.00 USD
  ${IRA}  5000.00 USD
  ${BROKERAGE}:Cash  6000.00 USD
  ${BROKERAGE}:VTI  50 VTI {250.00 USD}
  Equity:Opening-Balances
2026-11-01 price VTI 300.00 USD
`;
const usd = (number: string) => ({ number, currency: "USD" });
// This month's first day and today: covers stay in the queue for 45 days, so the budget's month
// is this one.
const TODAY = new Date().toISOString().slice(0, 10);
const FIRST = `${TODAY.slice(0, 7)}-01`;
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

type User = Awaited<ReturnType<typeof newUser>>;
type Fund = {
  name: string;
  kind: string;
  value: { number: string };
  holdings: { amount: { number: string; currency: string } }[];
  accounts: string[];
  updated_at: string;
};
type Funds = { funds: Fund[]; net_worth: { number: string }; unallocated: { number: string } };
type Posting = {
  account: string;
  units?: { number: string; currency: string } | null;
  fund?: string | null;
};

const send = (user: User, url: string, method = "GET", body?: unknown) =>
  fetch(url, {
    method,
    headers: { authorization: `Bearer ${user.token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function setUp() {
  const me = await newUser();
  const created = await me.app("/books", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Mine", time_zone: "America/Chicago", text: TEXT }),
  });
  const { id: book } = (await created.json()) as { id: string };
  return { me, book, ...as(me, book) };
}

/** A user's calls on a book: the ledger's and the app's. */
function as(user: User, book: string) {
  const ledger = (path: string, method = "GET", body?: unknown) =>
    send(user, `${BASE_URL}/api/ledger/v1/books/${book}${path}`, method, body);
  const app = (path: string, method = "GET", body?: unknown) =>
    send(user, `${BASE_URL}/api/app/v1/books/${book}${path}`, method, body);
  const ok = async (response: Response, status = 200) => {
    assert.equal(response.status, status, await response.clone().text());
    return response.status === 204 ? null : response.json();
  };
  const fund = async (name: string, more: object = {}) =>
    (await ok(await ledger("/funds", "POST", { name, ...more }), 201)) as Fund;
  const add = (postings: Posting[], date = "2026-11-03", narration = "Spent") =>
    ledger("/transactions", "POST", { date, flag: "*", narration, postings });
  const listing = async () => (await (await ledger(`/funds?on=${TODAY}`)).json()) as Funds;
  const balances = async () =>
    Object.fromEntries((await listing()).funds.map((f) => [f.name, f.value.number]));
  return { ledger, app, ok, fund, add, listing, balances };
}

describe("Budgets and goals", () => {
  before(stackIsUp);

  it("a budget refills, pays for its accounts, is covered when it's overspent, and Other is the rest", async () => {
    const { ledger, app, ok, fund, add, balances } = await setUp();
    await fund("Groceries", { kind: "budget" });
    await fund("Emergency");
    await ok(
      await ledger("/funds/Groceries/budget", "PUT", {
        start: FIRST,
        amount: "400",
        unit: "month",
        target: "300",
      })
    );
    await ok(
      await ledger("/fund-accounts", "POST", {
        account: "Expenses:Groceries",
        fund: "Groceries",
        date: FIRST,
      }),
      201
    );
    await ok(await ledger("/spending-total", "PUT", { start: FIRST, amount: "1000" }));
    await ok(
      await add(
        [{ account: PNC, units: usd("-450.00") }, { account: "Expenses:Groceries" }],
        FIRST
      ),
      201
    );
    await ok(
      await add([{ account: PNC, units: usd("-100.00") }, { account: "Expenses:Fun" }], FIRST),
      201
    );

    const status = (await ok(await ledger(`/budgets/status?on=${TODAY}`))) as {
      lines: {
        fund: string;
        spent: { number: string };
        covered: { number: string };
        left: { number: string };
      }[];
      summary: {
        total: { number: string };
        spent: { number: string };
        other: { budget: { number: string }; spent: { number: string } };
      };
    };
    const [groceries] = status.lines;
    assert.deepEqual(
      [groceries!.fund, groceries!.spent.number, groceries!.covered.number, groceries!.left.number],
      ["Groceries", "450.00", "50.00", "0.00"]
    );
    assert.deepEqual(
      [
        status.summary.total.number,
        status.summary.spent.number,
        status.summary.other.budget.number,
        status.summary.other.spent.number,
      ],
      ["1000.00", "550.00", "600.00", "100.00"]
    );

    // The cover waits to be confirmed, told once; a move from Emergency the same day takes its
    // place.
    type Cover = {
      fund: string;
      date: string;
      short: { number: string };
      unallocated: { number: string };
      moves: { id: string; from_fund: string; updated_at: string }[];
      unconfirmed: boolean;
    };
    const covers = async () => (await ok(await app("/covers"))) as Cover[];
    const told = async () =>
      ((await ok(await app("/notifications"))) as { kind: string; count?: number }[])
        .filter((n) => n.kind === "covers")
        .map((n) => n.count);
    const [cover] = await covers();
    assert.deepEqual(
      [
        cover!.fund,
        cover!.date,
        cover!.short.number,
        cover!.unallocated.number,
        cover!.unconfirmed,
      ],
      ["Groceries", FIRST, "50.00", "50.00", true]
    );
    assert.deepEqual(await told(), [1]);
    await ok(
      await ledger("/fund-moves", "POST", {
        date: FIRST,
        from_fund: "Unallocated",
        to_fund: "Emergency",
        amount: usd("500.00"),
      }),
      201
    );
    await ok(
      await ledger("/fund-moves", "POST", {
        date: FIRST,
        from_fund: "Emergency",
        to_fund: "Groceries",
        amount: usd("50.00"),
      }),
      201
    );
    const [replaced] = await covers();
    assert.deepEqual(
      [
        replaced!.short.number,
        Number(replaced!.unallocated.number),
        replaced!.moves.map((m) => m.from_fund),
        replaced!.unconfirmed,
      ],
      ["50.00", 0, ["Emergency"], false]
    );
    assert.deepEqual(await told(), []);
    assert.deepEqual(await balances(), { Emergency: "450.00", Groceries: "0.00" });

    // The move deleted, Unallocated's is back, and is confirmed at the amount it is.
    const [move] = replaced!.moves;
    await ok(
      await ledger(
        `/fund-moves/${move!.id}?updated_at=${encodeURIComponent(move!.updated_at)}`,
        "DELETE"
      ),
      204
    );
    assert.deepEqual(await told(), [1]);
    const say = (amount: string) =>
      app("/covers/confirmed", "PUT", { covers: [{ fund: "Groceries", date: FIRST, amount }] });
    await ok(await say("40.00"), 409);
    await ok(await say("50.00"));
    assert.deepEqual(
      (await covers()).map((c) => c.unconfirmed),
      [false]
    );
    assert.deepEqual(await told(), []);
  });

  it("goals own accounts and splits name funds: the sweep, a contribution, a named expense", async () => {
    const { ledger, ok, fund, add, listing, balances } = await setUp();
    await fund("Emergency", { target: usd("30000.00") });
    await fund("Wedding");
    await fund("Retirement");
    const preview = (await ok(
      await ledger("/fund-accounts/preview", "POST", {
        account: IRA,
        fund: "Retirement",
        date: "2026-01-01",
      })
    )) as { changes: { fund: string; value: { number: string } }[] };
    assert.deepEqual(
      preview.changes.map((c) => [c.fund, c.value.number]),
      [
        ["Retirement", "5000.00"],
        ["Unallocated", "-5000.00"],
      ]
    );
    await ok(
      await ledger("/fund-accounts", "POST", {
        account: IRA,
        fund: "Retirement",
        date: "2026-01-01",
      }),
      201
    );
    await ok(
      await add(
        [
          { account: PNC, units: usd("-1500.00") },
          { account: SAVINGS, units: usd("1000.00"), fund: "emergency" },
          { account: SAVINGS, units: usd("500.00"), fund: "Wedding" },
        ],
        "2026-11-02",
        "Savings"
      ),
      201
    );
    await ok(
      await add([
        { account: PNC, units: usd("-500.00") },
        { account: IRA, units: usd("500.00") },
      ]),
      201
    );
    await ok(
      await add([
        { account: PNC, units: usd("-200.00") },
        { account: "Expenses:Home:Maintenance", fund: "Emergency" },
      ]),
      201
    );
    assert.deepEqual(await balances(), {
      Emergency: "800.00",
      Retirement: "5500.00",
      Wedding: "500.00",
    });
    assert.deepEqual((await listing()).funds.find((f) => f.name === "Retirement")!.accounts, [IRA]);
    // A split in an account that belongs to a fund is its owner's.
    const refused = await add([
      { account: IRA, units: usd("-10.00"), fund: "Wedding" },
      { account: "Expenses:Fun" },
    ]);
    assert.equal(refused.status, 422);
    // The journal's rows say what each did.
    const journal = (await ok(await ledger("/journal?limit=10"))) as {
      rows: { narration: string; funds: { fund: string; amount: { number: string } }[] }[];
    };
    const swept = journal.rows.find((r) => r.narration === "Savings")!;
    assert.deepEqual(
      swept.funds.map((f) => [f.fund, f.amount.number]),
      [
        ["Emergency", "1000.00"],
        ["Wedding", "500.00"],
      ]
    );
  });

  it("a rule's fund goes on an import's category split, and renaming the fund reaches both", async () => {
    const { me, book, fund, app, ledger, ok } = await setUp();
    const emergency = await fund("Emergency");
    await app(`/profiles/${encodeURIComponent(PNC)}`, "PUT", [PROFILE]);
    const rule = (await ok(
      await app("/rules", "POST", {
        name: "Plumber",
        conditions: { account: PNC, payee: null, contains: "plumb", min: null, max: null },
        account: "Expenses:Home:Maintenance",
        payee: "Plumber",
        fund: "Emergency",
        auto_confirm: false,
      }),
      201
    )) as { id: string };

    const form = new FormData();
    form.set("account", PNC);
    form.set(
      "file",
      new Blob(["Date,Description,Amount\n03/05/2026,ACE PLUMBING,-180.00\n"]),
      "f.csv"
    );
    const imported = (await (
      await me.app(`/books/${book}/imports`, { method: "POST", body: form })
    ).json()) as { rows: { transaction_id: string }[] };
    const id = imported.rows[0]!.transaction_id;
    const staged = (await ok(await ledger(`/transactions/${id}`))) as { postings: Posting[] };
    assert.deepEqual(
      staged.postings.map((p) => [p.account, p.fund ?? null]),
      [
        [PNC, null],
        ["Expenses:Home:Maintenance", "Emergency"],
      ]
    );

    await ok(
      await app("/funds/Emergency/rename", "POST", {
        to: "Rainy Day",
        updated_at: emergency.updated_at,
      })
    );
    assert.equal(
      ((await ok(await app(`/rules/${rule.id}`))) as { fund: string }).fund,
      "Rainy Day"
    );
    const text = await (await ledger("/export")).text();
    assert.match(text, /fund: "Rainy Day"/);
    assert.doesNotMatch(text, /Emergency/);
  });

  it("shares: a buy named on both sides is one goal's, and an unnamed sale of a goal's shares is refused", async () => {
    const { ledger, ok, fund, add, listing } = await setUp();
    await fund("Wedding");
    for (const amount of [{ number: "50", currency: "VTI" }, usd("3000.00")])
      await ok(
        await ledger("/fund-moves", "POST", {
          date: "2026-11-02",
          from_fund: "Unallocated",
          to_fund: "Wedding",
          amount,
        }),
        201
      );
    const trade = await ledger(`/accounts/${encodeURIComponent(BROKERAGE)}/trades`, "POST", {
      kind: "buy",
      date: "2026-11-03",
      commodity: "VTI",
      units: "10",
      price: "300",
      from_fund: "Wedding",
    });
    assert.equal(trade.status, 201, await trade.clone().text());
    const wedding = (await listing()).funds.find((f) => f.name === "Wedding")!;
    assert.deepEqual(
      wedding.holdings.map((h) => [h.amount.currency, h.amount.number]),
      [["VTI", "60"]] // its 3,000.00 went on the shares
    );
    const sale = await add(
      [
        {
          account: `${BROKERAGE}:VTI`,
          units: { number: "-5", currency: "VTI" },
          cost: { number: "250.00", currency: "USD" },
        } as Posting,
        { account: `${BROKERAGE}:Cash`, units: usd("1500.00") },
        { account: "Income:Capital-Gains" },
      ],
      "2026-11-04",
      "Sold"
    );
    assert.equal(sale.status, 422);
    assert.match(await sale.text(), /say which fund's VTI it is/);
  });

  it("a writer names funds and moves money; only a manager sets funds, links and budgets up", async () => {
    const { me, book, fund } = await setUp();
    await fund("Emergency");
    await fund("Groceries", { kind: "budget" });
    const writer = await newUser();
    const invite = (await (
      await me.app(`/books/${book}/invites`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ role: "write", email: writer.email, label: "Writer" }),
      })
    ).json()) as { token: string };
    assert.equal(
      (await writer.app(`/invites/${invite.token}/accept`, { method: "POST" })).status,
      200
    );
    const theirs = as(writer, book);

    assert.equal(
      (
        await theirs.add([
          { account: PNC, units: usd("-100.00") },
          { account: SAVINGS, units: usd("100.00"), fund: "Emergency" },
        ])
      ).status,
      201
    );
    const moved = await theirs.ledger("/fund-moves", "POST", {
      date: "2026-11-04",
      from_fund: "Emergency",
      to_fund: "Unallocated",
      amount: usd("40.00"),
    });
    assert.equal(moved.status, 201);
    assert.equal((await theirs.balances()).Emergency, "60.00");

    assert.equal((await theirs.ledger("/funds", "POST", { name: "Mine now" })).status, 403);
    assert.equal(
      (
        await theirs.ledger("/fund-accounts", "POST", {
          account: SAVINGS,
          fund: "Emergency",
          date: "2026-11-01",
        })
      ).status,
      403
    );
    assert.equal(
      (
        await theirs.ledger("/funds/Groceries/budget", "PUT", {
          start: "2026-11-01",
          amount: "100",
          unit: "month",
        })
      ).status,
      403
    );
    assert.equal(
      (await theirs.ledger("/spending-total", "PUT", { start: "2026-11-01", amount: "100" }))
        .status,
      403
    );
    const emergency = (await theirs.listing()).funds.find((f) => f.name === "Emergency")!;
    assert.equal(
      (
        await theirs.app("/funds/Emergency/rename", "POST", {
          to: "Ours",
          updated_at: emergency.updated_at,
        })
      ).status,
      403
    );
  });
});

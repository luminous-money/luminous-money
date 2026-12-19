/** M16 through the real stack: a book's AI settings (its key kept secret); receipts read a file
 * at a time and categorized by the fake provider into unconfirmed transactions, paid by the
 * account holding their card, with the receipt attached, or made without AI; the receipt queue
 * (a failed batch tried again or discarded); accounts' cards; and split flags, from staging to
 * confirming. */
import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { BASE_URL, newUser, stackIsUp } from "./support.ts";

type User = Awaited<ReturnType<typeof newUser>>;
const CARD = "Liabilities:Fidelity-Visa";
const CHECKING = "Assets:Bank:Checking";
const PHOTO = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

const ai = (user: User, path: string, method = "GET", body?: unknown) =>
  fetch(`${BASE_URL}/api/ai/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${user.token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function bookFor(user: User) {
  const created = await user.app("/books", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      name: "Ours",
      time_zone: "UTC",
      text: `option "operating_currency" "USD"
2026-01-01 open ${CARD} USD
2026-01-01 open ${CHECKING} USD
2026-01-01 open Expenses:Groceries
2026-01-01 open Expenses:Household
`,
    }),
  });
  return ((await created.json()) as { id: string }).id;
}

type Batch = {
  transactions: { transaction_id: string; read: boolean; matched: boolean; note: string | null }[];
  ai_cost: number | null;
};

/** Capture receipts (one photo, by default; the fake reads each by its name), waiting for what
 * they made. */
async function captureAll(
  user: User,
  book: string,
  fields: Record<string, string> = {},
  names = ["receipt-1.jpg"]
): Promise<Batch> {
  const form = new FormData();
  for (const name of names) form.append("file", new Blob([PHOTO], { type: "image/jpeg" }), name);
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  const response = await user.app(`/books/${book}/receipts`, { method: "POST", body: form });
  assert.equal(response.status, 201);
  return (await response.json()) as Batch;
}

/** Capture one photo; what its first receipt made. */
const capture = async (user: User, book: string, fields: Record<string, string> = {}) =>
  (await captureAll(user, book, fields)).transactions[0]!;

/** The book's AI on, with the fake provider. */
async function fakeAi(user: User, book: string, more: object = {}) {
  const settings = (await (await ai(user, `/books/${book}/settings`)).json()) as {
    updated_at: string | null;
  };
  await ai(user, `/books/${book}/settings`, "PATCH", {
    updated_at: settings.updated_at,
    enabled: true,
    provider: "fake",
    ...more,
  });
}

/** Set an account's cards; the response. */
async function setCards(user: User, book: string, account: string, cards: object[]) {
  const { data: accounts } = await user.ledger.GET("/api/ledger/v1/books/{book_id}/accounts", {
    params: { path: { book_id: book } },
  });
  const updated_at = accounts!.find((a) => a.name === account)!.updated_at!;
  return user.ledger.PATCH("/api/ledger/v1/books/{book_id}/accounts/{account}", {
    params: { path: { book_id: book, account } },
    body: { updated_at, cards: cards as never },
  });
}

const transaction = async (user: User, book: string, id: string) =>
  (
    await user.ledger.GET("/api/ledger/v1/books/{book_id}/transactions/{directive_id}", {
      params: { path: { book_id: book, directive_id: id } },
    })
  ).data!;

describe("M16: receipt capture", () => {
  before(stackIsUp);

  it("keeps a book's AI settings, its key sealed and never sent back", async () => {
    const user = await newUser();
    const book = await bookFor(user);
    const health = (await (await ai(user, "/health")).json()) as { providers: string[] };
    assert.deepEqual(health.providers.sort(), ["claude", "fake"]);

    const start = (await (await ai(user, `/books/${book}/settings`)).json()) as {
      ready: boolean;
      updated_at: string | null;
    };
    assert.deepEqual([start.ready, start.updated_at], [false, null]);
    const keyed = await ai(user, `/books/${book}/credential`, "PUT", {
      api_key: "sk-ant-not-real-9876",
    });
    const text = await keyed.text();
    assert.doesNotMatch(text, /not-real/);
    assert.match(text, /"hint":"9876"/);
    // The key is the user's (shared connections), the book using it.
    const keys = (await (await ai(user, "/credentials")).json()) as {
      hint: string;
      books: string[];
    }[];
    assert.deepEqual(
      keys.map((k) => [k.hint, k.books]),
      [["9876", [book]]]
    );
    // Someone else's book: not found.
    const stranger = await newUser();
    assert.equal((await ai(stranger, `/books/${book}/settings`)).status, 404);
  });

  it("reads a receipt into an unconfirmed transaction, paid by its card, itemized, attached", async () => {
    const user = await newUser();
    const book = await bookFor(user);
    // The fake provider's receipts are paid with the Visa ending 4242: this card's.
    const carded = await setCards(user, book, CARD, [
      { brand: "visa", last_four: "4242" },
      { brand: "visa", last_four: "0417" },
    ]);
    assert.equal(carded.response.status, 200);
    const settings = (await (await ai(user, `/books/${book}/settings`)).json()) as {
      updated_at: string | null;
    };
    await ai(user, `/books/${book}/settings`, "PATCH", {
      updated_at: settings.updated_at,
      enabled: true,
      provider: "fake",
      itemize: true,
    });

    // From checking's page (the hint), but the card says the Visa paid.
    const captured = await capture(user, book, { account: CHECKING });
    assert.equal(captured.read, true);

    const t = await transaction(user, book, captured.transaction_id);
    assert.equal(t.flag, "!");
    assert.equal(t.attachments, 1);
    assert.deepEqual(
      t.postings.map((p) => [p.account, p.units?.number, p.flag ?? null, p.meta?.memo ?? null]),
      [
        [CARD, "-12.34", null, null],
        ["Expenses:Groceries", "6.17", "!", "FIRST ITEM"],
        ["Expenses:Groceries", "6.17", "!", "SECOND ITEM"],
      ]
    );
    const { data: files } = await user.ledger.GET(
      "/api/ledger/v1/books/{book_id}/transactions/{directive_id}/attachments",
      { params: { path: { book_id: book, directive_id: captured.transaction_id } } }
    );
    const file = await fetch(
      `${BASE_URL}/api/ledger/v1/books/${book}/attachments/${files![0]!.id}`,
      {
        headers: { authorization: `Bearer ${user.token}` },
      }
    );
    assert.deepEqual(new Uint8Array(await file.arrayBuffer()), PHOTO);
  });

  it("keeps a card on one account only", async () => {
    const user = await newUser();
    const book = await bookFor(user);
    await setCards(user, book, CARD, [{ brand: "visa", last_four: "4242" }]);
    const again = await setCards(user, book, CHECKING, [{ last_four: "4242" }]);
    assert.equal(again.response.status, 422);
  });

  it("stages an import's other side as a split to confirm, and confirming confirms it", async () => {
    const user = await newUser();
    const book = await bookFor(user);
    await user.app(`/books/${book}/profiles/${encodeURIComponent(CHECKING)}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify([
        {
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
        },
      ]),
    });
    const form = new FormData();
    form.set("account", CHECKING);
    form.set(
      "file",
      new Blob(["Date,Description,Amount\n01/05/2026,Coffee,-12.00\n"], { type: "text/csv" }),
      "jan.csv"
    );
    const imported = (await (
      await user.app(`/books/${book}/imports`, { method: "POST", body: form })
    ).json()) as { rows: { transaction_id: string }[] };
    const id = imported.rows[0]!.transaction_id;
    const staged = await transaction(user, book, id);
    assert.deepEqual(
      staged.postings.map((p) => p.flag ?? null),
      [null, "!"]
    );

    await user.ledger.PATCH("/api/ledger/v1/books/{book_id}/transactions/{directive_id}", {
      params: { path: { book_id: book, directive_id: id } },
      body: { updated_at: staged.updated_at, flag: "*" },
    });
    const confirmed = await transaction(user, book, id);
    assert.deepEqual(
      [confirmed.flag, ...confirmed.postings.map((p) => p.flag ?? null)],
      ["*", null, null]
    );
  });

  it("queues a batch in the background, and keeps one that failed to be tried again or discarded", async () => {
    const user = await newUser();
    const book = await bookFor(user);
    await fakeAi(user, book);
    const send = async (names: string[]) => {
      const form = new FormData();
      for (const name of names)
        form.append("file", new Blob([PHOTO], { type: "image/jpeg" }), name);
      form.set("account", CARD);
      return user.app(`/books/${book}/receipts`, {
        method: "POST",
        body: form,
        headers: { prefer: "respond-async" },
      });
    };
    const made = async () =>
      (
        await user.ledger.GET("/api/ledger/v1/books/{book_id}/transactions", {
          params: { path: { book_id: book } },
        })
      ).data!.length;
    type Note = { id: string; kind: string; detail: string; receipt_batch?: string };
    const failed = async () =>
      ((await (await user.app(`/books/${book}/notifications`)).json()) as Note[]).filter(
        (n) => n.kind === "receipt-failed"
      );
    const until = async (check: () => Promise<boolean>) => {
      for (let i = 0; i < 80; i++) {
        if (await check()) return;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      throw new Error("it never happened");
    };

    const started = await send(["jewel.jpg"]);
    assert.equal(started.status, 202);
    assert.equal(((await started.json()) as { state: string }).state, "queued");
    await until(async () => (await made()) === 1);

    // A file the AI can't read, twice: nothing made, and the batch waits in the bell.
    const nonce = crypto.randomUUID();
    assert.equal((await send(["fine.jpg", `fails-4-${nonce}.jpg`])).status, 202);
    await until(async () => (await failed()).length === 1);
    const [note] = await failed();
    assert.match(note!.detail, /file 2 couldn't be read: the fake provider couldn't read/);
    assert.equal(await made(), 1);
    const retry = (id: string) =>
      user.app(`/books/${book}/receipts/batches/${id}/retry`, { method: "POST" });
    // Tried again (and again at once), it fails a third and fourth time, and waits again.
    assert.equal((await retry(note!.receipt_batch!)).status, 502);
    // The fifth time it reads: from where it stopped, both files made.
    const again = await retry(note!.receipt_batch!);
    assert.equal(again.status, 201);
    assert.equal(((await again.json()) as Batch).transactions.length, 2);
    assert.equal(await made(), 3);
    assert.deepEqual(await failed(), []);

    // One given up on goes, files and all; only its sender can.
    assert.equal((await send([`fails-${nonce}.jpg`])).status, 202);
    await until(async () => (await failed()).length === 1);
    const [gone] = await failed();
    const stranger = await newUser();
    const discard = (u: User) =>
      u.app(`/books/${book}/receipts/batches/${gone!.receipt_batch}`, { method: "DELETE" });
    assert.equal((await discard(stranger)).status, 404);
    assert.equal((await discard(user)).status, 204);
    assert.deepEqual(await failed(), []);

    // What isn't a receipt is refused at once, before anything's queued, saying which.
    const form = new FormData();
    form.set("file", new Blob(["not a receipt"], { type: "text/plain" }), "notes.txt");
    const refused = await user.app(`/books/${book}/receipts`, { method: "POST", body: form });
    assert.equal(refused.status, 415);
    assert.match(((await refused.json()) as { detail: string }).detail, /a photo or a PDF/);
  });

  it("reads a batch a file at a time: two in a photo, one carried on into the next, a split tender's payments", async () => {
    const user = await newUser();
    const book = await bookFor(user);
    await setCards(user, book, CARD, [{ brand: "visa", last_four: "4242" }]);
    await fakeAi(user, book, { itemize: true });

    // The fake acts these out: two receipts in file 1, each half paid with another card (••9999),
    // the second carried on in file 2.
    const { transactions } = await captureAll(user, book, {}, ["two-split.jpg", "continued.jpg"]);
    const made = await Promise.all(
      transactions.map((t) => transaction(user, book, t.transaction_id))
    );
    assert.deepEqual(
      made.map((t) => [t.payee, t.attachments]),
      [
        ["Fake Store", 1],
        ["Second Fake Store", 2],
      ]
    );
    // Both payments, the other card's waiting on Assets:Unknown; every item.
    assert.deepEqual(
      made[0]!.postings.map((p) => [p.account, p.units?.number, p.meta?.memo ?? null]),
      [
        [CARD, "-6.17", "Visa ••4242"],
        ["Assets:Unknown", "-6.17", "Visa ••9999"],
        ["Expenses:Groceries", "6.17", "FIRST ITEM"],
        ["Expenses:Groceries", "6.17", "SECOND ITEM"],
      ]
    );
    assert.deepEqual(
      made[1]!.postings.map((p) => [p.account, p.units?.number]),
      [
        [CARD, "-15.34"],
        ["Expenses:Groceries", "6.17"],
        ["Expenses:Groceries", "6.17"],
        ["Expenses:Groceries", "3.00"],
      ]
    );

    // Told to keep only the book's card's part, the categorizer remakes it.
    const told = await captureAll(user, book, { prompt: "only my card's part" }, ["split.jpg"]);
    const remade = await transaction(user, book, told.transactions[0]!.transaction_id);
    assert.deepEqual(
      remade.postings.map((p) => [p.account, p.units?.number, p.meta?.memo ?? null]),
      [
        [CARD, "-6.17", "Visa ••4242"],
        ["Expenses:Groceries", "6.17", "FIRST ITEM"],
      ]
    );
  });

  it("makes one from each file when the book has no AI, keeping what was said", async () => {
    const user = await newUser();
    const book = await bookFor(user);

    const captured = await capture(user, book, { account: CARD, prompt: "Coffee, $8.50" });

    assert.equal(captured.read, false);
    assert.match(captured.note!, /You said: Coffee, \$8\.50/);
    const t = await transaction(user, book, captured.transaction_id);
    assert.deepEqual([t.postings[0]!.account, t.postings[0]!.units?.number], [CARD, "0"]);
    assert.equal(t.attachments, 1);
  });
});

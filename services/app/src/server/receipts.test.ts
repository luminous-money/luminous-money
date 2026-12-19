import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  NO_COST,
  type AiSettings,
  type CategorizeIn,
  type CategorizeOut,
  type ExtractIn,
  type ExtractOut,
  type ReceiptRead,
} from "@luminous-money/ai-api";

import type { AiPort, Answer } from "./ai.js";
import type { Categorizer } from "./categorize/types.js";
import { AppDb } from "./db.js";
import { buildContext } from "./pipeline/context.js";
import { matcher } from "./pipeline/matcher.js";
import { ReceiptQueue } from "./receipt-queue.js";
import {
  paidWith,
  readReceipt,
  receiptFiles,
  ReceiptProblem,
  receiptTransaction,
  type ReceiptFile,
} from "./receipts.js";
import { FakeLedger } from "./testing.js";

const CARD = "Liabilities:Fidelity-Visa";
const PHOTO = { name: "jewel.jpg", type: "image/jpeg", bytes: new Uint8Array([0xff, 0xd8, 1, 2]) };

function setUp() {
  const ledger = new FakeLedger();
  ledger.addBook("b");
  ledger.addAccount(CARD, {
    type: "liability",
    currencies: ["USD"],
    // One account, two cards (two people's).
    cards: [
      { brand: "visa", last_four: "9499" },
      { brand: "visa", last_four: "0417" },
    ],
  });
  ledger.addAccount("Assets:Bank:Checking", { currencies: ["USD"] });
  ledger.addAccount("Expenses:Groceries", { type: "expense" });
  ledger.addAccount("Expenses:Household", { type: "expense" });
  return ledger;
}

const facts = (f: Partial<ReceiptRead> = {}): ReceiptRead => ({
  continues: null,
  payee: "Jewel-Osco",
  date: "2026-01-24",
  currency: null,
  total: "23.50",
  total_evidence: "TOTAL 23.50",
  refund: false,
  payments: [{ method: "card", brand: "visa", last_four: "0417", amount: "23.50" }],
  lines: [
    { text: "EGGS HPPY 18", description: "Happy Egg Co. eggs, 18 count", amount: "9.99" },
    { text: "MILK FRD ORG GAL", description: null, amount: "9.99" },
    { text: "TAX", description: null, amount: "3.52" },
  ],
  difference: null,
  note: null,
  ...f,
});

/** The ai service: reading each file as `extract` says (given what it's asked, and how many
 * times it's been asked), categorizing as `categorize` does, remembering what it was asked. */
function ai(
  extract: (input: ExtractIn, call: number) => Answer<ExtractOut>,
  categorize: (input: CategorizeIn) => CategorizeOut = () => ({ proposals: [], new_accounts: [] }),
  settings: Partial<AiSettings> = {}
) {
  const asked: CategorizeIn[] = [];
  const extracted: ExtractIn[] = [];
  const port: AiPort = {
    settings: async () => ({ ready: true, create_accounts: false, ...settings }) as AiSettings,
    extract: async (_book, input) => (extracted.push(input), extract(input, extracted.length)),
    categorize: async (_book, input) => (asked.push(input), { ok: categorize(input) }),
    loanTable: async () => ({ failed: "not in these tests" }),
    forgetBook: async () => undefined,
    forgetUser: async () => {},
  };
  return { port, asked, extracted };
}

const accountsOf = (postings: { account: string; units?: { number: string } | null }[]) =>
  postings.map((p) => [p.account, p.units?.number]);

/** The reader's answer for each file in turn: these receipts (one, by default, each file). */
const read =
  (...files: ReceiptRead[][]) =>
  (input: ExtractIn): Answer<ExtractOut> => ({
    ok: { receipts: files[input.files.length - 1] ?? [facts()] },
  });

/** A queue for one book, its batches read with these. */
function queueOf(ledger: FakeLedger, port?: AiPort, categorizers: Categorizer[] = []) {
  const db = new AppDb(join(mkdtempSync(join(tmpdir(), "app-")), "app.sqlite"));
  const queue = new ReceiptQueue({
    db,
    readingFor: (_user, book) => ({
      ledger,
      ai: port,
      db,
      categorizers,
      book,
      today: "2026-10-18",
    }),
    describe: (error) => (error as Error).message,
  });
  return { db, queue };
}

/** Capture a batch (one file, by default) through the queue, and say what its first receipt
 * became. */
async function capture({
  ledger,
  ai: port,
  files = [PHOTO],
  prompt = null,
  account = null,
  categorizers = [],
}: {
  ledger: FakeLedger;
  ai?: AiPort;
  files?: ReceiptFile[];
  prompt?: string | null;
  account?: string | null;
  categorizers?: Categorizer[];
}) {
  const { db, queue } = queueOf(ledger, port, categorizers);
  const batch = await queue.add("b", "u", files, prompt, account).done;
  return { ...batch.transactions[0]!, ai_cost: batch.ai_cost, batch, db, queue };
}

describe("capturing a receipt", () => {
  it("stages what was read, itemized, paid with the card it names, its splits placed and flagged", async () => {
    const ledger = setUp();
    const { port, asked } = ai(
      read(),
      (input) => ({
        proposals: [
          {
            id: input.transactions[0]!.id,
            splits: [
              { index: 1, account: "Expenses:Groceries" },
              { index: 2, account: "Expenses:Groceries" },
            ],
            fallback: "Expenses:Groceries",
            confidence: 0.8,
            reason: "Jewel-Osco is a grocery store",
          },
        ],
        new_accounts: [],
      }),
      { itemize: true }
    );

    const captured = await capture({
      ledger,
      ai: port,
      // The page's account, but the card on the receipt says which account paid.
      account: "Assets:Bank:Checking",
    });

    const t = await ledger.transaction("b", captured.transaction_id);
    expect([t.flag, t.payee, t.date, t.meta?.source]).toEqual([
      "!",
      "Jewel-Osco",
      "2026-01-24",
      "receipt",
    ]);
    expect(t.postings.map((p) => [p.account, p.units?.number, p.flag ?? null])).toEqual([
      [CARD, "-23.50", null],
      ["Expenses:Groceries", "9.99", "!"],
      ["Expenses:Groceries", "9.99", "!"],
      ["Expenses:Groceries", "3.52", "!"], // the tax, by the fallback
    ]);
    expect(t.postings[1]!.meta).toEqual({ memo: "EGGS HPPY 18" });
    // The AI was asked about its splits, the lines in plain words where it could.
    expect(asked[0]!.transactions[0]!.splits.map((s) => s.memo)).toEqual([
      "EGGS HPPY 18: Happy Egg Co. eggs, 18 count",
      "MILK FRD ORG GAL",
      "TAX",
    ]);
    expect(ledger.attachments).toEqual([
      { transaction: captured.transaction_id, name: "jewel.jpg", type: "image/jpeg", size: 4 },
    ]);
    // Made, it leaves the queue.
    expect(
      captured.db.receiptBatch(captured.batch.transactions[0]!.transaction_id)
    ).toBeUndefined();
    expect(captured.db.queuedReceipts()).toEqual([]);
  });

  it("not itemized, it's one split, which the rules may settle without the AI", async () => {
    const ledger = setUp();
    const { port, asked } = ai(read());
    const jewel: Categorizer = {
      name: "rules",
      categorize: async (r) => ({
        proposals: r.transactions.map((t) => ({
          id: t.id,
          postings: [{ account: "Expenses:Groceries" }],
          confidence: 1,
          reason: 'Rule "Jewel"',
          auto_confirm: true,
        })),
      }),
    };

    const captured = await capture({ ledger, ai: port, categorizers: [jewel] });

    const t = await ledger.transaction("b", captured.transaction_id);
    expect(accountsOf(t.postings)).toEqual([
      [CARD, "-23.50"],
      ["Expenses:Groceries", "23.50"],
    ]);
    expect(t.flag).toBe("!"); // a receipt never confirms itself
    expect(asked).toHaveLength(0);
  });

  it("reads a batch a file at a time, in one conversation: several to a photo, one across photos", async () => {
    const ledger = setUp();
    const files = ["a.jpg", "b.jpg", "c.jpg", "d.jpg"].map((name) => ({ ...PHOTO, name }));
    const { port, extracted } = ai(
      read(
        [facts({ payee: "Jewel-Osco" }), facts({ payee: "Mariano's", total: "5.00", lines: [] })],
        [facts({ payee: "Costco", total: null, payments: [], lines: [] })],
        // The 3rd carries on the Costco receipt (number 3), its total at the bottom.
        [facts({ continues: 3, payee: "Costco", total: "7.25", lines: [] })],
        // And nothing in the 4th.
        []
      )
    );

    const { batch } = await capture({ ledger, ai: port, files, prompt: "Groceries, mostly." });
    const { transactions } = batch;

    // Each file in turn, with the files before it and what each said; never the prompt.
    expect(extracted.map((e) => [e.files.map((f) => f.filename), e.earlier.length])).toEqual([
      [["a.jpg"], 0],
      [["a.jpg", "b.jpg"], 1],
      [["a.jpg", "b.jpg", "c.jpg"], 2],
      [["a.jpg", "b.jpg", "c.jpg", "d.jpg"], 3],
    ]);
    expect(extracted[3]!.earlier[2]!.receipts[0]!.continues).toBe(3);
    expect(JSON.stringify(extracted)).not.toContain("Groceries, mostly.");
    const made = await Promise.all(
      transactions.map((t) => ledger.transaction("b", t.transaction_id))
    );
    expect(made.map((t) => [t.payee, t.postings[0]!.units?.number])).toEqual([
      ["Jewel-Osco", "-23.50"],
      ["Mariano's", "-5.00"],
      ["Costco", "-7.25"],
      [null, "0"],
    ]);
    expect(transactions[3]).toMatchObject({ read: false, note: "No receipt was found in file 4." });
    // Each has the files it was read from.
    const files_of = (i: number) =>
      ledger.attachments
        .filter((a) => a.transaction === transactions[i]!.transaction_id)
        .map((a) => a.name);
    expect([0, 1, 2, 3].map(files_of)).toEqual([
      ["a.jpg"],
      ["a.jpg"],
      ["b.jpg", "c.jpg"],
      ["d.jpg"],
    ]);
  });

  it("stops a batch at a file it can't read, tries once more, then waits to be tried again from there", async () => {
    const ledger = setUp();
    const files = ["a.jpg", "b.jpg", "c.jpg"].map((name) => ({ ...PHOTO, name }));
    let broken = true;
    const { port, extracted } = ai((input) =>
      input.files.length === 2 && broken ? { failed: "Claude is overloaded" } : read()(input)
    );
    const { db, queue } = queueOf(ledger, port);
    const { id, done } = queue.add("b", "u", files, "For the house.", null);

    await expect(done).rejects.toThrow("file 2 couldn't be read: Claude is overloaded");
    // The 1st once, then the 2nd twice (tried again at once, from where it stopped).
    expect(extracted.map((e) => e.files.length)).toEqual([1, 2, 2]);
    expect(ledger.transactions).toHaveLength(0); // nothing made: all or nothing
    expect(db.failedReceipts("b", "u")).toMatchObject([
      { id, files: 3, detail: "file 2 couldn't be read: Claude is overloaded" },
    ]);
    expect(db.failedReceipts("b", "someone else")).toEqual([]);

    // Tried again, it carries on from the 2nd: the 1st's answer was kept.
    broken = false;
    expect(queue.retry(id, "b", "someone else")).toBeNull();
    const made = await queue.retry(id, "b", "u")!;
    expect(extracted.map((e) => e.files.length)).toEqual([1, 2, 2, 2, 3]);
    expect(made.transactions).toHaveLength(3);
    expect(ledger.attachments.map((a) => a.name)).toEqual(["a.jpg", "b.jpg", "c.jpg"]);
    expect(db.receiptBatch(id)).toBeUndefined();
  });

  it("stops a batch when the AI couldn't categorize it, rather than lose what was said", async () => {
    const ledger = setUp();
    const cost = (usd: number) => ({ ...NO_COST, calls: 1, models: ["claude-opus-5"], usd });
    const { port, extracted } = ai(() => ({ ok: { receipts: [facts()], cost: cost(0.02) } }));
    let credit = false;
    port.categorize = async (_book, input) =>
      credit
        ? {
            ok: {
              proposals: [
                {
                  id: input.transactions[0]!.id,
                  splits: [],
                  fallback: "Expenses:Household",
                  confidence: 0.9,
                  reason: "",
                },
              ],
              new_accounts: [],
              cost: cost(0.005),
            },
          }
        : { failed: "the Anthropic account has no credit left", cost: cost(0.005) };
    const { db, queue } = queueOf(ledger, port);
    const { id, done } = queue.add("b", "u", [PHOTO], "For the house.", null);
    await expect(done).rejects.toThrow(
      "the AI couldn't categorize them: the Anthropic account has no credit left"
    );
    expect(ledger.transactions).toHaveLength(0);
    // Read once (its answer kept), categorizing tried twice.
    expect(extracted).toHaveLength(1);
    expect(db.receiptBatch(id)!.cost!.usd).toBeCloseTo(0.03);

    credit = true;
    const made = await queue.retry(id, "b", "u")!;
    expect(extracted).toHaveLength(1);
    expect(made.ai_cost).toBeCloseTo(0.035);
    const t = await ledger.transaction("b", made.transactions[0]!.transaction_id);
    expect(t.postings[1]!.account).toBe("Expenses:Household");
  });

  it("carries on a batch a restart cut off, and a failed one can be discarded", async () => {
    const ledger = setUp();
    const { db, queue } = queueOf(ledger, ai(read()).port);
    const cut = db.queueReceipts("b", "u", [PHOTO], null, null);
    queue.resume();
    await expect.poll(() => db.receiptBatch(cut)).toBeUndefined();
    expect(ledger.transactions).toHaveLength(1);

    const failing = queueOf(ledger, ai(() => ({ failed: "Claude declined" })).port);
    const { id, done } = failing.queue.add("b", "u", [PHOTO], null, null);
    await expect(done).rejects.toThrow();
    expect(failing.queue.discard(id, "b", "someone else")).toBe(false);
    expect(failing.queue.discard(id, "b", "u")).toBe(true);
    expect(failing.db.receiptBatch(id)).toBeUndefined();
  });

  it("without AI, makes each file a transaction of its own, paid from the page's account", async () => {
    const ledger = setUp();
    const { batch } = await capture({
      ledger,
      files: [PHOTO, { ...PHOTO, name: "two.jpg" }],
      account: "Assets:Bank:Checking",
      prompt: "Coffee at the Cafe",
    });
    const { transactions } = batch;
    expect(transactions.map((t) => [t.read, t.note])).toEqual([
      [false, "AI isn't available right now, so it wasn't read. You said: Coffee at the Cafe."],
      [false, "AI isn't available right now, so it wasn't read. You said: Coffee at the Cafe."],
    ]);
    const first = await ledger.transaction("b", transactions[0]!.transaction_id);
    expect(accountsOf(first.postings)).toEqual([
      ["Assets:Bank:Checking", "0"],
      ["Expenses:Uncategorized", "0"],
    ]);
    expect(ledger.attachments.map((a) => [a.transaction, a.name])).toEqual([
      [transactions[0]!.transaction_id, "jewel.jpg"],
      [transactions[1]!.transaction_id, "two.jpg"],
    ]);
  });

  it("opens the accounts the AI proposed only when the book lets it", async () => {
    const produce = "Expenses:Food:Produce"; // (not under a leaf: Groceries is one)
    const answer = (input: CategorizeIn): CategorizeOut => ({
      proposals: [
        {
          id: input.transactions[0]!.id,
          splits: [{ index: 1, account: produce }],
          fallback: null,
          confidence: 0.7,
          reason: "",
        },
      ],
      new_accounts: [produce],
    });
    for (const create_accounts of [false, true]) {
      const ledger = setUp();
      const { port } = ai(read(), answer, { create_accounts, itemize: true });
      const captured = await capture({ ledger, ai: port });
      const t = await ledger.transaction("b", captured.transaction_id);
      expect([t.postings[1]!.account, ledger.created.includes(produce)]).toEqual(
        create_accounts ? [produce, true] : ["Expenses:Uncategorized", false]
      );
    }
  });

  it("drafts a split tender as its payments: the book's card on its account, another on Assets:Unknown", async () => {
    const ledger = setUp();
    const split = facts({
      payments: [
        { method: "card", brand: "visa", last_four: "0417", amount: "13.51" },
        { method: "card", brand: "mastercard", last_four: "7777", amount: "9.99" },
      ],
    });
    const { port, asked } = ai(read([split]), undefined, { itemize: true });
    const captured = await capture({ ledger, ai: port });
    const t = await ledger.transaction("b", captured.transaction_id);
    expect(accountsOf(t.postings)).toEqual([
      [CARD, "-13.51"],
      ["Assets:Unknown", "-9.99"],
      ["Expenses:Uncategorized", "9.99"],
      ["Expenses:Uncategorized", "9.99"],
      ["Expenses:Uncategorized", "3.52"],
    ]);
    expect(t.postings.slice(0, 2).map((p) => p.meta?.["memo"])).toEqual([
      "Visa ••0417",
      "Mastercard ••7777",
    ]);
    // The categorizer sees both payments, each with its card.
    expect(asked[0]!.transactions[0]!.known).toEqual([
      { account: CARD, amount: "-13.51", memo: "Visa ••0417" },
      { account: "Assets:Unknown", amount: "-9.99", memo: "Mastercard ••7777" },
    ]);
  });

  it("tells the categorizer what the person said and which receipt each is, the AI first, which may remake it", async () => {
    const ledger = setUp();
    const order: string[] = [];
    const rules: Categorizer = {
      name: "rules",
      categorize: async (r) => (
        order.push("rules"),
        {
          proposals: r.transactions.map((t) => ({
            id: t.id,
            postings: [{ account: "Expenses:Groceries" }],
            confidence: 1,
            reason: "Rule",
          })),
        }
      ),
    };
    const split = facts({
      payments: [
        { method: "card", brand: "visa", last_four: "0417", amount: "13.51" },
        { method: "card", brand: "mastercard", last_four: "7777", amount: "9.99" },
      ],
    });
    const { port, asked } = ai(
      read([split, facts({ payee: "Second" })]),
      (input) => (
        order.push("ai"),
        {
          proposals: input.transactions.map((t, i) => ({
            id: t.id,
            splits: t.splits.map((x) => ({ index: x.index, account: "Expenses:Household" })),
            fallback: "Expenses:Household",
            confidence: 0.95,
            reason: "As you said",
            // The first: only the book's card's part, the eggs and the tax.
            transactions:
              i === 0
                ? [
                    {
                      date: "2026-01-24",
                      payee: "Jewel-Osco",
                      narration: null,
                      postings: [
                        { account: CARD, amount: "-13.51", memo: "Visa ••0417" },
                        {
                          account: "Expenses:Groceries",
                          amount: "9.99",
                          // As it was shown the line, with its plain words.
                          memo: "EGGS HPPY 18: Happy Egg Co. eggs, 18 count",
                        },
                        { account: "Expenses:Groceries", amount: "3.52", memo: "TAX" },
                      ],
                    },
                  ]
                : [],
          })),
          new_accounts: [],
        }
      ),
      { itemize: true }
    );
    const { batch } = await capture({
      ledger,
      ai: port,
      categorizers: [rules],
      prompt: "Jess's card paid for the milk: leave that part out.",
    });
    // Asked once for the batch, the AI first, each told what was said and which it is.
    expect(order[0]).toBe("ai");
    expect(asked).toHaveLength(1);
    expect(asked[0]!.transactions.map((t) => [t.instructions, t.from])).toEqual([
      ["Jess's card paid for the milk: leave that part out.", "receipt 1 of 2, from file 1 of 1"],
      ["Jess's card paid for the milk: leave that part out.", "receipt 2 of 2, from file 1 of 1"],
    ]);
    const [first, second] = await Promise.all(
      batch.transactions.map((t) => ledger.transaction("b", t.transaction_id))
    );
    expect(accountsOf(first!.postings)).toEqual([
      [CARD, "-13.51"],
      ["Expenses:Groceries", "9.99"],
      ["Expenses:Groceries", "3.52"],
    ]);
    expect(first!.postings.map((p) => p.flag ?? null)).toEqual([null, "!", "!"]);
    expect(first!.postings.slice(1).map((p) => p.meta)).toEqual([
      { memo: "EGGS HPPY 18" }, // as printed
      { memo: "TAX" },
    ]);
    expect(second!.postings.slice(1).every((p) => p.account === "Expenses:Household")).toBe(true);
    // Both have the file.
    expect(ledger.attachments).toHaveLength(2);
  });

  it("refuses what isn't a receipt, saying which, and a batch too big", async () => {
    await expect(
      receiptFiles([PHOTO, { name: "notes.txt", type: "text/plain", bytes: new Uint8Array([1]) }])
    ).rejects.toThrow("receipt 2: a receipt is a photo or a PDF");
    await expect(receiptFiles([])).rejects.toThrow(ReceiptProblem);
    await expect(receiptFiles(Array(11).fill(PHOTO))).rejects.toThrow("at most 10");
    expect(await receiptFiles([PHOTO])).toHaveLength(1);
  });
});

/** A card purchase already here, as an import stages it (or as it was confirmed). */
function bankCopy(
  ledger: FakeLedger,
  { date = "2026-01-22", amount = "-23.50", flag = "!", other = "Expenses:Uncategorized" } = {}
) {
  return ledger.addTransaction({
    date,
    flag,
    payee: "JEWEL OSCO 3456",
    narration: "",
    meta: { source: "csv" },
    postings: [
      { account: CARD, units: { number: amount, currency: "USD" }, meta: { reconciled: "s1" } },
      { account: other, flag: flag === "!" ? "!" : null },
    ],
  } as never);
}

const groceries = (input: CategorizeIn): CategorizeOut => ({
  proposals: [
    {
      id: input.transactions[0]!.id,
      splits: [],
      fallback: "Expenses:Groceries",
      confidence: 0.8,
      reason: "a grocery store",
    },
  ],
  new_accounts: [],
});

describe("a receipt for a transaction already here", () => {
  it("is read into the bank's copy, within five days, keeping its paying side", async () => {
    const ledger = setUp();
    const bank = bankCopy(ledger);
    bankCopy(ledger, { date: "2026-01-12" }); // too long before
    // Tagged in review before its receipt came: the items take the tag of the split they replace.
    ledger.transactions.find((t) => t.id === bank.id)!.postings[1]!.tags = ["trip"];
    const { port } = ai(read(), groceries, { itemize: true });

    const captured = await capture({ ledger, ai: port });

    expect(captured).toMatchObject({ transaction_id: bank.id, matched: true, read: true });
    expect(ledger.transactions).toHaveLength(2); // nothing new
    const t = await ledger.transaction("b", bank.id);
    expect([t.flag, t.date, t.payee, t.meta?.["receipt-read"]]).toEqual([
      "!",
      "2026-01-22", // the bank's date
      "JEWEL OSCO 3456", // and its payee
      "2026-10-18",
    ]);
    expect(t.postings[0]!.meta).toEqual({ reconciled: "s1" });
    expect(accountsOf(t.postings)).toEqual([
      [CARD, "-23.50"],
      ["Expenses:Groceries", "9.99"],
      ["Expenses:Groceries", "9.99"],
      ["Expenses:Groceries", "3.52"],
    ]);
    expect(t.postings.map((p) => p.tags ?? [])).toEqual([[], ["trip"], ["trip"], ["trip"]]);
    expect(t.meta?.["receipt-note"]).toBe(
      "It was read into the transaction already here from 2026-01-22."
    );
    expect(ledger.attachments.map((a) => a.transaction)).toEqual([bank.id]);
  });

  it("sends a confirmed one back to review, keeping its category if it isn't itemized", async () => {
    const ledger = setUp();
    const bank = bankCopy(ledger, { flag: "*", other: "Expenses:Household" });
    const { port, asked } = ai(read(), groceries);

    await capture({ ledger, ai: port });

    const t = await ledger.transaction("b", bank.id);
    expect(t.flag).toBe("!");
    expect(accountsOf(t.postings)).toEqual([
      [CARD, "-23.50"],
      ["Expenses:Household", undefined],
    ]);
    expect(asked).toEqual([]); // nothing to categorize
    expect(t.meta?.["receipt-note"]).toContain("which is back in review");
  });

  it("gives the bank's copy to one receipt of a batch only", async () => {
    const ledger = setUp();
    const bank = bankCopy(ledger);
    const { batch } = await capture({ ledger, ai: ai(read([facts(), facts()])).port });
    expect(batch.transactions.map((t) => [t.transaction_id === bank.id, t.matched])).toEqual([
      [true, true],
      [false, false],
    ]);
  });

  it("matches each payment of a split tender to its own bank copy, merging the second into the first", async () => {
    const ledger = setUp();
    ledger.addAccount("Liabilities:Other-Card", {
      type: "liability",
      currencies: ["USD"],
      cards: [{ brand: "visa", last_four: "4567" }],
    });
    const visa = bankCopy(ledger, { amount: "-20.00", date: "2026-01-25" });
    const other = ledger.addTransaction({
      date: "2026-01-25",
      flag: "!",
      payee: "COSTCO",
      narration: "",
      meta: { source: "simplefin" },
      postings: [
        {
          account: "Liabilities:Other-Card",
          units: { number: "-10.00", currency: "USD" },
          meta: { reconciled: "s2" },
        },
        { account: "Expenses:Uncategorized", flag: "!" },
      ],
    } as never);
    const costco = facts({
      payee: "Costco",
      total: "30.00",
      payments: [
        { method: "card", brand: "visa", last_four: "0417", amount: "20.00" },
        { method: "card", brand: "visa", last_four: "4567", amount: "10.00" },
      ],
      lines: [
        { text: "BREAD", description: null, amount: "5.00" },
        { text: "MILK", description: null, amount: "15.00" },
        { text: "PEACHES", description: null, amount: "10.00" },
      ],
    });
    const captured = await capture({
      ledger,
      ai: ai(read([costco]), groceries, { itemize: true }).port,
    });

    expect(captured).toMatchObject({ transaction_id: visa.id, matched: true });
    expect(ledger.transactions.map((t) => t.id)).toEqual([visa.id]); // the other merged in
    const t = await ledger.transaction("b", visa.id);
    expect(accountsOf(t.postings)).toEqual([
      [CARD, "-20.00"],
      ["Liabilities:Other-Card", "-10.00"],
      ["Expenses:Groceries", "5.00"],
      ["Expenses:Groceries", "15.00"],
      ["Expenses:Groceries", "10.00"],
    ]);
    // Each payment is the bank's own (its reconciliation, its details).
    expect(t.postings.slice(0, 2).map((p) => p.meta)).toEqual([
      { reconciled: "s1" },
      { reconciled: "s2" },
    ]);
    expect(t.meta?.["receipt-note"]).toBe(
      "It was read into the transaction already here from 2026-01-25, and the bank's 2026-01-25 merged into it."
    );
    void other;
  });

  it("is what each card's bank row matches when the receipt comes first", async () => {
    const ledger = setUp();
    ledger.addAccount("Liabilities:Other-Card", {
      type: "liability",
      currencies: ["USD"],
      cards: [{ brand: "visa", last_four: "4567" }],
    });
    const costco = facts({
      payee: "Costco",
      date: "2026-12-15",
      total: "30.00",
      payments: [
        { method: "card", brand: "visa", last_four: "0417", amount: "20.00" },
        { method: "card", brand: "visa", last_four: "4567", amount: "10.00" },
      ],
    });
    const captured = await capture({ ledger, ai: ai(read([costco])).port });
    // Each card's bank row the next day finds it, for its own part.
    for (const [account, number] of [
      [CARD, "-20.00"],
      ["Liabilities:Other-Card", "-10.00"],
    ] as const) {
      const context = await buildContext(ledger, "b", account, "2026-12-10", "2026-12-20");
      const [found] = await matcher().resolve(
        [
          {
            line: 1,
            date: "2026-12-16",
            amount: { number, currency: "USD" },
            description: "COSTCO",
            payee: null,
          },
        ],
        context
      );
      expect(found!.candidates.map((c) => c.transaction_id)).toEqual([captured.transaction_id]);
    }
  });

  it("makes a new one when it isn't clear which is the bank's copy", async () => {
    const cases: ((ledger: FakeLedger) => void)[] = [
      // Two as close.
      (l) => (bankCopy(l, { date: "2026-01-23" }), bankCopy(l, { date: "2026-01-25" })),
      // Another amount.
      (l) => void bankCopy(l, { amount: "-23.51" }),
      // A transfer, not a purchase.
      (l) => void bankCopy(l, { other: "Assets:Bank:Checking" }),
      // One a receipt was read into already.
      (l) => void (bankCopy(l).meta!["receipt-read"] = "2026-10-01"),
    ];
    for (const arrange of cases) {
      const ledger = setUp();
      arrange(ledger);
      const before = ledger.transactions.length;
      const captured = await capture({ ledger, ai: ai(read()).port });
      expect(captured.matched).toBe(false);
      expect(ledger.transactions).toHaveLength(before + 1);
    }
  });
});

describe("reading a receipt into a transaction", () => {
  it("keeps its amount as the total, its splits the lines and what they don't cover", async () => {
    const ledger = setUp();
    // Paid with a tip the receipt doesn't show, and confirmed.
    const t0 = bankCopy(ledger, { amount: "-27.00", flag: "*", other: "Expenses:Groceries" });
    const { port } = ai(read(), groceries, { itemize: true });

    const captured = await readReceipt({
      ledger,
      ai: port,
      book: "b",
      transaction: t0.id,
      file: PHOTO,
      today: "2026-10-18",
    });

    expect(captured).toMatchObject({ transaction_id: t0.id, matched: true });
    const t = await ledger.transaction("b", t0.id);
    expect(t.flag).toBe("!");
    expect(accountsOf(t.postings)).toEqual([
      [CARD, "-27.00"],
      ["Expenses:Groceries", "9.99"],
      ["Expenses:Groceries", "9.99"],
      ["Expenses:Groceries", "3.52"],
      ["Expenses:Groceries", "3.50"],
    ]);
    expect(t.meta?.["receipt-note"]).toBe(
      "The receipt says 23.50; the transaction's amount was kept. The lines don't add up to the total: 3.50 is left over."
    );
    expect(ledger.attachments.map((a) => a.transaction)).toEqual([t0.id]);
  });

  it("reads one it holds already without attaching it again", async () => {
    const ledger = setUp();
    const t0 = bankCopy(ledger);
    const held = await ledger.attach("b", t0.id, PHOTO);
    await readReceipt({
      ledger,
      ai: ai(read(), groceries).port,
      book: "b",
      transaction: t0.id,
      itemize: true,
      file: await ledger.attachmentFile("b", held.id),
      attached: true,
      today: "2026-10-18",
    });
    expect(ledger.attachments).toHaveLength(1);
    expect((await ledger.transaction("b", t0.id)).postings).toHaveLength(4);
  });

  it("refuses a transaction no account paid", async () => {
    const ledger = setUp();
    const t0 = ledger.addTransaction({
      date: "2026-01-22",
      flag: "*",
      narration: "Moved",
      postings: [
        { account: "Expenses:Groceries", units: { number: "5", currency: "USD" } },
        { account: "Expenses:Household" },
      ],
    } as never);
    await expect(
      readReceipt({ ledger, book: "b", transaction: t0.id, file: PHOTO, today: "2026-10-18" })
    ).rejects.toThrow(ReceiptProblem);
  });
});

describe("building a receipt's transaction", () => {
  const accounts = () => setUp().accountList;
  const options = { itemize: true, today: "2026-10-18", currency: "USD" };

  it("read into a transaction, keeps its amount, and leaves a split for what the lines don't cover", () => {
    const { transaction, notes } = receiptTransaction(
      facts(),
      { account: CARD, total: "-25.00" },
      accounts(),
      options
    );
    expect(accountsOf(transaction.postings)).toEqual([
      [CARD, "-25.00"],
      ["Expenses:Uncategorized", "9.99"],
      ["Expenses:Uncategorized", "9.99"],
      ["Expenses:Uncategorized", "3.52"],
      ["Expenses:Uncategorized", "1.50"],
    ]);
    expect(notes).toEqual([
      "The receipt says 23.50; the transaction's amount was kept.",
      "The lines don't add up to the total: 1.50 is left over.",
    ]);
  });

  it("drafts a split tender's payments each on its card's account, else Assets:Unknown", () => {
    const split = facts({
      payments: [
        { method: "card", brand: "visa", last_four: "0417", amount: "13.51" },
        { method: "card", brand: "mastercard", last_four: "7777", amount: "9.99" },
      ],
    });
    const { transaction, notes, incoming } = receiptTransaction(split, {}, accounts(), options);
    expect(accountsOf(transaction.postings)).toEqual([
      [CARD, "-13.51"],
      ["Assets:Unknown", "-9.99"],
      ["Expenses:Uncategorized", "9.99"],
      ["Expenses:Uncategorized", "9.99"],
      ["Expenses:Uncategorized", "3.52"],
    ]);
    expect(notes).toEqual([]);
    // Its splits' indexes are their postings'; the incoming amount is the whole receipt's.
    expect(incoming.splits.map((x) => x.index)).toEqual([2, 3, 4]);
    expect(incoming.amount.number).toBe("-23.50");

    // Read into the book's card's transaction: that payment keeps its amount and account.
    const into = receiptTransaction(split, { account: CARD, total: "-13.51" }, accounts(), options);
    expect(accountsOf(into.transaction.postings).slice(0, 2)).toEqual([
      [CARD, "-13.51"],
      ["Assets:Unknown", "-9.99"],
    ]);
    expect(into.notes).toEqual([]);

    // Without each payment's amount, the whole total is one, on the card the book knows.
    const vague = receiptTransaction(
      facts({
        payments: [
          { method: "cash", brand: null, last_four: null, amount: null },
          { method: "card", brand: "visa", last_four: "0417", amount: null },
        ],
      }),
      {},
      accounts(),
      options
    );
    expect(vague.transaction.postings[0]).toMatchObject({
      account: CARD,
      units: { number: "-23.50" },
    });
    expect(vague.notes[0]).toContain("don't say how much each paid");
  });

  it("signs a refund as money back", () => {
    const { transaction } = receiptTransaction(
      facts({
        refund: true,
        lines: [{ text: "RETURN SOAP", description: null, amount: "23.50" }],
      }),
      {},
      accounts(),
      options
    );
    expect(accountsOf(transaction.postings)).toEqual([
      [CARD, "23.50"],
      ["Income:Uncategorized", "-23.50"],
    ]);
  });

  it("knows a card by its last four, and its brand when both say one", () => {
    const all = accounts();
    expect(paidWith(all, { brand: null, last_four: "9499" })).toBe(CARD);
    expect(paidWith(all, { brand: "amex", last_four: "9499" })).toBeNull();
    expect(paidWith(all, { brand: "visa", last_four: "1111" })).toBeNull();
  });
});

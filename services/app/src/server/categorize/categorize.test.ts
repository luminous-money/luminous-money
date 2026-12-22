import { mkdtempSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { guessProfile } from "@luminous-money/csv-import";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { CategorizeRequest, HistoryTransaction } from "../../shared/categorizer-api.js";
import { keyPattern, specificity, type RuleConditions } from "../../shared/rules.js";
import { open, migrate } from "@luminous-money/db";
import { AppDb, MIGRATIONS } from "../db.js";
import { decidedPostings } from "../funds.js";
import { importFile } from "../imports.js";
import { FakeLedger } from "../testing.js";
import { categorize, placed, SETTLE } from "./chain.js";
import { external, providersFrom } from "./external.js";
import { history, historyCategorizer } from "./history.js";
import { items } from "./items.js";
import { matches, ruleProblem, rules } from "./rules.js";
import { applyRule, coveredBy, settle, suggestUnconfirmed } from "./service.js";
import type { Categorizer, Incoming, Request } from "./types.js";

const CHECKING = "Assets:Bank:Checking";
const usd = (number: string) => ({ number, currency: "USD" });

const ACCOUNTS = [
  CHECKING,
  "Liabilities:Card",
  "Expenses:Food:Coffee",
  "Expenses:Food:Groceries",
  "Expenses:Uncategorized",
].map((name) => ({ name, type: null, kind: "leaf" as const, open: null, close: null }));

let next = 0;
const past = (
  narration: string,
  other: string,
  { account = CHECKING, flag = "*", payee = null as string | null, date = "2024-01-01" } = {}
): HistoryTransaction => ({
  id: `h${next++}`,
  date,
  flag,
  payee,
  narration,
  postings: [
    { account, amount: usd("-4.50") },
    { account: other, amount: usd("4.50") },
  ],
});

const row = (description: string, account = CHECKING): Incoming => ({
  id: `r${next++}`,
  date: "2024-03-01",
  account,
  amount: usd("-4.50"),
  description,
  payee: null,
  splits: [{ index: 1, amount: usd("4.50"), memo: null }],
});

const request = (rows: Incoming[], historyRows: HistoryTransaction[] = []): Request => ({
  api_version: "1",
  request_id: "q",
  book: { id: "b", name: "Book" },
  transactions: rows,
  context: { from: "2023-01-01", accounts: ACCOUNTS, history: historyRows },
});

const fixed = (name: string, proposals: (t: Incoming) => object[]): Categorizer => ({
  name,
  async categorize(r) {
    return { proposals: r.transactions.flatMap((t) => proposals(t)) as never };
  },
});

describe("the chain", () => {
  it("stops asking once a row is settled, and picks the most confident postings and payee", async () => {
    const coffee = row("CORNER CAFE");
    const tea = row("TEA HOUSE");
    const asked: string[][] = [];
    const sure = fixed("sure", (t) =>
      t.id === coffee.id
        ? [
            {
              id: t.id,
              postings: [{ account: "Expenses:Food:Coffee" }],
              confidence: SETTLE,
              reason: "sure",
            },
          ]
        : []
    );
    const later: Categorizer = {
      name: "later",
      async categorize(r) {
        asked.push(r.transactions.map((t) => t.id));
        return {
          proposals: r.transactions.flatMap((t) => [
            {
              id: t.id,
              postings: [{ account: "Expenses:Food:Groceries" }],
              confidence: 0.2,
              reason: "a guess",
            },
            { id: t.id, payee: "Tea House", confidence: 0.4, reason: "a name" },
          ]),
        };
      },
    };

    const decided = await categorize([sure, later], request([coffee, tea]));

    expect(asked).toEqual([[tea.id]]);
    expect(decided.get(coffee.id)!.category).toMatchObject({ categorizer: "sure" });
    expect(decided.get(tea.id)!.category).toMatchObject({ categorizer: "later", confidence: 0.2 }); // weak still fills
    expect(decided.get(tea.id)!.payee).toMatchObject({ payee: "Tea House" });
  });

  it("drops proposals it can't use, and carries on past a failing categorizer", async () => {
    const t = row("X");
    const logs: string[] = [];
    const broken: Categorizer = {
      name: "broken",
      async categorize() {
        throw new Error("down");
      },
    };
    const bad = fixed("bad", (x) => [
      { id: x.id, postings: [{ account: "Expenses:Nope" }], confidence: 1, reason: "" },
      {
        id: x.id,
        postings: [
          { account: "Expenses:Food:Coffee", amount: usd("1.00") },
          { account: "Expenses:Food:Groceries", amount: usd("1.00") },
        ],
        confidence: 1,
        reason: "",
      },
      { id: x.id, postings: [{ account: "Expenses:Food:Coffee" }], confidence: 2, reason: "" },
      { id: "nobody", postings: [{ account: "Expenses:Food:Coffee" }], confidence: 1, reason: "" },
    ]);

    const decided = await categorize([broken, bad], request([t]), (m) => logs.push(m));

    expect(decided.get(t.id)).toEqual({ category: undefined, payee: undefined });
    expect(logs).toHaveLength(5);
  });

  it("accepts a balanced split", async () => {
    const t = row("COSTCO");
    const split = fixed("split", (x) => [
      {
        id: x.id,
        postings: [
          { account: "Expenses:Food:Coffee", amount: usd("1.50") },
          { account: "Expenses:Food:Groceries", amount: usd("3.00") },
        ],
        confidence: 0.7,
        reason: "",
      },
    ]);

    const decided = await categorize([split], request([t]));

    expect(decided.get(t.id)!.category!.postings).toHaveLength(2);
  });
});

describe("history", () => {
  const propose = async (t: Incoming, h: HistoryTransaction[]) =>
    (await history.categorize(request([t], h))).proposals[0];

  it("learns from imported history after the book's own, less sure, toward open leaves", async () => {
    const imported = [
      past("Corner Cafe", "Expenses:Food:Coffee", { account: "Assets:Old-Bank:Checking" }),
      past("Corner Cafe", "Expenses:Food:Coffee", { account: "Assets:Old-Bank:Checking" }),
      past("Fake Grocer", "Expenses:Gone"), // not an account here: not learned
    ];
    const withImported = historyCategorizer(() => imported);
    const ask = async (t: Incoming, own: HistoryTransaction[] = []) =>
      (await withImported.categorize(request([t], own))).proposals[0];

    const cafe = await ask(row("CORNER CAFE"));
    expect(cafe).toMatchObject({ postings: [{ account: "Expenses:Food:Coffee" }] });
    // Another account's (the old checking), from imported history: 2/2 × 2/3 × 0.8 × 0.8.
    expect(cafe!.confidence).toBeCloseTo((2 / 3) * 0.8 * 0.8);
    expect(cafe!.reason).toBe('2 of 2 past (imported) "corner cafe" → Expenses:Food:Coffee');
    expect(await ask(row("FAKE GROCER"))).toBeUndefined();
    // The book's own history wins.
    const own = await ask(row("CORNER CAFE"), [past("CORNER CAFE", "Expenses:Food:Groceries")]);
    expect(own).toMatchObject({ postings: [{ account: "Expenses:Food:Groceries" }] });
  });

  it("proposes what the same payee was confirmed as, more sure with more agreement", async () => {
    const h = [
      ...Array.from({ length: 8 }, () =>
        past("POS DEBIT CORNER CAFE #42 CHICAGO IL", "Expenses:Food:Coffee")
      ),
      past("CORNER CAFE CHICAGO", "Expenses:Food:Groceries", {
        date: "2024-02-01",
        payee: "Corner Cafe",
      }),
      past("CORNER CAFE CHICAGO", "Expenses:Food:Coffee", { flag: "!" }), // unconfirmed: not learned
      past("CORNER CAFE CHICAGO", "Expenses:Uncategorized"), // uncategorized: not learned
    ];

    const p = await propose(row("CORNER CAFE #57 CHICAGO IL"), h);

    expect(p).toMatchObject({
      postings: [{ account: "Expenses:Food:Coffee" }],
      payee: "Corner Cafe",
    });
    expect(p!.confidence).toBeCloseTo((8 / 9) * (9 / 10));
    expect(p!.reason).toBe('8 of 9 past "corner cafe chicago" → Expenses:Food:Coffee');
  });

  it("is less sure from one example, a similar payee, or another account", async () => {
    const one = await propose(row("CORNER CAFE"), [past("CORNER CAFE", "Expenses:Food:Coffee")]);
    const similar = await propose(row("CORNER CAFE EVANSTON"), [
      past("CORNER CAFE NORTH EVANSTON", "Expenses:Food:Coffee"),
    ]);
    const elsewhere = await propose(row("CORNER CAFE"), [
      past("CORNER CAFE", "Expenses:Food:Coffee", { account: "Liabilities:Card" }),
    ]);

    expect(one!.confidence).toBe(0.5);
    expect(similar!.confidence).toBeCloseTo(0.5 * 0.8);
    expect(elsewhere!.confidence).toBeCloseTo(0.5 * 0.8);
    expect(
      await propose(row("SOMEWHERE NEW"), [past("CORNER CAFE", "Expenses:Food:Coffee")])
    ).toBeUndefined();
  });
});

describe("rules", () => {
  const rule = (id: string, conditions: Partial<RuleConditions>, account: string, extra = {}) => ({
    id,
    book_id: "b",
    name: id,
    conditions: { account: null, payee: null, contains: null, min: null, max: null, ...conditions },
    account,
    payee: null,
    auto_confirm: false,
    applied: 0,
    created_at: id,
    updated_at: id,
    ...extra,
  });

  it("the most specific matching rule wins, settling with full confidence", async () => {
    const all = [
      rule("a", { contains: "cafe" }, "Expenses:Food:Groceries"),
      rule("b", { contains: "cafe", account: CHECKING, max: "-1" }, "Expenses:Food:Coffee", {
        payee: "Corner Cafe",
        auto_confirm: true,
      }),
      rule("c", { contains: "cafe", min: "0" }, "Expenses:Food:Groceries"), // money in only
    ];

    const [p] = (await rules(() => all).categorize(request([row("CORNER CAFE")]))).proposals;

    expect(p).toMatchObject({
      postings: [{ account: "Expenses:Food:Coffee" }],
      payee: "Corner Cafe",
      confidence: 1,
      auto_confirm: true,
      rule_id: "b",
      reason: 'Rule "b"',
    });
  });

  it("matches the payee as the bank gave it, whole, ignoring case", async () => {
    const all = [rule("p", { payee: "costco gas" }, "Expenses:Auto:Fuel")];
    const r = rules(() => all);
    const paid = (payee: string | null) => ({ ...row("COSTCO GAS #0388 BOLINGBROOK IL"), payee });

    expect((await r.categorize(request([paid("Costco Gas")]))).proposals).toHaveLength(1);
    expect((await r.categorize(request([paid("Costco Gas Station")]))).proposals).toHaveLength(0);
    expect((await r.categorize(request([paid(null)]))).proposals).toHaveLength(0);
  });

  it("a payee key matched by before is its words in the description, in order", async () => {
    expect(keyPattern("corner cafe chicago")).toBe("\\bcorner\\b.*\\bcafe\\b.*\\bchicago\\b");
    const all = [
      rule(
        "k",
        { contains: keyPattern("corner cafe chicago"), contains_regex: true },
        "Expenses:Food:Coffee"
      ),
    ];
    const r = rules(() => all);
    expect(
      (await r.categorize(request([row("POS CORNER CAFE #1 CHICAGO IL")]))).proposals
    ).toHaveLength(1);
    expect((await r.categorize(request([row("CORNER CAFE EVANSTON")]))).proposals).toHaveLength(0);
    expect((await r.categorize(request([row("CORNERSTONE CAFE CHICAGO")]))).proposals).toHaveLength(
      0
    );
  });

  it("reads a pattern as typed when marked a regular expression, and literally when not", async () => {
    const hits = async (conditions: Partial<RuleConditions>, description: string) =>
      (
        await rules(() => [rule("r", conditions, "Expenses:Food:Coffee")]).categorize(
          request([row(description)])
        )
      ).proposals.length === 1;

    // Plain, nothing in it is special.
    expect(await hits({ contains: "amzn.com" }, "AMZN.COM/BILL WA")).toBe(true);
    expect(await hits({ contains: "amzn.com" }, "AMZNXCOM/BILL WA")).toBe(false);
    expect(await hits({ contains: "(tip)" }, "CAFE (TIP) 4.00")).toBe(true);
    // A regular expression: `\s`, `\.` and `\t` work as typed, anywhere, ignoring case.
    expect(await hits({ contains: "amzn\\s+mktp", contains_regex: true }, "AMZN  Mktp US*2X")).toBe(
      true
    );
    expect(await hits({ contains: "amzn\\.com", contains_regex: true }, "AMZNXCOM/BILL")).toBe(
      false
    );
    expect(await hits({ contains: "a\\tb", contains_regex: true }, "A\tB")).toBe(true);
    expect(await hits({ contains: "^cafe", contains_regex: true }, "POS CAFE")).toBe(false);
    // The payee's, against the payee: anywhere unless anchored.
    const paid = async (pattern: string, payee: string) =>
      (
        await rules(() => [
          rule("r", { payee: pattern, payee_regex: true }, "Expenses:Food:Coffee"),
        ]).categorize(request([{ ...row("POS 1234"), payee }]))
      ).proposals.length === 1;
    expect(await paid("^corner\\s+cafe", "Corner Cafe Chicago")).toBe(true);
    expect(await paid("cafe$", "Corner Cafe Chicago")).toBe(false);
    // One that won't compile matches nothing (and can't be saved).
    expect(await hits({ contains: "caf(", contains_regex: true }, "CAF(")).toBe(false);
  });

  it("a rule kept with a payee key matches its words in the description after (migration 33)", () => {
    const path = join(mkdtempSync(join(tmpdir(), "app-")), "app.sqlite");
    const old = open(path);
    migrate(old, MIGRATIONS.slice(0, 32));
    const keep = (id: string, conditions: object) =>
      old
        .prepare(
          `INSERT INTO category_rule (id, book_id, name, conditions, account, payee, auto_confirm, created_at, updated_at)
           VALUES (?, 'b', ?, ?, 'Expenses:Auto:Fuel', NULL, 0, 't', 't')`
        )
        .run(id, id, JSON.stringify(conditions));
    keep("key", { account: null, key: "costco gas", contains: null, min: null, max: null });
    keep("both", { account: null, key: "costco gas", contains: "#0388", min: null, max: null });
    keep("text", { account: null, key: null, contains: "google fi", min: null, max: null });
    old.close();

    const db = new AppDb(path);
    expect(db.rule("b", "key")!.conditions).toEqual({
      account: null,
      payee: null,
      contains: "\\bcostco\\b.*\\bgas\\b",
      contains_regex: true,
      min: null,
      max: null,
    });
    expect(db.rule("b", "text")!.conditions).toEqual({
      account: null,
      payee: null,
      contains: "google fi",
      min: null,
      max: null,
    });
    const both = db.rule("b", "both")!;
    const fits = (description: string) =>
      matches(both, { ...row(description), payee: null } as never);
    expect(fits("COSTCO GAS #0388 BOLINGBROOK IL")).toBe(true);
    expect(fits("COSTCO GAS #0412 BOLINGBROOK IL")).toBe(false);
  });

  it("refuses a regular expression that won't compile; the marks aren't conditions", () => {
    const accounts = [{ name: "Expenses:Food:Coffee", kind: "leaf" }] as never;
    const conditions = { account: null, payee: null, contains: "caf(", min: null, max: null };
    const saving = (c: RuleConditions) =>
      ruleProblem(
        {
          name: "x",
          conditions: c,
          account: "Expenses:Food:Coffee",
          payee: null,
          auto_confirm: false,
        },
        accounts
      );
    expect(saving(conditions)).toBeNull();
    expect(saving({ ...conditions, contains_regex: true })).toMatch(
      /^caf\( isn't a regular expression/
    );
    expect(
      specificity({ ...conditions, contains: null, payee_regex: true, contains_regex: false })
    ).toBe(0);
    // A field left out isn't a condition (one sent with no payee isn't a rule for everything).
    const { payee: _payee, ...noPayee } = { ...conditions, contains: null };
    expect(specificity(noPayee as RuleConditions)).toBe(0);
    expect(saving(noPayee as RuleConditions)).toBe("Give the rule at least one condition");
  });
});

describe("external providers", () => {
  let server: ReturnType<typeof createServer>;
  let url: string;
  let received: { path: string; auth?: string; body: unknown }[];
  let answer: (body: CategorizeRequest) => unknown;
  let delay = 0;

  const read = async (req: IncomingMessage) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    return JSON.parse(text);
  };

  beforeEach(async () => {
    received = [];
    delay = 0;
    server = createServer(async (req, res) => {
      const body = await read(req);
      received.push({ path: req.url!, auth: req.headers.authorization, body });
      await new Promise((r) => setTimeout(r, delay));
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(req.url === "/v1/categorize" ? answer(body) : {}));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const address = server.address() as { port: number };
    url = `http://127.0.0.1:${address.port}`;
  });
  afterEach(() => server.close());

  it("posts the request, with the token, and can't auto-confirm", async () => {
    answer = (body) => ({
      proposals: body.transactions.map((t) => ({
        id: t.id,
        postings: [{ account: "Expenses:Food:Coffee" }],
        confidence: 0.8,
        reason: "coffee",
        auto_confirm: true,
      })),
    });
    const provider = external({ name: "llm", url: `${url}/`, token: "secret", feedback: true });
    const t = row("CORNER CAFE");

    const decided = await categorize([provider], request([t]));
    await provider.feedback!({ api_version: "1", book: { id: "b", name: "Book" }, outcomes: [] });

    expect(received.map((r) => [r.path, r.auth])).toEqual([
      ["/v1/categorize", "Bearer secret"],
      ["/v1/feedback", "Bearer secret"],
    ]);
    expect((received[0]!.body as CategorizeRequest).transactions[0]!.description).toBe(
      "CORNER CAFE"
    );
    // The API's own shape (v1): no splits.
    expect((received[0]!.body as CategorizeRequest).transactions[0]).not.toHaveProperty("splits");
    expect(decided.get(t.id)!.category).toMatchObject({ categorizer: "llm", confidence: 0.8 });
    expect(decided.get(t.id)!.category!.auto_confirm).toBeUndefined();
  });

  it("is skipped when it's too slow", async () => {
    delay = 300;
    answer = () => ({ proposals: [] });
    const logs: string[] = [];

    await categorize([external({ name: "slow", url, timeout_ms: 50 })], request([row("X")]), (m) =>
      logs.push(m)
    );

    expect(logs[0]).toMatch(/slow failed/);
  });

  it("are configured from CATEGORIZERS", () => {
    expect(providersFrom(undefined)).toEqual([]);
    expect(providersFrom('[{"name": "llm", "url": "http://llm:8080"}]')).toEqual([
      { name: "llm", url: "http://llm:8080" },
    ]);
    expect(() => providersFrom('[{"name": "history", "url": "http://x"}]')).toThrow(/taken/);
    expect(() => providersFrom('[{"name": "a"}]')).toThrow(/url/);
  });
});

describe("importing with categorization", () => {
  let db: AppDb;
  let ledger: FakeLedger;
  const FILE =
    "Date,Description,Amount,Balance\n03/05/2024,CORNER CAFE,-4.50,1\n03/06/2024,MYSTERY,-9.00,1\n";

  beforeEach(() => {
    db = new AppDb(join(mkdtempSync(join(tmpdir(), "app-")), "app.sqlite"));
    ledger = new FakeLedger();
    ledger.addBook("b");
    for (const a of [CHECKING, "Expenses:Food:Coffee"]) ledger.addAccount(a);
    db.replaceProfiles("b", CHECKING, [guessProfile(FILE)!]);
    ledger.addTransaction({
      date: "2024-02-01",
      flag: "*",
      payee: "Corner Cafe",
      narration: "CORNER CAFE",
      postings: [
        { account: CHECKING, units: usd("-3.00") },
        { account: "Expenses:Food:Coffee", units: usd("3.00") },
      ],
    });
  });

  const run = () =>
    importFile({
      db,
      ledger,
      book: "b",
      account: CHECKING,
      filename: "f.csv",
      text: FILE,
      userId: "u",
      categorizers: [rules((b) => db.rules(b)), history],
    });

  it("stages each row with the best proposal, recording it for review", async () => {
    const result = await run();

    const [coffee, mystery] = result.rows;
    expect(coffee!.proposal).toMatchObject({
      categorizer: "history",
      accounts: ["Expenses:Food:Coffee"],
      payee: "Corner Cafe",
    });
    expect(mystery!.proposal).toBeNull();
    const staged = ledger.transactions.find((t) => t.id === coffee!.transaction_id)!;
    expect([staged.flag, staged.payee, staged.postings[1]!.account]).toEqual([
      "!",
      "Corner Cafe",
      "Expenses:Food:Coffee",
    ]);
    // The side proposed is a split still to confirm; the bank's isn't (M16).
    expect(staged.postings.map((p) => p.flag ?? null)).toEqual([null, "!"]);
    expect(
      ledger.transactions.find((t) => t.id === mystery!.transaction_id)!.postings[1]!.account
    ).toBe("Expenses:Uncategorized");
    expect(db.openProposals("b").map((p) => p.categorizer)).toEqual(["history"]);
    expect(db.rows(result.batch.id)[0]!.proposal).toMatchObject({ categorizer: "history" });
  });

  it("a rule that confirms automatically stages the transaction confirmed, and counts its use", async () => {
    const id = db.addRule("b", {
      name: "Mystery",
      conditions: { account: null, payee: null, contains: "mystery", min: null, max: null },
      account: "Expenses:Food:Coffee",
      payee: "Mystery Shop",
      auto_confirm: true,
    });

    const result = await run();

    const staged = ledger.transactions.find((t) => t.id === result.rows[1]!.transaction_id)!;
    expect([staged.flag, staged.payee]).toEqual(["*", "Mystery Shop"]);
    expect(staged.postings.some((p) => p.flag)).toBe(false); // confirmed: its splits too
    expect(db.rule("b", id)!.applied).toBe(1);
  });

  it("a rule's fund goes on the category split of what it stages", async () => {
    db.addRule("b", {
      name: "Mystery",
      conditions: { account: null, payee: null, contains: "mystery", min: null, max: null },
      account: "Expenses:Food:Coffee",
      payee: null,
      fund: "Emergency",
      auto_confirm: false,
    });
    ledger.fundList = [{ name: "Emergency" }];

    const result = await run();

    const staged = ledger.transactions.find((t) => t.id === result.rows[1]!.transaction_id)!;
    expect(staged.postings.map((p) => p.fund ?? null)).toEqual([null, "Emergency"]);
    // An archived fund (or one that's gone) is left off rather than failing the import.
    const decision = {
      category: { id: "", confidence: 1, categorizer: "rules", fund: "Emergency" },
    };
    const postings = staged.postings.map((p) => ({ ...p, fund: null }));
    const choices = { active: new Map(), book: { operating: "USD", accounts: [], links: [] } };
    expect(decidedPostings(decision, postings, staged.date, choices)).toEqual(postings);
    // So is one on a split in an account that belongs to another fund.
    const owned = {
      active: new Map([["Emergency", "goal" as const]]),
      book: {
        operating: "USD",
        accounts: [],
        links: [{ account: "Expenses:Food", fund: "Food", date: "2020-01-01" }],
      },
    };
    expect(decidedPostings(decision, postings, staged.date, owned).map((p) => p.fund)).toEqual([
      null,
      "Emergency",
    ]);
  });
});

describe("unconfirmed transactions", () => {
  let db: AppDb;
  let ledger: FakeLedger;
  const book = { id: "b", name: "Book" };
  const unconfirmed = (narration: string, other = "Expenses:Uncategorized") =>
    ledger.addTransaction({
      date: "2024-03-05",
      flag: "!",
      narration,
      postings: [{ account: CHECKING, units: usd("-4.50") }, { account: other }],
    });

  beforeEach(() => {
    db = new AppDb(join(mkdtempSync(join(tmpdir(), "app-")), "app.sqlite"));
    ledger = new FakeLedger();
    ledger.addBook("b");
    for (const a of [CHECKING, "Expenses:Food:Coffee", "Expenses:Food:Groceries"])
      ledger.addAccount(a);
    ledger.addTransaction({
      date: "2024-02-01",
      flag: "*",
      payee: "Corner Cafe",
      narration: "CORNER CAFE",
      postings: [
        { account: CHECKING, units: usd("-3.00") },
        { account: "Expenses:Food:Coffee", units: usd("3.00") },
      ],
    });
  });

  it("Suggest categories fills in the ones not yet categorized, leaving decided ones", async () => {
    const open = unconfirmed("CORNER CAFE");
    const decided = unconfirmed("CORNER CAFE", "Expenses:Food:Groceries"); // the user chose this

    const n = await suggestUnconfirmed({ db, ledger, book, categorizers: [history] });

    expect(n).toBe(1);
    expect([open.payee, open.postings[1]!.account]).toEqual([
      "Corner Cafe",
      "Expenses:Food:Coffee",
    ]);
    expect(decided.postings[1]!.account).toBe("Expenses:Food:Groceries");
  });

  it("Suggest categories asks again about a split still flagged, not one the user chose", async () => {
    const proposed = ledger.addTransaction({
      date: "2024-03-05",
      flag: "!",
      narration: "CORNER CAFE",
      postings: [
        { account: CHECKING, units: usd("-4.50") },
        { account: "Expenses:Food:Groceries", flag: "!" },
      ],
    });

    expect(await suggestUnconfirmed({ db, ledger, book, categorizers: [history] })).toBe(1);
    expect(proposed.postings[1]).toMatchObject({ account: "Expenses:Food:Coffee", flag: "!" });
  });

  it("Suggest categories for a selection asks about it alone, opening what a proposal needs", async () => {
    const picked = unconfirmed("CORNER CAFE");
    const other = unconfirmed("CORNER CAFE");
    const asked: string[][] = [];
    const ai: Categorizer = {
      name: "ai",
      async categorize(r) {
        asked.push(r.transactions.map((t) => t.id));
        return {
          proposals: r.transactions.map((t) => ({
            id: t.id,
            splits: [{ index: 1, account: "Expenses:Food:Cafes" }],
            opens: ["Expenses:Food:Cafes"],
            confidence: 0.8,
            reason: "a cafe",
          })),
        };
      },
    };

    expect(
      await suggestUnconfirmed({ db, ledger, book, categorizers: [ai], ids: [picked.id] })
    ).toBe(1);

    expect(asked).toEqual([[picked.id]]);
    expect(ledger.created).toContain("Expenses:Food:Cafes");
    expect(picked.postings[1]).toMatchObject({ account: "Expenses:Food:Cafes", flag: "!" });
    expect(other.postings[1]!.account).toBe("Expenses:Uncategorized");
  });

  it("a rule re-applies to what it covers that hasn't been touched, and counts", async () => {
    const open = unconfirmed("TEA HOUSE");
    const id = db.addRule("b", {
      name: "Tea",
      conditions: { account: null, payee: null, contains: "tea", min: null, max: null },
      account: "Expenses:Food:Coffee",
      payee: "Tea House",
      auto_confirm: true,
    });

    expect(await coveredBy({ db, ledger, book }, db.rule("b", id)!)).toHaveLength(1);
    expect(await applyRule({ db, ledger, book }, db.rule("b", id)!)).toBe(1);
    expect([open.flag, open.payee, open.postings[1]!.account]).toEqual([
      "*",
      "Tea House",
      "Expenses:Food:Coffee",
    ]);
    expect(db.rule("b", id)!.applied).toBe(1);
    // Review links to the rule, while it's there.
    expect(db.proposalOf(open.id)?.rule_id).toBe(id);
    db.deleteRule("b", id, db.rule("b", id)!.updated_at);
    expect(db.proposalOf(open.id)).not.toHaveProperty("rule_id");
  });

  it("a rule re-applied with a fund names it where no split names one yet", async () => {
    const open = unconfirmed("TEA HOUSE");
    const tagged = unconfirmed("TEA HOUSE AGAIN");
    tagged.postings[1]!.fund = "Treats";
    ledger.fundList = [{ name: "Treats" }, { name: "Household" }];
    const id = db.addRule("b", {
      name: "Tea",
      conditions: { account: null, payee: null, contains: "tea", min: null, max: null },
      account: "Expenses:Food:Coffee",
      payee: null,
      fund: "Household",
      auto_confirm: false,
    });

    await applyRule({ db, ledger, book }, db.rule("b", id)!);

    expect(open.postings.map((p) => p.fund ?? null)).toEqual([null, "Household"]);
    expect(tagged.postings.map((p) => p.fund ?? null)).toEqual([null, "Treats"]); // yours stays
  });

  it("settling records whether the proposal was kept, and gives feedback", async () => {
    const kept = unconfirmed("CORNER CAFE");
    const changed = unconfirmed("CORNER CAFE");
    const told: unknown[] = [];
    const provider: Categorizer = {
      name: "history",
      categorize: history.categorize,
      feedback: async (r) => void told.push(...r.outcomes),
    };
    await suggestUnconfirmed({ db, ledger, book, categorizers: [provider] });
    kept.flag = "*";
    changed.flag = "*";
    changed.postings[1]!.account = "Expenses:Food:Groceries";

    await settle({ db, ledger, book, categorizers: [provider], transaction: kept.id });
    await settle({ db, ledger, book, categorizers: [provider], transaction: changed.id });

    expect(db.acceptance("b")).toEqual([{ categorizer: "history", settled: 2, accepted: 1 }]);
    expect(told).toEqual([
      expect.objectContaining({ accepted: true, id: kept.id }),
      expect.objectContaining({
        accepted: false,
        final: expect.objectContaining({
          postings: [{ account: "Expenses:Food:Groceries", amount: null }],
        }),
      }),
    ]);
  });
});

describe("splits (M16)", () => {
  const receipt = (): Incoming => ({
    id: `r${next++}`,
    date: "2024-03-01",
    account: "Liabilities:Card",
    amount: usd("-23.50"),
    description: "Jewel-Osco",
    payee: "Jewel-Osco",
    splits: [
      { index: 1, amount: usd("9.99"), memo: "EGGS HPPY 18" },
      { index: 2, amount: usd("9.99"), memo: "MILK FRD ORG GAL" },
      { index: 3, amount: usd("3.52"), memo: "TAX" },
    ],
  });
  const postings = (t: Incoming) => [
    { account: t.account, units: t.amount },
    ...t.splits.map((s) => ({ account: "Expenses:Uncategorized", units: s.amount })),
  ];

  it("a fallback settles no split; each takes its own proposal, else the fallback", async () => {
    const t = receipt();
    const asked: number[][] = [];
    const watching = (name: string, propose: (t: Incoming) => object[]) => ({
      ...fixed(name, propose),
      async categorize(r: Request) {
        asked.push(r.transactions[0]!.splits.map((s) => s.index));
        return { proposals: r.transactions.flatMap((x) => propose(x)) as never };
      },
    });
    const chain = [
      watching("rules", (x) => [
        { id: x.id, postings: [{ account: "Expenses:Food:Groceries" }], confidence: 1, reason: "" },
      ]),
      watching("items", (x) => [
        {
          id: x.id,
          splits: [{ index: 1, account: "Expenses:Food:Coffee" }],
          confidence: 0.95,
          reason: "",
        },
      ]),
      watching("ai", (x) => [
        {
          id: x.id,
          splits: [{ index: 2, account: "Expenses:Food:Coffee" }],
          confidence: 0.6,
          reason: "",
        },
      ]),
    ];

    const decision = (await categorize(chain, request([t]))).get(t.id)!;

    // The rule's answer didn't stop the others; a confident split was settled.
    expect(asked).toEqual([
      [1, 2, 3],
      [1, 2, 3],
      [2, 3],
    ]);
    expect(placed(postings(t), t, decision).map((p) => [p.account, p.flag ?? null])).toEqual([
      ["Liabilities:Card", null],
      ["Expenses:Food:Coffee", "!"],
      ["Expenses:Food:Coffee", "!"],
      ["Expenses:Food:Groceries", "!"],
    ]);
  });

  it("a fallback fills what's uncategorized, never a split placed by name", () => {
    const t = receipt();
    const before = postings(t).map((p, i) =>
      i === 1 ? { ...p, account: "Expenses:Food:Coffee" } : p
    );
    const fallback = {
      id: t.id,
      postings: [{ account: "Expenses:Food:Groceries" }],
      confidence: 1,
      reason: "",
      categorizer: "rules",
    };

    expect(placed(before, t, { category: fallback }).map((p) => p.account)).toEqual([
      "Liabilities:Card",
      "Expenses:Food:Coffee",
      "Expenses:Food:Groceries",
      "Expenses:Food:Groceries",
    ]);
  });

  it("item history places an item as it was confirmed before, at the same payee first", async () => {
    const bought = (payee: string, account: string) => ({
      id: `h${next++}`,
      date: "2024-01-01",
      flag: "*",
      payee,
      narration: "",
      postings: [
        { account: "Liabilities:Card", amount: usd("-9.99") },
        { account, amount: usd("9.99"), memo: "Eggs Hppy 18" },
      ],
    });
    const t = receipt();
    const { proposals } = await items.categorize({
      ...request([t]),
      context: {
        from: "2023-01-01",
        accounts: ACCOUNTS,
        history: [
          bought("Jewel-Osco", "Expenses:Food:Groceries"),
          bought("Mariano's", "Expenses:Food:Coffee"),
        ],
      },
    });

    expect(proposals).toEqual([
      expect.objectContaining({
        splits: [{ index: 1, account: "Expenses:Food:Groceries" }],
        confidence: 0.5,
      }),
    ]);
  });
});

describe("tags (HSA tracking; Tags, more's slice)", () => {
  const receipt = (): Incoming => ({
    id: `r${next++}`,
    date: "2024-03-01",
    account: "Liabilities:Card",
    amount: usd("-23.50"),
    description: "Corner Pharmacy",
    payee: "Corner Pharmacy",
    splits: [
      { index: 1, amount: usd("12.00"), memo: "BANDAGES 30CT" },
      { index: 2, amount: usd("11.50"), memo: "CANDY BAR" },
    ],
  });
  const postings = (t: Incoming) => [
    { account: t.account, units: t.amount },
    ...t.splits.map((s) => ({ account: "Expenses:Uncategorized", units: s.amount })),
  ];

  it("every proposal's tags count, whether or not its account won; odd ones are dropped", async () => {
    const t = receipt();
    const chain = [
      fixed("history", (x) => [
        {
          id: x.id,
          postings: [{ account: "Expenses:Food:Groceries" }],
          tags: ["trip"],
          confidence: 0.6,
          reason: "",
        },
      ]),
      fixed("ai", (x) => [
        {
          id: x.id,
          splits: [
            { index: 1, account: "Expenses:Food:Coffee", tags: ["hsa-fsa-eligible", "Not A Tag"] },
          ],
          tags: ["trip"],
          confidence: 0.9,
          reason: "",
        },
      ]),
    ];

    const d = (await categorize(chain, request([t]))).get(t.id)!;

    expect(d.tags).toEqual([
      { index: 1, tag: "trip", by: "history" },
      { index: 2, tag: "trip", by: "history" },
      { index: 1, tag: "hsa-fsa-eligible", by: "ai" },
    ]);
    // Each split's account is the most confident proposal's; the tags are everyone's, beside any
    // the split had.
    const before = postings(t).map((p, i) => (i === 2 ? { ...p, tags: ["gift"] } : p));
    expect(placed(before, t, d).map((p) => [p.account, p.tags ?? []])).toEqual([
      ["Liabilities:Card", []],
      ["Expenses:Food:Coffee", ["hsa-fsa-eligible", "trip"]],
      ["Expenses:Food:Groceries", ["gift", "trip"]],
    ]);
  });

  it("history proposes a tag every one of 3 or more past transactions has", async () => {
    const tagged = (tags: string[], date = "2024-01-01") => {
      const h = past("COWORK SPACE", "Expenses:Food:Coffee", { date });
      h.postings[1]!.tags = tags;
      return h;
    };
    const ask = async (rows: HistoryTransaction[]) =>
      (await history.categorize(request([row("COWORK SPACE")], rows))).proposals[0]!;

    expect(
      (await ask([tagged(["business"]), tagged(["business", "trip"]), tagged(["business"])])).tags
    ).toEqual(["business"]);
    expect((await ask([tagged(["business"]), tagged(["business"])])).tags).toBeUndefined();
    expect(
      (await ask([tagged(["business"]), tagged([]), tagged(["business"]), tagged(["business"])]))
        .tags
    ).toBeUndefined();
  });

  it("item history proposes the tags of the item's most recent confirmed split", async () => {
    const bought = (date: string, tags: string[]) => ({
      id: `h${next++}`,
      date,
      flag: "*",
      payee: "Corner Pharmacy",
      narration: "",
      postings: [
        { account: "Liabilities:Card", amount: usd("-12.00") },
        { account: "Expenses:Food:Groceries", amount: usd("12.00"), memo: "Bandages 30ct", tags },
      ],
    });
    const ask = async (history: HistoryTransaction[]) =>
      (
        await items.categorize({
          ...request([receipt()]),
          context: { from: "2023-01-01", accounts: ACCOUNTS, history },
        })
      ).proposals[0]!.splits;

    expect(
      await ask([bought("2024-01-01", []), bought("2024-02-01", ["hsa-fsa-eligible"])])
    ).toEqual([{ index: 1, account: "Expenses:Food:Groceries", tags: ["hsa-fsa-eligible"] }]);
    // Taken off the last time: not proposed again.
    expect(
      await ask([bought("2024-02-01", []), bought("2024-01-01", ["hsa-fsa-eligible"])])
    ).toEqual([{ index: 1, account: "Expenses:Food:Groceries" }]);
  });

  it("Suggest categories puts the tags on, and records who proposed them", async () => {
    const ledger = new FakeLedger();
    ledger.addBook("b");
    for (const a of ACCOUNTS) ledger.addAccount(a.name);
    const db = new AppDb(join(mkdtempSync(join(tmpdir(), "app-")), "app.sqlite"));
    const t = ledger.addTransaction({
      date: "2024-03-01",
      flag: "!",
      payee: "Corner Pharmacy",
      narration: "",
      meta: {},
      postings: [
        { account: "Liabilities:Card", units: usd("-12.00") },
        { account: "Expenses:Uncategorized", flag: "!", meta: { memo: "BANDAGES 30CT" } },
      ],
    } as never);
    const ai = fixed("ai", (x) => [
      {
        id: x.id,
        splits: [{ index: 1, account: "Expenses:Food:Groceries", tags: ["hsa-fsa-eligible"] }],
        confidence: 0.7,
        reason: "Bandages are first aid",
      },
    ]);

    expect(
      await suggestUnconfirmed({ db, ledger, book: { id: "b", name: "Book" }, categorizers: [ai] })
    ).toBe(1);
    expect((await ledger.transaction("b", t.id)).postings[1]!.tags).toEqual(["hsa-fsa-eligible"]);
    expect(db.proposalOf(t.id)?.tags).toEqual([{ index: 1, tag: "hsa-fsa-eligible", by: "ai" }]);
  });
});

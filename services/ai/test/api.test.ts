import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import Anthropic from "@anthropic-ai/sdk";
import { beforeEach, describe, expect, it } from "vitest";

import { Sealer } from "@luminous-money/db";
import type {
  AiSettings,
  AiUsage,
  CategorizeIn,
  CategorizeOut,
  LoanTableOut,
  ExtractOut,
} from "@luminous-money/ai-api";

import { createApi, type Role } from "../src/api.js";
import { AiDb } from "../src/db.js";
import { claude, type Client } from "../src/providers/claude.js";
import { fake } from "../src/providers/fake.js";
import { checkedProposals, checkedStep, ReadFailed } from "../src/providers/types.js";

const KEY = Buffer.alloc(32, 3).toString("base64");
let db: AiDb;
let roles: Record<string, Role>;
let api: ReturnType<typeof createApi>;

const call = (user: string, path: string, method = "GET", body?: unknown) =>
  api.request(`/api/ai/v1${path}`, {
    method,
    headers: { "x-user-id": user, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

beforeEach(() => {
  db = new AiDb(join(mkdtempSync(join(tmpdir(), "ai-")), "ai.sqlite"));
  roles = { owner: "owner", writer: "write", reader: "read" };
  api = createApi({
    db,
    sealer: new Sealer(KEY),
    providers: [fake],
    roleOf: async (user) => roles[user] ?? null,
  });
});

const PHOTO = {
  data: Buffer.from("a photo").toString("base64"),
  media_type: "image/jpeg",
  filename: "jewel.jpg",
};
const EXTRACT = { files: [PHOTO], earlier: [], today: "2026-10-18", currency: "USD" };
const CATEGORIZE: CategorizeIn = {
  transactions: [
    {
      id: "t1",
      date: "2026-01-24",
      payee: "Jewel-Osco",
      narration: null,
      known: [{ account: "Liabilities:Visa", amount: "-19.98" }],
      splits: [
        { index: 1, amount: "9.99", memo: "EGGS HPPY 18" },
        { index: 2, amount: "9.99", memo: "MILK FRD ORG GAL" },
      ],
    },
  ],
  accounts: [
    { name: "Expenses:Uncategorized", type: "expense", display_name: null },
    { name: "Expenses:Groceries", type: "expense", display_name: null },
  ],
  history: [],
  currency: "USD",
};

const GROCER = {
  payee: "Jewel-Osco",
  seen: 12,
  last: "2026-01-10",
  accounts: [
    {
      account: "Expenses:Groceries",
      share: 0.92,
      seen: 11,
      typical: "42.10",
      low: "9.99",
      high: "120.00",
    },
    {
      account: "Expenses:Household",
      share: 0.08,
      seen: 1,
      typical: "30.00",
      low: "30.00",
      high: "30.00",
    },
  ],
};

const useFake = () =>
  call("owner", "/books/b/settings", "PATCH", {
    updated_at: null,
    enabled: true,
    provider: "fake",
  });

describe("a book's AI settings", () => {
  it("are a manager's to change, by version, and the key never comes back", async () => {
    const start = (await (await call("reader", "/books/b/settings")).json()) as AiSettings;
    expect([start.enabled, start.ready, start.updated_at]).toEqual([false, false, null]);
    expect(
      (await call("writer", "/books/b/settings", "PATCH", { updated_at: null, enabled: true }))
        .status
    ).toBe(403);
    expect((await call("stranger", "/books/b/settings")).status).toBe(404);

    const saved = (await (
      await call("owner", "/books/b/settings", "PATCH", {
        updated_at: null,
        enabled: true,
        provider: "fake",
        itemize: true,
      })
    ).json()) as AiSettings;
    expect([saved.enabled, saved.ready, saved.itemize]).toEqual([true, true, true]);
    expect(
      (await call("owner", "/books/b/settings", "PATCH", { updated_at: null, itemize: false }))
        .status
    ).toBe(409);

    const keyed = await call("owner", "/books/b/credential", "PUT", {
      api_key: "sk-ant-secret-1234",
    });
    const text = await keyed.text();
    expect(text).not.toContain("secret");
    expect((JSON.parse(text) as AiSettings).credential).toEqual({
      set: true,
      hint: "1234",
      mine: true,
      owner_id: "owner",
    });
    expect(db.keyOf("b")!.credential).toMatch(/^v1:/); // sealed at rest
  });
});

describe("keys are people's (shared connections)", () => {
  const settings = async (user: string, book = "b") =>
    (await (await call(user, `/books/${book}/settings`)).json()) as AiSettings;
  const withKey = async () => {
    await useFake();
    roles.jess = "manage";
    await call("owner", "/books/b/credential", "PUT", { api_key: "sk-ant-owners-1234" });
  };

  it("a manager puts one of their own in a book; others see whose it is, never which", async () => {
    await withKey();
    expect((await settings("jess")).credential).toEqual({
      set: true,
      hint: "1234",
      mine: false,
      owner_id: "owner",
    });
    expect((await call("writer", "/books/b/receipts/extract", "POST", EXTRACT)).status).toBe(200);

    // Jess can't put someone else's key anywhere, only her own.
    const [owners] = (await (await call("owner", "/credentials")).json()) as { id: string }[];
    const taken = await call("jess", "/books/b/credential", "PUT", { credential_id: owners!.id });
    expect(taken.status).toBe(422);
    const hers = (await (
      await call("jess", "/credentials", "POST", { api_key: "sk-ant-jesss-5678", provider: "fake" })
    ).json()) as { id: string; books: string[] };
    expect(hers.books).toEqual([]);
    await call("jess", "/books/b/credential", "PUT", { credential_id: hers.id });
    expect((await settings("owner")).credential).toMatchObject({ hint: "5678", owner_id: "jess" });
    expect(
      ((await (await call("jess", "/credentials")).json()) as { books: string[] }[])[0]!.books
    ).toEqual(["b"]);
  });

  it("its owner can always take it out; deleting it takes it out everywhere", async () => {
    await withKey();
    roles.owner = "read"; // only reads the book now, but the key is still theirs
    expect((await call("owner", "/books/b/credential", "DELETE")).status).toBe(200);
    expect((await settings("jess")).credential.set).toBe(false);

    roles.owner = "owner";
    const [key] = (await (await call("owner", "/credentials")).json()) as { id: string }[];
    await call("owner", "/books/b/credential", "PUT", { credential_id: key!.id });
    expect((await call("jess", "/credentials/" + key!.id, "DELETE")).status).toBe(404);
    expect((await call("owner", "/credentials/" + key!.id, "DELETE")).status).toBe(204);
    expect((await settings("jess")).credential.set).toBe(false);
  });

  it("isn't used once its owner has left the book", async () => {
    await withKey();
    await call("owner", "/books/b/credential", "DELETE");
    const hers = (await (
      await call("jess", "/credentials", "POST", { api_key: "sk-ant-jesss-5678", provider: "fake" })
    ).json()) as { id: string };
    await call("jess", "/books/b/credential", "PUT", { credential_id: hers.id });
    delete roles.jess; // she leaves
    expect((await settings("owner")).credential.set).toBe(false);
    expect(db.keyOf("b")).toBeNull(); // the book no longer uses it
  });

  it("a book's key from before becomes its owner's, the first time the owner comes", async () => {
    await useFake();
    const sealed = new Sealer(KEY).seal("sk-ant-older-9999");
    db.db
      .prepare("UPDATE ai_setting SET credential = ?, credential_hint = '9999' WHERE book_id = 'b'")
      .run(sealed);
    roles.jess = "manage";
    // Anyone else sees it as the book's, and it's used as before.
    expect((await settings("jess")).credential).toEqual({
      set: true,
      hint: "9999",
      mine: false,
      owner_id: null,
    });
    expect((await call("writer", "/books/b/receipts/extract", "POST", EXTRACT)).status).toBe(200);
    // Its owner takes it.
    expect((await settings("owner")).credential).toEqual({
      set: true,
      hint: "9999",
      mine: true,
      owner_id: "owner",
    });
    const row = db.db.prepare("SELECT credential FROM ai_setting WHERE book_id = 'b'").get() as {
      credential: string | null;
    };
    expect(row.credential).toBeNull();
    const keys = (await (await call("owner", "/credentials")).json()) as {
      hint: string;
      books: string[];
    }[];
    expect(keys).toMatchObject([{ hint: "9999", books: ["b"] }]);
    expect(new Sealer(KEY).open(db.keyOf("b")!.credential)).toBe("sk-ant-older-9999");
  });

  it("are forgotten with their owner's account", async () => {
    await withKey();
    expect((await call("owner", "/me", "DELETE")).status).toBe(204);
    expect(await (await call("owner", "/credentials")).json()).toEqual([]);
    expect((await settings("jess")).credential.set).toBe(false);
  });
});

describe("the two operations", () => {
  it("need the book's AI set up, and a writer", async () => {
    expect((await call("writer", "/books/b/receipts/extract", "POST", EXTRACT)).status).toBe(409);
    await useFake();
    expect((await call("reader", "/books/b/receipts/extract", "POST", EXTRACT)).status).toBe(403);
    expect((await call("reader", "/books/b/categorize", "POST", CATEGORIZE)).status).toBe(403);
  });

  it("read a loan's amortization schedule into rows", async () => {
    await useFake();
    const response = await call("writer", "/books/b/loans/extract", "POST", {
      file: PHOTO,
      currency: "USD",
    });
    expect(response.status).toBe(200);
    const table = (await response.json()) as LoanTableOut;
    expect(table).toMatchObject({ amount: "12000.00", rate: "6", payments: 12 });
    expect(table.rows).toHaveLength(12);
    expect(table.rows.at(-1)!.balance).toBe("0.00");
    expect(table.cost).toMatchObject({ calls: 1, usd: 0.0042 });
  });

  it("extract a receipt's facts, and categorize splits", async () => {
    await useFake();
    const facts = (await (
      await call("writer", "/books/b/receipts/extract", "POST", EXTRACT)
    ).json()) as ExtractOut;
    expect(facts.receipts).toHaveLength(1);
    expect(facts.receipts[0]).toMatchObject({
      continues: null,
      total: "12.34",
      payments: [{ last_four: "4242", amount: "12.34" }],
    });
    expect(facts.receipts[0]!.lines.map((l) => l.amount)).toEqual(["6.17", "6.17"]);

    const out = (await (
      await call("writer", "/books/b/categorize", "POST", CATEGORIZE)
    ).json()) as CategorizeOut;
    expect(out.proposals[0]).toMatchObject({
      id: "t1",
      splits: [
        { index: 1, account: "Expenses:Groceries" },
        { index: 2, account: "Expenses:Groceries" },
      ],
      fallback: "Expenses:Groceries",
    });

    // Each answer says what it cost, and the month adds them up (the fake's calls are made up).
    expect(out.cost).toMatchObject({ calls: 1, models: ["fake"], usd: 0.0042 });
    expect(facts).toMatchObject({ cost: { usd: 0.0042 } });
    const usage = (await (await call("reader", "/books/b/usage")).json()) as AiUsage;
    expect(usage).toMatchObject({
      calls: 2,
      operations: [
        { operation: "categorize", count: 1 },
        { operation: "extract", count: 1 },
      ],
    });
    expect(usage.usd).toBeCloseTo(0.0084);
    expect((await call("reader", "/books/b/usage?month=2020-01")).status).toBe(200);
    expect(
      ((await (await call("reader", "/books/b/usage?month=2020-01")).json()) as AiUsage).usd
    ).toBe(0);

    // The fake follows the reference, through the API, as Claude is told to.
    const referenced = (await (
      await call("writer", "/books/b/categorize", "POST", {
        ...CATEGORIZE,
        accounts: [...CATEGORIZE.accounts, { name: "Expenses:Household", type: "expense" }],
        reference: [{ ...GROCER, accounts: [...GROCER.accounts].reverse() }],
      })
    ).json()) as CategorizeOut;
    expect(referenced.proposals[0]).toMatchObject({
      fallback: "Expenses:Household",
      reason: "From the reference",
    });
  });

  it("check a provider's receipts, keeping what's good and saying how far the lines are off", () => {
    const { receipts } = checkedStep(
      {
        receipts: [
          {
            continues: 2,
            payee: "Jewel",
            date: "yesterday",
            currency: null,
            total: "23.50",
            total_evidence: "TOTAL 23.50",
            refund: false,
            payments: [
              { method: "card", brand: "visa", last_four: "94", amount: "13.51" },
              { method: "card", brand: "visa", last_four: "9499", amount: "9.99" },
              "nonsense",
            ],
            lines: [
              { text: "EGGS", description: null, amount: "9.99" },
              { text: "WINE", description: null, amount: "1.00" },
              { text: "?" },
            ],
            note: null,
          },
          { ...FACTS, continues: 9 },
          "not a receipt",
        ],
      },
      { receipts: 2 }
    );
    const [facts, other] = receipts;
    expect(receipts).toHaveLength(2);
    expect(facts).toMatchObject({ continues: 2, date: null, difference: "12.51" });
    expect(facts!.payments).toEqual([
      { method: "card", brand: "visa", last_four: null, amount: "13.51" },
      { method: "card", brand: "visa", last_four: "9499", amount: "9.99" },
    ]);
    // One it can't carry on (there's no receipt 9) begins one.
    expect(other!.continues).toBeNull();
    expect(() => checkedStep("not an object", { receipts: 0 })).toThrow();
  });

  it("the fake reads a file a step, by its name: a split tender, two in one, one carried on", async () => {
    await useFake();
    const read = async (names: string[], earlier: object[]) =>
      (
        (await (
          await call("writer", "/books/b/receipts/extract", "POST", {
            ...EXTRACT,
            files: names.map((filename) => ({ ...PHOTO, filename })),
            earlier,
          })
        ).json()) as ExtractOut
      ).receipts;
    const first = await read(["two-split.jpg"], []);
    expect(first.map((r) => r.payee)).toEqual(["Fake Store", "Second Fake Store"]);
    expect(first[0]!.payments.map((p) => [p.last_four, p.amount])).toEqual([
      ["4242", "6.17"],
      ["9999", "6.17"],
    ]);
    const next = await read(["two-split.jpg", "continued.jpg"], [{ receipts: first }]);
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({ continues: 2, total: "15.34" });
    expect(next[0]!.lines).toHaveLength(3);

    expect(
      (await call("writer", "/books/b/receipts/extract", "POST", { ...EXTRACT, files: [] })).status
    ).toBe(422);
    // What was read from each file before the last goes with it.
    expect(
      (
        await call("writer", "/books/b/receipts/extract", "POST", {
          ...EXTRACT,
          files: [PHOTO, PHOTO],
        })
      ).status
    ).toBe(422);
    expect(
      (
        await call("writer", "/books/b/receipts/extract", "POST", {
          ...EXTRACT,
          files: Array(11).fill(PHOTO),
          earlier: Array(10).fill({ receipts: [] }),
        })
      ).status
    ).toBe(413);
  });
});

/** A stand-in for the SDK's client: answers in turn (an Error is thrown, as the SDK throws; one
 * with a stop_reason is the whole message), and remembers what it was asked. */
function scripted(...answers: (object | "refusal" | Error)[]) {
  const asked: Record<string, unknown>[] = [];
  const client = {
    beta: {
      messages: {
        stream: (params: Record<string, unknown>) => {
          asked.push(structuredClone(params));
          const answer = answers.shift()!;
          return {
            finalMessage: async () => {
              if (answer instanceof Error) throw answer;
              if (typeof answer === "object" && "stop_reason" in answer) return answer;
              return answer === "refusal"
                ? { stop_reason: "refusal", content: [] }
                : {
                    stop_reason: "end_turn",
                    content: [
                      { type: "thinking", thinking: "", signature: "sig" },
                      { type: "text", text: JSON.stringify(answer) },
                    ],
                  };
            },
          };
        },
      },
    },
  } as unknown as Client;
  return { client, asked };
}

const FACTS = {
  continues: null,
  payee: "Jewel-Osco",
  date: "2026-01-24",
  currency: null,
  total: "23.50",
  total_evidence: "TOTAL 23.50",
  refund: false,
  payments: [{ method: "card", brand: "visa", last_four: "9499", amount: "23.50" }],
  lines: [
    {
      text: "EGGS HPPY 18",
      description: "Happy Egg Co. eggs, 18 count",
      amount: "9.99",
    },
    { text: "MILK FRD ORG GAL", description: null, amount: "9.99" },
  ],
  note: null,
};
const ANSWER = { receipts: [FACTS] };
const TAX = { text: "TAX", description: null, amount: "3.52" };
const models = { extractModel: "claude-sonnet-5", categorizeModel: "claude-opus-5" };

describe("Claude", () => {
  it("takes a second look, in the same conversation, when the lines don't add up", async () => {
    const { client, asked } = scripted(ANSWER, {
      receipts: [{ ...FACTS, lines: [...FACTS.lines, TAX] }],
    });
    const {
      receipts: [facts],
    } = await claude({ ...models, client: () => client }).extract(EXTRACT, "sk-key");

    expect(facts!.difference).toBeNull();
    expect(facts!.lines).toHaveLength(3);
    expect(asked.map((p) => p.model)).toEqual(["claude-sonnet-5", "claude-sonnet-5"]);
    const second = asked[1]!.messages as { role: string; content: unknown }[];
    expect(second.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(second[2]!.content).toContain(
      "Jewel-Osco's lines add up to 19.98, but its total is 23.50"
    );
  });

  it("says how far off it is if the second look doesn't help, and only looks twice", async () => {
    const { client, asked } = scripted(ANSWER, ANSWER);
    const {
      receipts: [facts],
    } = await claude({ ...models, client: () => client }).extract(EXTRACT, "sk-key");
    expect([facts!.difference, asked.length]).toEqual(["3.52", 2]);
  });

  it("reads a batch as one conversation: each earlier file, what it said, then the next", async () => {
    const { client, asked } = scripted({ receipts: [] });
    await claude({ ...models, client: () => client }).extract(
      {
        ...EXTRACT,
        files: [PHOTO, { ...PHOTO, media_type: "application/pdf" }],
        earlier: [{ receipts: [{ ...FACTS, lines: [...FACTS.lines, TAX] }] }],
      },
      "sk-key"
    );
    const messages = asked[0]!.messages as {
      role: string;
      content: string | { type: string; text?: string; cache_control?: object }[];
    }[];
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    const said = (m: (typeof messages)[number]) =>
      typeof m.content === "string" ? [m.content] : m.content.map((b) => b.text ?? b.type);
    expect(said(messages[0]!)).toEqual([
      "Today is 2026-10-18, and the book's currency is USD.",
      "File 1:",
      "image",
      "No receipts so far. Report the receipts file 1 begins or carries on.",
    ]);
    expect(JSON.parse(said(messages[1]!)[0]!)).toMatchObject({
      receipts: [{ payee: "Jewel-Osco" }],
    });
    expect(said(messages[2]!)).toEqual([
      "File 2:",
      "document",
      "Receipts so far: 1 (Jewel-Osco). Report the receipts file 2 begins or carries on.",
    ]);
    // The conversation so far is cached for the next file.
    expect((messages[2]!.content as { cache_control?: object }[]).at(-1)!.cache_control).toEqual({
      type: "ephemeral",
    });
    expect(JSON.stringify(asked[0]!.system)).toContain("One photo may hold several receipts");
  });

  it("is told to remake a transaction only when its instructions call for it, and keeps what balances", () => {
    const remade = {
      date: "2026-12-15",
      payee: "Costco",
      narration: null,
      postings: [
        { account: "Liabilities:Visa", amount: "-20.00", memo: "Visa ••5051", tags: [] },
        { account: "Expenses:Groceries", amount: "20.00", memo: "MILK", tags: [] },
      ],
    };
    const out = checkedProposals({
      proposals: [
        {
          id: "t1",
          splits: [],
          fallback: null,
          tags: [],
          confidence: 0.8,
          reason: "As you said",
          transactions: [
            remade,
            {
              ...remade,
              postings: [remade.postings[0], { ...remade.postings[1], amount: "19.00" }],
            },
          ],
        },
      ],
      new_accounts: [],
    });
    // The one that doesn't balance is dropped.
    expect(out.proposals[0]!.transactions).toEqual([remade]);
  });

  it("categorizes with the fallback on Opus, and a refusal is a failure to read", async () => {
    const out = { proposals: [], new_accounts: [] };
    const opus = scripted(out);
    await claude({ ...models, client: () => opus.client }).categorize(
      { ...CATEGORIZE, guidance: "Say what, not why.", creation: { eagerness: "average" } },
      "sk-key"
    );
    expect(opus.asked[0]).toMatchObject({ model: "claude-opus-5", fallbacks: "default" });
    expect(JSON.stringify(opus.asked[0]!.system)).toContain("Say what, not why.");

    const sonnet = scripted("refusal");
    await expect(
      claude({
        ...models,
        categorizeModel: "claude-sonnet-5",
        client: () => sonnet.client,
      }).categorize({ ...CATEGORIZE, guidance: null, creation: null }, "sk-key")
    ).rejects.toBeInstanceOf(ReadFailed);
    expect(sonnet.asked[0]).not.toHaveProperty("fallbacks");
  });

  it("is told the reference for payees like these, and what accounts are for", async () => {
    const opus = scripted({ proposals: [], new_accounts: [] });
    await claude({ ...models, client: () => opus.client }).categorize(
      {
        ...CATEGORIZE,
        accounts: [
          { name: "Expenses:Groceries", type: "expense", display_name: null, description: "Food" },
        ],
        reference: [GROCER],
        guidance: null,
        creation: null,
      },
      "sk-key"
    );

    const asked = JSON.stringify(opus.asked[0]);
    expect(asked).toContain("Expenses:Groceries (expense): Food");
    expect(asked).toContain(
      "Jewel-Osco (12 times, last 2026-01-10): Expenses:Groceries 92% (11, typically 42.10, 9.99 to 120.00); Expenses:Household 8% (1, typically 30.00)"
    );
  });

  it("reads the fallback's answer when Opus declined partway through its own", async () => {
    const out = { proposals: [], new_accounts: [] };
    const rescued = scripted({
      stop_reason: "end_turn",
      content: [
        { type: "text", text: '{"propos' },
        { type: "fallback", from: { model: "claude-opus-5" }, to: { model: "claude-opus-4-8" } },
        { type: "text", text: JSON.stringify(out) },
      ],
    });
    await expect(
      claude({ ...models, client: () => rescued.client }).categorize(
        { ...CATEGORIZE, guidance: null, creation: null },
        "sk-key"
      )
    ).resolves.toMatchObject({ proposals: [] });
  });

  it("says what went wrong in Claude's own words: no credit, no model, unreachable", async () => {
    const said = (status: number, type: string, message: string) =>
      Anthropic.APIError.generate(
        status,
        { type: "error", error: { type, message } },
        message,
        new Headers()
      );
    const read = async (error: Error) => {
      const { client } = scripted(error);
      return claude({ ...models, client: () => client })
        .extract(EXTRACT, "sk-key")
        .then(
          () => "read",
          (e: Error) => e.message
        );
    };

    expect(
      await read(
        said(
          400,
          "invalid_request_error",
          "Your credit balance is too low to access the Anthropic API."
        )
      )
    ).toBe("the Anthropic account has no credit left: add some in the Claude Console (Billing)");
    expect(await read(said(404, "not_found_error", "model: claude-sonnet-5"))).toBe(
      "Claude has no model called claude-sonnet-5"
    );
    expect(await read(said(400, "invalid_request_error", "messages: something odd"))).toBe(
      "Claude couldn't answer (400: messages: something odd)"
    );
    expect(await read(new Anthropic.APIConnectionError({ message: "fetch failed" }))).toBe(
      "Claude couldn't be reached (is this server online?)"
    );
  });
});

describe("tags (HSA tracking)", () => {
  const HSA = { name: "hsa-fsa-eligible", count: 0, first: "2026-01-24", last: "2026-01-24" };
  const FIRST_AID: CategorizeIn = {
    ...CATEGORIZE,
    transactions: [
      {
        ...CATEGORIZE.transactions[0]!,
        splits: [
          { index: 1, amount: "9.99", memo: "BANDAGES 30CT" },
          { index: 2, amount: "9.99", memo: "MILK FRD ORG GAL" },
        ],
      },
    ],
    tags: [HSA],
  };

  it("are suggested only from those offered, and not at all with Suggest tags off", async () => {
    await useFake();
    const start = (await (await call("reader", "/books/b/settings")).json()) as AiSettings;
    expect(start.suggest_tags).toBe(true);

    const on = (await (
      await call("writer", "/books/b/categorize", "POST", FIRST_AID)
    ).json()) as CategorizeOut;
    expect(on.proposals[0]!.splits.map((s) => s.tags)).toEqual([["hsa-fsa-eligible"], []]);
    const notOffered = (await (
      await call("writer", "/books/b/categorize", "POST", { ...FIRST_AID, tags: [] })
    ).json()) as CategorizeOut;
    expect(notOffered.proposals[0]!.splits.flatMap((s) => s.tags)).toEqual([]);

    const off = (await (
      await call("owner", "/books/b/settings", "PATCH", {
        updated_at: start.updated_at,
        suggest_tags: false,
      })
    ).json()) as AiSettings;
    expect(off.suggest_tags).toBe(false);
    const answered = (await (
      await call("writer", "/books/b/categorize", "POST", FIRST_AID)
    ).json()) as CategorizeOut;
    expect(answered.proposals[0]!.splits.flatMap((s) => s.tags)).toEqual([]);
    expect(
      (
        await call("owner", "/books/b/settings", "PATCH", {
          updated_at: off.updated_at,
          suggest_tags: "yes",
        })
      ).status
    ).toBe(422);
  });

  it("Claude is told the tags it may use, and what hsa-fsa-eligible is for; with none, to leave them", async () => {
    const opus = scripted({ proposals: [], new_accounts: [] });
    await claude({ ...models, client: () => opus.client }).categorize(
      { ...FIRST_AID, guidance: null, creation: null },
      "sk-key"
    );
    const asked = JSON.stringify(opus.asked[0]);
    expect(asked).toContain("Publication 502");
    expect(asked).toContain('[{\\"name\\":\\"hsa-fsa-eligible\\"');

    const none = scripted({ proposals: [], new_accounts: [] });
    await claude({ ...models, client: () => none.client }).categorize(
      { ...CATEGORIZE, guidance: null, creation: null },
      "sk-key"
    );
    expect(JSON.stringify(none.asked[0])).toContain("Leave tags empty.");
    expect(JSON.stringify(none.asked[0])).not.toContain("Publication 502");
  });

  it("an answer's tags are read, and odd ones left as an empty list", () => {
    const out = checkedProposals({
      proposals: [
        {
          id: "t1",
          splits: [{ index: 1, account: "Expenses:Groceries", tags: ["hsa-fsa-eligible"] }],
          fallback: null,
          tags: "not a list",
          confidence: 0.7,
          reason: "",
        },
      ],
      new_accounts: [],
    });
    expect(out.proposals[0]).toMatchObject({
      splits: [{ index: 1, tags: ["hsa-fsa-eligible"] }],
      tags: [],
    });
  });
});

describe("request bodies (scale readiness, S4)", () => {
  it("refuses one over 25 MB, before reading it", async () => {
    const response = await api.request("/api/ai/v1/books/b/receipts/extract", {
      method: "POST",
      headers: {
        "x-user-id": "owner",
        "content-type": "application/json",
        "content-length": String(25 * 1024 * 1024 + 1),
      },
      body: "{}",
    });
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ detail: "a request is at most 25 MB" });
  });
});

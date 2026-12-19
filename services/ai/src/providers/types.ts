/**
 * A provider does the two operations (M16): **extract** what a receipt says, and **categorize**
 * a transaction's unconfirmed splits. Each gets the same input and gives back the same shape,
 * checked here before it goes anywhere: a provider's answer is never trusted as is.
 */
import { z } from "zod";

import {
  CARD_BRANDS,
  type AiCall,
  type CategorizeIn,
  type CategorizeOut,
  type ChatStepIn,
  type Eagerness,
  type ExtractIn,
  type LoanTableFacts,
  type LoanTableIn,
  type ExtractStep,
  type ProviderName,
  type ReceiptFacts,
} from "@luminous-money/ai-api";

export type CategorizeInput = CategorizeIn & {
  /** The book's own words about its accounts, if any. */
  guidance: string | null;
  /** Whether it may propose accounts to open, and how eagerly. */
  creation: { eagerness: Eagerness } | null;
};

/** Told what each call to a model cost, as it's answered. */
export type Meter = (call: AiCall) => void;

/** One step of a chat of Lu's, on the model the person chose. */
export type ChatInput = ChatStepIn & { model: string };

/** A chat step's answer: the message as the model gave it (kept by Lu exactly), why it
 * stopped, and the model that answered. */
export type ChatAnswer = { content: unknown[]; stop_reason: string | null; model: string };

export interface Provider {
  name: ProviderName;
  /** What the batch's last file adds: the receipts it begins or carries on. */
  extract(input: ExtractIn, credential: string | null, meter?: Meter): Promise<ExtractStep>;
  categorize(
    input: CategorizeInput,
    credential: string | null,
    meter?: Meter
  ): Promise<CategorizeOut>;
  /** Read a loan's amortization schedule into rows. */
  loanTable(input: LoanTableIn, credential: string | null, meter?: Meter): Promise<LoanTableFacts>;
  /** One step of a chat of Lu's: its text told as it's written (`onText`). */
  chat(
    input: ChatInput,
    credential: string | null,
    meter: Meter,
    onText: (text: string) => void,
    signal?: AbortSignal
  ): Promise<ChatAnswer>;
}

/** The provider couldn't answer (declined, failed, or answered nonsense): `app` carries on
 * without it. */
export class ReadFailed extends Error {}

const DECIMAL = /^-?\d+(\.\d+)?$/;
const decimal = z.string().regex(DECIMAL);
const nullable = <T extends z.ZodTypeAny>(t: T) => t.nullable().catch(null);

const PaymentSchema = z.object({
  method: nullable(z.enum(["card", "cash", "other"])),
  brand: nullable(z.enum(CARD_BRANDS)),
  last_four: nullable(z.string().regex(/^\d{4}$/)),
  amount: nullable(decimal),
});

const LineSchema = z.object({
  text: z.string(),
  description: nullable(z.string()),
  amount: decimal,
});

/** Keep what parses of an array, dropping the rest. */
const each = <T extends z.ZodTypeAny>(item: T) =>
  z
    .array(z.unknown())
    .catch([])
    .transform((all) =>
      all.flatMap((x) => {
        const parsed = item.safeParse(x);
        return parsed.success ? [parsed.data as z.infer<T>] : [];
      })
    );

/** What one receipt's facts must look like. Bad parts become null (or are dropped) rather than
 * sinking the rest. */
const FactsSchema = z.object({
  continues: nullable(z.number().int().min(1)),
  payee: nullable(z.string()),
  date: nullable(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
  currency: nullable(z.string().regex(/^[A-Z]{3}$/)),
  total: nullable(decimal),
  total_evidence: nullable(z.string()),
  refund: z.boolean().catch(false),
  payments: each(PaymentSchema),
  lines: each(LineSchema),
  note: nullable(z.string()),
});

/** What a file adds, checked: a receipt it carries on is one the batch has (`receipts`, how
 * many it's reported so far); a receipt that doesn't parse is dropped. */
export function checkedStep(answer: unknown, { receipts }: { receipts: number }): ExtractStep {
  const parsed = z.object({ receipts: z.array(z.unknown()) }).safeParse(answer);
  if (!parsed.success) throw new ReadFailed("the answer wasn't a list of receipts");
  return {
    receipts: parsed.data.receipts.flatMap((r) => {
      const facts = FactsSchema.safeParse(r);
      if (!facts.success) return [];
      const f = facts.data;
      return [
        {
          ...f,
          continues: f.continues !== null && f.continues <= receipts ? f.continues : null,
          difference: gap(f),
        },
      ];
    }),
  };
}

/** Each receipt a batch has reported, numbered from 1 in the order first reported: its payee,
 * as each file's answer left it. */
export function numbered(earlier: ExtractStep[]): (string | null)[] {
  const receipts: (string | null)[] = [];
  for (const step of earlier)
    for (const r of step.receipts)
      if (r.continues !== null && r.continues <= receipts.length)
        receipts[r.continues - 1] = r.payee;
      else receipts.push(r.payee);
  return receipts;
}

const cents = (d: string) => {
  const [whole, frac = ""] = d.replace("-", "").split(".");
  const n = Number(whole) * 100 + Number((frac + "00").slice(0, 2));
  return d.startsWith("-") ? -n : n;
};
const decimalOf = (c: number) =>
  `${c < 0 ? "-" : ""}${Math.floor(Math.abs(c) / 100)}.${String(Math.abs(c) % 100).padStart(2, "0")}`;

/** How far the lines are from the total (total − their sum), or null when they agree (or
 * there's nothing to compare). */
export function gap(facts: Pick<ReceiptFacts, "total" | "lines">): string | null {
  if (facts.total === null || !facts.lines.length) return null;
  const off = cents(facts.total) - facts.lines.reduce((n, l) => n + cents(l.amount), 0);
  return off === 0 ? null : decimalOf(off);
}

/** The lines' sum, for telling the model what it added up to. */
export const sumOf = (facts: Pick<ReceiptFacts, "lines">) =>
  decimalOf(facts.lines.reduce((n, l) => n + cents(l.amount), 0));

const tagList = z.array(z.string()).catch([]);

/** A transaction made instead, following what the person said: kept only if it balances. */
const RewriteSchema = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    payee: nullable(z.string()),
    narration: nullable(z.string()),
    postings: z
      .array(
        z.object({
          account: z.string().min(1),
          amount: decimal,
          memo: nullable(z.string()),
          tags: tagList,
        })
      )
      .min(2),
  })
  .refine((t) => t.postings.reduce((n, p) => n + cents(p.amount), 0) === 0);

const ProposalsSchema = z.object({
  proposals: z
    .array(z.unknown())
    .catch([])
    .transform((all) =>
      all.flatMap((p) => {
        const proposal = z
          .object({
            id: z.string(),
            splits: z
              .array(z.object({ index: z.number().int(), account: z.string(), tags: tagList }))
              .catch([]),
            fallback: nullable(z.string()),
            tags: tagList,
            confidence: z.number().min(0).max(1).catch(0.5),
            reason: z.string().catch(""),
            transactions: each(RewriteSchema),
          })
          .safeParse(p);
        return proposal.success ? [proposal.data] : [];
      })
    ),
  new_accounts: z.array(z.string()).catch([]),
});

export function checkedProposals(answer: unknown): CategorizeOut {
  const parsed = ProposalsSchema.safeParse(answer);
  if (!parsed.success) throw new ReadFailed("the answer wasn't a categorization");
  return parsed.data;
}

/** `out` with only the tags in `offered` (none, with "Suggest tags" off): an answer never puts a
 * tag on a split it wasn't offered (Tags, more's decision 7). */
export function offeredTags(out: CategorizeOut, offered: ReadonlySet<string>): CategorizeOut {
  const only = (tags?: string[]) => (tags ?? []).filter((tag) => offered.has(tag));
  return {
    ...out,
    proposals: out.proposals.map((p) => ({
      ...p,
      splits: p.splits.map((s) => ({ ...s, tags: only(s.tags) })),
      tags: only(p.tags),
      transactions: (p.transactions ?? []).map((t) => ({
        ...t,
        postings: t.postings.map((x) => ({ ...x, tags: only(x.tags) })),
      })),
    })),
  };
}

/** History without its tags: what the AI sees with "Suggest tags" off. */
export const untagged = (history: CategorizeInput["history"]): CategorizeInput["history"] =>
  history.map((t) => ({ ...t, postings: t.postings.map(({ tags: _t, ...p }) => p) }));

const text = (description?: string) => ({
  anyOf: [{ type: "string" }, { type: "null" }],
  ...(description ? { description } : {}),
});

/** A receipt's JSON Schema, as a file shows it, for providers that constrain their output to
 * one. */
const RECEIPT_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "continues",
    "payee",
    "date",
    "currency",
    "total",
    "total_evidence",
    "refund",
    "payments",
    "lines",
    "note",
  ],
  properties: {
    continues: {
      anyOf: [{ type: "integer" }, { type: "null" }],
      description:
        "The number of the earlier receipt this file carries on (a long receipt's next part); null for a receipt it begins.",
    },
    payee: text("The business, as a person would name it."),
    date: text("The purchase date, YYYY-MM-DD."),
    currency: text("A three-letter code, only if it isn't the book's."),
    total: text(
      "The whole receipt's total, every payment together (or what was refunded): a positive decimal."
    ),
    total_evidence: text("The receipt's own words where the total was read, as printed."),
    refund: { type: "boolean" },
    payments: {
      type: "array",
      description: "Every payment, as printed: one, or several for a split tender.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["method", "brand", "last_four", "amount"],
        properties: {
          method: {
            anyOf: [{ type: "string", enum: ["card", "cash", "other"] }, { type: "null" }],
          },
          brand: { anyOf: [{ type: "string", enum: [...CARD_BRANDS] }, { type: "null" }] },
          last_four: text("The card's last four digits."),
          amount: text("What this payment paid, as printed: a positive decimal."),
        },
      },
    },
    lines: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["text", "description", "amount"],
        properties: {
          text: { type: "string", description: "As printed." },
          description: text("In plain words, when the print is abbreviated."),
          amount: {
            type: "string",
            description: "As printed: positive for what was paid for, negative for a discount.",
          },
        },
      },
    },
    note: text(),
  },
} as const;

/** A file's answer: the receipts it begins or carries on. */
export const RECEIPTS_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["receipts"],
  properties: { receipts: { type: "array", items: RECEIPT_JSON_SCHEMA } },
} as const;

/** The proposals' JSON Schema. */
export const PROPOSALS_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["proposals", "new_accounts"],
  properties: {
    proposals: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "splits", "fallback", "tags", "confidence", "reason", "transactions"],
        properties: {
          id: { type: "string" },
          splits: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["index", "account", "tags"],
              properties: {
                index: { type: "integer" },
                account: { type: "string" },
                tags: { type: "array", items: { type: "string" }, description: "Usually none." },
              },
            },
          },
          fallback: text("The account the transaction as a whole belongs to."),
          tags: {
            type: "array",
            items: { type: "string" },
            description: "Tags for the transaction as a whole; usually none.",
          },
          confidence: { type: "number", description: "0 to 1." },
          reason: { type: "string" },
          transactions: {
            type: "array",
            description:
              "Only when the transaction's instructions change what it is: the transactions to make instead. Usually empty.",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["date", "payee", "narration", "postings"],
              properties: {
                date: { type: "string", description: "YYYY-MM-DD." },
                payee: text(),
                narration: text(),
                postings: {
                  type: "array",
                  items: {
                    type: "object",
                    additionalProperties: false,
                    required: ["account", "amount", "memo", "tags"],
                    properties: {
                      account: { type: "string" },
                      amount: {
                        type: "string",
                        description:
                          "As it moves the account: money spent is positive on its expense and negative on what paid. They sum to zero.",
                      },
                      memo: text("The receipt's line, or the card, it stands for."),
                      tags: { type: "array", items: { type: "string" } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    new_accounts: { type: "array", items: { type: "string" } },
  },
} as const;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** What a schedule's facts must look like. Rows that don't read are dropped (the app checks
 * what's left adds up); with none left, it wasn't read. */
const LoanTableSchema = z.object({
  lender: nullable(z.string()),
  amount: nullable(decimal),
  rate: nullable(decimal),
  payments: nullable(z.number().int().positive()),
  first: nullable(z.string().regex(DATE)),
  rows: z
    .array(z.unknown())
    .catch([])
    .transform((rows) =>
      rows.flatMap((r) => {
        const row = z
          .object({
            number: nullable(z.number().int()),
            date: nullable(z.string().regex(DATE)),
            principal: decimal,
            interest: decimal,
            escrow: nullable(decimal),
            balance: decimal,
          })
          .safeParse(r);
        return row.success ? [row.data] : [];
      })
    ),
  note: nullable(z.string()),
});

export function checkedLoanTable(answer: unknown): LoanTableFacts {
  const parsed = LoanTableSchema.safeParse(answer);
  if (!parsed.success || !parsed.data.rows.length)
    throw new ReadFailed("the answer wasn't an amortization schedule's payments");
  return parsed.data;
}

const count = (description: string) => ({
  anyOf: [{ type: "integer" }, { type: "null" }],
  description,
});

/** A schedule's JSON Schema, for providers that constrain their output to one. */
export const LOAN_TABLE_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["lender", "amount", "rate", "payments", "first", "rows", "note"],
  properties: {
    lender: text("Who the loan is with, as a person would name them."),
    amount: text("What was borrowed, as a decimal."),
    rate: text("The yearly interest rate, as a percent: 3.75 for 3.75%."),
    payments: count("How many payments the loan has, in all."),
    first: text("The first payment's due date, YYYY-MM-DD."),
    rows: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["number", "date", "principal", "interest", "escrow", "balance"],
        properties: {
          number: count("The payment's number, as printed."),
          date: text("Its due date, YYYY-MM-DD."),
          principal: { type: "string", description: "Principal paid, as a decimal." },
          interest: { type: "string", description: "Interest paid, as a decimal." },
          escrow: text("Escrow (or other amounts paid with it), if the schedule shows them."),
          balance: { type: "string", description: "What's owed after it, as a decimal." },
        },
      },
    },
    note: text("Anything a person should know about reading it, in one short sentence."),
  },
} as const;

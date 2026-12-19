/**
 * Receipts (M16; a batch with a prompt, 2026-12-18): photos (or PDFs) become unconfirmed
 * transactions in review, each with its receipt attached:
 *
 * 1. **Keep** each file as images are kept (`receiptFiles`; an iPhone's HEIC becomes a JPEG).
 * 2. **Read** the batch a file at a time, in one conversation (`readStep`), so a receipt can
 *    carry on from one file into the next (a long receipt, an invoice's second page); a photo
 *    may hold several. Each file's answer is kept as it comes (the queue, receipt-queue.ts), so a
 *    batch that fails picks up where it stopped, and nothing is made until every file is read.
 * 3. **Draft** a transaction for each receipt (`receiptTransaction`): a posting for each
 *    payment, on the account holding its card (a lone payment's, else the page's account), else
 *    `Assets:Unknown`, chosen in review; itemized, each line a split to place (its `memo:` the
 *    line as printed), with one more for any difference from the total; else one split of the
 *    whole.
 * 4. **Categorize** every draft at once through the chain (rules, history, item history, then
 *    the book's AI), each told what the person said and which of the batch it is. With a prompt
 *    the AI goes first, so what was said beats history, and it may remake a draft as one or more
 *    transactions (part of it left out, a payment that was someone else's). The categorizer
 *    does that work; nothing here works out what was meant.
 * 5. **Match** each transaction's payments to the bank's copies already here (`matching`): a
 *    bank's transaction is only ever one payment of a receipt, so each payment finds its own.
 *    The first copy is read into (it keeps its ID, its rows and its payment); the others are
 *    merged into it, their rows pointed at it. A copy is taken once a batch.
 * 6. **Write** them all at once, staged flagged `!` (never confirmed; one read into a confirmed
 *    transaction goes back to review), opening the accounts it needs; then attach each one's
 *    files.
 *
 * With no reading (the book's AI isn't set up), each file is a transaction of its own with a
 * zero total, saying why; so is a file no receipt was found in.
 */
import {
  addCost,
  NO_COST,
  type AiCost,
  type ExtractStep,
  type ReceiptFacts,
  type ReceiptPayment,
} from "@luminous-money/ai-api";
import type { Account, Transaction, TransactionIn } from "@luminous-money/ledger-client";

import { isUncategorized, UNCATEGORIZED, UNKNOWN } from "../shared/accounts.js";
import { add, isNegative, isZero, negate } from "../shared/decimal.js";
import { hasOrder } from "../shared/orders.js";
import { hasReceipt } from "../shared/receipts.js";
import { addDays } from "../shared/schedule.js";
import { inheritingFund } from "../shared/funds.js";
import { inheriting } from "../shared/tags.js";
import type { AiPort } from "./ai.js";
import { aiCategorizer } from "./categorize/ai.js";
import type { Seen } from "./migrate/reference.js";
import { categorize, placed, representative } from "./categorize/chain.js";
import { buildRequest } from "./categorize/context.js";
import { proposalRecord } from "./categorize/service.js";
import type { Categorizer, Chosen, Decision, Incoming } from "./categorize/types.js";
import type { AppDb } from "./db.js";
import { KEPT_LIMIT, normalized, UPLOAD_LIMIT, type FileIn } from "./images.js";
import { STAGING, type LedgerPort, type TransactionEdit } from "./ledger.js";
import { relink } from "./merge.js";
import { buildContext } from "./pipeline/context.js";
import { DEFAULT_WINDOW_DAYS, matcher, sameNumber } from "./pipeline/matcher.js";

/** Something the person can fix: too big, not an image or PDF. */
export class ReceiptProblem extends Error {
  constructor(
    readonly status: 413 | 415 | 422,
    message: string
  ) {
    super(message);
  }
}

/** The AI couldn't do its part (a file couldn't be read, or categorizing failed): the batch
 * stops there, to be tried again. */
export class ReceiptFailed extends Error {}

export type ReceiptFile = FileIn;

/** What's known beyond the receipt: the page's account (where it was captured), or, read into a
 * transaction, its paying side. */
export type ReceiptHints = {
  /** The base account: where the money came from (or went to). */
  account?: string | null;
  /** As stored for the base account: negative is money out (a purchase). */
  total?: string | null;
  date?: string | null;
};

/** One transaction a batch made. */
export type Captured = {
  transaction_id: string;
  /** Whether the AI read it (else it was made from the file alone). */
  read: boolean;
  /** Whether it was read into a transaction already here (the bank's copy, or the one given). */
  matched: boolean;
  /** What to tell the person: why it wasn't read, or what the reading said. */
  note: string | null;
};

/** A transaction written, and the batch's files it takes (0-based), still to attach. */
export type Written = Captured & { files: number[] };

/** A batch's transactions, and what the AI's part cost (reading, then categorizing): USD,
 * estimated; null if it wasn't asked or a model's prices aren't known. */
export type CapturedBatch = { transactions: Captured[]; ai_cost: number | null };

/** At most this many files a batch, and this much kept, together: what the AI's requests hold. */
export const BATCH_FILES = 10;
export const BATCH_KEPT = 18 * 1024 * 1024;

const ACCEPTED = /^(image\/(jpeg|png|gif|webp)|application\/pdf)$/;
const ACCOUNTS_OF_MONEY = new Set(["asset", "liability"]);

/** The open account holding the card the receipt was paid with: the same last four, and the
 * same brand when both say one. Two accounts holding it is no answer. */
export function paidWith(
  accounts: Account[],
  payment: Pick<ReceiptPayment, "brand" | "last_four"> | null | undefined
): string | null {
  if (!payment?.last_four) return null;
  const holders = accounts.filter(
    (a) =>
      !a.close &&
      (a.cards ?? []).some(
        (c) =>
          c.last_four === payment.last_four &&
          (!c.brand || !payment.brand || c.brand === payment.brand)
      )
  );
  return holders.length === 1 ? holders[0]!.name : null;
}

/** A payment, as a memo names it ("Visa ••9999", "cash"). */
const named = (p: ReceiptPayment) =>
  p.method === "card" || p.last_four
    ? `${p.brand && p.brand !== "other" ? p.brand[0]!.toUpperCase() + p.brand.slice(1) : "Card"}${p.last_four ? ` ••${p.last_four}` : ""}`
    : p.method === "cash"
      ? "Cash"
      : "Other payment";

/** Each receipt a batch's files hold, from each file's answer in order: its facts as the last
 * file to show it left them, and the files it's in (0-based). */
export function batchReceipts(answers: ExtractStep[]): { facts: ReceiptFacts; files: number[] }[] {
  const out: { facts: ReceiptFacts; files: number[] }[] = [];
  answers.forEach((step, file) => {
    for (const { continues, ...facts } of step.receipts) {
      const at = continues !== null && continues <= out.length ? continues - 1 : -1;
      if (at >= 0) out[at] = { facts, files: [...new Set([...out[at]!.files, file])] };
      else out.push({ facts, files: [file] });
    }
  });
  return out;
}

/**
 * The transaction to draft from a receipt (or nothing, a file that couldn't be read), its
 * splits still to place, and anything worth saying. Pure, so it's tested on its own.
 *
 * Its paying side is a posting for each payment, as stored for its account (negative for a
 * purchase): on the account holding the payment's card, else `Assets:Unknown`, each with the
 * card in its memo. A lone payment (or a receipt whose payments don't each say how much) is one
 * posting of the whole, on its card's account, else the page's. Read into a transaction
 * (`hints.total`), the payment that's the transaction's own keeps its account and amount.
 */
export function receiptTransaction(
  facts: ReceiptFacts | null,
  hints: ReceiptHints,
  accounts: Account[],
  {
    itemize,
    today,
    currency,
    id = "receipt",
  }: {
    itemize: boolean;
    today: string;
    currency: string;
    /** The incoming transaction's ID, unique in its batch. */
    id?: string;
  }
): { transaction: TransactionIn; incoming: Incoming; notes: string[] } {
  const notes: string[] = [];
  const leaves = new Set(
    accounts.filter((a) => a.kind === "leaf" && !a.implicit && !a.close).map((a) => a.name)
  );
  // A paying account is an asset or liability that takes postings (a leaf). Never the
  // placeholder: that's for when there's none.
  const types = new Map(accounts.map((a) => [a.name, a.type]));
  const base = (name: string | null | undefined) =>
    name && name !== UNKNOWN && ACCOUNTS_OF_MONEY.has(types.get(name) ?? "") && leaves.has(name)
      ? name
      : null;
  const units = (number: string) => ({ number, currency: facts?.currency ?? currency });
  const stored = (n: string) => (facts?.refund ? n : negate(n));

  const payments = facts?.payments ?? [];
  const each =
    payments.length > 1 &&
    payments.every((p) => p.amount) &&
    !!facts?.total &&
    sameNumber(
      payments.reduce((n, p) => add(n, p.amount!), "0"),
      facts.total
    );
  if (payments.length > 1 && !each)
    notes.push(
      "It was paid in parts, but the payments don't say how much each paid, so the whole total is on one."
    );
  let paying: { account: string; number: string; memo: string | null }[] = each
    ? payments.map((p) => {
        const account = base(paidWith(accounts, p)) ?? UNKNOWN;
        return { account, number: stored(p.amount!), memo: named(p) };
      })
    : [
        {
          account:
            payments.map((p) => base(paidWith(accounts, p))).find(Boolean) ??
            base(hints.account) ??
            UNKNOWN,
          number: facts?.total ? stored(facts.total) : "0",
          memo: payments[0] && payments.length === 1 ? named(payments[0]) : null,
        },
      ];
  if (hints.total && hints.account) {
    // Read into a transaction: its own payment is the one on its account, else for its amount,
    // else the first; it keeps the transaction's account and amount.
    const at = Math.max(
      0,
      [
        paying.findIndex((p) => p.account === hints.account),
        paying.findIndex((p) => sameNumber(p.number, hints.total!)),
      ].find((i) => i >= 0) ?? 0
    );
    const said = paying[at]!.number;
    if (facts?.total && !sameNumber(said, hints.total))
      notes.push(`The receipt says ${said.replace("-", "")}; the transaction's amount was kept.`);
    paying = paying.map((p, i) =>
      i === at ? { ...p, account: hints.account!, number: hints.total! } : p
    );
  }

  // As stored for the paying side: negative for a purchase, positive for a refund.
  const total = paying.reduce((sum, p) => add(sum, p.number), "0");
  const out = isNegative(total) || isZero(total);
  const other = out ? UNCATEGORIZED.out : UNCATEGORIZED.in;
  // A line as printed is positive for what was paid for: spent, it's an expense's increase.
  const signed = (amount: string) => (out ? amount : negate(amount));

  const lines = itemize ? (facts?.lines ?? []) : [];
  const splits: (TransactionIn["postings"][number] & { description?: string | null })[] = lines.map(
    (line) => ({
      account: other,
      units: units(signed(line.amount)),
      flag: "!",
      meta: { memo: line.text },
      description: line.description,
    })
  );
  const rest = splits.reduce((left, s) => add(left, negate(s.units!.number)), negate(total));
  if (!splits.length || !isZero(rest)) {
    splits.push({ account: other, units: units(rest), flag: "!", meta: {} });
    if (lines.length) notes.push(`The lines don't add up to the total: ${rest} is left over.`);
  }
  if (facts?.note) notes.push(facts.note);

  const payee = facts?.payee ?? null;
  const date = hints.date ?? facts?.date ?? today;
  return {
    transaction: {
      date,
      flag: "!",
      payee,
      // Not "Receipt" when there's a payee: history learns from the description first.
      narration: payee ? "" : facts ? "Receipt" : "Receipt: couldn't read it",
      links: [],
      meta: { source: "receipt" },
      postings: [
        ...paying.map((p) => ({
          account: p.account,
          units: units(p.number),
          ...(p.memo && (paying.length > 1 || p.account === UNKNOWN)
            ? { meta: { memo: p.memo } }
            : {}),
        })),
        ...splits.map(({ description: _d, ...s }) => s),
      ],
    },
    incoming: {
      id,
      date,
      account: paying[0]!.account,
      amount: units(total),
      description: payee ?? "",
      payee,
      known: paying.map((p) => ({ account: p.account, amount: units(p.number), memo: p.memo })),
      // Each split's index is its posting's: after the paying side.
      splits: splits.map((s, i) => ({
        index: paying.length + i,
        amount: s.units!,
        memo: typeof s.meta?.["memo"] === "string" ? (s.meta["memo"] as string) : null,
        description: s.description ?? null,
      })),
    },
    notes,
  };
}

/** Notes as one line of sentences (a reader's own note may end without a period). */
const sentences = (notes: string[]) =>
  notes.map((n) => n.trim().replace(/(?<![.!?])$/, ".")).join(" ");

/** The bank's copy of one payment, if it's already here: one of the paying account's
 * transactions within the matcher's window of the receipt's date (as the matcher finds them),
 * for exactly its amount, a purchase or a refund (no other account of money in it) that no
 * receipt or shop's order (orders/read.ts) was read into yet. Only a clear match: the one
 * candidate, or the one closest in date. */
export async function matching(
  ledger: LedgerPort,
  book: string,
  accounts: Account[],
  payment: Pick<Incoming, "account" | "date" | "amount" | "description" | "payee">
): Promise<Transaction | null> {
  const { account, date, amount } = payment;
  if (account === UNKNOWN || isZero(amount.number)) return null;
  const context = await buildContext(
    ledger,
    book,
    account,
    addDays(date, -DEFAULT_WINDOW_DAYS),
    addDays(date, DEFAULT_WINDOW_DAYS)
  );
  const [found] = await matcher().resolve(
    [{ line: 0, date, amount, description: payment.description, payee: payment.payee }],
    context
  );
  const types = new Map(accounts.map((a) => [a.name, a.type]));
  const fits: { score: number; t: Transaction }[] = [];
  for (const c of found?.candidates ?? []) {
    if (!sameNumber(c.amount, amount.number)) continue;
    const t = await ledger.transaction(book, c.transaction_id);
    const others = t.postings.filter((p) => p.account !== account);
    if (
      hasReceipt(t.meta) ||
      hasOrder(t.meta) ||
      others.some((p) => ACCOUNTS_OF_MONEY.has(types.get(p.account) ?? "") || p.cost || p.price)
    )
      continue;
    fits.push({ score: c.score, t });
  }
  if (!fits.length || (fits.length > 1 && fits[0]!.score === fits[1]!.score)) return null;
  return fits[0]!.t;
}

/** Which of a transaction's postings paid: on the receipt's card's account if it has one, else
 * its first on an asset or liability. */
function payingIndex(t: Transaction, accounts: Account[], card: string | null): number {
  const types = new Map(accounts.map((a) => [a.name, a.type]));
  const paying = t.postings.flatMap((p, i) =>
    p.units && ACCOUNTS_OF_MONEY.has(types.get(p.account) ?? "") ? [i] : []
  );
  return paying.find((i) => t.postings[i]!.account === card) ?? paying[0] ?? -1;
}

/** Where reading a receipt is, for whoever's waiting: the AI reading it, then categorizing its
 * splits (the chain, the AI last), then writing it. */
export type ReceiptStep = "reading" | "categorizing" | "saving";

export type Reading = {
  ledger: LedgerPort;
  ai?: AiPort;
  /** Where proposals are recorded (for review and acceptance), and bank rows relinked. */
  db?: AppDb;
  /** The chain before the AI: rules, history, item history. */
  categorizers?: Categorizer[];
  /** The book's imported history, for the AI's reference, if its migration turned it on. */
  reference?: Seen[];
  book: string;
  today: string;
  /** Told each step as it starts (a background job's progress). */
  onStep?: (step: ReceiptStep) => void;
};

/** A file as it's kept, if it's one a receipt can be. */
async function receiptFile(file: ReceiptFile): Promise<ReceiptFile> {
  if (file.bytes.length > UPLOAD_LIMIT) throw new ReceiptProblem(413, "a receipt is at most 25 MB");
  const kept = await normalized(file);
  if (!ACCEPTED.test(kept.type))
    throw new ReceiptProblem(415, "a receipt is a photo or a PDF (this one couldn't be read)");
  if (kept.bytes.length > KEPT_LIMIT) throw new ReceiptProblem(413, "a receipt is at most 5 MB");
  return kept;
}

/** A batch's files as they're kept, in order: checked before anything else, so what the person
 * can fix is said while they're still there. */
export async function receiptFiles(files: ReceiptFile[]): Promise<ReceiptFile[]> {
  if (!files.length) throw new ReceiptProblem(422, "send at least one receipt");
  if (files.length > BATCH_FILES)
    throw new ReceiptProblem(413, `send at most ${BATCH_FILES} receipts at a time`);
  const kept: ReceiptFile[] = [];
  for (const [i, file] of files.entries()) {
    try {
      kept.push(await receiptFile(file));
    } catch (error) {
      if (error instanceof ReceiptProblem && files.length > 1)
        throw new ReceiptProblem(error.status, `receipt ${i + 1}: ${error.message}`);
      throw error;
    }
  }
  if (kept.reduce((n, f) => n + f.bytes.length, 0) > BATCH_KEPT)
    throw new ReceiptProblem(413, "a batch of receipts is at most 18 MB together: send fewer");
  return kept;
}

/** One transaction to stage: a receipt (or a file that couldn't be read), the files it came
 * from (indexes into the batch's), and where it goes. */
export type Plan = {
  facts: ReceiptFacts | null;
  files: number[];
  notes: string[];
  hints: ReceiptHints;
  /** Which of the batch it is, for the categorizer, when the batch has several. */
  from?: string | null;
  /** Read into this transaction, given (its page's Read receipt), not looked for. */
  given?: { t: Transaction; paying: number };
};

/** What a book needs for reading: its accounts and currency, whether its AI is ready (and why
 * not), and what the AI's calls have cost so far. */
export type ReadingContext = {
  info: { name: string };
  accounts: Account[];
  currency: string;
  ready: boolean;
  /** Why it isn't read, when it isn't ready. */
  why: string;
  settings: Awaited<ReturnType<AiPort["settings"]>> | null;
  ai: AiPort | null;
  spend: (cost: AiCost | undefined) => void;
  spent: () => AiCost | null;
};

export async function setUp({ ledger, ai, book }: Reading): Promise<ReadingContext> {
  const [info, accounts] = await Promise.all([ledger.book(book), ledger.accounts(book)]);
  if (!info) throw new ReceiptProblem(422, "there's no such book");
  const settings = ai ? await ai.settings(book) : null;
  let spent: AiCost | null = null;
  return {
    info,
    accounts,
    currency: info.currency ?? "USD",
    ready: !!(ai && settings?.ready),
    why:
      !ai || !settings
        ? "AI isn't available right now, so it wasn't read."
        : "The book's AI isn't set up, so it wasn't read.",
    settings,
    ai: ai ?? null,
    spend: (cost) => {
      if (cost) spent = addCost(spent ?? NO_COST, cost);
    },
    spent: () => spent,
  };
}

/** Read a batch's last file, in the conversation of the files before it (`earlier`, what each
 * said): the receipts it begins or carries on. */
export async function readStep(
  context: ReadingContext,
  book: string,
  files: ReceiptFile[],
  earlier: ExtractStep[],
  today: string
): Promise<ExtractStep> {
  const answer = await context.ai!.extract(book, {
    files: files.map((file) => ({
      data: Buffer.from(file.bytes).toString("base64"),
      media_type: file.type,
      filename: file.name,
    })),
    earlier,
    today,
    currency: context.currency,
  });
  context.spend("ok" in answer ? answer.ok.cost : answer.cost);
  if ("failed" in answer)
    throw new ReceiptFailed(
      `${files.length > 1 ? `file ${files.length}` : "it"} couldn't be read: ${answer.failed}`
    );
  return { receipts: answer.ok.receipts };
}

/** A batch's transactions to stage: each receipt its files read (`answers`, each file's), and a
 * file no receipt was found in on its own; or unread (`answers` null), a file each. */
export function batchPlans(
  answers: ExtractStep[] | null,
  count: number,
  { account, prompt, why }: { account: string | null; prompt: string | null; why: string }
): Plan[] {
  const hints = { account };
  if (!answers)
    return Array.from({ length: count }, (_, i) => ({
      facts: null,
      files: [i],
      notes: [why, ...(prompt ? [`You said: ${prompt}`] : [])],
      hints,
    }));
  const receipts = batchReceipts(answers);
  const several = count > 1 || receipts.length > 1;
  const plans: Plan[] = receipts.map((r, i) => ({
    facts: r.facts,
    files: r.files,
    notes: [],
    hints,
    from: several
      ? `receipt ${i + 1} of ${receipts.length}, from file ${r.files.map((f) => f + 1).join(" and ")} of ${count}`
      : null,
  }));
  const claimed = new Set(receipts.flatMap((r) => r.files));
  for (let i = 0; i < count; i++)
    if (!claimed.has(i))
      plans.push({
        facts: null,
        files: [i],
        notes: [`No receipt was found in ${count > 1 ? `file ${i + 1}` : "it"}.`],
        hints,
      });
  return plans;
}

/** Read a receipt into a transaction (its page's "Read receipt"): a new file, attached too, or
 * one it holds already (`attached`). The file's receipt for this transaction is the one paid from
 * its account, or for its amount, else the first. */
export async function readReceipt(
  options: Reading & {
    file: ReceiptFile;
    transaction: string;
    attached?: boolean;
    /** Null or absent: as the book's AI is set to. */
    itemize?: boolean | null;
  }
): Promise<Captured & { ai_cost: number | null }> {
  const { ledger, book, today, onStep } = options;
  const file = options.attached ? options.file : await receiptFile(options.file);
  if (!ACCEPTED.test(file.type))
    throw new ReceiptProblem(415, "only a photo or a PDF can be read as a receipt");
  const target = await ledger.transaction(book, options.transaction);
  const context = await setUp(options);
  let receipts: ReceiptFacts[] = [];
  const notes: string[] = [];
  if (!context.ready) notes.push(context.why);
  else {
    onStep?.("reading");
    try {
      receipts = batchReceipts([await readStep(context, book, [file], [], today)]).map(
        (r) => r.facts
      );
    } catch (error) {
      if (!(error instanceof ReceiptFailed)) throw error;
      notes.push(`It couldn't be read: ${error.message.replace(/^it couldn't be read: /, "")}.`);
    }
  }
  const cards = receipts.flatMap((r) => r.payments.map((p) => paidWith(context.accounts, p)));
  const paying = payingIndex(target, context.accounts, cards.find(Boolean) ?? null);
  if (paying < 0)
    throw new ReceiptProblem(422, "a receipt is read into a transaction paid from an account");
  const own = target.postings[paying]!;
  const amount = own.units!.number.replace("-", "");
  const facts =
    receipts.find((r) => r.payments.some((p) => paidWith(context.accounts, p) === own.account)) ??
    receipts.find(
      (r) =>
        (r.total && sameNumber(r.total, amount)) ||
        r.payments.some((p) => p.amount && sameNumber(p.amount, amount))
    ) ??
    receipts[0] ??
    null;
  if (receipts.length > 1)
    notes.push(
      `The file holds ${receipts.length} receipts; ${facts?.payee ?? "the first"}'s was read into this one.`
    );
  const [made] = await stage(
    context,
    [
      {
        facts,
        files: [0],
        notes,
        hints: { account: own.account, total: own.units!.number, date: target.date },
        given: { t: target, paying },
      },
    ],
    null,
    { ...options, itemize: options.itemize ?? null, halt: false }
  );
  if (!options.attached) await attachAll(ledger, book, [made!], [file]);
  return {
    transaction_id: made!.transaction_id,
    read: made!.read,
    matched: made!.matched,
    note: made!.note,
    ai_cost: (context.spent() as AiCost | null)?.usd ?? null,
  };
}

/** Attach each written transaction's files, from the `done`th on; told as each is done. */
export async function attachAll(
  ledger: LedgerPort,
  book: string,
  written: Written[],
  files: ReceiptFile[],
  done = 0,
  onAttached?: (done: number) => void
): Promise<void> {
  for (let i = done; i < written.length; i++) {
    for (const f of written[i]!.files)
      await ledger.attach(book, written[i]!.transaction_id, files[f]!);
    onAttached?.(i + 1);
  }
}

/** A posting as staged. */
type Posting = TransactionIn["postings"][number];

/** One transaction to write: what was drafted and decided for it, its postings, and the bank's
 * copies it's read into (the first) and merges (the rest). */
type Final = {
  plan: Plan;
  incoming: Incoming;
  decision: Decision;
  lead?: Chosen;
  notes: string[];
  transaction: TransactionIn;
  target: Transaction | null;
  absorbed: Transaction[];
  /** Read into a copy already categorized, which keeps its postings. */
  keeps?: boolean;
};

/** `t`'s postings that paid (on an asset or liability, with an amount), by index. */
const payingOf = (postings: Posting[], accounts: Account[]) => {
  const types = new Map(accounts.map((a) => [a.name, a.type]));
  return postings.flatMap((p, i) =>
    p.units && p.account !== UNKNOWN && ACCOUNTS_OF_MONEY.has(types.get(p.account) ?? "") ? [i] : []
  );
};

/** A remade transaction as it's staged: its payments as they are, everything else flagged `!`
 * to confirm. */
function remadeTransaction(
  remade: NonNullable<Chosen["transactions"]>[number],
  accounts: Account[],
  incoming: Incoming
): TransactionIn {
  const types = new Map(accounts.map((a) => [a.name, a.type]));
  // A line's memo as printed: the AI was shown it with its plain words ("EGGS: Eggs").
  const printed = new Map(
    incoming.splits.flatMap((x) =>
      x.memo ? [[[x.memo, x.description].filter(Boolean).join(": "), x.memo] as const] : []
    )
  );
  return {
    date: remade.date,
    flag: "!",
    payee: remade.payee,
    narration: remade.narration ?? "",
    links: [],
    meta: { source: "receipt" },
    postings: remade.postings.map((p) => ({
      account: p.account,
      units: p.amount,
      ...(ACCOUNTS_OF_MONEY.has(types.get(p.account) ?? "") ? {} : { flag: "!" }),
      ...(p.tags?.length ? { tags: p.tags } : {}),
      ...(p.memo ? { meta: { memo: printed.get(p.memo) ?? p.memo } } : {}),
    })),
  };
}

/**
 * Stage each plan: drafted, categorized all at once (with a prompt, the AI first; it may remake
 * a draft), each transaction's payments matched to the bank's copies here (each copy taken once),
 * then all written in one change. Files aren't attached yet (`attachAll`). With `halt`, the AI
 * failing to categorize stops it (ReceiptFailed), so what the person said isn't lost.
 */
export async function stage(
  context: ReadingContext,
  plans: Plan[],
  prompt: string | null,
  {
    ledger,
    db,
    categorizers = [],
    reference,
    book,
    today,
    onStep,
    itemize: chosen = null,
    halt = true,
  }: Reading & { itemize?: boolean | null; halt?: boolean }
): Promise<Written[]> {
  const { accounts, settings, currency } = context;
  const itemize = chosen ?? settings?.itemize ?? false;
  const drafts = plans.map((plan, n) => {
    const built = receiptTransaction(plan.facts, plan.hints, accounts, {
      itemize,
      today,
      currency,
      id: `receipt-${n + 1}`,
    });
    const incoming: Incoming = {
      ...built.incoming,
      ...(prompt ? { instructions: prompt } : {}),
      ...(plan.from ? { from: plan.from } : {}),
    };
    return {
      plan,
      built,
      incoming,
      notes: [...plan.notes, ...built.notes],
      kept: null as Transaction | null,
    };
  });

  // A lone payment whose bank copy is here and categorized already keeps its categories, unless
  // it's itemized or the person said something: it isn't asked about.
  const taken = new Set(plans.flatMap((p) => (p.given ? [p.given.t.id] : [])));
  if (!itemize && !prompt)
    for (const d of drafts) {
      const paying = payingOf(d.built.transaction.postings, accounts);
      if (paying.length !== 1) continue;
      const p = d.built.transaction.postings[paying[0]!]!;
      const copy =
        d.plan.given?.t ??
        (await matching(ledger, book, accounts, {
          ...d.incoming,
          account: p.account,
          amount: p.units!,
        }));
      if (!copy || (!d.plan.given && taken.has(copy.id))) continue;
      const others = copy.postings.filter((q) => q.account !== p.account);
      if (
        others.length &&
        others.every((q) => !isUncategorized(q.account) && q.account !== UNKNOWN)
      ) {
        d.kept = copy;
        taken.add(copy.id);
      }
    }

  // Categorize them all: with a prompt the AI goes first, so what the person said wins.
  const failures: string[] = [];
  const asked = context.ready
    ? aiCategorizer(context.ai!, book, {
        currency,
        opens: !!settings!.create_accounts,
        onFailure: (reason) => failures.push(reason),
        onCost: context.spend,
        imported: reference,
      })
    : null;
  const chain = asked
    ? prompt
      ? [asked, ...categorizers]
      : [...categorizers, asked]
    : categorizers;
  const asking = drafts.filter((d) => !d.kept);
  if (asking.length) onStep?.("categorizing");
  const request = asking.length
    ? await buildRequest(
        ledger,
        { id: book, name: context.info.name },
        asking.map((d) => d.incoming)
      )
    : null;
  const decisions =
    request && chain.length ? await categorize(chain, request) : new Map<string, Decision>();
  if (failures.length && halt)
    throw new ReceiptFailed(`the AI couldn't categorize them: ${failures[0]}`);
  for (const d of asking)
    d.notes.push(...failures.map((f) => `The AI couldn't categorize it: ${f}.`));

  // Each draft's transactions: as remade, else with its splits placed.
  const finals: Final[] = drafts.flatMap((d): Final[] => {
    if (d.kept)
      return [
        {
          plan: d.plan,
          incoming: d.incoming,
          decision: {},
          notes: [...d.notes],
          transaction: d.built.transaction,
          target: d.kept,
          absorbed: [],
          keeps: true,
        },
      ];
    const decision = decisions.get(d.incoming.id) ?? {};
    if (decision.remade)
      return decision.remade.transactions!.map((r) => ({
        plan: d.plan,
        incoming: d.incoming,
        decision,
        lead: decision.remade,
        notes: [...d.notes],
        transaction: remadeTransaction(r, accounts, d.incoming),
        target: null,
        absorbed: [],
      }));
    const postings = placed(d.built.transaction.postings, d.incoming, decision) as Posting[];
    return [
      {
        plan: d.plan,
        incoming: d.incoming,
        decision,
        lead: representative(decision, postings, d.incoming),
        notes: [...d.notes],
        transaction: {
          ...d.built.transaction,
          payee: decision.payee?.payee ?? d.built.transaction.payee,
          postings,
        },
        target: null,
        absorbed: [],
      },
    ];
  });

  // Each payment's bank copy, if it's here: the first is read into, the rest merged into it.
  for (const f of finals.filter((f) => !f.keeps)) {
    const copies: Transaction[] = f.plan.given ? [f.plan.given.t] : [];
    for (const i of payingOf(f.transaction.postings, accounts)) {
      const p = f.transaction.postings[i]!;
      if (copies.some((c) => c.postings.some((q) => q.account === p.account))) continue;
      const found = await matching(ledger, book, accounts, {
        account: p.account,
        date: f.transaction.date,
        amount: p.units!,
        description: f.transaction.payee ?? "",
        payee: f.transaction.payee ?? null,
      });
      // A copy with files of its own isn't merged into another (they'd be lost).
      if (!found || taken.has(found.id) || (copies.length && found.attachments)) continue;
      taken.add(found.id);
      copies.push(found);
    }
    f.target = copies[0] ?? null;
    f.absorbed = copies.slice(1);
  }
  for (const f of finals) {
    if (f.target && !f.plan.given)
      f.notes.unshift(
        `It was read into the transaction already here from ${f.target.date}${f.target.flag === "*" ? ", which is back in review" : ""}${f.absorbed.length ? `, and the bank's ${f.absorbed.map((c) => c.date).join(" and ")} merged into it` : ""}.`
      );
  }

  onStep?.("saving");
  const existing = new Set(accounts.filter((a) => !a.implicit).map((a) => a.name));
  const create: TransactionIn[] = [];
  const update: TransactionEdit[] = [];
  const remove: { id: string; updated_at: string }[] = [];
  /** Where each final went: the index of its creation, or the transaction it's read into. */
  const at: ({ create: number } | { id: string })[] = [];
  for (const f of finals) {
    const note = sentences(f.notes);
    const meta = { "receipt-read": today, ...(note ? { "receipt-note": note } : {}) };
    let postings = f.transaction.postings;
    if (f.target) {
      const copies = [f.target, ...f.absorbed];
      // Each copy's own payment stands for the receipt's on its account (its amount, its
      // reconciliation, its bank's details); the rest of the copies' postings are replaced.
      const theirs = copies.flatMap((c) => c.postings as Posting[]);
      const own = new Map<number, Posting>();
      for (const i of payingOf(postings, accounts)) {
        const q = theirs.find(
          (q) => q.account === postings[i]!.account && q.units && ![...own.values()].includes(q)
        );
        if (q) own.set(i, q);
      }
      const others = theirs.filter((q) => ![...own.values()].includes(q));
      postings = f.keeps
        ? (f.target.postings as Posting[])
        : postings.flatMap((p, i) => {
            const mine = own.get(i);
            return mine ? [mine] : inheritingFund(inheriting([p], others), others);
          });
      const { "receipt-note": _old, ...was } = f.target.meta ?? {};
      update.push({
        id: f.target.id,
        updated_at: f.target.updated_at,
        postings: postings as TransactionEdit["postings"],
        // The bank's payee, which its rules have learned, unless it has none.
        payee: f.target.payee || f.transaction.payee,
        flag: "!",
        meta: { ...was, ...meta },
      });
      for (const c of f.absorbed) remove.push({ id: c.id, updated_at: c.updated_at });
      at.push({ id: f.target.id });
    } else {
      create.push({ ...f.transaction, meta: { ...f.transaction.meta, ...meta } });
      at.push({ create: create.length - 1 });
    }
    f.transaction = { ...f.transaction, postings };
    // Open what it posts to that isn't there yet: the placeholders, and (with account creation
    // on) the accounts the AI proposed.
    const proposed = new Set(
      [f.decision.remade, f.decision.category, ...(f.decision.splits?.values() ?? [])].flatMap(
        (c) => c?.opens ?? []
      )
    );
    for (const name of new Set(postings.map((x) => x.account)))
      if (
        !existing.has(name) &&
        (name === UNKNOWN || isUncategorized(name) || proposed.has(name))
      ) {
        await ledger.createAccount(book, name);
        existing.add(name);
      }
  }
  const created = await ledger.applyChanges(book, { create, update, delete: remove }, STAGING);

  const written: Written[] = [];
  for (const [n, f] of finals.entries()) {
    const where = at[n]!;
    const id = "id" in where ? where.id : created[where.create]!.id;
    if (db && f.absorbed.length)
      relink(
        db,
        db.holders(
          book,
          f.absorbed.map((c) => c.id)
        ),
        {
          id,
          date: f.target!.date,
          flag: "!",
          payee: f.target!.payee || f.transaction.payee,
          narration: f.target!.narration,
          postings: f.transaction.postings,
        }
      );
    const lead = f.keeps ? undefined : f.lead;
    if (db && request && (lead || f.decision.payee || f.decision.tags?.length))
      db.saveProposals([
        proposalRecord(
          { transaction: id, book, request: request.request_id, incoming: f.incoming.id },
          lead,
          f.decision.payee,
          lead ? f.decision.tags : undefined
        ),
      ]);
    written.push({
      transaction_id: id,
      read: !!f.plan.facts,
      matched: !!f.target,
      note: sentences(f.notes) || null,
      files: f.plan.files,
    });
  }
  return written;
}

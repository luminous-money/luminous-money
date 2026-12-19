/**
 * The receipt queue (2026-12-18): every batch sent from Capture receipt is kept, files and all,
 * until the transactions it makes are written and attached, so a photo is never lost (the
 * paper's often thrown away once it's taken).
 *
 * A batch is all or nothing, and picks up where it stopped. Its files are read in order, each
 * answer kept as it comes; only once every file is read is anything categorized and written
 * (one change), and then each transaction's files are attached, each one counted. A step that
 * fails (a file the AI couldn't read, categorizing that failed, the ledger refusing) stops the
 * batch; it's tried again once at once, from where it stopped, and if that fails too it waits,
 * `failed`, for its sender: their bell says so (`receipt-failed`), with Try again (from where it
 * stopped) and Discard. A batch cut off by a restart carries on when the app starts.
 *
 * Nobody sees the queue otherwise: a batch done leaves it.
 */
import { addCost, NO_COST, type AiCost, type ExtractStep } from "@luminous-money/ai-api";

import type { AppDb, ReceiptBatch } from "./db.js";
import {
  attachAll,
  batchPlans,
  readStep,
  setUp,
  stage,
  type CapturedBatch,
  type Reading,
  type ReceiptFile,
  type ReceiptStep,
} from "./receipts.js";

/** How many times a batch is tried before it waits for its sender. */
export const TRIES = 2;

export type QueueDeps = {
  db: AppDb;
  /** What a batch is read with, as its sender in their book. */
  readingFor: (user: string, book: string) => Omit<Reading, "onStep">;
  /** Told once a batch is done (Lu hears what it made). */
  onDone?: (batch: ReceiptBatch, made: CapturedBatch) => void;
  /** Why a step failed, in words for the bell. */
  describe: (error: unknown) => string;
};

export class ReceiptQueue {
  private readonly running = new Map<string, Promise<CapturedBatch>>();

  constructor(private readonly deps: QueueDeps) {}

  /** Queue a batch (its files kept already), start it, and hand back its ID and its outcome. */
  add(
    book: string,
    user: string,
    files: ReceiptFile[],
    prompt: string | null,
    account: string | null,
    onStep?: (step: ReceiptStep) => void
  ): { id: string; done: Promise<CapturedBatch> } {
    const id = this.deps.db.queueReceipts(book, user, files, prompt, account);
    return { id, done: this.start(id, onStep) };
  }

  /** Carry on with every batch a restart cut off. */
  resume(): void {
    for (const id of this.deps.db.queuedReceipts()) void this.start(id).catch(() => {});
  }

  /** Try a failed batch of the user's again, from where it stopped: its outcome, or null if
   * there's no such batch waiting. */
  retry(id: string, book: string, user: string): Promise<CapturedBatch> | null {
    const batch = this.deps.db.receiptBatch(id);
    if (!batch || batch.book_id !== book || batch.user_id !== user || batch.state !== "failed")
      return null;
    this.deps.db.updateReceiptBatch(id, { state: "queued", detail: null });
    return this.start(id);
  }

  /** Give up on a failed batch of the user's: it and its files go. Whether there was one. */
  discard(id: string, book: string, user: string): boolean {
    const batch = this.deps.db.receiptBatch(id);
    if (!batch || batch.book_id !== book || batch.user_id !== user || batch.state !== "failed")
      return false;
    this.deps.db.dropReceiptBatch(id);
    return true;
  }

  /** A batch's run, started once however often it's asked for. */
  private start(id: string, onStep?: (step: ReceiptStep) => void): Promise<CapturedBatch> {
    const already = this.running.get(id);
    if (already) return already;
    const run = this.run(id, onStep).finally(() => this.running.delete(id));
    this.running.set(id, run);
    return run;
  }

  private async run(id: string, onStep?: (step: ReceiptStep) => void): Promise<CapturedBatch> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.once(id, onStep);
      } catch (error) {
        const detail = this.deps.describe(error);
        console.warn(`receipt batch ${id}, try ${attempt}: ${detail}`);
        if (attempt < TRIES && this.deps.db.receiptBatch(id)) continue;
        if (this.deps.db.receiptBatch(id))
          this.deps.db.updateReceiptBatch(id, { state: "failed", detail });
        throw error;
      }
    }
  }

  /** Take a batch on from where it stopped: read what's left, write, attach, done. */
  private async once(id: string, onStep?: (step: ReceiptStep) => void): Promise<CapturedBatch> {
    const { db } = this.deps;
    const batch = db.receiptBatch(id);
    if (!batch) throw new Error("the batch isn't in the queue any more");
    const reading = { ...this.deps.readingFor(batch.user_id, batch.book_id), onStep };
    const { ledger, book, today } = reading;
    const files: ReceiptFile[] = batch.files.map(({ name, type, bytes }) => ({
      name,
      type,
      bytes,
    }));
    const context = await setUp(reading);
    const cost = (): AiCost | null => {
      const now = context.spent();
      return now ? addCost(batch.cost ?? NO_COST, now) : batch.cost;
    };

    let written = batch.written;
    try {
      if (!written) {
        let answers: ExtractStep[] | null = null;
        if (context.ready) {
          answers = [];
          for (const [k, file] of batch.files.entries()) {
            if (file.answer) {
              answers.push(file.answer);
              continue;
            }
            onStep?.("reading");
            const step = await readStep(context, book, files.slice(0, k + 1), [...answers], today);
            db.receiptAnswered(id, k, step);
            answers.push(step);
          }
        }
        const plans = batchPlans(answers, files.length, {
          account: batch.account,
          prompt: batch.prompt,
          why: context.why,
        });
        written = await stage(context, plans, batch.prompt, reading);
        db.updateReceiptBatch(id, { written, cost: cost() });
      }
      await attachAll(ledger, book, written, files, batch.attached, (attached) =>
        db.updateReceiptBatch(id, { attached })
      );
    } finally {
      if (db.receiptBatch(id)) db.updateReceiptBatch(id, { cost: cost() });
    }

    const made: CapturedBatch = {
      transactions: written.map(({ files: _f, ...captured }) => captured),
      ai_cost: cost()?.usd ?? null,
    };
    db.dropReceiptBatch(id);
    this.deps.onDone?.(batch, made);
    return made;
  }
}

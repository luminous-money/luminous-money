/**
 * The app API, at /api/app/v1. Every route needs the caller (X-User-Id, set by Traefik after
 * checking the session), and acts as them toward the ledger, so book ownership is the ledger's
 * call: a book the caller doesn't own answers 404 here too.
 */
import { Hono, type Context, type Next } from "hono";

import { addCost, NO_COST, type AiCost } from "@luminous-money/ai-api";
import type { CsvProfile } from "@luminous-money/csv-import";
import type { Transaction } from "@luminous-money/ledger-client";

import type { AppDb, InvoiceFetch, Invite } from "./db.js";
import { invoiceProblem, resumeInvoiceFetches, startInvoiceFetch } from "./invoices.js";
import { ImportProblem, importFile } from "./imports.js";
import { fetchPrices } from "./prices.js";
import { assignRow, confirmRow, MatchProblem, proposedMatches } from "./matches.js";
import { bulkEdit, bulkEditFrom, BulkProblem } from "./bulk.js";
import {
  breakdownReport,
  cashFlowSplits,
  cashFlowReport,
  largestReport,
  netWorthReport,
  ReportProblem,
  spendingReport,
  typicalReport,
  type Lens,
} from "./reports.js";
import { finish, ReconcileProblem, reconcileView, saveDraft } from "./reconcile.js";
import type { AiPort } from "./ai.js";
import { normalized, UPLOAD_LIMIT } from "./images.js";
import {
  readReceipt,
  ReceiptFailed,
  receiptFiles,
  ReceiptProblem,
  type ReceiptStep,
} from "./receipts.js";
import { ReceiptQueue } from "./receipt-queue.js";
import { Jobs, wantsAsync, type Failure } from "./jobs.js";
import type { System } from "./system.js";
import { pairAfterImport, pairedTransfers, rejectTransfer, TransferProblem } from "./transfers.js";
import { bookCovers, coversNotification } from "./covers.js";
import { bankNotifications, notifications, receiptNotifications } from "./notifications.js";
import { UPCOMING_DAYS, type ScheduleIn, type SchedulePatch } from "../shared/schedule.js";
import { StaleVersion } from "./db.js";
import {
  createSchedule,
  editSchedule,
  runSchedules,
  ScheduleProblem,
  bookToday,
  upcomingOccurrences,
  view,
} from "./schedules.js";
import { createLoan, editLoan, extraPayment, LoanProblem, loanView, rebaseLoan } from "./loans.js";
import { readLoanTable } from "./loan-read.js";
import type { LoanIn, LoanPatch, LoanRebaseIn } from "../shared/loans.js";
import type { Categorizer } from "./categorize/types.js";
import { ruleProblem } from "./categorize/rules.js";
import { aiCategorizer } from "./categorize/ai.js";
import { migrationRoutes } from "./migrate/routes.js";
import { orderRoutes } from "./orders/routes.js";
import { OrdersStore } from "./orders/store.js";
import { shopNotifications, type ShopsPort } from "./shops.js";
import { seenFrom } from "./migrate/history.js";
import { MigrationStore } from "./migrate/store.js";
import { applyRule, coveredBy, settle, suggestUnconfirmed } from "./categorize/service.js";
import type { CategoryRuleIn, CategoryRulePatch } from "../shared/rules.js";
import { LedgerError, type Book, type LedgerPort, type Member } from "./ledger.js";
import { simplefinRoutes } from "./simplefin/routes.js";
import { actingVia } from "./acting.js";
import { recordActivity } from "./activity.js";
import { stagedIds, type LuPort } from "./lu.js";
import { coverKey, type CoverConfirmation } from "../shared/covers.js";
import { isDecimal, sameDecimal } from "../shared/decimal.js";
import type { ChangeView } from "../shared/attribution.js";
import type { SimplefinDeps } from "./simplefin/sync.js";

type Env = { Variables: { user: string } };

/** Whether `zone` is an IANA time zone this runtime knows. */
function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** What bank feeds need beyond the rest (simplefin/). */
export type SimplefinServices = Pick<
  SimplefinDeps,
  "store" | "sealer" | "policy" | "fetcher" | "clock" | "synced" | "staged"
>;

/** A refused request's body: what's wrong, and `code: "stale"` when it's an edit made against a
 * version that has moved on, so the PWA can say so ("changed since you opened it") rather than
 * the detail; other 409s (a name already taken, say) say their own. */
function errorBody(error: Error): { detail: string; code?: "stale" } {
  const stale =
    error instanceof StaleVersion ||
    (error instanceof LedgerError && error.code === "stale") ||
    ((error instanceof LoanProblem || error instanceof ReconcileProblem) && error.status === 409);
  return stale ? { detail: error.message, code: "stale" } : { detail: error.message };
}

/** An invoice fetch as the PWA sees it. */
const invoiceFetchView = (f: InvoiceFetch) => ({
  transaction_id: f.transaction_id,
  state: f.state,
  detail: f.detail,
});

export function createApi({
  db,
  ledgerFor,
  categorizers = [],
  simplefin,
  aiFor,
  shopsFor,
  system,
  lu,
}: {
  /** Lu, the in-app assistant: told what happened (for routines); optional. */
  lu?: LuPort;
  db: AppDb;
  ledgerFor: (userId: string) => LedgerPort;
  /** The ai service as the user (M16); without it, receipts are made unread. */
  aiFor?: (userId: string) => AiPort;
  /** The shops service as the user (Amazon orders); without it, no login notifications. */
  shopsFor?: (userId: string) => ShopsPort;
  /** The categorization chain, in order (see categorize/chain.ts). */
  categorizers?: Categorizer[];
  simplefin?: SimplefinServices;
  /** The system page's facts, and who may see them: admins' emails (lowercase). */
  system?: { facts: System; admins: Set<string> };
}) {
  const api = new Hono<Env>().basePath("/api/app/v1");
  const migrations = new MigrationStore(db.db);
  /** A book's imported history, for the AI's reference: only once its migration turned it on. */
  const referenceFor = (book: string) =>
    migrations.migration(book)?.state.reference ? seenFrom(migrations.history(book)) : undefined;

  api.get("/health", (c) => c.json({ status: "ok" }));
  // What every request came through, passed on to the ledger (attribution).
  api.use("*", (c, next) => actingVia(c.req.header("x-acting-via"), next));

  const caller = async (c: Context<Env>, next: Next) => {
    const user = c.req.header("x-user-id");
    if (!user) return c.json({ detail: "not logged in" }, 401);
    c.set("user", user);
    // Who they are, for the people they share books with (M13).
    const name = c.req.header("x-user-name");
    const email = c.req.header("x-user-email");
    if (name && email) {
      try {
        db.rememberProfile({
          user_id: user,
          name: decodeURIComponent(name),
          email: decodeURIComponent(email),
        });
      } catch {
        // a malformed header: nothing to remember
      }
    }
    return next();
  };
  api.use("/books", caller);
  api.use("/books/*", caller);
  api.use("/simplefin/*", caller);
  api.use("/invites/*", caller);
  api.use("/me", caller);
  api.use("/system", caller);
  api.use("/system/*", caller);
  api.use("/books/:book/*", recordActivity(db));

  // The system page (production readiness): admins only, named by email in the config and
  // confirmed. Anyone else is told there's nothing here.
  const isAdmin = (c: Context<Env>) => {
    if (!system || c.req.header("x-user-email-verified") !== "true") return false;
    try {
      const email = decodeURIComponent(c.req.header("x-user-email") ?? "").toLowerCase();
      return !!email && system.admins.has(email);
    } catch {
      return false;
    }
  };
  api.get("/system/access", (c) => c.json({ admin: isAdmin(c) }));
  api.get("/system", async (c) =>
    isAdmin(c) ? c.json(await system!.facts.info()) : c.json({ detail: "not found" }, 404)
  );
  api.post("/system/check", async (c) => {
    if (!isAdmin(c)) return c.json({ detail: "not found" }, 404);
    await system!.facts.check();
    return c.json(await system!.facts.info());
  });

  /** The caller's role in the book (owner, manage, write, read), or undefined if none. */
  const roleIn = async (user: string, book: string) =>
    (await ledgerFor(user).book(book))?.role ?? undefined;
  const RANKS = ["read", "write", "manage", "owner"];
  const atLeast = (role: string | undefined, need: string) =>
    role !== undefined && RANKS.indexOf(role) >= RANKS.indexOf(need);

  // Changing a book needs a member's write (M13); reading, any member's (each route checks).
  // Stars (accounts' and funds') are personal, so a reader may star too; members and invitations
  // check their own (leaving is anyone's; the rest, a manager's).
  api.use("/books/:book/*", async (c, next) => {
    if (c.req.method === "GET" || c.req.method === "HEAD") return next();
    if (/\/(stars|fund-stars|members|invites)(\/|$)/.test(c.req.path)) return next();
    const role = await roleIn(c.get("user"), c.req.param("book")!);
    if (!role) return c.json({ detail: "not found" }, 404);
    if (!atLeast(role, "write"))
      return c.json({ detail: "you can see this book, but not change it" }, 403);
    return next();
  });

  /** 404 unless the caller owns the book. */
  const owned = async (user: string, book: string) =>
    (await ledgerFor(user).book(book)) !== undefined;

  // Attribution (Lu's milestone): who changed something, and through what, with their names.

  const named = (changes: Omit<ChangeView, "name">[]): ChangeView[] => {
    const people = db.userProfiles([
      ...new Set(changes.flatMap((c) => (c.user_id ? [c.user_id] : []))),
    ]);
    return changes.map((c) => ({ ...c, name: (c.user_id && people.get(c.user_id)?.name) || null }));
  };

  /** Who changed a transaction (any directive), and through what, oldest first. */
  api.get("/books/:book/transactions/:id/history", async (c) => {
    const { book, id } = c.req.param();
    const ledger = ledgerFor(c.get("user"));
    if (!(await ledger.book(book))) return c.json({ detail: "not found" }, 404);
    const changes = await ledger.history(book, id);
    return c.json(
      named(
        changes.map((h, i) => ({
          op:
            h.op === "delete"
              ? ("deleted" as const)
              : i === 0
                ? ("added" as const)
                : ("changed" as const),
          at: h.at,
          user_id: h.user_id,
          via: h.via,
        }))
      )
    );
  });

  /** Who changed a rule, a schedule, a loan (`?kind=rule&item=<id>`), the book's settings
   * (`?kind=settings`) or an account's file formats (`?kind=profiles&item=<account>`). */
  api.get("/books/:book/activity", async (c) => {
    const book = c.req.param("book");
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    const kind = c.req.query("kind");
    if (!kind) return c.json({ detail: "say which kind" }, 422);
    return c.json(
      named(
        db.activity(book, kind, c.req.query("item") ?? null).map((a) => ({
          op: a.op as ChangeView["op"],
          at: a.created_at,
          user_id: a.user_id,
          via: a.via,
        }))
      )
    );
  });

  /** Forget what's the caller's alone (auth calls this when their account is deleted): their
   * bank connections here, and their AI keys and shop sign-ins in those services, as far as
   * they can be reached (a service that's down or not deployed holds nothing anyone can use:
   * what it seals was theirs alone). */
  api.delete("/me", async (c) => {
    const user = c.get("user");
    simplefin?.store.forgetUser(user);
    for (const [service, forget] of [
      ["ai", () => aiFor?.(user).forgetUser()],
      ["shops", () => shopsFor?.(user).forgetUser()],
      ["lu", () => lu?.forgetUser(user)],
    ] as const)
      await Promise.resolve(forget()).catch((error: unknown) =>
        console.error(`forgetting user ${user} in ${service} failed:`, error)
      );
    return c.body(null, 204);
  });

  // Work that outlasts a request (a receipt read, a brokerage read again): see below.
  const jobs = new Jobs();
  if (simplefin) simplefinRoutes(api, { ...simplefin, db, ledgerFor, categorizers }, owned, jobs);

  const isProfile = (p: unknown): p is CsvProfile => {
    const profile = p as CsvProfile | undefined;
    return (
      Array.isArray(profile?.columns) &&
      typeof profile.date?.column === "number" &&
      !!profile.amount
    );
  };

  /** An account's CSV profiles (its bank's file formats), oldest first; empty if none yet. */
  api.get("/books/:book/profiles/:account", async (c) => {
    const { book, account } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    return c.json(db.profiles(book, account));
  });

  /** Replace all of an account's CSV profiles with the ones given. */
  api.put("/books/:book/profiles/:account", async (c) => {
    const { book, account } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    const profiles = (await c.req.json()) as unknown;
    if (!Array.isArray(profiles) || !profiles.every(isProfile)) {
      return c.json({ detail: "send a list of CSV profiles" }, 422);
    }
    db.replaceProfiles(book, account, profiles);
    return c.json(db.profiles(book, account));
  });

  /** Add a CSV profile to an account's. */
  api.post("/books/:book/profiles/:account", async (c) => {
    const { book, account } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    const profile = (await c.req.json()) as unknown;
    if (!isProfile(profile)) return c.json({ detail: "that isn't a CSV profile" }, 422);
    db.addProfile(book, account, profile);
    return c.json(db.profiles(book, account), 201);
  });

  /** The caller's starred accounts in the book: what their home page shows. */
  api.get("/books/:book/stars", async (c) => {
    const { book } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    return c.json(db.stars(c.get("user"), book));
  });

  api.put("/books/:book/stars/:account", async (c) => {
    const { book, account } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    db.star(c.get("user"), book, account);
    return c.json(db.stars(c.get("user"), book));
  });

  api.delete("/books/:book/stars/:account", async (c) => {
    const { book, account } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    db.unstar(c.get("user"), book, account);
    return c.json(db.stars(c.get("user"), book));
  });

  /** The caller's starred funds in the book (budgets and goals alike): what home's Budgets and Goals cards show. */
  api.get("/books/:book/fund-stars", async (c) => {
    const { book } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    return c.json(db.fundStars(c.get("user"), book));
  });

  api.put("/books/:book/fund-stars/:fund", async (c) => {
    const { book, fund } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    db.starFund(c.get("user"), book, fund);
    return c.json(db.fundStars(c.get("user"), book));
  });

  api.delete("/books/:book/fund-stars/:fund", async (c) => {
    const { book, fund } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    db.unstarFund(c.get("user"), book, fund);
    return c.json(db.fundStars(c.get("user"), book));
  });

  /** Import a file: multipart form data with `account` and `file`. */
  api.post("/books/:book/imports", async (c) => {
    const { book } = c.req.param();
    const form = await c.req.parseBody();
    const account = form["account"];
    const file = form["file"];
    if (typeof account !== "string" || !(file instanceof File)) {
      return c.json({ detail: "send an account and a file" }, 422);
    }
    try {
      const ledger = ledgerFor(c.get("user"));
      const result = await importFile({
        db,
        ledger,
        book,
        account,
        filename: file.name,
        text: await file.text(),
        userId: c.get("user"),
        categorizers,
      });
      lu?.happened(book, "sync", stagedIds(result.rows));
      return c.json(await pairAfterImport({ db, ledger, book }, result), 201);
    } catch (error) {
      if (error instanceof ImportProblem) {
        return c.json(
          { detail: error.message, code: error.code },
          error.code === "no-such-book" ? 404 : 409
        );
      }
      throw error;
    }
  });

  /** Attach a file to a transaction (M16), the body the file itself (as the ledger takes it),
   * kept as images are kept: an iPhone's HEIC becomes a JPEG, one too big is made smaller. */
  api.post("/books/:book/transactions/:id/attachments", async (c) => {
    const { book, id } = c.req.param();
    const tooBig = () => c.json({ detail: "an attachment is at most 25 MB" }, 413);
    if (Number(c.req.header("content-length") ?? 0) > UPLOAD_LIMIT) return tooBig();
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.length > UPLOAD_LIMIT) return tooBig();
    const kept = await normalized({
      name: c.req.query("filename") || "attachment",
      type:
        (c.req.header("content-type") ?? "").split(";")[0]!.trim() || "application/octet-stream",
      bytes,
    });
    try {
      return c.json(await ledgerFor(c.get("user")).attach(book, id, kept), 201);
    } catch (error) {
      return c.json(...ledgerStatus(error));
    }
  });

  /** Attach invoice (HSA tracking): fetch the transaction's Amazon order's invoice and attach
   * it, in the background (202, the fetch as `GET …/invoice-fetches` says it). invoices.ts. */
  api.post("/books/:book/transactions/:id/invoice", async (c) => {
    const { book, id } = c.req.param();
    const user = c.get("user");
    let t: Transaction;
    try {
      t = await ledgerFor(user).transaction(book, id);
    } catch (error) {
      return c.json(...ledgerStatus(error));
    }
    const found = invoiceProblem(invoiceDeps, t.meta, t.attachments ?? 0);
    if ("problem" in found) return c.json({ detail: `No invoice to fetch: ${found.problem}` }, 409);
    startInvoiceFetch(invoiceDeps, book, id, user, found.orders);
    const fetch = db.invoiceFetches(book).find((f) => f.transaction_id === id);
    return c.json(fetch ? invoiceFetchView(fetch) : { transaction_id: id, state: "fetching" }, 202);
  });

  /** The book's invoice fetches: each transaction's still fetching, or failed with why. */
  api.get("/books/:book/invoice-fetches", async (c) => {
    const { book } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    return c.json(db.invoiceFetches(book).map(invoiceFetchView));
  });

  /** Read a receipt into a transaction (M16, its page's Read receipt): multipart, with `file` (a
   * new one, attached too) or `attachment` (the ID of one it holds), and `itemize` (yes/no; the
   * book's setting without). It's back in review after. */
  api.post("/books/:book/transactions/:id/receipt", async (c) => {
    const { book, id } = c.req.param();
    const form = await c.req.parseBody();
    const file = form["file"];
    const attachment = typeof form["attachment"] === "string" ? form["attachment"] : null;
    if (!(file instanceof File) && !attachment)
      return c.json({ detail: "send the receipt as `file`, or name an `attachment`" }, 422);
    const user = c.get("user");
    const ledger = ledgerFor(user);
    const given =
      file instanceof File
        ? { name: file.name, type: file.type, bytes: new Uint8Array(await file.arrayBuffer()) }
        : null;
    return readNowOrLater(c, book, 200, async (onStep) =>
      readReceipt({
        ledger,
        ai: aiFor?.(user),
        db,
        categorizers,
        reference: referenceFor(book),
        book,
        transaction: id,
        itemize: typeof form["itemize"] === "string" ? form["itemize"] === "yes" : null,
        ...(given
          ? { file: given }
          : { file: await ledger.attachmentFile(book, attachment!), attached: true }),
        today: bookToday(db, book),
        onStep,
      })
    );
  });

  // Reading a receipt takes a minute or more of AI calls, longer than a proxy in front may wait
  // for a request: with `Prefer: respond-async`, it runs as a job (jobs.ts) and the caller asks
  // after it. Without, the request waits, as it always did (scripts, the API suite).
  const failureOf = (error: unknown): Failure =>
    error instanceof ReceiptProblem || error instanceof LedgerError || error instanceof LoanProblem
      ? { status: error.status, detail: error.message }
      : error instanceof ReceiptFailed
        ? { status: 502, detail: error.message }
        : {
            status: 500,
            detail: `something went wrong on the server while reading it (${(error as Error).message})`,
          };
  /** Answer with what `work` makes (201 or 200), or start it as a job and answer 202. */
  const readNowOrLater = async (
    c: Context<Env>,
    book: string,
    status: 200 | 201,
    work: (onStep: (step: ReceiptStep) => void) => Promise<unknown>
  ) => {
    if (wantsAsync(c.req.header("prefer"))) {
      const id = jobs.start(book, c.get("user"), work, failureOf);
      c.header("location", `/api/app/v1/books/${book}/jobs/${id}`);
      return c.json({ id, state: "running", step: null }, 202);
    }
    try {
      return c.json(await work(() => {}), status);
    } catch (error) {
      if (error instanceof ReceiptProblem) return c.json(errorBody(error), error.status);
      if (error instanceof LoanProblem) return c.json(errorBody(error), error.status);
      return c.json(...ledgerStatus(error));
    }
  };

  /** A job started with `Prefer: respond-async` (a receipt being read): running (with its
   * step), done (with what it made), or failed (with why). Only its starter sees it. */
  api.get("/books/:book/jobs/:id", (c) => {
    const { book, id } = c.req.param();
    const job = jobs.get(id, book, c.get("user"));
    if (!job)
      return c.json(
        {
          detail:
            "the server has no record of that work (it may have restarted): it may have finished before that, so look before trying again",
        },
        404
      );
    return c.json(job);
  });

  // The receipt queue (receipt-queue.ts): every batch sent is kept until it's made, and a batch
  // a restart cut off carries on.
  const receiptQueue = new ReceiptQueue({
    db,
    readingFor: (user, book) => ({
      ledger: ledgerFor(user),
      ai: aiFor?.(user),
      db,
      categorizers,
      reference: referenceFor(book),
      book,
      today: bookToday(db, book),
    }),
    onDone: (batch, made) =>
      lu?.happened(
        batch.book_id,
        "receipt",
        made.transactions.map((t) => t.transaction_id)
      ),
    describe: (error) => failureOf(error).detail,
  });
  receiptQueue.resume();
  const invoiceDeps = { db, ledgerFor, shopsFor };
  resumeInvoiceFetches(invoiceDeps);

  /** A batch's outcome as an answer: what it made, or why it stopped (it waits in its sender's
   * bell to be tried again). */
  const batchAnswer = async (c: Context<Env>, done: Promise<unknown>, id: string) => {
    try {
      return c.json(await done, 201);
    } catch (error) {
      if (error instanceof ReceiptFailed)
        return c.json({ detail: error.message, batch: id, code: "receipt-failed" }, 502);
      if (error instanceof ReceiptProblem) return c.json(errorBody(error), error.status);
      return c.json(...ledgerStatus(error));
    }
  };

  /** Capture receipts (M16; a batch, 2026-12-18): multipart, with `file` once for each file, in
   * the order the person added them, `prompt` (what they said about the batch, for the
   * categorizer) and `account` (the page's, where it was captured). The files are checked first
   * (a problem is said at once); then the batch is queued (receipt-queue.ts) and read, a file at
   * a time, by the ai service if the book has it set up, each receipt staged unconfirmed with its
   * files attached; or each file made as it is otherwise. In the background (`Prefer:
   * respond-async`), 202 at once; otherwise it waits for what was made. A batch that fails waits
   * in its sender's bell to be tried again. */
  api.post("/books/:book/receipts", async (c) => {
    const { book } = c.req.param();
    const form = await c.req.parseBody({ all: true });
    const sent = [form["file"]].flat().filter((f): f is File => f instanceof File);
    if (!sent.length) return c.json({ detail: "send each receipt as `file`" }, 422);
    const text = (key: string) => {
      const value = [form[key]].flat()[0];
      return typeof value === "string" && value.trim() ? value.trim() : null;
    };
    let files;
    try {
      files = await receiptFiles(
        await Promise.all(
          sent.map(async (f) => ({
            name: f.name,
            type: f.type,
            bytes: new Uint8Array(await f.arrayBuffer()),
          }))
        )
      );
    } catch (error) {
      if (error instanceof ReceiptProblem) return c.json(errorBody(error), error.status);
      throw error;
    }
    const { id, done } = receiptQueue.add(
      book,
      c.get("user"),
      files,
      text("prompt"),
      text("account")
    );
    if (wantsAsync(c.req.header("prefer"))) {
      done.catch(() => {}); // it waits in the bell
      return c.json({ id, state: "queued" }, 202);
    }
    return batchAnswer(c, done, id);
  });

  /** Try a failed batch of the caller's again, from where it stopped (its notification's Try
   * again): in the background (`Prefer: respond-async`), 202 at once; otherwise what it made. */
  api.post("/books/:book/receipts/batches/:id/retry", async (c) => {
    const { book, id } = c.req.param();
    const done = receiptQueue.retry(id, book, c.get("user"));
    if (!done) return c.json({ detail: "there's no failed batch of yours by that ID" }, 404);
    if (wantsAsync(c.req.header("prefer"))) {
      done.catch(() => {});
      return c.json({ id, state: "queued" }, 202);
    }
    return batchAnswer(c, done, id);
  });

  /** Give up on a failed batch of the caller's: its files go, and nothing is made from them. */
  api.delete("/books/:book/receipts/batches/:id", (c) => {
    const { book, id } = c.req.param();
    if (!receiptQueue.discard(id, book, c.get("user")))
      return c.json({ detail: "there's no failed batch of yours by that ID" }, 404);
    return c.body(null, 204);
  });

  // Reports (M12): datasets from the ledger's postings, ready to draw. `on` is the caller's
  // today (the book's, if not given).

  const reportOn = (c: Context, book: string) => {
    const on = c.req.query("on");
    return on && /^\d{4}-\d{2}-\d{2}$/.test(on) ? on : bookToday(db, book);
  };
  const count = (value: string | undefined, low: number, high: number, fallback: number) => {
    const n = Number(value ?? fallback);
    return Number.isInteger(n) && n >= low && n <= high ? n : fallback;
  };
  const report =
    (run: (c: Context, book: string, ledger: LedgerPort) => Promise<unknown>) =>
    async (c: Context) => {
      const { book } = c.req.param() as { book: string };
      if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
      try {
        return c.json(await run(c, book, ledgerFor(c.get("user"))));
      } catch (error) {
        if (error instanceof ReportProblem) return c.json(errorBody(error), error.status);
        throw error;
      }
    };

  /** This month's spending by day, against the budget and a simulated month. */
  api.get(
    "/books/:book/reports/spending",
    report((c, book, ledger) => spendingReport(ledger, book, reportOn(c, book)))
  );
  // Cash flow, breakdowns and the largest take `tag` (repeated): only the splits with every one
  // (M17).
  const tagsOf = (c: Context) => c.req.queries("tag") ?? [];
  // The books as cash flow, unless `lens=actual` asks for them as booked.
  const lensOf = (c: Context): Lens => (c.req.query("lens") === "actual" ? "actual" : "cashflow");
  // What goals paid for counts, unless `goals=without` leaves it out.
  const noGoalsOf = (c: Context) => c.req.query("goals") === "without";
  /** What came into and went out of the cashflow accounts in each of the last `months` (6)
   * months (shared/cashflow.ts). */
  api.get(
    "/books/:book/reports/cash-flow",
    report((c, book, ledger) =>
      cashFlowReport(
        ledger,
        book,
        reportOn(c, book),
        count(c.req.query("months"), 1, 24, 6),
        tagsOf(c)
      )
    )
  );
  /** The largest categories: `side` expenses or income, `depth`, `slices`, `from` (YYYY-MM, or
   * `start` for the first posting's; by default the six months through `through`) through
   * `through` (YYYY-MM, this month by default, and stopping at today), each its monthly average
   * or (`total=true`) summed, or the accounts just under `of`; with each month's amounts
   * (`byMonth`). `exclude` (accounts, each with what's under it) and `exclude_transaction`
   * (repeated) leave some out, the rest broken down without them; `level` is every account at
   * this level in its months, left out or not. */
  // A breakdown's months: YYYY-MM, or for `from`, "start".
  const monthOf = (c: Context, name: "from" | "through") => {
    const value = c.req.query(name);
    if (value === undefined || value === "") return undefined;
    if (name === "from" && value === "start") return value;
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value))
      throw new ReportProblem(422, `${name} must be a month, YYYY-MM`);
    return value;
  };
  api.get(
    "/books/:book/reports/breakdown",
    report((c, book, ledger) => {
      const month = (name: "from" | "through") => monthOf(c, name);
      return breakdownReport(ledger, book, reportOn(c, book), {
        side:
          (["income", "funds"] as const).find((side) => side === c.req.query("side")) ?? "expenses",
        of: c.req.query("of") || undefined,
        depth: count(c.req.query("depth"), 1, 4, 1),
        // As many as asked (Other's paging), up to a level's every account.
        slices: count(c.req.query("slices"), 2, 10_000, 6),
        from: month("from"),
        through: month("through"),
        total: c.req.query("total") === "true",
        tags: tagsOf(c),
        lens: lensOf(c),
        noGoals: noGoalsOf(c),
        exclude: c.req.queries("exclude") ?? [],
        excludeTransactions: c.req.queries("exclude_transaction") ?? [],
      });
    })
  );
  /** The splits a Cash flow breakdown counts (`side` income for In, else Out), under `of` if
   * given, in its months (`from`, `through`), newest first: its transactions window. */
  api.get(
    "/books/:book/reports/breakdown/splits",
    report((c, book, ledger) =>
      cashFlowSplits(ledger, book, reportOn(c, book), {
        side: c.req.query("side") === "income" ? "income" : "expenses",
        of: c.req.query("of") || undefined,
        from: monthOf(c, "from"),
        through: monthOf(c, "through"),
        tags: tagsOf(c),
        noGoals: noGoalsOf(c),
      })
    )
  );
  /** This month's largest expenses (under Cash flow, the largest out); with tags, the largest of
   * all time. */
  api.get(
    "/books/:book/reports/largest",
    report((c, book, ledger) =>
      largestReport(
        ledger,
        book,
        reportOn(c, book),
        count(c.req.query("limit"), 1, 50, 8),
        tagsOf(c),
        lensOf(c),
        noGoalsOf(c)
      )
    )
  );
  /** Assets, liabilities and net worth at each of the last `months` (24) month ends. */
  api.get(
    "/books/:book/reports/net-worth",
    report((c, book, ledger) =>
      netWorthReport(ledger, book, reportOn(c, book), count(c.req.query("months"), 2, 120, 24))
    )
  );
  /** What an expense or income account's week, month and year typically come to. */
  api.get(
    "/books/:book/reports/typical",
    report((c, book, ledger) =>
      typicalReport(
        ledger,
        book,
        reportOn(c, book),
        c.req.query("account") ?? "",
        db.settings(book)?.week_start ?? 1
      )
    )
  );

  /** Transfers paired in review, each with the two transactions it was made of. */
  api.get("/books/:book/transfers", async (c) => {
    const { book } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    return c.json(pairedTransfers(db, book));
  });

  /** Reject a paired transfer: the two it was made of come back in its place. */
  api.post("/books/:book/transfers/:transaction/reject", async (c) => {
    const { book, transaction } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    try {
      const restored = await rejectTransfer({
        db,
        ledger: ledgerFor(c.get("user")),
        book,
        transactionId: transaction,
      });
      return c.json({ restored });
    } catch (error) {
      if (error instanceof TransferProblem) return c.json(errorBody(error), error.status);
      throw error;
    }
  });

  /** Rows whose match is up for review, with their candidates and who holds them. */
  api.get("/books/:book/matches", async (c) => {
    const { book } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    return c.json(await proposedMatches(db, ledgerFor(c.get("user")), book));
  });

  const matchError = (error: unknown) => {
    if (!(error instanceof MatchProblem)) throw error;
    const status = { "not-found": 404, "not-proposed": 409, "not-a-candidate": 422 } as const;
    return [{ detail: error.message, code: error.code }, status[error.code]] as const;
  };

  /** Set a row's transaction: `{transaction}`, one of its candidates (swapping if another row
   * holds it), or null for a new one ("not a match"). */
  api.post("/books/:book/imports/:batch/rows/:line/assign", async (c) => {
    const { book, batch, line } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    const body = (await c.req.json().catch(() => ({}))) as { transaction?: unknown };
    if (body.transaction !== null && typeof body.transaction !== "string")
      return c.json({ detail: "send a transaction ID, or null for a new one" }, 422);
    try {
      await assignRow({
        db,
        ledger: ledgerFor(c.get("user")),
        book,
        row: { batch, line: Number(line) },
        to: body.transaction,
      });
      return c.json(await proposedMatches(db, ledgerFor(c.get("user")), book));
    } catch (error) {
      return c.json(...matchError(error));
    }
  });

  /** Confirm a row's match: its transaction is final, and it leaves review. */
  api.post("/books/:book/imports/:batch/rows/:line/confirm", async (c) => {
    const { book, batch, line } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    try {
      await confirmRow(db, ledgerFor(c.get("user")), book, { batch, line: Number(line) });
      return c.json(await proposedMatches(db, ledgerFor(c.get("user")), book));
    } catch (error) {
      return c.json(...matchError(error));
    }
  });

  /** Select mode's bulk edits: the selection, with the versions read, and what to do to it
   * (`shared/bulk.ts`), in one write. */
  api.post("/books/:book/transactions/bulk", async (c) => {
    const { book } = c.req.param();
    const user = c.get("user");
    if (!(await owned(user, book))) return c.json({ detail: "not found" }, 404);
    const edit = bulkEditFrom(await c.req.json().catch(() => null));
    if (typeof edit === "string") return c.json({ detail: edit }, 422);
    try {
      return c.json(await bulkEdit(db, ledgerFor(user), book, edit));
    } catch (error) {
      if (error instanceof BulkProblem)
        return c.json(
          error.status === 409
            ? { detail: error.message, code: "stale" }
            : { detail: error.message },
          error.status
        );
      if (error instanceof LedgerError && [404, 409, 422].includes(error.status))
        return c.json(errorBody(error), error.status as 404 | 409 | 422);
      throw error;
    }
  });

  // Categorization: rules, proposals, suggesting, acceptance

  /** The chain with the book's AI at the end, when it's set up: with the reference, if the
   * book's migration turned it on. `error` says why the AI couldn't answer, if it couldn't. */
  const chainFor = async (user: string, book: string, currency: string) => {
    const ai = aiFor?.(user);
    const settings = ai ? await ai.settings(book) : null;
    let error: string | null = null;
    let cost: AiCost | null = null;
    const said = { error: () => error, cost: () => cost };
    if (!ai || !settings?.ready) return { categorizers, ai: false, ...said };
    return {
      categorizers: [
        ...categorizers,
        aiCategorizer(ai, book, {
          currency,
          opens: !!settings.create_accounts,
          onFailure: (reason) => (error = reason),
          onCost: (spent) => (cost = addCost(cost ?? NO_COST, spent)),
          imported: referenceFor(book),
        }),
      ],
      ai: true,
      ...said,
    };
  };

  /** The book, for categorizer requests (404 unless the caller owns it). */
  const bookOf = async (user: string, book: string) => {
    const found = await ledgerFor(user).book(book);
    return found && { id: found.id, name: found.name };
  };

  /** A rule's fund named as the fund is, and the book's active funds to check it against (none
   * when the rule names no fund). */
  const ruleFund = async (ledger: LedgerPort, book: string, fund: string | null | undefined) => {
    if (!fund?.trim()) return { fund: null, funds: undefined };
    const funds = (await ledger.funds(book)).funds.filter((f) => !f.archived).map((f) => f.name);
    const wanted = fund.trim().toLowerCase();
    return { fund: funds.find((f) => f.toLowerCase() === wanted) ?? fund.trim(), funds };
  };

  api.get("/books/:book/rules", async (c) => {
    const { book } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    return c.json(db.rules(book));
  });

  /** Create a rule. Says how many unconfirmed transactions it covers, to offer re-applying. */
  api.post("/books/:book/rules", async (c) => {
    const { book } = c.req.param();
    const info = await bookOf(c.get("user"), book);
    if (!info) return c.json({ detail: "not found" }, 404);
    const ledger = ledgerFor(c.get("user"));
    const input = (await c.req.json().catch(() => null)) as CategoryRuleIn | null;
    const { fund, funds } = await ruleFund(ledger, book, input?.fund);
    const problem = ruleProblem(input && { ...input, fund }, await ledger.accounts(book), funds);
    if (problem) return c.json({ detail: problem }, 422);
    const id = db.addRule(book, {
      ...input!,
      name: input!.name.trim(),
      payee: input!.payee || null,
      fund,
    });
    const rule = db.rule(book, id)!;
    const covers = (await coveredBy({ db, ledger, book: info }, rule)).length;
    return c.json({ ...rule, covers }, 201);
  });

  api.get("/books/:book/rules/:id", async (c) => {
    const { book, id } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    const rule = db.rule(book, id);
    return rule ? c.json(rule) : c.json({ detail: "not found" }, 404);
  });

  /** Change a rule (only the fields sent), against `updated_at`. Says how many unconfirmed
   * transactions it now covers, to offer re-applying. */
  api.patch("/books/:book/rules/:id", async (c) => {
    const { book, id } = c.req.param();
    const info = await bookOf(c.get("user"), book);
    if (!info) return c.json({ detail: "not found" }, 404);
    const current = db.rule(book, id);
    if (!current) return c.json({ detail: "not found" }, 404);
    const ledger = ledgerFor(c.get("user"));
    const patch = (await c.req.json().catch(() => null)) as CategoryRulePatch | null;
    if (!patch?.updated_at) return c.json({ detail: "send the updated_at you read" }, 422);
    const { updated_at, ...changes } = patch;
    const merged = { ...current, ...changes };
    // A fund it named already may have been archived since: that's kept, not refused.
    const kept = "fund" in changes ? undefined : current.fund;
    const { fund, funds } = await ruleFund(ledger, book, merged.fund);
    const problem = ruleProblem(
      { ...merged, fund },
      await ledger.accounts(book),
      kept ? undefined : funds
    );
    if (problem) return c.json({ detail: problem }, 422);
    try {
      db.updateRule(book, id, updated_at, {
        name: merged.name.trim(),
        conditions: merged.conditions,
        account: merged.account,
        payee: merged.payee || null,
        fund,
        auto_confirm: merged.auto_confirm,
      });
    } catch (error) {
      if (error instanceof StaleVersion) return c.json(errorBody(error), 409);
      throw error;
    }
    const rule = db.rule(book, id)!;
    const covers = (await coveredBy({ db, ledger, book: info }, rule)).length;
    return c.json({ ...rule, covers });
  });

  api.delete("/books/:book/rules/:id", async (c) => {
    const { book, id } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    if (!db.rule(book, id)) return c.json({ detail: "not found" }, 404);
    try {
      db.deleteRule(book, id, c.req.query("updated_at") ?? "");
    } catch (error) {
      if (error instanceof StaleVersion) return c.json(errorBody(error), 409);
      throw error;
    }
    return c.body(null, 204);
  });

  /** Re-apply a rule to the unconfirmed transactions it covers that haven't been touched. */
  api.post("/books/:book/rules/:id/apply", async (c) => {
    const { book, id } = c.req.param();
    const info = await bookOf(c.get("user"), book);
    const rule = info && db.rule(book, id);
    if (!info || !rule) return c.json({ detail: "not found" }, 404);
    const applied = await applyRule({ db, ledger: ledgerFor(c.get("user")), book: info }, rule);
    return c.json({ applied });
  });

  /** Proposals for transactions still waiting: transaction ID to what was proposed. */
  api.get("/books/:book/proposals", async (c) => {
    const { book } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    return c.json(
      Object.fromEntries(
        db.openProposals(book).map((p) => [p.transaction_id, db.proposalOf(p.transaction_id)])
      )
    );
  });

  /** Record whether a confirmed transaction kept its proposal (the PWA calls this on confirm). */
  api.post("/books/:book/proposals/:transaction/settle", async (c) => {
    const { book, transaction } = c.req.param();
    const info = await bookOf(c.get("user"), book);
    if (!info) return c.json({ detail: "not found" }, 404);
    const settled = await settle({
      db,
      ledger: ledgerFor(c.get("user")),
      book: info,
      categorizers,
      transaction,
    });
    return settled
      ? c.json({ accepted: settled.accepted, payee_accepted: settled.payee_accepted })
      : c.json({ detail: "no proposal" }, 404);
  });

  /** "Suggest categories" for unconfirmed transactions not yet categorized (`?account=`: only
   * those from that account and its subaccounts). A selection's (`{transactions: [ids]}`, Select
   * mode's bulk action) is asked of the book's AI too, when it's set up: `ai` says whether it
   * was, and `ai_error` why it couldn't answer, if it couldn't. */
  api.post("/books/:book/suggest", async (c) => {
    const { book } = c.req.param();
    const user = c.get("user");
    const ledger = ledgerFor(user);
    const info = await ledger.book(book);
    if (!info) return c.json({ detail: "not found" }, 404);
    const body = (await c.req.json().catch(() => ({}))) as { transactions?: unknown };
    const ids = Array.isArray(body.transactions)
      ? body.transactions.filter((t): t is string => typeof t === "string")
      : undefined;
    const chain = ids
      ? await chainFor(user, book, info.currency ?? "USD")
      : { categorizers, ai: false, error: () => null, cost: () => null };
    const suggested = await suggestUnconfirmed({
      db,
      ledger,
      book: { id: info.id, name: info.name },
      categorizers: chain.categorizers,
      account: c.req.query("account") || undefined,
      ...(ids ? { ids } : {}),
    });
    return c.json({
      suggested,
      ai: chain.ai,
      ai_error: chain.error(),
      // What the AI's part cost (none asked of it: 0); null if it wasn't asked, or a model's
      // prices aren't known.
      ai_cost: !chain.ai ? null : (chain.cost() ?? { usd: 0 }).usd,
    });
  });

  /** The categorizers, in chain order, with how often their proposals were accepted. */
  api.get("/books/:book/categorizers", async (c) => {
    const { book } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    const stats = new Map(db.acceptance(book).map((s) => [s.categorizer, s]));
    return c.json(
      categorizers.map((cat) => ({
        name: cat.name,
        settled: stats.get(cat.name)?.settled ?? 0,
        accepted: stats.get(cat.name)?.accepted ?? 0,
      }))
    );
  });

  // Books: the ledger's, with what `app` keeps about each (its time zone). Creating one sets
  // its time zone too, and deleting one forgets everything kept here about it.

  const withSettings = (book: Book) => ({ ...book, time_zone: db.timeZone(book.id) ?? null });
  const ledgerStatus = (error: unknown) => {
    if (error instanceof LedgerError && [403, 404, 409, 422].includes(error.status))
      return [errorBody(error), error.status as 403 | 404 | 409 | 422] as const;
    throw error;
  };

  api.get("/books", async (c) => {
    const books = await ledgerFor(c.get("user")).listBooks();
    return c.json(books.map(withSettings));
  });

  api.post("/books", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      name?: unknown;
      time_zone?: unknown;
      text?: unknown;
    };
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) return c.json({ detail: "name the book" }, 422);
    if (typeof body.time_zone !== "string" || !isTimeZone(body.time_zone))
      return c.json({ detail: "send a time zone, like America/Chicago" }, 422);
    if (body.text !== undefined && body.text !== null && typeof body.text !== "string")
      return c.json({ detail: "text is Beancount, as a string" }, 422);
    try {
      const book = await ledgerFor(c.get("user")).createBook(name, body.text ?? undefined);
      db.setTimeZone(book.id, body.time_zone, c.get("user"));
      return c.json(withSettings(book), 201);
    } catch (error) {
      return c.json(...ledgerStatus(error));
    }
  });

  api.delete("/books/:book", async (c) => {
    const { book } = c.req.param();
    const updatedAt = c.req.query("updated_at");
    if (!updatedAt) return c.json({ detail: "send the updated_at you read" }, 422);
    try {
      await ledgerFor(c.get("user")).deleteBook(book, updatedAt);
    } catch (error) {
      return c.json(...ledgerStatus(error));
    }
    db.forgetBook(book);
    await aiFor?.(c.get("user")).forgetBook(book);
    await lu?.forgetBook(c.get("user"), book).catch(() => {
      // Lu isn't deployed, or is down: what it kept of the book is no one's to reach.
    });
    return c.body(null, 204);
  });

  // The chart of accounts (M10): renaming, archiving and deleting go through here, so what
  // `app` keeps by account name follows the ledger (the ledger first, then `app`, in one
  // transaction, as for deleting books).

  const accountChange = async (
    c: Context<Env>,
    change: (ledger: LedgerPort, book: string, account: string) => Promise<Response>
  ) => {
    const { book } = c.req.param() as { book: string };
    const account = c.req.param("account")!;
    try {
      return await change(ledgerFor(c.get("user")), book, account);
    } catch (error) {
      return c.json(...ledgerStatus(error));
    }
  };

  api.post("/books/:book/accounts/:account/rename", (c) =>
    accountChange(c, async (ledger, book, account) => {
      const { to, updated_at } = (await c.req.json().catch(() => ({}))) as {
        to?: unknown;
        updated_at?: unknown;
      };
      if (typeof to !== "string") return c.json({ detail: "send the new name as `to`" }, 422);
      const renamed = await ledger.renameAccount(
        book,
        account,
        to,
        typeof updated_at === "string" ? updated_at : undefined
      );
      db.renameAccount(book, account, to);
      return c.json(renamed);
    })
  );

  // Notifications (Funds B): what needs attention in the book, for those who can fix it (write),
  // but what the caller dismissed.
  const queueFor = async (user: string, book: string) => {
    const dismissed = db.dismissed(user, book);
    const ledger = ledgerFor(user);
    const listing = ledger.funds(book); // once, for both
    const [found, covers, shops] = await Promise.all([
      notifications(ledger, book, undefined, listing),
      bookCovers(ledger, db, book, db.coversStart(), listing),
      shopsFor ? shopNotifications(shopsFor(user), book) : [],
    ]);
    const queue = [
      ...found,
      ...coversNotification(book, covers),
      ...shops,
      ...(simplefin ? bankNotifications(simplefin.store, book, user) : []),
      ...receiptNotifications(db.failedReceipts(book, user)),
    ];
    return queue.filter((n) => !dismissed.has(n.id)).sort((a, b) => a.added.localeCompare(b.added));
  };

  api.get("/books/:book/notifications", async (c) => {
    const { book } = c.req.param();
    try {
      const role = await roleIn(c.get("user"), book);
      if (!role) return c.json({ detail: "not found" }, 404);
      if (!atLeast(role, "write")) return c.json([]);
      return c.json(await queueFor(c.get("user"), book));
    } catch (error) {
      return c.json(...ledgerStatus(error));
    }
  });

  /** Dismiss one for the caller (those that can be): the queue as it is now. */
  api.put("/books/:book/notifications/:id/dismissed", async (c) => {
    const { book, id } = c.req.param();
    const user = c.get("user");
    try {
      const role = await roleIn(user, book);
      if (!role || !atLeast(role, "write")) return c.json({ detail: "not found" }, 404);
      const found = (await queueFor(user, book)).find((n) => n.id === id);
      if (!found) return c.json({ detail: "there's no such notification" }, 404);
      if (!found.dismissable)
        return c.json({ detail: "this one goes once it's fixed: it can't be dismissed" }, 409);
      db.dismiss(user, book, id);
      return c.json(await queueFor(user, book));
    } catch (error) {
      return c.json(...ledgerStatus(error));
    }
  });

  /** The book's covers, oldest first, with which wait to be confirmed (`?since=` a day). */
  api.get("/books/:book/covers", async (c) => {
    const { book } = c.req.param();
    const user = c.get("user");
    try {
      if (!(await roleIn(user, book))) return c.json({ detail: "not found" }, 404);
      return c.json(await bookCovers(ledgerFor(user), db, book, c.req.query("since")));
    } catch (error) {
      return c.json(...ledgerStatus(error));
    }
  });

  /** Confirm covers, for the book: Unallocated's is right. Each says the amount it read, and
   * one that's changed since is refused (all of them, or none). */
  api.put("/books/:book/covers/confirmed", async (c) => {
    const { book } = c.req.param();
    const user = c.get("user");
    const body = (await c.req.json().catch(() => null)) as { covers?: unknown } | null;
    const asked = Array.isArray(body?.covers) ? (body.covers as CoverConfirmation[]) : [];
    if (
      !asked.length ||
      !asked.every(
        (a) =>
          typeof a?.fund === "string" &&
          typeof a.date === "string" &&
          typeof a.amount === "string" &&
          isDecimal(a.amount)
      )
    )
      return c.json({ detail: "send `covers`: each one's fund, date and unallocated amount" }, 422);
    try {
      const covers = new Map(
        (await bookCovers(ledgerFor(user), db, book)).map((x) => [coverKey(x), x])
      );
      for (const a of asked) {
        const found = covers.get(coverKey(a));
        if (!found || !sameDecimal(found.unallocated.number, a.amount))
          return c.json(
            { detail: `${a.fund}'s cover on ${a.date} has changed: look at it again` },
            409
          );
      }
      db.confirmCovers(user, book, asked);
      return c.json(await bookCovers(ledgerFor(user), db, book));
    } catch (error) {
      return c.json(...ledgerStatus(error));
    }
  });

  // Funds (Funds A): the PWA reads and changes them at the ledger, but for renaming, which goes
  // through here so rules and schedules follow (the ledger first, then `app`, as accounts do).
  api.post("/books/:book/funds/:fund/rename", async (c) => {
    const { book, fund } = c.req.param();
    const { to, updated_at } = (await c.req.json().catch(() => ({}))) as {
      to?: unknown;
      updated_at?: unknown;
    };
    if (typeof to !== "string" || typeof updated_at !== "string")
      return c.json({ detail: "send the new name as `to`, and the updated_at you read" }, 422);
    try {
      const ledger = ledgerFor(c.get("user"));
      const wanted = fund.toLowerCase();
      const old = (await ledger.funds(book)).funds.find(
        (f) => f.name.toLowerCase() === wanted
      )?.name;
      const renamed = await ledger.renameFund(book, fund, to, updated_at);
      db.renameFund(book, old ?? fund, renamed.name);
      return c.json(renamed);
    } catch (error) {
      return c.json(...ledgerStatus(error));
    }
  });

  /** Delete a fund and every mention of it: in the ledger, then the rules, schedules and stars
   * that name it here. */
  api.delete("/books/:book/funds/:fund", async (c) => {
    const { book, fund } = c.req.param();
    const updated_at = c.req.query("updated_at");
    if (!updated_at) return c.json({ detail: "send the updated_at you read" }, 422);
    try {
      const ledger = ledgerFor(c.get("user"));
      const wanted = fund.toLowerCase();
      const name = (await ledger.funds(book)).funds.find(
        (f) => f.name.toLowerCase() === wanted
      )?.name;
      await ledger.deleteFund(book, fund, updated_at);
      db.forgetFund(book, name ?? fund);
      return c.json({ deleted: name ?? fund });
    } catch (error) {
      return c.json(...ledgerStatus(error));
    }
  });

  api.post("/books/:book/accounts/:account/archive", (c) =>
    accountChange(c, async (ledger, book, account) => {
      const body = (await c.req.json().catch(() => ({}))) as {
        date?: string;
        transfer_to?: string;
        updated_at?: string;
      };
      const closed = await ledger.archiveAccount(book, account, body);
      db.unlinkAccounts(book, [account, ...closed]); // an archived account's bank feed stops
      return c.json(closed);
    })
  );

  api.post("/books/:book/accounts/:account/unarchive", (c) =>
    accountChange(c, async (ledger, book, account) =>
      c.json(await ledger.unarchiveAccount(book, account))
    )
  );

  api.delete("/books/:book/accounts/:account", (c) =>
    accountChange(c, async (ledger, book, account) => {
      const substitute = c.req.query("substitute") || undefined;
      const deleted = await ledger.deleteAccount(
        book,
        account,
        substitute,
        c.req.query("updated_at") || undefined
      );
      db.mergeAccounts(book, deleted, substitute ?? null);
      return c.json(deleted);
    })
  );

  /** Deleting an account with its transactions: first what it would do (what goes, and every
   * other account those transactions touch), then doing it, and forgetting what `app` kept
   * about them. */
  api.get("/books/:book/accounts/:account/purge", (c) =>
    accountChange(c, async (ledger, book, account) =>
      c.json(await ledger.purgePreview(book, account))
    )
  );
  api.post("/books/:book/accounts/:account/purge", (c) =>
    accountChange(c, async (ledger, book, account) => {
      const body = (await c.req.json().catch(() => ({}))) as { updated_at?: string };
      const purged = await ledger.purgeAccount(book, account, body.updated_at);
      db.purgeAccounts(book, purged.accounts, purged.transactions);
      return c.json(purged);
    })
  );

  // Reconciliation (M14): the Reconcile screen's view (with what starts ticked and any draft),
  // saving it for later, and finishing. History and undo are the ledger's own.

  const reconcileDeps = (c: Context<Env>, book: string) => ({
    db,
    ledger: ledgerFor(c.get("user")),
    store: simplefin?.store,
    book,
  });
  const reconcileError = (c: Context<Env>, error: unknown) => {
    if (error instanceof ReconcileProblem) return c.json(errorBody(error), error.status);
    return c.json(...ledgerStatus(error));
  };

  api.get("/books/:book/reconcile/:account", async (c) => {
    const { book, account } = c.req.param();
    const through = c.req.query("through");
    try {
      return c.json(
        await reconcileView(
          reconcileDeps(c, book),
          account,
          through && /^\d{4}-\d{2}-\d{2}$/.test(through) ? through : undefined
        )
      );
    } catch (error) {
      return reconcileError(c, error);
    }
  });

  /** Save for later: `{statement_date, balance, ticked, updated_at}` (the draft's version read;
   * null when there wasn't one). */
  api.put("/books/:book/reconcile/:account/draft", async (c) => {
    const { book, account } = c.req.param();
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const text = (v: unknown) => (typeof v === "string" && v ? v : null);
    if (!Array.isArray(body.ticked) || !body.ticked.every((t) => typeof t === "string"))
      return c.json({ detail: "send what's ticked, as transaction IDs" }, 422);
    try {
      return c.json(
        saveDraft(
          db,
          book,
          c.get("user"),
          {
            account,
            statement_date: text(body.statement_date),
            balance: text(body.balance),
            ticked: body.ticked as string[],
          },
          text(body.updated_at)
        )
      );
    } catch (error) {
      return reconcileError(c, error);
    }
  });

  api.delete("/books/:book/reconcile/:account/draft", (c) => {
    const { book, account } = c.req.param();
    db.discardDraft(book, account);
    return c.body(null, 204);
  });

  /** Finish: `{statement_date, balance, transactions}`; refused (422) unless it balances. */
  api.post("/books/:book/reconcile/:account", async (c) => {
    const { book, account } = c.req.param();
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    if (
      typeof body.statement_date !== "string" ||
      typeof body.balance !== "string" ||
      !Array.isArray(body.transactions)
    )
      return c.json({ detail: "send the statement's date and balance, and what's ticked" }, 422);
    try {
      return c.json(
        await finish(reconcileDeps(c, book), account, {
          statement_date: body.statement_date,
          balance: body.balance,
          transactions: body.transactions as string[],
        }),
        201
      );
    } catch (error) {
      return reconcileError(c, error);
    }
  });

  // Book settings (kept in `app`): the book's time zone, which decides "today" for its
  // schedules, and the day its weeks start (where weekly budgets start by default).

  api.get("/books/:book/settings", async (c) => {
    const { book } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    return c.json(db.settings(book) ?? { time_zone: null, week_start: 1, updated_at: null });
  });

  /** Change some settings (`time_zone`, `week_start`), against `updated_at`. */
  api.patch("/books/:book/settings", async (c) => {
    const { book } = c.req.param();
    if (!atLeast(await roleIn(c.get("user"), book), "manage"))
      return c.json({ detail: "only a manager of the book can do that" }, 403);
    const body = (await c.req.json().catch(() => ({}))) as {
      updated_at?: unknown;
      time_zone?: unknown;
      week_start?: unknown;
    };
    if (typeof body.updated_at !== "string")
      return c.json({ detail: "send the updated_at you read" }, 422);
    const changes: { time_zone?: string; week_start?: number } = {};
    if (body.time_zone !== undefined) {
      if (typeof body.time_zone !== "string" || !isTimeZone(body.time_zone))
        return c.json({ detail: "send a time zone, like America/Chicago" }, 422);
      changes.time_zone = body.time_zone;
    }
    if (body.week_start !== undefined) {
      if (
        !Number.isInteger(body.week_start) ||
        (body.week_start as number) < 0 ||
        (body.week_start as number) > 6
      )
        return c.json({ detail: "week_start is 0 (Sunday) to 6 (Saturday)" }, 422);
      changes.week_start = body.week_start as number;
    }
    if (!db.settings(book)) return c.json({ detail: "set the book's time zone first" }, 409);
    try {
      return c.json(db.patchSettings(book, body.updated_at, changes));
    } catch (error) {
      if (error instanceof StaleVersion) return c.json(errorBody(error), 409);
      throw error;
    }
  });

  api.put("/books/:book/settings", async (c) => {
    const { book } = c.req.param();
    if (!atLeast(await roleIn(c.get("user"), book), "manage"))
      return c.json({ detail: "only a manager of the book can do that" }, 403);
    const body = (await c.req.json().catch(() => ({}))) as { time_zone?: unknown };
    const zone = body.time_zone;
    if (typeof zone !== "string" || !isTimeZone(zone))
      return c.json({ detail: "send a time zone, like America/Chicago" }, 422);
    db.setTimeZone(book, zone, c.get("user"));
    return c.json({ time_zone: zone });
  });

  // Sharing books (M13): members (kept by the ledger, with names from here) and invitations by
  // link. Accepting one adds the caller acting as whoever invited them, so the ledger checks
  // they still manage the book.

  const withNames = (members: Member[]) => {
    const profiles = db.userProfiles(members.map((m) => m.user_id));
    return members.map((m) => ({
      ...m,
      name: profiles.get(m.user_id)?.name ?? null,
      email: profiles.get(m.user_id)?.email ?? null,
    }));
  };
  const inviteView = (i: Invite) => {
    const by = db.userProfiles([i.invited_by]).get(i.invited_by);
    return {
      id: i.id,
      role: i.role,
      email: i.email,
      label: i.label,
      invited_by: by?.name ?? null,
      expires_at: i.expires_at,
      created_at: i.created_at,
    };
  };
  /** Whether an invitation is for the caller: their account's email is the one it names. */
  const forCaller = (invite: Invite, user: string) =>
    !invite.email ||
    db.userProfiles([user]).get(user)?.email.toLowerCase() === invite.email.toLowerCase();
  const ledgerProblem = (error: unknown) => {
    if (error instanceof LedgerError && [403, 404, 409, 422].includes(error.status))
      return [errorBody(error), error.status as 403 | 404 | 409 | 422] as const;
    throw error;
  };

  /** Who has the book (owner first), and, for managers, its open invitations. */
  api.get("/books/:book/members", async (c) => {
    const { book } = c.req.param();
    const user = c.get("user");
    const role = await roleIn(user, book);
    if (!role) return c.json({ detail: "not found" }, 404);
    const members = await ledgerFor(user).members(book);
    return c.json({
      role,
      members: withNames(members),
      invites: atLeast(role, "manage") ? db.openInvites(book).map(inviteView) : [],
    });
  });

  /** Change a member's role (`{role, updated_at}`), as a manager. */
  api.patch("/books/:book/members/:member", async (c) => {
    const { book, member } = c.req.param();
    const body = (await c.req.json().catch(() => ({}))) as { role?: unknown; updated_at?: unknown };
    if (body.role !== "read" && body.role !== "write" && body.role !== "manage")
      return c.json({ detail: "the role is read, write or manage" }, 422);
    if (typeof body.updated_at !== "string")
      return c.json({ detail: "send the updated_at you read" }, 422);
    try {
      const changed = await ledgerFor(c.get("user")).putMember(book, member, {
        role: body.role,
        updated_at: body.updated_at,
      });
      return c.json(withNames([changed])[0]);
    } catch (error) {
      return c.json(...ledgerProblem(error));
    }
  });

  /** Take a member out (a manager), or leave (yourself). What acted as them in the book acts as
   * its owner from then on; the bank connections they shared with it go, with the links on them,
   * and links they made on someone else's act as that connection's owner. */
  api.delete("/books/:book/members/:member", async (c) => {
    const { book, member } = c.req.param();
    const ledger = ledgerFor(c.get("user"));
    try {
      const owner = (await ledger.members(book)).find((m) => m.role === "owner")?.user_id;
      await ledger.removeMember(book, member);
      if (owner) db.handOver(book, member, owner);
      simplefin?.store.leaveBook(member, book);
      return c.body(null, 204);
    } catch (error) {
      return c.json(...ledgerProblem(error));
    }
  });

  /** Invite someone (`{email, role, label?}`), as a manager: the link's token, shown once. Only
   * the account with that email can accept it. */
  api.post("/books/:book/invites", async (c) => {
    const { book } = c.req.param();
    const user = c.get("user");
    if (!atLeast(await roleIn(user, book), "manage"))
      return c.json({ detail: "only a manager of the book can do that" }, 403);
    const body = (await c.req.json().catch(() => ({}))) as {
      role?: unknown;
      label?: unknown;
      email?: unknown;
    };
    if (body.role !== "read" && body.role !== "write" && body.role !== "manage")
      return c.json({ detail: "the role is read, write or manage" }, 422);
    const email = typeof body.email === "string" ? body.email.trim() : "";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      return c.json({ detail: "enter the email address of the account it's for" }, 422);
    const label =
      typeof body.label === "string" && body.label.trim() ? body.label.trim().slice(0, 100) : null;
    const { invite, token } = db.createInvite(book, body.role, user, email, label);
    return c.json({ ...inviteView(invite), token }, 201);
  });

  /** Withdraw an invitation that hasn't been used, as a manager. */
  api.delete("/books/:book/invites/:id", async (c) => {
    const { book, id } = c.req.param();
    if (!atLeast(await roleIn(c.get("user"), book), "manage"))
      return c.json({ detail: "only a manager of the book can do that" }, 403);
    return db.revokeInvite(book, id) ? c.body(null, 204) : c.json({ detail: "not found" }, 404);
  });

  /** What an invitation is for: the book, the role, who invited; whether it can still be used. */
  api.get("/invites/:token", async (c) => {
    const invite = db.inviteByToken(c.req.param("token"));
    if (!invite) return c.json({ detail: "this invitation doesn't exist" }, 404);
    const book = await ledgerFor(invite.invited_by).book(invite.book_id);
    if (!book) return c.json({ detail: "this invitation's book is gone" }, 404);
    const state = invite.accepted_by
      ? "used"
      : invite.expires_at <= new Date().toISOString()
        ? "expired"
        : "open";
    return c.json({
      ...inviteView(invite),
      book: { id: book.id, name: book.name },
      state,
      member: (await roleIn(c.get("user"), invite.book_id)) !== undefined,
      for_you: forCaller(invite, c.get("user")),
    });
  });

  /** Accept an invitation: the caller becomes a member with its role (if they aren't one). */
  api.post("/invites/:token/accept", async (c) => {
    const user = c.get("user");
    const invite = db.inviteByToken(c.req.param("token"));
    if (!invite) return c.json({ detail: "this invitation doesn't exist" }, 404);
    if ((await roleIn(user, invite.book_id)) !== undefined) return c.json({ book: invite.book_id });
    if (invite.accepted_by) return c.json({ detail: "this invitation was already used" }, 409);
    if (!forCaller(invite, user))
      return c.json(
        { detail: `this invitation is for ${invite.email}: log in as them to accept it` },
        403
      );
    if (invite.expires_at <= new Date().toISOString())
      return c.json({ detail: "this invitation has expired: ask for a new one" }, 409);
    try {
      await ledgerFor(invite.invited_by).putMember(invite.book_id, user, { role: invite.role });
    } catch (error) {
      if (error instanceof LedgerError && error.status === 403)
        return c.json(
          { detail: "whoever invited you can't add people to this book any more" },
          409
        );
      return c.json(...ledgerProblem(error));
    }
    db.acceptInvite(invite.id, user);
    return c.json({ book: invite.book_id });
  });

  // Prices: the last morning run, and fetching now

  api.get("/books/:book/prices/fetch", async (c) => {
    const { book } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    return c.json(db.lastPriceFetch(book) ?? null);
  });

  api.post("/books/:book/prices/fetch", async (c) => {
    const { book } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    await fetchPrices(db, ledgerFor(c.get("user")), book, bookToday(db, book));
    return c.json(db.lastPriceFetch(book));
  });

  // Schedules

  const scheduleError = (error: unknown): readonly [{ detail: string }, 404 | 409 | 422] => {
    if (error instanceof ScheduleProblem) return [errorBody(error), error.status];
    if (error instanceof StaleVersion) return [errorBody(error), 409];
    throw error;
  };

  api.get("/books/:book/schedules", async (c) => {
    const { book } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    return c.json(db.schedules(book).map(view));
  });

  /** Create a schedule, and stage any occurrences already due (from its start). */
  api.post("/books/:book/schedules", async (c) => {
    const { book } = c.req.param();
    const input = (await c.req.json().catch(() => null)) as ScheduleIn | null;
    try {
      const made = await createSchedule({ db, ledgerFor, user: c.get("user"), book, input });
      return c.json(made, 201);
    } catch (error) {
      return c.json(...scheduleError(error));
    }
  });

  /** Occurrences still to come over the next `days` (UPCOMING_DAYS by default). */
  api.get("/books/:book/schedules/upcoming", async (c) => {
    const { book } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    const days = Math.min(Number(c.req.query("days") ?? UPCOMING_DAYS) || UPCOMING_DAYS, 366);
    return c.json(upcomingOccurrences(db, book, bookToday(db, book), days));
  });

  /** Which transactions schedules staged: transaction ID to schedule ID. */
  api.get("/books/:book/schedules/occurrences", async (c) => {
    const { book } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    return c.json(db.scheduledTransactions(book));
  });

  /** Stage the book's due occurrences now (the generator also runs hourly). */
  api.post("/books/:book/schedules/run", async (c) => {
    const { book } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    const staged = await runSchedules({ db, ledgerFor, book });
    return c.json({ staged, schedules: db.schedules(book).map(view) });
  });

  api.get("/books/:book/schedules/:id", async (c) => {
    const { book, id } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    const found = db.schedule(book, id);
    return found ? c.json(view(found)) : c.json({ detail: "not found" }, 404);
  });

  /** Change a schedule (only the fields sent), against `updated_at`. Applies to occurrences
   * still to come. */
  api.patch("/books/:book/schedules/:id", async (c) => {
    const { book, id } = c.req.param();
    const patch = (await c.req.json().catch(() => null)) as SchedulePatch | null;
    try {
      return c.json(await editSchedule({ db, ledgerFor, user: c.get("user"), book, id, patch }));
    } catch (error) {
      return c.json(...scheduleError(error));
    }
  });

  /** Delete a schedule, against `?updated_at=`. What it staged stays in the books. */
  api.delete("/books/:book/schedules/:id", async (c) => {
    const { book, id } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    if (!db.schedule(book, id)) return c.json({ detail: "not found" }, 404);
    if (db.loanOf(id))
      return c.json({ detail: "this schedule follows a loan: delete the loan instead" }, 422);
    try {
      db.deleteSchedule(book, id, c.req.query("updated_at") ?? "");
    } catch (error) {
      if (error instanceof StaleVersion) return c.json(errorBody(error), 409);
      throw error;
    }
    return c.body(null, 204);
  });

  // Loans: a loan's payments are a schedule's, worked out by the loan.
  const loanError = (error: unknown): readonly [{ detail: string }, 404 | 409 | 422] => {
    if (error instanceof LoanProblem) return [errorBody(error), error.status];
    if (error instanceof StaleVersion) return [errorBody(error), 409];
    if (error instanceof LedgerError && [404, 409, 422].includes(error.status))
      return [errorBody(error), error.status as 404 | 409 | 422];
    throw error;
  };

  /** Read a lender's amortization schedule (multipart `file`: a PDF or an image) with the
   * book's AI, into rows to check and save. With `Prefer: respond-async`, as a job. */
  api.post("/books/:book/loans/read", async (c) => {
    const { book } = c.req.param();
    const form = await c.req.parseBody();
    const file = form["file"];
    if (!(file instanceof File)) return c.json({ detail: "send the schedule as `file`" }, 422);
    // Images are made smaller before they're read; a PDF goes as it is, and the AI takes 5 MB.
    if (file.size > (file.type === "application/pdf" ? 5 * 1024 * 1024 : UPLOAD_LIMIT))
      return c.json({ detail: "a PDF schedule is at most 5 MB" }, 413);
    const user = c.get("user");
    const currency = (await ledgerFor(user).book(book))?.currency ?? "USD";
    const bytes = new Uint8Array(await file.arrayBuffer());
    return readNowOrLater(c, book, 200, () =>
      readLoanTable({
        ai: aiFor?.(user),
        book,
        file: { name: file.name, type: file.type, bytes },
        currency,
      })
    );
  });

  /** The book's loans, each with what's owed and its next payment. */
  api.get("/books/:book/loans", async (c) => {
    const { book } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    const ledger = ledgerFor(c.get("user"));
    return c.json(
      await Promise.all(db.loans(book).map((l) => loanView(db, ledger, l, { brief: true })))
    );
  });

  /** Declare a loan, with how its history comes into the books, and stage what's due. */
  api.post("/books/:book/loans", async (c) => {
    const { book } = c.req.param();
    const input = (await c.req.json().catch(() => null)) as LoanIn | null;
    try {
      return c.json(await createLoan({ db, ledgerFor, user: c.get("user"), book, input }), 201);
    } catch (error) {
      return c.json(...loanError(error));
    }
  });

  api.get("/books/:book/loans/:id", async (c) => {
    const { book, id } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    const found = db.loan(book, id);
    return found
      ? c.json(await loanView(db, ledgerFor(c.get("user")), found))
      : c.json({ detail: "not found" }, 404);
  });

  /** Change a loan (only the fields sent), against `updated_at`: its unconfirmed payments from
   * the earliest date a change touches are filled in again. */
  api.patch("/books/:book/loans/:id", async (c) => {
    const { book, id } = c.req.param();
    const patch = (await c.req.json().catch(() => null)) as LoanPatch | null;
    try {
      return c.json(await editLoan({ db, ledgerFor, user: c.get("user"), book, id, patch }));
    } catch (error) {
      return c.json(...loanError(error));
    }
  });

  /** What the lender says was owed on a date: the difference is written as an adjustment. */
  api.post("/books/:book/loans/:id/rebase", async (c) => {
    const { book, id } = c.req.param();
    const input = (await c.req.json().catch(() => null)) as LoanRebaseIn | null;
    try {
      return c.json(await rebaseLoan({ db, ledgerFor, user: c.get("user"), book, id, input }));
    } catch (error) {
      return c.json(...loanError(error));
    }
  });

  /** An extra payment toward principal, on a date. */
  api.post("/books/:book/loans/:id/extra", async (c) => {
    const { book, id } = c.req.param();
    const input = (await c.req.json().catch(() => null)) as {
      date: string;
      amount: string;
      from?: string | null;
    } | null;
    try {
      return c.json(await extraPayment({ db, ledgerFor, user: c.get("user"), book, id, input }));
    } catch (error) {
      return c.json(...loanError(error));
    }
  });

  /** Delete a loan and its schedule, against `?updated_at=`. What they staged stays. */
  api.delete("/books/:book/loans/:id", async (c) => {
    const { book, id } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    if (!db.loan(book, id)) return c.json({ detail: "not found" }, 404);
    try {
      db.deleteLoan(book, id, c.req.query("updated_at") ?? "");
    } catch (error) {
      if (error instanceof StaleVersion) return c.json(errorBody(error), 409);
      throw error;
    }
    return c.body(null, 204);
  });

  api.get("/books/:book/imports", async (c) => {
    const { book } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    return c.json(db.batches(book, c.req.query("account")));
  });

  /** Each account's last import time: what the home page shows as "last updated". */
  api.get("/books/:book/imports/latest", async (c) => {
    const { book } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    return c.json(db.lastImports(book));
  });

  api.get("/books/:book/imports/:batch", async (c) => {
    const { book, batch } = c.req.param();
    if (!(await owned(c.get("user"), book))) return c.json({ detail: "not found" }, 404);
    const found = db.batch(book, batch);
    return found
      ? c.json({ batch: found, rows: db.rows(batch) })
      : c.json({ detail: "not found" }, 404);
  });

  migrationRoutes(api, { db, migrations, ledgerFor, chainFor, roleIn });
  orderRoutes(
    api,
    {
      db,
      orders: new OrdersStore(db.db),
      ledgerFor,
      aiFor,
      categorizers,
      reference: referenceFor,
      shopsFor,
    },
    roleIn
  );

  return api;
}

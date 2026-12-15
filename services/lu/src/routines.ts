/**
 * Routines (Lu's decision 4): saved prompts Lu runs by hand, on a schedule, or after an event.
 * A run is a chat of its own (`operation: routine`), acting for its owner, with what triggered it
 * in the working set; its outcome is a notice for its owner (the circle's dot, the bell).
 *
 * - **Schedules** run when their time comes (a tick every 30 seconds, on the wall clock, so a
 *   laptop that slept runs what came due).
 * - **Events** from `app` (a sync or import brought transactions, a receipt was read, the review
 *   queue filled) are gathered: one run per routine per 10 minutes, with everything since.
 * - **A budget past its target or its amount** is checked hourly, once per budget per period.
 * - **A month's start** runs on its first day, once.
 * - **Guards:** a run stops at its ceiling ($0.50 to start); three failed runs in a row pause it.
 */
import { api, type Fetch } from "@luminous-money/tools";

import type { AiPort } from "./ai.js";
import type { Chat, EventName, LuDb, Routine } from "./db.js";
import { turnContext } from "./context.js";
import type { Role } from "./lutools.js";
import type { Person, Runner } from "./runner.js";
import { nextRun, today } from "./schedule.js";
import { luVia } from "./via.js";

const GATHER_MS = 10 * 60_000;

type Trigger =
  | { kind: "hand" }
  | { kind: "schedule" }
  | {
      kind: "events";
      events: { kind: EventName; book: string; ids?: string[]; detail?: string }[];
    };

export class Routines {
  constructor(
    private readonly deps: {
      db: LuDb;
      runner: Runner;
      ai: AiPort;
      services: { ledgerUrl: string; appUrl: string; aiUrl: string };
      roleOf: (user: string, book: string) => Promise<Role | null>;
      fetcher?: Fetch;
    }
  ) {
    deps.runner.onRoutine = (routine, trigger) => this.run(routine, trigger as Trigger);
  }

  private person(user: string): Person {
    return { id: user, headers: this.deps.db.personHeaders(user) };
  }

  private servicesFor(user: string, chat: string, routine: string) {
    const as = {
      id: user,
      headers: { ...this.deps.db.personHeaders(user), "x-acting-via": luVia(chat, routine) },
    };
    const { services, fetcher } = this.deps;
    return {
      ledger: api(`${services.ledgerUrl}/api/ledger/v1`, as, fetcher),
      app: api(`${services.appUrl}/api/app/v1`, as, fetcher),
    };
  }

  /** What triggered a run, in words, for its message. */
  private said(trigger: Trigger): string {
    if (trigger.kind === "hand") return "It was run by hand.";
    if (trigger.kind === "schedule") return "It ran on its schedule.";
    return `It ran after: ${trigger.events
      .map((e) =>
        e.kind === "sync"
          ? `${e.ids?.length ?? "some"} new transactions arrived (a bank sync or an import)`
          : e.kind === "receipt"
            ? "a receipt was captured"
            : e.kind === "review"
              ? `the review queue filled up${e.detail ? ` (${e.detail})` : ""}`
              : e.kind === "budget"
                ? `a budget passed its mark${e.detail ? ` (${e.detail})` : ""}`
                : "a new month began"
      )
      .join("; ")}. What arrived is in the working set.`;
  }

  /** Run a routine now: a chat of its own. Null if it couldn't start (and its owner is told). */
  async run(routine: Routine, trigger: Trigger): Promise<Chat | null> {
    const { db, runner, ai, roleOf } = this.deps;
    const settings = await ai.settings(routine.user_id);
    const fail = (why: string) => {
      db.ran(routine.id, false, this.next(routine));
      db.notify({
        user_id: routine.user_id,
        kind: "routine",
        text: `${routine.name} couldn't run: ${why}`,
        chat_id: null,
        memory_id: null,
        book_id: routine.book_id,
      });
      return null;
    };
    if (settings?.enabled === false) return fail("Lu is off (turn it on on the AI page)");
    if (!settings?.ready) return fail("Lu has no key (choose one on the AI page)");
    if (routine.book_id && !(await roleOf(routine.user_id, routine.book_id)))
      return fail("you're no longer in its book");

    const chat = db.createChat(
      routine.user_id,
      `${routine.name} · ${today(routine.schedule?.zone)}`,
      {
        routine: routine.id,
        operation: "routine",
      }
    );
    if (trigger.kind === "events") {
      const items = trigger.events.flatMap((e) =>
        (e.ids ?? []).map((id) => ({
          kind: "transaction" as const,
          book: e.book,
          ref: id,
          label: `Transaction ${id}`,
        }))
      );
      if (items.length) db.addItems(chat.id, items.slice(0, 500), "lu");
    }
    db.append(chat.id, "message", {
      role: "user",
      content: [
        {
          type: "text",
          text: `Run the routine "${routine.name}"${routine.book_id ? ` (book ${routine.book_id})` : ""}. ${this.said(trigger)}\n\n${routine.prompt}`,
        },
      ],
    });
    const context = await turnContext({
      db,
      services: this.servicesFor(routine.user_id, chat.id, routine.id),
      chat,
      user: routine.user_id,
      name: null,
      page: routine.book_id
        ? { book: routine.book_id, title: "no page (a routine's run)", path: "" }
        : null,
      first: true,
    });
    if (context) db.append(chat.id, "message", { role: "system", content: context });

    void runner
      .run(chat, this.person(routine.user_id), {
        operation: "routine",
        ceiling: routine.max_usd,
        routine,
      })
      .then((outcome) => {
        db.ran(routine.id, outcome.ok, this.next(routine));
        db.notify({
          user_id: routine.user_id,
          kind: "routine",
          text: outcome.ok
            ? `${routine.name} is done.`
            : `${routine.name} stopped: ${outcome.detail}`,
          chat_id: chat.id,
          memory_id: null,
          book_id: routine.book_id,
        });
      });
    return chat;
  }

  private next(routine: Routine): string | null {
    return routine.schedule && !routine.paused ? nextRun(routine.schedule, new Date()) : null;
  }

  /** An event from `app`: gathered for every routine that runs after it in that book. */
  async event(e: {
    kind: EventName;
    book: string;
    ids?: string[];
    detail?: string;
  }): Promise<number> {
    const { db } = this.deps;
    const routines = db.routinesAfter(e.kind, e.book);
    for (const r of routines) db.gather(r.id, e);
    if (e.kind !== "sync") return routines.length;
    // A sync also fills the review queue: routines that run when it's 25 or more, once a day.
    const reviewing = db.routinesAfter("review", e.book);
    for (const r of reviewing) {
      const staged = (await this.servicesFor(r.user_id, "review-check", r.id)
        .ledger.get(`/books/${encodeURIComponent(e.book)}/transactions`, { flag: "!", limit: 500 })
        .catch(() => [])) as unknown[];
      if (staged.length >= 25 && db.fireOnce(r.id, `review:${today(r.schedule?.zone)}`))
        db.gather(r.id, { kind: "review", book: e.book, detail: `${staged.length} to review` });
    }
    return routines.length + reviewing.length;
  }

  /** Every half minute: schedules that came due, and events gathered long enough. */
  async tick(now = new Date()): Promise<void> {
    const { db } = this.deps;
    for (const routine of db.dueRoutines(now.toISOString())) {
      // Its next time first, so a slow run doesn't start twice.
      db.reschedule(routine.id, this.next(routine));
      await this.run(routine, { kind: "schedule" });
    }
    const before = new Date(now.getTime() - GATHER_MS).toISOString();
    for (const routine of db.routinesGathered(before)) {
      const events = db.takeGathered(routine.id) as Extract<Trigger, { kind: "events" }>["events"];
      if (events.length) await this.run(routine, { kind: "events", events });
    }
    for (const routine of db.routinesFor("month")) {
      const zone = routine.schedule?.zone ?? null;
      const day = today(zone, now);
      if (
        day.endsWith("-01") &&
        routine.book_id &&
        db.fireOnce(routine.id, `month:${day.slice(0, 7)}`)
      )
        db.gather(routine.id, { kind: "month", book: routine.book_id });
    }
  }

  /** Every hour: budgets past their target (or their amount), once per budget per period. */
  async checkBudgets(): Promise<void> {
    const { db } = this.deps;
    for (const routine of db.routinesFor("budget")) {
      if (!routine.book_id) continue;
      const services = this.servicesFor(routine.user_id, "budget-check", routine.id);
      const status = (await services.ledger
        .get(`/books/${encodeURIComponent(routine.book_id)}/budgets/status`)
        .catch(() => null)) as {
        lines?: {
          fund: string;
          period_start: string;
          budget: { number: string; currency: string };
          target: { number: string } | null;
          spent: { number: string };
        }[];
      } | null;
      for (const line of status?.lines ?? []) {
        const spent = Number(line.spent.number);
        const mark = line.target ? Number(line.target.number) : Number(line.budget.number);
        if (!(mark > 0) || spent < mark) continue;
        if (!db.fireOnce(routine.id, `budget:${line.fund}:${line.period_start}`)) continue;
        db.gather(routine.id, {
          kind: "budget",
          book: routine.book_id,
          detail: `${line.fund}: ${line.spent.number} spent of ${line.budget.number} ${line.budget.currency}${line.target ? `, target ${line.target.number}` : ""}`,
        });
      }
    }
  }
}

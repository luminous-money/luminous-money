import { useState } from "react";
import { Link } from "wouter";

import { UNALLOCATED } from "../../shared/funds.js";
import {
  daysLeft,
  defaultStart,
  per,
  PERIODS,
  standing,
  targetShare,
  thisPeriod,
  UNITS,
  type BarKind,
  type Period,
} from "../lib/budgets.js";
import { add, formatMoney, isDecimal, isNegative, isZero, negate } from "../lib/decimal.js";
import { today } from "../lib/format.js";
import { pickable } from "../lib/funds.js";
import type { BudgetLine, Funds, SpendingTotal } from "../lib/ledger.js";
import {
  explain,
  useBookSettings,
  useFunds,
  useSetBudget,
  useSetSpendingTotal,
  useStarredBudgets,
} from "../lib/queries.js";

type Amount = { number: string; currency: string };
const money = (a: Amount) => formatMoney(a.number, a.currency);

/** A budget's page (a fund's). */
export const budgetHref = (book: string, fund: string) =>
  `/books/${book}/funds/${encodeURIComponent(fund)}`;

/** The filled line: how much of a budget has gone (a limit) or a goal has come to. A limit's
 * target is a tick along it, where it turns amber. */
export function BudgetBar({
  kind,
  budget,
  spent,
  target,
  label,
}: {
  kind: BarKind;
  budget: Amount;
  spent: Amount;
  target?: Amount | null;
  label: string;
}) {
  const { share, standing: state } = standing(kind, budget.number, spent.number, target?.number);
  const tick = target ? targetShare(budget.number, target.number) : null;
  return (
    <span
      className={`budget-bar ${kind} ${state}`}
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={Math.max(Number(budget.number), 0)}
      aria-valuenow={Math.max(Number(spent.number), 0)}
      aria-valuetext={`${money(spent)} of ${money(budget)}${target ? `, target ${money(target)}` : ""}`}
    >
      <span className="budget-fill" style={{ width: `${Math.min(share, 1) * 100}%` }} />
      {target && tick !== null && (
        <span
          className="budget-tick"
          style={{ left: `${tick * 100}%` }}
          title={`Target ${money(target)}`}
        />
      )}
    </span>
  );
}

/** What's left in words: "$88 left · 17 days left", "Over by $12", "$1,000 to go", "Reached";
 * with the unconfirmed part, if any. */
export function leftWords(
  kind: BarKind,
  left: Amount,
  options: { days?: number; unconfirmed?: Amount } = {}
): string {
  const parts = [
    kind === "goal"
      ? isNegative(left.number) || isZero(left.number)
        ? "Reached"
        : `${money(left)} to go`
      : isNegative(left.number)
        ? `Over by ${money({ ...left, number: negate(left.number) })}`
        : `${money(left)} left`,
  ];
  if (options.days !== undefined)
    parts.push(`${options.days} day${options.days === 1 ? "" : "s"} left`);
  if (options.unconfirmed && !isZero(options.unconfirmed.number))
    parts.push(`incl. ${money(options.unconfirmed)} unconfirmed`);
  return parts.join(" · ");
}

/** What a budget had to spend this period: what it carried in, and its refill (topping up, the
 * amount, or what it carried if that was more). */
export const available = (line: BudgetLine): Amount => {
  const both = add(line.budget.number, line.carried.number);
  if (!line.version.top_up) return { ...line.budget, number: both };
  const over = isNegative(add(line.budget.number, negate(line.carried.number)));
  return { ...line.budget, number: over ? line.carried.number : line.budget.number };
};

/** What's left to spend: what the budget holds now (moves and covers included). */
const leftOf = (line: BudgetLine): Amount => line.left;

/** One budget at a glance: "$312 of $400 this month", the bar, and what's left (with what
 * rolled over, and Unallocated's cover, if any). */
export function BudgetGlance({ line }: { line: BudgetLine }) {
  return (
    <div className="budget-glance">
      <p className="small">
        <span className="num">
          {money(line.spent)} of {money(available(line))}
        </span>{" "}
        {thisPeriod(line.version)}
      </p>
      <BudgetBar
        kind="limit"
        budget={available(line)}
        spent={line.spent}
        target={line.target}
        label={`${line.fund}'s budget`}
      />
      <p className="small muted">
        {leftWords("limit", leftOf(line), {
          days: daysLeft(line, today()),
          unconfirmed: line.unconfirmed,
        })}
        {!isZero(line.carried.number) && ` · ${money(line.carried)} rolled over`}
        {!isZero(line.covered.number) && ` · ${UNALLOCATED} covered ${money(line.covered)}`}
      </p>
    </div>
  );
}

/** Home's Budgets card: the budgets the user starred (only when there are any), each over its
 * own period with what's left, opening the budget's page; and All budgets ›. */
export function BudgetsCard({ book }: { book: string }) {
  const lines = useStarredBudgets(book);
  if (!lines?.length) return null;
  const on = today();
  return (
    <section className="card home-card" aria-label="Budgets">
      <h2 className="section-title">Budgets</h2>
      <ul className="home-list">
        {lines.map((line) => (
          <li key={line.fund}>
            <Link href={budgetHref(book, line.fund)} className="home-row">
              <span className="home-row-top">
                <span className="home-row-name">{line.fund}</span>
                <span className="num">
                  {money(line.spent)}{" "}
                  <span className="muted">
                    of {money(available(line))} {thisPeriod(line.version)}
                  </span>
                </span>
              </span>
              <BudgetBar
                kind="limit"
                budget={available(line)}
                spent={line.spent}
                target={line.target}
                label={`${line.fund}'s budget`}
              />
              <span className="small muted">
                {leftWords("limit", leftOf(line), {
                  days: daysLeft(line, on),
                  unconfirmed: line.unconfirmed,
                })}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <p className="small home-all">
        <Link href={`/books/${book}/budgets`}>All budgets ›</Link>
      </p>
    </section>
  );
}

/** Where what's left at a period's end goes: stays (rolls over), Unallocated, or a fund. */
const STAYS = "\u0000stays";

/** A period's end, as a form holds it: where what's left goes (or that it stays), and, staying,
 * whether the refill only tops it up to its amount. */
export type Leftover = { value: string; topUp: boolean };

export const leftoverOf = (
  version?: { rollover?: boolean; leftover?: string | null; top_up?: boolean } | null
): Leftover => ({
  value: version?.rollover ? STAYS : (version?.leftover ?? UNALLOCATED),
  topUp: !!version?.top_up,
});

/** The choice of where what's left goes, for a budget's form; rolling over, how it refills
 * (Kael, 2026-12-05). */
export function LeftoverChoice({
  listing,
  fund,
  value,
  onChange,
}: {
  listing: Funds | undefined;
  /** The budget's own name, which isn't a choice. */
  fund?: string;
  value: Leftover;
  onChange: (value: Leftover) => void;
}) {
  return (
    <>
      <label>
        What&apos;s left at a period&apos;s end
        <select
          aria-label="What's left"
          value={value.value}
          onChange={(e) => onChange({ ...value, value: e.target.value })}
        >
          <option value={UNALLOCATED}>Goes back to {UNALLOCATED}</option>
          <option value={STAYS}>Stays (rolls over)</option>
          {pickable(listing, undefined, value.value)
            .filter((f) => f.name !== fund)
            .map((f) => (
              <option key={f.name} value={f.name}>
                Goes to {f.name}
              </option>
            ))}
        </select>
      </label>
      {value.value === STAYS && (
        <fieldset className="rule">
          <legend>Each period</legend>
          <label className="check">
            <input
              type="radio"
              name="refill"
              checked={value.topUp}
              onChange={() => onChange({ ...value, topUp: true })}
            />
            <span>
              Top up to the amount
              <span className="muted small block">
                Only what brings it back to its amount comes from {UNALLOCATED}.
              </span>
            </span>
          </label>
          <label className="check">
            <input
              type="radio"
              name="refill"
              checked={!value.topUp}
              onChange={() => onChange({ ...value, topUp: false })}
            />
            <span>
              Add the whole amount
              <span className="muted small block">What&apos;s left grows by the amount.</span>
            </span>
          </label>
        </fieldset>
      )}
    </>
  );
}

/** A leftover choice as the ledger takes it. */
export const leftoverBody = ({ value, topUp }: Leftover) =>
  value === STAYS
    ? { rollover: true, leftover: null, top_up: topUp }
    : { rollover: false, leftover: value === UNALLOCATED ? null : value, top_up: false };

/**
 * Set a budget's amount: per period, applying from a day (by default, the start of the period
 * today is in: of the budget's own periods if it keeps them, else of the calendar's, with weeks
 * starting on the book's day), what's left at a period's end, and an optional target (a marker on
 * its bar, no more than the amount). Saving in the same period replaces that change. End stops
 * its refills from this period; earlier periods keep theirs. `line` is the budget in force,
 * measured over its own period.
 */
export function BudgetForm({
  book,
  fund,
  line,
  onDone,
}: {
  book: string;
  fund: string;
  line?: BudgetLine;
  onDone?: () => void;
}) {
  const settings = useBookSettings(book);
  const listing = useFunds(book).data;
  const set = useSetBudget(book);
  const version = line?.version;
  const [amount, setAmount] = useState(version?.amount.number ?? "");
  const [target, setTarget] = useState(version?.target?.number ?? "");
  const [leftover, setLeftover] = useState(leftoverOf(version));
  const [period, setPeriod] = useState<Period>(
    version ? { every: version.every, unit: version.unit } : { every: 1, unit: "month" }
  );
  const named = PERIODS.findIndex((p) => p.every === period.every && p.unit === period.unit);
  const [custom, setCustom] = useState(named < 0);
  const [start, setStart] = useState<string | null>(null); // null: the suggestion
  const keeps = version && version.every === period.every && version.unit === period.unit;
  const suggested =
    keeps && line
      ? line.period_start
      : defaultStart(period, today(), settings.data?.week_start ?? 1);
  const from = start ?? suggested;
  // A target is more than 0 and no more than the amount; empty is none.
  const targetProblem =
    target === ""
      ? null
      : !isDecimal(target) || isNegative(target) || isZero(target)
        ? "A target is an amount more than 0."
        : isDecimal(amount) && isNegative(add(amount, negate(target)))
          ? "A target is no more than the budget."
          : null;
  const valid =
    isDecimal(amount) &&
    !isNegative(amount) &&
    !isZero(amount) &&
    Number.isInteger(period.every) &&
    period.every >= 1 &&
    !targetProblem;
  const write = (body: { start: string; amount: string; target?: string | null } & Period) =>
    set
      .mutateAsync({
        name: fund,
        ...body,
        ...leftoverBody(leftover),
        updated_at: version?.start === body.start ? version.updated_at : null,
      })
      .then(() => onDone?.())
      .catch(() => undefined); // shown from set.error

  return (
    <form
      className="editor budget-form"
      aria-label={`Budget for ${fund}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) void write({ start: from, amount, target: target || null, ...period });
      }}
    >
      <PeriodFields
        amount={amount}
        onAmount={setAmount}
        period={period}
        onPeriod={(p) => (setPeriod(p), setStart(null))}
        custom={custom}
        onCustom={setCustom}
      />
      <label>
        Target {per(period)} (optional)
        <input
          inputMode="decimal"
          value={target}
          onChange={(e) => setTarget(e.target.value.trim())}
          aria-label="Target"
          placeholder="None"
        />
        <span className="small muted">
          A marker on the bar, where it turns amber: what you aim to spend, short of the whole
          budget. It&apos;s only shown; what&apos;s left still counts against the amount.
        </span>
        {targetProblem && <span className="small error">{targetProblem}</span>}
      </label>
      <LeftoverChoice listing={listing} fund={fund} value={leftover} onChange={setLeftover} />
      <label>
        Applies from
        <input type="date" value={from} onChange={(e) => setStart(e.target.value || null)} />
        <span className="small muted">
          Its periods count from this day; it refills on each one&apos;s first.
        </span>
      </label>
      {set.error && <p className="error">{explain(set.error)}</p>}
      <div className="actions">
        {version && line && (
          <button
            type="button"
            className="danger"
            disabled={set.isPending}
            onClick={() =>
              void write({
                start: line.period_start,
                amount: "0",
                every: version.every,
                unit: version.unit,
              })
            }
          >
            End
          </button>
        )}
        <button type="submit" className="primary" disabled={!valid || set.isPending}>
          {set.isPending ? "Saving…" : "Save"}
        </button>
      </div>
    </form>
  );
}

/** A budget's amount and period, as its form and New budget have them. */
export function PeriodFields({
  amount,
  onAmount,
  period,
  onPeriod,
  custom,
  onCustom,
}: {
  amount: string;
  onAmount: (amount: string) => void;
  period: Period;
  onPeriod: (period: Period) => void;
  custom: boolean;
  onCustom: (custom: boolean) => void;
}) {
  const named = PERIODS.findIndex((p) => p.every === period.every && p.unit === period.unit);
  return (
    <>
      <label>
        Amount {per(period)}
        <input
          inputMode="decimal"
          value={amount}
          onChange={(e) => onAmount(e.target.value.trim())}
          aria-label="Amount"
          placeholder="0.00"
        />
      </label>
      <label>
        Period
        <select
          aria-label="Period"
          value={custom ? "custom" : String(named)}
          onChange={(e) => {
            const chosen = PERIODS[Number(e.target.value)];
            onCustom(!chosen);
            if (chosen) onPeriod({ every: chosen.every, unit: chosen.unit });
          }}
        >
          {PERIODS.map((p, i) => (
            <option key={p.label} value={i}>
              {p.label}
            </option>
          ))}
          <option value="custom">Custom…</option>
        </select>
      </label>
      {custom && (
        <div className="budget-custom">
          <label>
            Every
            <input
              inputMode="numeric"
              value={String(period.every)}
              onChange={(e) => onPeriod({ ...period, every: Number(e.target.value) })}
              aria-label="Every"
            />
          </label>
          <label>
            Unit
            <select
              aria-label="Unit"
              value={period.unit}
              onChange={(e) => onPeriod({ ...period, unit: e.target.value as Period["unit"] })}
            >
              {UNITS.map((u) => (
                <option key={u} value={u}>
                  {u}s
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
    </>
  );
}

/**
 * The monthly total (managers): about what the household spends a month, from a month on. Other
 * is it less the budgets; End stops it from that month.
 */
export function SpendingTotalForm({
  book,
  current,
  onDone,
}: {
  book: string;
  /** The version in force. */
  current?: SpendingTotal;
  onDone?: () => void;
}) {
  const set = useSetSpendingTotal(book);
  const month = `${today().slice(0, 7)}-01`;
  const [amount, setAmount] = useState(current?.amount.number ?? "");
  const [start, setStart] = useState(month);
  const valid = isDecimal(amount) && !isNegative(amount) && !isZero(amount);
  const write = (number: string) =>
    set
      .mutateAsync({
        start,
        amount: number,
        updated_at: current?.start === start ? current.updated_at : null,
      })
      .then(() => onDone?.())
      .catch(() => undefined);
  return (
    <form
      className="editor budget-form"
      aria-label="Monthly total"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) void write(amount);
      }}
    >
      <label>
        About what you spend a month
        <input
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value.trim())}
          aria-label="Monthly total"
          placeholder="0.00"
        />
        <span className="small muted">
          Other is this less your budgets: what {UNALLOCATED} pays for, everything no budget does.
        </span>
      </label>
      <label>
        From
        <input
          type="month"
          aria-label="From"
          value={start.slice(0, 7)}
          onChange={(e) => setStart(e.target.value ? `${e.target.value}-01` : month)}
        />
      </label>
      {set.error && <p className="error">{explain(set.error)}</p>}
      <div className="actions">
        {current && (
          <button
            type="button"
            className="danger"
            disabled={set.isPending}
            onClick={() => void write("0")}
          >
            End
          </button>
        )}
        <button type="submit" className="primary" disabled={!valid || set.isPending}>
          {set.isPending ? "Saving…" : "Save"}
        </button>
      </div>
    </form>
  );
}

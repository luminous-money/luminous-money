import { useState } from "react";
import { Link } from "wouter";

import { UNALLOCATED } from "../../shared/funds.js";
import {
  available,
  BudgetBar,
  budgetHref,
  leftWords,
  SpendingTotalForm,
} from "../components/Budget.js";
import { NewFundDialog } from "../components/Funds.js";
import { Info } from "../components/Info.js";
import { Loading } from "../components/Loading.js";
import { StarButton } from "../components/Star.js";
import { daysLeft, thisPeriod } from "../lib/budgets.js";
import { add, formatMoney, isZero, negate } from "../lib/decimal.js";
import { formatDay, today } from "../lib/format.js";
import type { BudgetBasis, BudgetLine } from "../lib/ledger.js";
import {
  explain,
  useBudgetStatus,
  useCanManage,
  useFunds,
  useFundStars,
  useSetFundStar,
  useSpendingTotals,
} from "../lib/queries.js";

const money = (a: { number: string; currency: string }) => formatMoney(a.number, a.currency);

/**
 * Budgets: funds that refill, for spending. At the top, this month against the monthly total
 * (about what the household spends a month): the budgets' spending and Other's, Other being the
 * total less the budgets and measured as what Unallocated paid for (managers Set… it). Then each
 * budget over its own period (or all per month): spent, its target's tick, what's left, what
 * rolled over and any cover by Unallocated, its accounts, and ☆ for the home page; a budget opens
 * its page. Muted and archived ones are folded away below. New budget (managers).
 */
export function Budgets({ book }: { book: string }) {
  const [basis, setBasis] = useState<BudgetBasis>("period");
  const status = useBudgetStatus(book, basis);
  const listing = useFunds(book);
  const totals = useSpendingTotals(book);
  const canManage = useCanManage(book);
  const stars = useFundStars(book);
  const setStar = useSetFundStar(book);
  const [creating, setCreating] = useState(false);
  const [settingTotal, setSettingTotal] = useState(false);
  const on = today();
  const lines = status.data?.lines ?? [];
  const shown = lines.filter((l) => !l.muted);
  const muted = lines.filter((l) => l.muted);
  const measured = new Set(lines.map((l) => l.fund));
  const budgets = listing.data?.funds.filter((f) => f.kind === "budget") ?? [];
  const resting = budgets.filter((f) => !f.archived && !measured.has(f.name));
  const archived = budgets.filter((f) => f.archived);
  const summary = status.data?.summary;
  const currentTotal = (totals.data ?? []).filter((t) => t.start <= on).at(-1);
  const starred = (fund: string) =>
    !!stars.data?.some((s) => s.toLowerCase() === fund.toLowerCase());

  const card = (line: BudgetLine) => (
    <li key={line.fund} className="card budget-card">
      <div className="budget-card-top">
        <Link href={budgetHref(book, line.fund)} className="budget-name">
          {line.fund}
        </Link>
        <span className="num budget-figures">
          {money(line.spent)} <span className="muted">of {money(available(line))}</span>
        </span>
        <StarButton
          starred={starred(line.fund)}
          disabled={!stars.data || setStar.isPending}
          label={`Star ${line.fund}`}
          onToggle={(on) => setStar.mutate({ fund: line.fund, starred: on })}
        />
      </div>
      <BudgetBar
        kind="limit"
        budget={available(line)}
        spent={line.spent}
        target={line.target}
        label={`${line.fund}'s budget`}
      />
      <p className="small muted budget-detail">
        {leftWords("limit", line.left, {
          days: basis === "period" ? daysLeft(line, on) : undefined,
          unconfirmed: line.unconfirmed,
        })}
        {` · ${money(line.budget)} ${basis === "month" ? "a month" : thisPeriod(line.version)}`}
        {!isZero(line.carried.number) && ` · ${money(line.carried)} rolled over`}
        {!isZero(line.covered.number) && ` · ${UNALLOCATED} covered ${money(line.covered)}`}
      </p>
      {line.accounts.length > 0 && (
        <p className="small muted">Pays for {line.accounts.join(", ")}</p>
      )}
    </li>
  );

  return (
    <main>
      <header className="page-head home-head">
        <div>
          <h1 className="with-info">
            Budgets
            <Info label="About budgets">
              <p>
                A budget is money for spending that refills: on each period&apos;s first day it
                takes its amount from {UNALLOCATED}. What it pays for is the accounts it owns
                (Groceries pays for Expenses:Groceries) and any split that names it.
              </p>
              <p>
                When spending takes one below zero, {UNALLOCATED} covers it that day. Each is in{" "}
                <Link href={`/books/${book}/covers`}>Covers</Link>, to confirm or to take from
                another fund instead. Starred budgets (☆) are on your home page.
              </p>
            </Info>
          </h1>
          <p className="muted">Money for spending, refilled every period</p>
        </div>
        <div className="actions">
          <div className="segmented" role="group" aria-label="Show">
            <button
              type="button"
              aria-pressed={basis === "period"}
              onClick={() => setBasis("period")}
            >
              Each period
            </button>
            <button
              type="button"
              aria-pressed={basis === "month"}
              onClick={() => setBasis("month")}
            >
              Per month
            </button>
          </div>
          {canManage && (
            <button type="button" className="primary" onClick={() => setCreating(true)}>
              New budget
            </button>
          )}
        </div>
      </header>

      {(status.isPending || listing.isPending) && <Loading />}
      {status.error && <p className="card error">{explain(status.error)}</p>}

      {summary && (
        <section className="card budget-total" aria-label="This month">
          <div className="budget-card-top">
            <h2 className="section-title">This month</h2>
            <span className="num budget-figures">
              {money(summary.spent)}
              {summary.total && <span className="muted"> of {money(summary.total)}</span>}
            </span>
            {canManage && (
              <button
                type="button"
                className="link-button small"
                onClick={() => setSettingTotal((s) => !s)}
              >
                Set…
              </button>
            )}
          </div>
          {summary.total ? (
            <>
              <BudgetBar
                kind="limit"
                budget={summary.total}
                spent={summary.spent}
                label="This month's spending"
              />
              <p className="small muted">
                Budgets {money(summary.budgets)} a month · Other{" "}
                {summary.other.budget ? (
                  <>
                    {money(summary.other.spent)} of {money(summary.other.budget)}
                    {Number(summary.other.spent.number) > Number(summary.other.budget.number) &&
                      ` (over by ${money({ ...summary.other.spent, number: add(summary.other.spent.number, negate(summary.other.budget.number)) })})`}
                  </>
                ) : (
                  money(summary.other.spent)
                )}
              </p>
            </>
          ) : (
            <p className="small muted">
              No monthly total yet: about what you spend a month. Other is it less your budgets.
            </p>
          )}
          {settingTotal && (
            <SpendingTotalForm
              book={book}
              current={currentTotal}
              onDone={() => setSettingTotal(false)}
            />
          )}
        </section>
      )}

      {status.data && budgets.length === 0 && (
        <section className="card funds-empty" aria-label="About budgets">
          <h2>Budget your spending</h2>
          <p>
            A budget is money for spending that refills every period: $850 a month for Groceries,
            say. It pays for the expense accounts it owns, and what&apos;s left at a period&apos;s
            end goes back to {UNALLOCATED} or stays.
          </p>
          {canManage ? (
            <p>
              Start with <strong>New budget</strong>.
            </p>
          ) : (
            <p className="muted">Someone who manages this book can set budgets up.</p>
          )}
        </section>
      )}

      {shown.length > 0 && <ul className="stack plain-list budget-list">{shown.map(card)}</ul>}

      {resting.length > 0 && (
        <section className="card" aria-label="No amount">
          <h2 className="section-title">No amount now</h2>
          <ul className="plain-list">
            {resting.map((f) => (
              <li key={f.name}>
                <Link href={budgetHref(book, f.name)}>{f.name}</Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {muted.length > 0 && (
        <details className="card muted-funds">
          <summary>Muted ({muted.length})</summary>
          <ul className="stack plain-list budget-list">{muted.map(card)}</ul>
        </details>
      )}

      {archived.length > 0 && (
        <details className="card archived-funds">
          <summary>Archived ({archived.length})</summary>
          <ul className="plain-list">
            {archived.map((f) => (
              <li key={f.name}>
                <Link href={budgetHref(book, f.name)}>{f.name}</Link>{" "}
                <span className="small muted">archived {formatDay(f.archived!)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {creating && (
        <NewFundDialog
          book={book}
          kind="budget"
          listing={listing.data}
          onCreated={() => setCreating(false)}
          onCancel={() => setCreating(false)}
        />
      )}
    </main>
  );
}

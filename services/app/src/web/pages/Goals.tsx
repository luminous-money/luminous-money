import { useState } from "react";
import { Link } from "wouter";

import { UNALLOCATED } from "../../shared/funds.js";
import {
  HoldingsLine,
  MoveMoneyDialog,
  NewFundDialog,
  TargetProgress,
} from "../components/Funds.js";
import { add, formatMoney, isMoney, isNegative, isZero, negate } from "../lib/decimal.js";
import { formatDay } from "../lib/format.js";
import { explain, useCanManage, useCanWrite, useFunds, useFundStars } from "../lib/queries.js";
import { Loading } from "../components/Loading.js";
import { Info } from "../components/Info.js";

const money = (a: { number: string; currency: string }) => formatMoney(a.number, a.currency);

/**
 * Goals (Budgets and goals): money set aside, for saving. Net worth, what's in funds (budgets
 * and goals), and Unallocated, with where it sits: the accounts no fund owns, less what funds
 * hold besides their own accounts. Each goal's balance (red below zero), what it holds when
 * that's more than money, description, the accounts it owns and progress toward its target;
 * Move money (write) and New goal (manage); muted and archived ones folded away below. When
 * funds claim shares the accounts don't have, a warning that leads to Notifications. With none
 * yet, what goals are for and how to start.
 */
export function GoalsPage({ book }: { book: string }) {
  const listing = useFunds(book);
  const stars = new Set(useFundStars(book).data?.map((s) => s.toLowerCase()));
  const canWrite = useCanWrite(book);
  const canManage = useCanManage(book);
  const [moving, setMoving] = useState(false);
  const [creating, setCreating] = useState(false);
  const data = listing.data;
  const goals = data?.funds.filter((f) => f.kind === "goal") ?? [];
  const active = goals.filter((f) => !f.archived && !f.muted);
  const muted = goals.filter((f) => !f.archived && f.muted);
  const archived = goals.filter((f) => f.archived);
  const href = (name: string) => `/books/${book}/funds/${encodeURIComponent(name)}`;
  // Funds claiming shares the accounts don't have: a sale nobody gave a fund to (Funds B).
  const over = (data?.unallocated_holdings ?? []).filter(
    (h) => !isMoney(h.amount.currency) && isNegative(h.amount.number)
  );

  return (
    <main>
      <header className="page-head home-head">
        <div>
          <h1 className="with-info">
            Goals
            {active.length > 0 && (
              <Info label="About goals">
                Starred goals (★ on a goal&apos;s page) are on your home page.
              </Info>
            )}
          </h1>
          <p className="muted">Money set aside, and what it&apos;s for</p>
        </div>
        <div className="actions">
          {canWrite && (data?.funds.length ?? 0) > 0 && (
            <button type="button" onClick={() => setMoving(true)}>
              Move money
            </button>
          )}
          {canManage && (
            <button type="button" className="primary" onClick={() => setCreating(true)}>
              New goal
            </button>
          )}
        </div>
      </header>

      {listing.isPending && <Loading />}
      {listing.error && <p className="card error">{explain(listing.error)}</p>}

      {data && goals.length === 0 && (
        <section className="card funds-empty" aria-label="About goals">
          <h2>Say what your money is for</h2>
          <p>
            Accounts say where your money is; goals say what it&apos;s for: an emergency fund, a
            wedding, the next roof, retirement. Money goes into a goal when you say so: on a
            transaction&apos;s split (&ldquo;Emergency&rdquo;), by moving money, or because its
            account belongs to it (a retirement account to Retirement). Whatever isn&apos;t in a
            fund is {UNALLOCATED}.
          </p>
          {canManage ? (
            <p>
              Start with <strong>New goal</strong>, then move money into it, or give it an account.
            </p>
          ) : (
            <p className="muted">Someone who manages this book can set goals up.</p>
          )}
        </section>
      )}

      {data && data.funds.length > 0 && (
        <section className="card fund-totals" aria-label="Totals">
          <dl>
            <div>
              <dt>Net worth</dt>
              <dd className="num">{money(data.net_worth)}</dd>
            </div>
            <div>
              <dt>In funds</dt>
              <dd className="num">
                {formatMoney(
                  add(data.net_worth.number, negate(data.unallocated.number)),
                  data.currency
                )}
              </dd>
            </div>
            <div>
              <dt className="with-info">
                {UNALLOCATED}
                <Info label={`About ${UNALLOCATED}`}>
                  <p>
                    {UNALLOCATED} is everything that isn&apos;t in a budget or a goal: the accounts
                    no fund owns, less what funds set aside in them.
                  </p>
                  {data.unpriced && data.unpriced.length > 0 && (
                    <p>Left out of net worth, with no price yet: {data.unpriced.join(", ")}.</p>
                  )}
                </Info>
              </dt>
              <dd className={`num${isNegative(data.unallocated.number) ? " negative" : ""}`}>
                {money(data.unallocated)}
              </dd>
            </div>
          </dl>
          <HoldingsLine holdings={data.unallocated_holdings} currency={data.currency} />
          {(data.pooled ?? []).length > 0 && (
            <details className="pooled">
              <summary className="small">Where {UNALLOCATED} sits</summary>
              <ul className="plain-list small">
                {data.pooled!.map((p) => (
                  <li key={p.account}>
                    <Link href={`/books/${book}/accounts/${encodeURIComponent(p.account)}`}>
                      {p.account}
                    </Link>
                    <span className={`num${isNegative(p.value.number) ? " negative" : ""}`}>
                      {money(p.value)}
                    </span>
                  </li>
                ))}
                {!isZero(data.set_aside.number) && (
                  <li>
                    <span>Less what funds set aside there</span>
                    <span className="num">
                      {formatMoney(negate(data.set_aside.number), data.currency)}
                    </span>
                  </li>
                )}
              </ul>
            </details>
          )}
          {over.length > 0 && (
            <p className="small warning" role="alert">
              Your funds hold{" "}
              {over
                .map((h) => formatMoney(negate(h.amount.number), h.amount.currency))
                .join(" and ")}{" "}
              more than your accounts do.{" "}
              <Link href={`/books/${book}/notifications`}>See what needs a fund ›</Link>
            </p>
          )}
        </section>
      )}

      {active.length > 0 && (
        <section className="stack" aria-label="Your goals">
          {active.map((f) => (
            <Link key={f.name} href={href(f.name)} className="card link account-card fund-card">
              <div className="account-card-top">
                <h2>
                  {f.name}
                  {stars.has(f.name.toLowerCase()) && (
                    <span className="fund-starred" title="Starred: on the home page">
                      {" "}
                      ★
                    </span>
                  )}
                </h2>
                <span className={`balance${isNegative(f.value.number) ? " negative" : ""}`}>
                  {money(f.value)}
                </span>
              </div>
              <HoldingsLine holdings={f.holdings} currency={data!.currency} />
              {f.description && <p className="muted small">{f.description}</p>}
              {f.accounts && f.accounts.length > 0 && (
                <p className="muted small">Owns {f.accounts.join(", ")}</p>
              )}
              <TargetProgress fund={f} />
            </Link>
          ))}
        </section>
      )}

      {muted.length > 0 && (
        <details className="card muted-funds">
          <summary>Muted ({muted.length})</summary>
          <ul className="plain-list">
            {muted.map((f) => (
              <li key={f.name}>
                <Link href={href(f.name)}>{f.name}</Link>{" "}
                <span className={`num small${isNegative(f.value.number) ? " negative" : ""}`}>
                  {money(f.value)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {archived.length > 0 && (
        <details className="card archived-funds">
          <summary>Archived ({archived.length})</summary>
          <ul className="plain-list">
            {archived.map((f) => (
              <li key={f.name}>
                <Link href={href(f.name)}>{f.name}</Link>{" "}
                <span className="small muted">archived {formatDay(f.archived!)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {moving && <MoveMoneyDialog book={book} onClose={() => setMoving(false)} />}
      {creating && (
        <NewFundDialog
          book={book}
          kind="goal"
          listing={data}
          onCreated={() => setCreating(false)}
          onCancel={() => setCreating(false)}
        />
      )}
    </main>
  );
}

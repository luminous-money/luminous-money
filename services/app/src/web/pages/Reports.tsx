import type { Breakdown } from "@luminous-money/ledger-graphs-api";
import { Link, useLocation } from "wouter";

import { UNALLOCATED } from "../../shared/funds.js";
import { hasTags } from "../../shared/tags.js";

import {
  BreakdownBarsChart,
  BreakdownChart,
  CashFlowChart,
  NetWorthChart,
} from "../components/Charts.js";
import { countingAs } from "../components/Outflow.js";
import { MoreBelow, usePaging } from "../components/Paged.js";
import { TagChips, tagList, TagInput } from "../components/Tags.js";
import { shortName } from "../lib/accounts.js";
import type { BreakdownOptions, ReportReading } from "../lib/appApi.js";
import { useChartTheme } from "../lib/chartTheme.js";
import type { JournalFilter } from "../lib/ledger.js";
import { formatMoney, negate } from "../lib/decimal.js";
import { formatAmount } from "../lib/format.js";
import { useParam, useParams, withBack } from "../lib/navigation.js";
import {
  explain,
  useAccounts,
  useBreakdownReport,
  useCashFlowReport,
  useFunds,
  useJournal,
  useLargestReport,
  useNetWorthReport,
  useTags,
} from "../lib/queries.js";
import { Info } from "../components/Info.js";
import { Loading, Updating } from "../components/Loading.js";
import { MonthRange } from "../components/MonthRange.js";
import { addMonths, lastDay, monthName, thisMonth, type MonthSpan } from "../lib/months.js";

// The same order as the charts' palette (lib/chartTheme.ts), so a row's dot matches its slice.
const PALETTE = [
  "#3c9a4a",
  "#2f6fd6",
  "#d9a441",
  "#8e5bc9",
  "#d0603f",
  "#2aa3a3",
  "#c94f8a",
  "#7a8c3b",
];

/**
 * Reports: cash flow over 6 months, where the money goes (or comes from) as a donut you can
 * drill into, this month's largest expenses, and net worth over 24 months. Each counts
 * unconfirmed transactions. Cash flow is what came into and went out of the cashflow accounts
 * (shared/cashflow.ts): no lens's and no fund's. The breakdown and the largest count what goals
 * paid for unless asked to leave it out (`?goals=without`: a once-in-decades roof from its
 * goal, say, as budgets leave it out), a choice that's the breakdown's, beside its lens.
 *
 * Filtered by tags (M17, `?tag=`, repeated): cash flow, the breakdown and the largest count only
 * the splits with every one (a receipt's tagged item, not the rest of it); the breakdown starts on All time and the largest covers all
 * time (a tag is usually a trip or a project, not this month's); net worth, which is balances,
 * is set aside.
 *
 * The breakdown's spending is read as outflows (Loans step 2: what's paid into a loan or escrow that counts as
 * spending is spending, and what escrow pays for isn't counted again), or as the expense accounts
 * are booked (`?lens=expenses`), the traditional P&L view.
 *
 * The breakdown is of expenses, income, or spending by the fund that paid (`?side=funds`:
 * budgets, goals and Unallocated, muted funds as one "Muted" slice; a slice opens its fund).
 * Where it is (`?side=`, `?of=` the account drilled into, `?from=` and `?through=` its months, and
 * `?chart=bars`) is in the address, so coming back from one of its transactions finds it where it
 * was.
 */
export function Reports({ book }: { book: string }) {
  const [, navigate] = useLocation();
  const sideParam = useParam("side");
  const where: Where = {
    tags: useParams("tag").filter(Boolean),
    lens: useParam("lens") === "expenses" ? "expenses" : "outflows",
    noGoals: useParam("goals") === "without",
    side: (["income", "funds"] as const).find((side) => side === sideParam) ?? "expenses",
    of: useParam("of") ?? undefined,
    from: monthParam(useParam("from"), true),
    through: monthParam(useParam("through")),
    chart: useParam("chart") === "bars" ? "bars" : "pie",
  };
  const { tags, lens, noGoals } = where;
  const reading = { tags, lens, noGoals };
  const bookTags = useTags(book);
  const base = `/books/${book}/reports`;
  const query = (change: Partial<Where> = {}) => {
    const at = { ...where, ...change };
    return [
      ...at.tags.map((tag) => `tag=${encodeURIComponent(tag)}`),
      ...(at.lens === "expenses" ? ["lens=expenses"] : []),
      ...(at.noGoals ? ["goals=without"] : []),
      ...(at.side !== "expenses" ? [`side=${at.side}`] : []),
      ...(at.of ? [`of=${encodeURIComponent(at.of)}`] : []),
      ...(at.from ? [`from=${at.from}`] : []),
      ...(at.through ? [`through=${at.through}`] : []),
      ...(at.chart === "bars" ? ["chart=bars"] : []),
    ].join("&");
  };
  const go = (change: Partial<Where>) => {
    const q = query(change);
    navigate(q ? `${base}?${q}` : base, { replace: true });
  };
  const here = query() ? `${base}?${query()}` : base;
  return (
    <main>
      <header className="page-head">
        <h1>Reports</h1>
        <p className="muted">Unconfirmed transactions count.</p>
      </header>
      <div className="stack">
        <section className="card report-filter" aria-label="Filter by tag">
          <TagInput
            label="Filter by tag"
            value={tags}
            choices={bookTags.data ?? []}
            allowNew={false}
            placeholder={bookTags.data?.length ? "Filter by tag" : "No tags yet"}
            onChange={(chosen) =>
              go({ tags: chosen, of: undefined, from: undefined, through: undefined })
            }
          />
          {tags.length > 0 && (
            <p className="small muted">
              Only splits tagged {tagList(tags)}.{" "}
              <Link
                href={withBack(
                  `/books/${book}/transactions?${query({ lens: "outflows", noGoals: false, side: "expenses", of: undefined, from: undefined, through: undefined, chart: "pie" })}`,
                  here
                )}
              >
                See them
              </Link>
            </p>
          )}
        </section>
        <CashFlowCard book={book} tags={tags} />
        <BreakdownCard
          book={book}
          reading={reading}
          view={where}
          onView={(at) => go(at)}
          onReading={(change) => go(change)}
          here={here}
        />
        <LargestCard book={book} reading={reading} here={here} />
        {tags.length ? (
          <p className="card small muted">Net worth isn't filtered by tag: it's balances.</p>
        ) : (
          <NetWorthCard book={book} />
        )}
      </div>
    </main>
  );
}

/** Where Reports are: how they read the books, and where the breakdown is. */
type Where = Required<Pick<ReportReading, "tags" | "lens" | "noGoals">> & BreakdownView;

function Pending({ error, height }: { error: unknown; height: number }) {
  return error ? (
    <p className="error">{explain(error)}</p>
  ) : (
    <div className="chart-placeholder" style={{ height }} aria-busy="true" />
  );
}

/** How the breakdown (and the largest) read spending: as outflows or as booked, and whether
 * what goals paid for counts. */
function SpendingAs({
  lens,
  noGoals,
  onChange,
}: {
  lens: ReportReading["lens"];
  noGoals: boolean;
  onChange: (change: Partial<Pick<Where, "lens" | "noGoals">>) => void;
}) {
  return (
    <div className="report-lens">
      <div className="segmented" role="radiogroup" aria-label="Spending as">
        {(
          [
            ["outflows", "Outflows"],
            ["expenses", "Expenses"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={lens === value}
            className={lens === value ? "on" : ""}
            onClick={() => onChange({ lens: value })}
          >
            {label}
          </button>
        ))}
      </div>
      <p className="small muted">
        {lens === "outflows"
          ? "Spending as it leaves your hands: a loan's whole payment and escrow count each month (for accounts that count as spending), and what escrow pays isn't counted again."
          : "Spending as the books have it: only expense accounts, so a loan's principal and escrow aren't spending, and the tax bill is, when it's paid."}
      </p>
      <label className="check small">
        <input
          type="checkbox"
          checked={noGoals}
          onChange={(e) => onChange({ noGoals: e.target.checked })}
        />
        Leave out what goals paid for
      </label>
    </div>
  );
}

function CashFlowCard({ book, tags }: { book: string; tags: string[] }) {
  const report = useCashFlowReport(book, tags);
  const theme = useChartTheme();
  const d = report.data;
  const money = (n: number) => formatAmount(n, d!.currency);
  return (
    <section className="card report" aria-label="Cash flow">
      <h2 className="section-title with-info">
        Cash flow
        <Info label="About cash flow">
          <p>
            What came into and went out of your cashflow accounts: the money you can spend
            (checking, savings, cards, and any account set so on its page).
          </p>
          <p>
            Pay that lands there is in, spending from them is out, and so is money moved to an
            account that isn&apos;t one: principal, escrow, a 401(k) or a 529. Moves between them
            aren&apos;t, nor buying shares (selling counts its gain or loss), nor what happens
            inside the others (a 401(k)&apos;s dividends, escrow paying the tax bill).
          </p>
        </Info>
      </h2>
      {!d ? (
        <Pending error={report.error} height={300} />
      ) : (
        <>
          <p className="small muted">The last {d.months.length} months, this one so far</p>
          <CashFlowChart data={d} theme={theme} />
          <dl className="report-totals">
            <div>
              <dt>In</dt>
              <dd className="num">{money(d.totals.in)}</dd>
            </div>
            <div>
              <dt>Out</dt>
              <dd className="num">{money(d.totals.out)}</dd>
            </div>
            <div>
              <dt>Net</dt>
              <dd className="num">{money(d.totals.net)}</dd>
            </div>
            <div>
              <dt>Average a month</dt>
              <dd className="num">{money(d.totals.average_net)}</dd>
            </div>
          </dl>
        </>
      )}
    </section>
  );
}

/** A month in the address (YYYY-MM), or, for `from`, "start" (the first there is). */
const monthParam = (param: string | null, start = false): string | undefined =>
  param && (/^\d{4}-(0[1-9]|1[0-2])$/.test(param) || (start && param === "start"))
    ? param
    : undefined;

/** Where the breakdown is: expenses or income, the account drilled into, if any, the months it
 * covers (by default the last 6 through this one, or with tags all of them: a tag is often a
 * trip, done with), and as a donut or a bar a month. */
type BreakdownView = {
  side: BreakdownOptions["side"];
  of?: string | undefined;
  from?: string | undefined;
  through?: string | undefined;
  chart: "pie" | "bars";
};

/** What the breakdown's months come to, as its captions and the empty card say it: one month
 * ("in Sep 2026", "this month"), or a range. */
function covers(span: MonthSpan, first: string) {
  const one = span.from === span.through;
  if (one) {
    if (span.through === thisMonth())
      return { caption: "this month", summed: "this month so far", nothing: "this month" };
    const words = `in ${monthName(span.from)}`;
    return { caption: words, summed: words, nothing: words };
  }
  const from = span.from === "start" ? first : span.from;
  const range = `${monthName(from)} – ${monthName(span.through)}`;
  return { caption: "per month", summed: `over ${range}`, nothing: `in ${range}` };
}

/** Pie or Bars, drawn small. */
function ChartIcon({ kind }: { kind: "pie" | "bars" }) {
  return (
    <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden fill="currentColor">
      {kind === "pie" ? (
        <path d="M10 2a8 8 0 1 0 8 8h-3a5 5 0 1 1-5-5Zm1 0v7h7a7 7 0 0 0-7-7Z" />
      ) : (
        <>
          <rect x="2" y="9" width="4" height="9" rx="1" />
          <rect x="8" y="3" width="4" height="15" rx="1" />
          <rect x="14" y="6" width="4" height="12" rx="1" />
        </>
      )}
    </svg>
  );
}

/** A breakdown's slices and Other as each month's summed, not averaged: what the bars add up
 * to. */
function summed(data: Breakdown): Breakdown {
  const sum = (amount: (m: Breakdown["byMonth"][number]) => number) =>
    data.byMonth.reduce((n, m) => n + amount(m), 0);
  return {
    ...data,
    total: sum((m) => m.total),
    slices: data.slices.map((s, i) => ({ ...s, amount: sum((m) => m.amounts[i] ?? 0) })),
    other: data.other && { ...data.other, amount: sum((m) => m.other) },
  };
}

function BreakdownCard({
  book,
  reading,
  view,
  onView,
  onReading,
  here,
}: {
  book: string;
  reading: ReportReading;
  view: BreakdownView;
  onView: (view: BreakdownView) => void;
  /** Its lens and whether what goals paid for counts (the largest reads them too). */
  onReading: (change: Partial<Pick<Where, "lens" | "noGoals">>) => void;
  here: string;
}) {
  const { side, of, chart } = view;
  const tags = reading.tags ?? [];
  const through = view.through ?? thisMonth();
  const span: MonthSpan = {
    from: view.from ?? (tags.length ? "start" : addMonths(through, -5)),
    through,
  };
  // Drilled into: each level's account under the root, outermost first.
  const parts = of?.split(":") ?? [];
  const path = parts.slice(1).map((_, i) => parts.slice(0, i + 2).join(":"));
  const setPath = (to: string[]) => onView({ ...view, of: to.at(-1) });
  const report = useBreakdownReport(book, {
    side,
    depth: 1,
    ...span,
    of,
    ...reading,
  });
  const theme = useChartTheme();
  const d = report.data;
  const [, navigate] = useLocation();
  const byFund = side === "funds";
  // By fund, a slice opens its fund (but Muted's and Unallocated's, which aren't one).
  const drill = (account: string) => {
    if (!byFund) return onView({ ...view, of: account });
    const fund = account.split(":").slice(1).join(":");
    if (fund !== "Muted" && fund !== UNALLOCATED)
      navigate(withBack(`/books/${book}/funds/${encodeURIComponent(fund)}`, here));
  };
  const { caption, summed: over, nothing } = covers(span, d?.from ?? span.from);
  // A bar a month: tapping one narrows to its month; at one month, to the category tapped.
  const narrow =
    span.from !== span.through
      ? (month: string) => onView({ ...view, from: month, through: month })
      : undefined;
  // The bars, and the list under them, are each month's amounts as they were.
  const listed = d && chart === "bars" ? summed(d) : d;

  return (
    <section className="card report" aria-label="Breakdown">
      <h2 className="section-title">Breakdown</h2>
      <SpendingAs lens={reading.lens} noGoals={!!reading.noGoals} onChange={onReading} />
      <div className="breakdown-controls">
        <div className="segmented" role="radiogroup" aria-label="Breakdown of">
          {(["expenses", "income", "funds"] as const).map((s) => (
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={side === s}
              className={side === s ? "on" : ""}
              onClick={() => onView({ ...view, side: s, of: undefined })}
            >
              {s === "expenses" ? "Expenses" : s === "income" ? "Income" : "Funds"}
            </button>
          ))}
        </div>
        <MonthRange label="Months" value={span} onChange={(at) => onView({ ...view, ...at })} />
        <div className="segmented chart-kind" role="radiogroup" aria-label="Chart">
          {(["pie", "bars"] as const).map((value) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={chart === value}
              aria-label={value === "pie" ? "Pie" : "Bars"}
              title={value === "pie" ? "Pie" : "Bars"}
              className={chart === value ? "on" : ""}
              onClick={() => onView({ ...view, chart: value })}
            >
              <ChartIcon kind={value} />
            </button>
          ))}
        </div>
        {byFund ? (
          <p className="small muted">Spending by the fund that paid.</p>
        ) : (
          path.length > 0 && (
            <nav className="small breadcrumb" aria-label="Drilled into">
              <button type="button" className="plain" onClick={() => setPath([])}>
                {side === "expenses" ? "Expenses" : "Income"}
              </button>
              {path.map((account, i) => (
                <span key={account}>
                  {" › "}
                  {i === path.length - 1 ? (
                    <span>{account.split(":").at(-1)}</span>
                  ) : (
                    <button
                      type="button"
                      className="plain"
                      onClick={() => setPath(path.slice(0, i + 1))}
                    >
                      {account.split(":").at(-1)}
                    </button>
                  )}
                </span>
              ))}
            </nav>
          )
        )}
      </div>
      {!d || !listed ? (
        <Pending error={report.error} height={420} />
      ) : (
        // Kept on screen while a change of months, lens or level loads, and saying so.
        <Updating busy={report.isPlaceholderData}>
          {d.slices.length === 0 ? (
            <p className="muted">Nothing {nothing}.</p>
          ) : chart === "bars" ? (
            <>
              <p className="small muted">
                <strong className="num">{formatAmount(listed.total, d.currency)}</strong> {over}
              </p>
              <BreakdownBarsChart
                data={d}
                theme={theme}
                onSelect={drill}
                {...(narrow ? { onMonth: narrow } : {})}
              />
              <BreakdownList data={listed} onSelect={drill} />
            </>
          ) : (
            <>
              <BreakdownChart data={d} caption={caption} theme={theme} onSelect={drill} />
              <BreakdownList data={listed} onSelect={drill} />
            </>
          )}
        </Updating>
      )}
      {d && !byFund && (
        <BreakdownTransactions
          book={book}
          side={side}
          of={d.of}
          span={span}
          reading={reading}
          here={here}
        />
      )}
    </section>
  );
}

/**
 * Every split under what's broken down (the root, or the account drilled into) in its months, in a
 * small window at the bottom of the card: the book's journal as Transactions lists it (newest
 * first from the months' last day, older pages as it scrolls, to their first), each
 * transaction's splits under that account, as the report reads
 * them: with only the tags chosen, and without what's kept out of budgets if it's left out. A
 * split, not the transaction: a receipt's groceries, not the whole receipt (Kael, 2026-11-23).
 * Read as outflows, the journal is lensed as the report is: what's paid into an account that
 * counts as spending here is a split here (Rent and mortgage shows the mortgage's payments), and
 * what escrow pays for isn't one again. Income reads as earned, positive.
 */
function BreakdownTransactions({
  book,
  side,
  of,
  span,
  reading,
  here,
}: {
  book: string;
  side: BreakdownOptions["side"];
  of: string;
  span: MonthSpan;
  reading: ReportReading;
  here: string;
}) {
  const accounts = useAccounts(book);
  if (!accounts.data) return null;
  const outflows = reading.lens !== "expenses";
  const counted = outflows ? countingAs(accounts.data, of).map((a) => a.name) : [];
  return (
    <BreakdownJournal
      book={book}
      side={side}
      of={of}
      filter={{
        accounts: [of, ...counted],
        tags: reading.tags ?? [],
        ...(outflows ? { lens: "outflows" as const } : {}),
      }}
      noGoals={!!reading.noGoals}
      since={span.from === "start" ? undefined : `${span.from}-01`}
      until={lastDay(span.through)}
      here={here}
    />
  );
}

function BreakdownJournal({
  book,
  side,
  of,
  filter,
  noGoals = false,
  since,
  until,
  here,
}: {
  book: string;
  side: BreakdownOptions["side"];
  of: string;
  filter: JournalFilter;
  /** Leave out the splits goals paid all of. */
  noGoals?: boolean;
  /** The first day listed (none: from the start), and the last. */
  since?: string | undefined;
  until: string;
  here: string;
}) {
  const [, navigate] = useLocation();
  const journal = useJournal(book, until, filter);
  // Newest first: once a page reaches back before the first day, there's nothing older to load.
  const loaded = journal.data?.pages.flatMap((page) => page.rows) ?? [];
  const pastStart = !!since && (loaded.at(-1)?.date ?? since) < since;
  const pages = { ...journal, hasNextPage: journal.hasNextPage && !pastStart };
  const { rows: all, list, end } = usePaging(pages);
  const rows = since ? all.filter((row) => row.date >= since) : all;
  const listing = useFunds(book, noGoals).data;
  const goals = new Set((listing?.funds ?? []).filter((f) => f.kind === "goal").map((f) => f.name));
  const goalsPaid = (p: { funds?: { fund: string }[] }) =>
    noGoals && !!p.funds?.length && p.funds.every((share) => goals.has(share.fund));
  const name = of.split(":").at(-1)!;
  const splits = rows.flatMap((row) =>
    row.postings
      .filter(
        (p) =>
          (p.account === of || p.account.startsWith(`${of}:`)) &&
          hasTags(p.tags, filter.tags ?? []) &&
          !goalsPaid(p)
      )
      .map((p, i) => ({ row, split: p, key: `${row.id}:${i}` }))
  );
  return (
    <section className="breakdown-transactions" aria-label={`Transactions under ${name}`}>
      <h3 className="small muted">Transactions under {name}</h3>
      <div className="breakdown-scroll">
        {pages.error ? (
          <p className="error small">{explain(pages.error)}</p>
        ) : !pages.data ? (
          <Loading />
        ) : (
          <Updating busy={pages.isPlaceholderData}>
            {splits.length === 0 && !pages.hasNextPage ? (
              <p className="muted small">None.</p>
            ) : (
              <ol className="ledger journal" aria-label={`Transactions under ${name}`} ref={list}>
                {splits.map(({ row, split, key }) => (
                  <li key={key} data-row={row.id}>
                    <button
                      type="button"
                      className={`ledger-row${row.flag === "!" || split.flag === "!" ? " unconfirmed" : ""}`}
                      onClick={() =>
                        navigate(withBack(`/books/${book}/transactions/${row.id}`, here))
                      }
                    >
                      <span className="ledger-date">{row.date}</span>
                      <span className="ledger-what">
                        <span className="ledger-payee">
                          {row.payee ?? row.narration ?? "(no description)"}
                          <TagChips tags={split.tags ?? []} />
                        </span>
                        <span className="ledger-account muted">
                          {split.account === of ? name : split.account.slice(of.length + 1)}
                          {split.memo && ` · ${split.memo}`}
                          {split.outflow_of && ` · paid into ${shortName(split.outflow_of)}`}
                          {row.flag === "!" && " · unconfirmed"}
                        </span>
                      </span>
                      <span className="ledger-numbers">
                        <span className="amount">
                          {split.amount
                            ? formatMoney(
                                side === "income"
                                  ? negate(split.amount.number)
                                  : split.amount.number,
                                split.amount.currency
                              )
                            : "?"}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </Updating>
        )}
        <MoreBelow pages={pages} end={end} />
      </div>
    </section>
  );
}

function BreakdownList({
  data,
  onSelect,
}: {
  data: Breakdown;
  onSelect: (account: string) => void;
}) {
  const money = (n: number) => formatAmount(n, data.currency);
  const row = (label: string, amount: number, share: number, color: string) => (
    <>
      <span className="dot" style={{ background: color }} aria-hidden />
      <span className="breakdown-label">{label}</span>
      <span className="muted small">{Math.round(share * 100)}%</span>
      <span className="num">{money(amount)}</span>
    </>
  );
  return (
    <ul className="breakdown-list" aria-label="Categories">
      {data.slices.map((s, i) => (
        <li key={s.account}>
          {/* A leaf opens too (Kael, 2026-11-14): its own transactions, below. Not the one
              that's what's open now ("Groceries (itself)"). */}
          {s.account !== data.of ? (
            <button type="button" className="breakdown-row" onClick={() => onSelect(s.account)}>
              {row(s.label, s.amount, s.share, PALETTE[i % PALETTE.length]!)}
              <span className="chart-open" aria-hidden>
                ›
              </span>
            </button>
          ) : (
            <div className="breakdown-row">
              {row(s.label, s.amount, s.share, PALETTE[i % PALETTE.length]!)}
              <span className="chart-open" aria-hidden />
            </div>
          )}
        </li>
      ))}
      {data.other && (
        <li>
          <div className="breakdown-row" title={data.other.accounts.map(shortName).join(", ")}>
            {row(
              `Other (${data.other.accounts.length})`,
              data.other.amount,
              data.other.share,
              "var(--muted)"
            )}
            <span className="chart-open" aria-hidden />
          </div>
        </li>
      )}
    </ul>
  );
}

function LargestCard({
  book,
  reading,
  here,
}: {
  book: string;
  reading: ReportReading;
  here: string;
}) {
  const tags = reading.tags ?? [];
  const report = useLargestReport(book, reading);
  return (
    <section className="card report" aria-label="Largest transactions">
      <h2 className="section-title">
        {tags.length ? "Largest tagged transactions" : "Largest transactions this month"}
      </h2>
      {!report.data ? (
        <Pending error={report.error} height={240} />
      ) : report.data.transactions.length === 0 ? (
        <p className="muted">
          {tags.length ? "No spending with these tags." : "No spending yet this month."}
        </p>
      ) : (
        <ol className="largest-list">
          {report.data.transactions.map((t) => (
            <li key={t.transaction}>
              <Link
                href={withBack(`/books/${book}/transactions/${t.transaction}`, here)}
                className="largest-row"
              >
                <span>
                  <span className="largest-name">
                    {t.payee ?? t.narration ?? "(no description)"}
                  </span>
                  <span className="small muted">
                    {t.date} · {shortName(t.account)}
                  </span>
                </span>
                <span className="num">{formatAmount(t.amount, report.data!.currency, true)}</span>
              </Link>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function NetWorthCard({ book }: { book: string }) {
  const report = useNetWorthReport(book);
  const theme = useChartTheme();
  const d = report.data;
  const last = d?.months.at(-1);
  const first = d?.months[0];
  return (
    <section className="card report" aria-label="Net worth">
      <h2 className="section-title">Net worth</h2>
      {!d || !last || !first ? (
        <Pending error={report.error} height={280} />
      ) : (
        <>
          <p className="spending-figure num">{formatAmount(last.net, d.currency)}</p>
          <p className="small muted">
            {last.net >= first.net ? "Up" : "Down"}{" "}
            {formatAmount(Math.abs(last.net - first.net), d.currency)} over {d.months.length} months
          </p>
          <NetWorthChart data={d} theme={theme} />
          {d.unpriced.length > 0 && (
            <p className="small muted">Not counted, with no price: {d.unpriced.join(", ")}.</p>
          )}
        </>
      )}
    </section>
  );
}

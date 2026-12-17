import type { Breakdown } from "@luminous-money/ledger-graphs-api";
import type { PartClick } from "@luminous-money/ledger-graphs-ui";
import { ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, useState, type MouseEvent } from "react";
import { Link, useLocation, useSearch } from "wouter";

import { UNALLOCATED } from "../../shared/funds.js";
import { hasTags } from "../../shared/tags.js";

import {
  BreakdownBarsChart,
  BreakdownChart,
  CashFlowChart,
  NetWorthChart,
} from "../components/Charts.js";
import { MoreBelow, usePaging } from "../components/Paged.js";
import { TagChips, tagList, TagInput } from "../components/Tags.js";
import { shortName } from "../lib/accounts.js";
import type { BreakdownOptions, FlowSplit, LevelBreakdown, ReportReading } from "../lib/appApi.js";
import {
  drilledInto,
  EMPTY,
  leftOut,
  levelsQuery,
  PAGE,
  parseLevels,
  toggled,
  withLevel,
  type Level,
  type Levels,
} from "../lib/breakdownLevels.js";
import { toggles, useLongPress } from "../lib/longPress.js";
import { useChartTheme } from "../lib/chartTheme.js";
import type { JournalFilter } from "../lib/ledger.js";
import { formatMoney, negate } from "../lib/decimal.js";
import { formatAmount, today } from "../lib/format.js";
import { useParam, useParams, withBack } from "../lib/navigation.js";
import {
  explain,
  useBreakdownReport,
  useCashFlowReport,
  useFlowSplits,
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
 * goal, say, as budgets leave it out), a choice that's the breakdown's, beside Cash flow or
 * Actual.
 *
 * Filtered by tags (M17, `?tag=`, repeated): cash flow, the breakdown and the largest count only
 * the splits with every one (a receipt's tagged item, not the rest of it); the breakdown starts on All time and the largest covers all
 * time (a tag is usually a trip or a project, not this month's); net worth, which is balances,
 * is set aside.
 *
 * The breakdown (and the largest) read the books as cash flow (Kael, 2026-12-05): the cash flow
 * card's In and Out by category, its totals the card's (server/reports.ts), money moved to other
 * accounts "To …" or "From …"; or as booked (`?lens=actual`), plain double-entry income and
 * expenses, to compare it with.
 *
 * The breakdown is of In or Out (Income or Expenses, as booked), or spending by the fund that
 * paid (`?side=funds`:
 * budgets, goals and Unallocated, muted funds as one "Muted" slice; a slice opens its fund).
 * Where it is (`?side=`, `?of=` the account drilled into, `?from=` and `?through=` its months, and
 * `?chart=bars`) is in the address, so coming back from one of its transactions finds it where it
 * was; so is what each level leaves out and how many categories it shows (lib/breakdownLevels.ts).
 *
 * Leaving out (Kael, 2026-12-15): Cmd- or Ctrl-click (a long press on a phone) a category, in the
 * chart or the list, or a transaction, to break the rest down without it; again to bring it back,
 * and a tap on a transaction left out brings it back too. Other's Cmd-click leaves out what's in
 * it; its tap shows 6 more. The "Leave out" list above the chart has the level's every account.
 */
export function Reports({ book }: { book: string }) {
  const [, navigate] = useLocation();
  const sideParam = useParam("side");
  const where: Where = {
    tags: useParams("tag").filter(Boolean),
    lens: useParam("lens") === "actual" ? "actual" : "cashflow",
    noGoals: useParam("goals") === "without",
    side: (["income", "funds"] as const).find((side) => side === sideParam) ?? "expenses",
    of: useParam("of") ?? undefined,
    from: monthParam(useParam("from"), true),
    through: monthParam(useParam("through")),
    chart: useParam("chart") === "bars" ? "bars" : "pie",
    levels: parseLevels(useSearch()),
  };
  const { tags, lens, noGoals } = where;
  const reading = { tags, lens, noGoals };
  const bookTags = useTags(book);
  const base = `/books/${book}/reports`;
  const query = (change: Partial<Where> = {}) => {
    const at = { ...where, ...change };
    return [
      ...at.tags.map((tag) => `tag=${encodeURIComponent(tag)}`),
      ...(at.lens === "actual" ? ["lens=actual"] : []),
      ...(at.noGoals ? ["goals=without"] : []),
      ...(at.side !== "expenses" ? [`side=${at.side}`] : []),
      ...(at.of ? [`of=${encodeURIComponent(at.of)}`] : []),
      ...(at.from ? [`from=${at.from}`] : []),
      ...(at.through ? [`through=${at.through}`] : []),
      ...(at.chart === "bars" ? ["chart=bars"] : []),
      ...levelsQuery(at.levels),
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
                  `/books/${book}/transactions?${query({ lens: "cashflow", noGoals: false, side: "expenses", of: undefined, from: undefined, through: undefined, chart: "pie", levels: new Map() })}`,
                  here
                )}
              >
                See them
              </Link>
            </p>
          )}
        </section>
        <CashFlowCard
          book={book}
          tags={tags}
          // The month chosen is the breakdown's, when it covers one: one state for both.
          selected={where.from && where.from === where.through ? where.from : undefined}
          onMonth={(month) =>
            month === undefined
              ? go({ from: undefined, through: undefined })
              : // A month chosen (Kael, 2026-12-17): the breakdown is that month's, as it is at
                // first otherwise.
                go({
                  from: month,
                  through: month,
                  lens: "cashflow",
                  noGoals: false,
                  side: "expenses",
                  of: undefined,
                  chart: "pie",
                  levels: new Map(),
                })
          }
        />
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

/** What a breakdown side is called: In and Out as cash flow, Income and Expenses as booked. */
const sideName = (side: "expenses" | "income", lens: ReportReading["lens"]) =>
  lens === "actual"
    ? side === "expenses"
      ? "Expenses"
      : "Income"
    : side === "expenses"
      ? "Out"
      : "In";

/** How the breakdown (and the largest) read the books: as cash flow or as booked, and whether
 * what goals paid for counts. */
function ReadAs({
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
      <div className="segmented" role="radiogroup" aria-label="Read as">
        {(
          [
            ["cashflow", "Cash flow"],
            ["actual", "Actual"],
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
        {lens === "actual" ? (
          "Income and expenses as the books have them: gross pay and everything it paid for, a loan's interest but not its principal, and the tax bill when escrow pays it. Money moved between your own accounts isn't here."
        ) : (
          <>
            The cash flow above, split by where it came from and where it went: money in and out of
            your cashflow accounts (checking, savings, cards). <strong>In</strong> is pay as it
            landed, after taxes and deductions, plus refunds and money back from your other
            accounts. <strong>Out</strong> is spending, a loan&apos;s whole payment, and money you
            moved to other accounts, like a 401(k), an HSA or a 529: it left your cash, though it
            isn&apos;t an expense. Actual shows income and expenses as booked.
          </>
        )}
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

function CashFlowCard({
  book,
  tags,
  selected,
  onMonth,
}: {
  book: string;
  tags: string[];
  /** The month chosen (YYYY-MM), if any: the totals are its own, the chart's others dimmed. */
  selected: string | undefined;
  /** A month tapped: chosen, or (the one chosen) all of them again, `undefined`. */
  onMonth: (month: string | undefined) => void;
}) {
  const report = useCashFlowReport(book, tags);
  const theme = useChartTheme();
  const d = report.data;
  const money = (n: number) => formatAmount(n, d!.currency);
  // Its months are all here already: choosing one needs nothing more from the server.
  const month = d?.months.find((m) => m.month === selected);
  const days = month ? Number((month.partial ? today() : lastDay(month.month)).slice(8, 10)) : 0;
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
          {month ? (
            <p className="small muted">
              {monthName(month.month)}
              {month.partial && " so far"} ·{" "}
              <button type="button" className="plain" onClick={() => onMonth(undefined)}>
                All {d.months.length} months
              </button>
            </p>
          ) : (
            <p className="small muted">
              The last {d.months.length} months, this one so far. Tap a month to see it alone.
            </p>
          )}
          <CashFlowChart
            data={d}
            theme={theme}
            selected={month?.month}
            onMonth={(m) => onMonth(m === month?.month ? undefined : m)}
          />
          <dl className="report-totals" aria-label={month ? monthName(month.month) : "All months"}>
            <div>
              <dt>In</dt>
              <dd className="num">{money(month ? month.in : d.totals.in)}</dd>
            </div>
            <div>
              <dt>Out</dt>
              <dd className="num">{money(month ? month.out : d.totals.out)}</dd>
            </div>
            <div>
              <dt>Net</dt>
              <dd className="num">{money(month ? month.net : d.totals.net)}</dd>
            </div>
            {month ? (
              <div>
                <dt>Average a day</dt>
                <dd className="num">{money(Math.round((month.net / days) * 100) / 100)}</dd>
              </div>
            ) : (
              <div>
                <dt>Average a month</dt>
                <dd className="num">{money(d.totals.average_net)}</dd>
              </div>
            )}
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
 * trip, done with), as a donut or a bar a month, and what each level leaves out. */
type BreakdownView = {
  side: BreakdownOptions["side"];
  of?: string | undefined;
  from?: string | undefined;
  through?: string | undefined;
  chart: "pie" | "bars";
  levels: Levels;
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
  // Drilled into: each level's account under the root, outermost first. A breadcrumb keeps
  // what each level leaves out; drilling in starts the level afresh.
  const parts = of?.split(":") ?? [];
  const path = parts.slice(1).map((_, i) => parts.slice(0, i + 2).join(":"));
  const setPath = (to: string[]) => onView({ ...view, of: to.at(-1) });
  // This level: what it leaves out, and how many categories it shows.
  const key = of ?? side;
  const level = view.levels.get(key) ?? EMPTY;
  const setLevel = (change: Partial<Level>) =>
    onView({ ...view, levels: withLevel(view.levels, key, { ...level, ...change }) });
  const toggleAccount = (account: string) =>
    setLevel({ accounts: toggled(level.accounts, account) });
  const toggleTransaction = (id: string) =>
    setLevel({ transactions: toggled(level.transactions, id) });
  const [choosing, setChoosing] = useState<string | null>(null);
  const leaving = choosing === key || level.accounts.length > 0 || level.transactions.length > 0;
  const report = useBreakdownReport(book, {
    side,
    depth: 1,
    ...span,
    of,
    ...reading,
    ...(level.size !== PAGE ? { slices: level.size } : {}),
    ...(level.accounts.length ? { exclude: level.accounts } : {}),
    ...(level.transactions.length ? { excludeTransactions: level.transactions } : {}),
  });
  const theme = useChartTheme();
  const d = report.data;
  const [, navigate] = useLocation();
  const byFund = side === "funds";
  // By fund, a slice opens its fund (but Muted's and Unallocated's, which aren't one).
  const drill = (account: string) => {
    if (!byFund) return onView({ ...view, of: account, levels: drilledInto(view.levels, account) });
    const fund = account.split(":").slice(1).join(":");
    if (fund !== "Muted" && fund !== UNALLOCATED)
      navigate(withBack(`/books/${book}/funds/${encodeURIComponent(fund)}`, here));
  };
  // A category: opened, or (Cmd, Ctrl, a long press) left out. Other: 6 more, or what's in it
  // left out.
  const part = (account: string, toggle: boolean) =>
    toggle ? toggleAccount(account) : drill(account);
  const other = (accounts: string[], toggle: boolean) =>
    toggle
      ? setLevel({ accounts: [...new Set([...level.accounts, ...accounts])] })
      : setLevel({ size: level.size + PAGE });
  const onPart = (account: string, click: PartClick) => part(account, click.keys.toggle);
  const onOther = (accounts: string[], click: PartClick) => other(accounts, click.keys.toggle);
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
      <ReadAs lens={reading.lens} noGoals={!!reading.noGoals} onChange={onReading} />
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
              {s === "funds" ? "Funds" : sideName(s, reading.lens)}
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
        {!leaving && (
          <button type="button" className="plain small" onClick={() => setChoosing(key)}>
            Leave out…
          </button>
        )}
        {byFund ? (
          <p className="small muted">Spending by the fund that paid.</p>
        ) : (
          path.length > 0 && (
            <nav className="small breadcrumb" aria-label="Drilled into">
              <button type="button" className="plain" onClick={() => setPath([])}>
                {sideName(side, reading.lens)}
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
      {leaving && (
        <LeaveOut
          key={key}
          level={level}
          accounts={d?.level ?? []}
          transactions={d?.left_out ?? []}
          currency={d?.currency}
          startOpen={choosing === key}
          onAccount={toggleAccount}
          onTransaction={toggleTransaction}
          onClosed={() => setChoosing(null)}
        />
      )}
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
                onSelect={onPart}
                onOther={onOther}
                {...(narrow ? { onMonth: narrow } : {})}
              />
              <BreakdownList data={listed} onPart={part} onOther={other} />
            </>
          ) : (
            <>
              <BreakdownChart
                data={d}
                caption={caption}
                theme={theme}
                onSelect={onPart}
                onOther={onOther}
              />
              <BreakdownList data={listed} onPart={part} onOther={other} />
            </>
          )}
        </Updating>
      )}
      {d &&
        !byFund &&
        (reading.lens === "actual" ? (
          <BreakdownJournal
            book={book}
            side={side}
            of={d.of}
            filter={{ accounts: [d.of], tags: reading.tags ?? [] }}
            noGoals={!!reading.noGoals}
            since={span.from === "start" ? undefined : `${span.from}-01`}
            until={lastDay(span.through)}
            here={here}
            level={level}
            onToggle={toggleTransaction}
          />
        ) : (
          <FlowTransactions
            book={book}
            side={side}
            of={of}
            span={span}
            reading={reading}
            here={here}
            level={level}
            onToggle={toggleTransaction}
          />
        ))}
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
 * As booked (Actual); under Cash flow, FlowTransactions. Income reads as earned, positive.
 */
function BreakdownJournal({
  book,
  side,
  of,
  filter,
  noGoals = false,
  since,
  until,
  here,
  level,
  onToggle,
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
  /** What the level leaves out: its accounts' splits aren't listed; its transactions are,
   * faded. */
  level: Level;
  onToggle: (transaction: string) => void;
}) {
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
          !leftOut(level.accounts, p.account) &&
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
                  <WindowRow
                    key={key}
                    id={row.id}
                    left={level.transactions.includes(row.id)}
                    onToggle={onToggle}
                    href={withBack(`/books/${book}/transactions/${row.id}`, here)}
                    className={`ledger-row${row.flag === "!" || split.flag === "!" ? " unconfirmed" : ""}`}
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
                        {row.flag === "!" && " · unconfirmed"}
                        {level.transactions.includes(row.id) && " · left out"}
                      </span>
                    </span>
                    <span className="ledger-numbers">
                      <span className="amount">
                        {split.amount
                          ? formatMoney(
                              side === "income" ? negate(split.amount.number) : split.amount.number,
                              split.amount.currency
                            )
                          : "?"}
                      </span>
                    </span>
                  </WindowRow>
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

/** How many of a Cash flow breakdown's splits show at first, and each "Show more" adds. */
const FLOW_PAGE = 100;

/**
 * Under Cash flow, the breakdown's window lists what it counts: each split's share of its
 * transaction's flow (server/reports.ts), In's or Out's, under the account drilled into if any,
 * in its months, newest first. So a paycheck shows its net pay under its income, a mortgage
 * payment its parts under what they count as, and a 401(k) contribution from checking under the
 * 401(k).
 */
function FlowTransactions({
  book,
  side,
  of,
  span,
  reading,
  here,
  level,
  onToggle,
}: {
  book: string;
  side: "expenses" | "income";
  of: string | undefined;
  span: MonthSpan;
  reading: ReportReading;
  here: string;
  /** What the level leaves out: its accounts' splits aren't listed; its transactions are,
   * faded. */
  level: Level;
  onToggle: (transaction: string) => void;
}) {
  const report = useFlowSplits(book, { side, depth: 1, ...span, of, ...reading });
  const [shown, setShown] = useState(FLOW_PAGE);
  const name = of ? of.split(":").at(-1)! : sideName(side, reading.lens);
  const splits = (report.data?.splits ?? []).filter((s) => !leftOut(level.accounts, s.account));
  const label = (split: FlowSplit) =>
    of
      ? split.account === of
        ? name
        : split.account.slice(of.length + 1)
      : shortName(split.account);
  return (
    <section className="breakdown-transactions" aria-label={`Transactions under ${name}`}>
      <h3 className="small muted">Transactions under {name}</h3>
      <div className="breakdown-scroll">
        {report.error ? (
          <p className="error small">{explain(report.error)}</p>
        ) : !report.data ? (
          <Loading />
        ) : (
          <Updating busy={report.isPlaceholderData}>
            {splits.length === 0 ? (
              <p className="muted small">None.</p>
            ) : (
              <ol className="ledger journal" aria-label={`Transactions under ${name}`}>
                {splits.slice(0, shown).map((split, i) => (
                  <WindowRow
                    key={`${split.transaction}:${i}`}
                    id={split.transaction}
                    left={level.transactions.includes(split.transaction)}
                    onToggle={onToggle}
                    href={withBack(`/books/${book}/transactions/${split.transaction}`, here)}
                    className={`ledger-row${split.unconfirmed ? " unconfirmed" : ""}`}
                  >
                    <span className="ledger-date">{split.date}</span>
                    <span className="ledger-what">
                      <span className="ledger-payee">
                        {split.payee ?? split.narration ?? "(no description)"}
                        <TagChips tags={split.tags} />
                      </span>
                      <span className="ledger-account muted">
                        {label(split)}
                        {split.memo && ` · ${split.memo}`}
                        {split.flag === "!" && " · unconfirmed"}
                        {level.transactions.includes(split.transaction) && " · left out"}
                      </span>
                    </span>
                    <span className="ledger-numbers">
                      <span className="amount">{formatMoney(split.amount, split.currency)}</span>
                    </span>
                  </WindowRow>
                ))}
              </ol>
            )}
            {splits.length > shown && (
              <p className="small">
                <button
                  type="button"
                  className="plain"
                  onClick={() => setShown((n) => n + FLOW_PAGE)}
                >
                  Show more
                </button>
              </p>
            )}
          </Updating>
        )}
      </div>
    </section>
  );
}

/**
 * A transaction in the breakdown's window: a link to it (so it opens in a new tab from the
 * browser's own menu), unless it's left out, when a tap brings it back. Cmd- or Ctrl-click, or a
 * long press, leaves it out or brings it back.
 */
function WindowRow({
  id,
  left,
  onToggle,
  href,
  className,
  children,
}: {
  id: string;
  left: boolean;
  onToggle: (transaction: string) => void;
  href: string;
  className: string;
  children: React.ReactNode;
}) {
  const press = useLongPress()(() => onToggle(id));
  return (
    <li
      data-row={id}
      className={left ? "left-out" : undefined}
      {...press}
      // Before the link: it ignores a Cmd-click (the browser would open a tab) and would open
      // one left out.
      onClickCapture={(e) => {
        press.onClickCapture(e);
        if (e.isPropagationStopped()) return;
        if (left || toggles(e)) {
          e.preventDefault();
          e.stopPropagation();
          onToggle(id);
        }
      }}
    >
      <Link href={href} className={className}>
        {children}
      </Link>
    </li>
  );
}

/**
 * What a breakdown level leaves out, above its chart: a dropdown (Kael, 2026-12-17), closed it
 * says what's left out; open, the level's every account with something in its months (left out
 * or not) to tick, then each transaction left out as a line, which a tap brings back.
 */
function LeaveOut({
  level,
  accounts,
  transactions,
  currency,
  startOpen,
  onAccount,
  onTransaction,
  onClosed,
}: {
  level: Level;
  accounts: LevelBreakdown["level"];
  /** The transactions left out, as the server read them (none yet while it loads). */
  transactions: LevelBreakdown["left_out"];
  currency: string | undefined;
  startOpen: boolean;
  onAccount: (account: string) => void;
  onTransaction: (transaction: string) => void;
  /** Closed: with nothing left out, it goes away again. */
  onClosed: () => void;
}) {
  const [open, setOpen] = useState(startOpen);
  const box = useRef<HTMLDivElement>(null);
  const close = () => {
    setOpen(false);
    onClosed();
  };
  // A tap outside, or Escape, closes it.
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) close();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  });
  const known = new Map(accounts.map((a) => [a.account, a.label]));
  const listed = [
    ...accounts,
    // Left out, but with nothing in these months (or not yet loaded): still shown, to bring back.
    ...level.accounts
      .filter((account) => !known.has(account))
      .map((account) => ({ account, label: shortName(account) })),
  ];
  const read = new Map(transactions.map((t) => [t.transaction, t]));
  const line = (id: string) => {
    const t = read.get(id);
    if (!t?.date) return "A transaction with nothing here";
    const amount =
      t.amount === null || !currency ? "" : ` | ${formatAmount(t.amount, currency, true)}`;
    return `${t.date} | ${t.payee ?? "(no description)"}${amount}`;
  };
  const names = level.accounts.map((a) => known.get(a) ?? shortName(a));
  const count = level.transactions.length;
  const said = [
    names.length > 2 ? `${names.slice(0, 2).join(", ")} +${names.length - 2}` : names.join(", "),
    count ? `${count} ${count === 1 ? "transaction" : "transactions"}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const menu = useId();
  return (
    <section className="breakdown-leave-out" aria-label="Leave out" ref={box}>
      <button
        type="button"
        className="leave-out-button"
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={menu}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <span className="muted">Left out:</span> <span>{said || "nothing"}</span>
        <ChevronDown aria-hidden size={16} />
      </button>
      {open && (
        <div className="leave-out-menu" id={menu}>
          {count > 0 && (
            <>
              <h4 className="small muted">Transactions</h4>
              <ul className="leave-out-transactions" aria-label="Transactions left out">
                {level.transactions.map((id) => (
                  <li key={id}>
                    <button
                      type="button"
                      className="plain"
                      title="Bring it back"
                      onClick={() => onTransaction(id)}
                    >
                      {line(id)}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          <h4 className="small muted">Accounts</h4>
          <div className="leave-out-accounts" role="group" aria-label="Accounts left out">
            {listed.map((a) => (
              <label key={a.account} className="check">
                <input
                  type="checkbox"
                  checked={level.accounts.includes(a.account)}
                  onChange={() => onAccount(a.account)}
                />
                {a.label}
              </label>
            ))}
          </div>
          <p className="small muted">
            Cmd- or Ctrl-click a category or a transaction (long-press on a phone) to leave it out
            or bring it back; tap a transaction here to bring it back.
          </p>
        </div>
      )}
    </section>
  );
}

function BreakdownList({
  data,
  onPart,
  onOther,
}: {
  data: Breakdown;
  /** A category tapped: `toggle` with Cmd, Ctrl or a long press. */
  onPart: (account: string, toggle: boolean) => void;
  onOther: (accounts: string[], toggle: boolean) => void;
}) {
  const press = useLongPress();
  const money = (n: number) => formatAmount(n, data.currency);
  const row = (label: string, amount: number, share: number, color: string) => (
    <>
      <span className="dot" style={{ background: color }} aria-hidden />
      <span className="breakdown-label">{label}</span>
      <span className="muted small">{Math.round(share * 100)}%</span>
      <span className="num">{money(amount)}</span>
    </>
  );
  const other = data.other;
  return (
    <ul className="breakdown-list" aria-label="Categories">
      {data.slices.map((s, i) => (
        <li key={s.account}>
          {/* A leaf opens too (Kael, 2026-11-14): its own transactions, below. Not the one
              that's what's open now ("Groceries (itself)"). */}
          {s.account !== data.of ? (
            <button
              type="button"
              className="breakdown-row"
              onClick={(e: MouseEvent) => onPart(s.account, toggles(e))}
              {...press(() => onPart(s.account, true))}
            >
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
      {other && (
        <li>
          {/* Tapped, 6 more of what's in it (Kael, 2026-12-15): a page at a time, to all of
              them. */}
          <button
            type="button"
            className="breakdown-row"
            title={other.accounts.map(shortName).join(", ")}
            aria-label={`Other (${other.accounts.length}): show ${Math.min(PAGE, other.accounts.length)} more`}
            onClick={(e: MouseEvent) => onOther(other.accounts, toggles(e))}
            {...press(() => onOther(other.accounts, true))}
          >
            {row(`Other (${other.accounts.length})`, other.amount, other.share, "var(--muted)")}
            <span className="chart-open" aria-hidden>
              +
            </span>
          </button>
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

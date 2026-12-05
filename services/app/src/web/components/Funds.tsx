/**
 * Funds on screen (Budgets and goals). `FundsReadout` is a transaction's Funds section, a
 * read-out of what its splits do to each fund (its page, New transaction, a schedule's
 * template); `FundChips` shows what a transaction did on rows and cards; `FundChoice` is a review
 * card's fund (on the category's split); `MoveMoneyDialog` and `NewFundDialog` move money (and
 * shares) and set a budget or goal up from anywhere; the cards are home's Budgets and Goals.
 */
import { useEffect, useId, useMemo, useState, type ReactNode, type SyntheticEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { createPortal } from "react-dom";
import { Link } from "wouter";

import {
  fundName,
  typeOf,
  UNALLOCATED,
  withFund,
  wholeFundOf,
  type FundBook,
  type FundLine,
} from "../../shared/funds.js";
import {
  add,
  formatMoney,
  isDecimal,
  isMoney,
  isNegative,
  isZero,
  negate,
} from "../lib/decimal.js";
import { today } from "../lib/format.js";
import { effects, fundBookOf, holdingsOf, pickable, shortOf, signedMoney } from "../lib/funds.js";
import type { Fund, Funds } from "../lib/ledger.js";
import { withBack } from "../lib/navigation.js";
import {
  explain,
  useAccounts,
  useBookSettings,
  useCreateFund,
  useCreateLink,
  useDeleteMove,
  useFunds,
  useMoveFunds,
  useMoveFundsBatch,
  usePatchMove,
  usePrices,
  useSetBudget,
  useSetFundStar,
  useStarredFunds,
} from "../lib/queries.js";
import { defaultStart, type Period } from "../lib/budgets.js";
import {
  BudgetBar,
  LeftoverChoice,
  leftoverBody,
  leftWords,
  PeriodFields,
  type Leftover,
} from "./Budget.js";

type PostingLike = Parameters<typeof withFund>[0][number] & {
  cost?: { number?: string | null; total?: string | null; currency?: string | null } | null;
  price?: { number: string; currency: string } | null;
};

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const money = (a: { number: string; currency: string }) => formatMoney(a.number, a.currency);

/** Money with its cents, however it was typed: "500" is "500.00" (and "1.505" stays). */
export const fixed = (number: string) => {
  const [whole = "0", fraction = ""] = number.replace(/^-/, "").split(".");
  return `${isNegative(number) ? "-" : ""}${whole}.${fraction.padEnd(2, "0")}`;
};

/** An amount as it's written: money with its cents, shares as typed. */
export const written = (number: string, currency: string) =>
  isMoney(currency) ? fixed(number) : number;

/** What funds read from the book (its listing and chart), once both are there. */
export function useFundBook(book: string): {
  listing: Funds | undefined;
  book: FundBook | undefined;
} {
  const listing = useFunds(book).data;
  const accounts = useAccounts(book).data;
  const found = useMemo(
    () => (listing && accounts ? fundBookOf(listing, accounts) : undefined),
    [listing, accounts]
  );
  return { listing, book: found };
}

/**
 * A transaction's Funds section: a read-out, not an editor. What its splits do to each fund
 * (Unallocated last), as the ledger will read them; a split's own Fund is where that's changed.
 * A share it takes from a fund that doesn't have it is said (it can't be saved by hand); nothing
 * shows when it moves no fund. `saved` is the transaction as saved, so what it already did is
 * given back first.
 */
export function FundsReadout({
  book,
  postings,
  saved,
  date,
  onShort,
}: {
  book: string;
  /** Its splits as they stand (null while they don't read). */
  postings: PostingLike[] | null;
  saved?: PostingLike[] | null;
  date: string;
  /** Told whether it takes a share no fund has to give (it can't be saved then). */
  onShort?: (problem: string | null) => void;
}) {
  const { listing, book: fundBook } = useFundBook(book);
  const now = fundBook && postings ? effects(postings, fundBook, date) : null;
  const before = fundBook && saved ? effects(saved, fundBook, date) : null;
  const short = listing && now ? shortOf(now, before, holdingsOf(listing)) : [];
  const problem = short.length
    ? `It takes ${short.map((s) => `${money({ number: s.takes, currency: s.currency })} from ${s.fund}, which has ${money({ number: s.had, currency: s.currency })}`).join("; and ")}: name the fund whose shares they are on its splits`
    : null;
  useEffect(() => onShort?.(problem), [problem, onShort]);
  if (!listing?.funds.length || !now) return null;
  const moved = now.filter((e) => e.fund !== UNALLOCATED || now.length > 1);
  return (
    <section className="card funds-readout" aria-label="Funds">
      <h2 className="section-title">Funds</h2>
      {moved.length ? (
        <ul className="funds-effects">
          {now.map((e) => (
            <li key={e.fund}>
              <span>{e.fund}</span>
              <span className="num">
                {e.amounts.map((a) => signedMoney(a.number, a.currency)).join(" and ")}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="small muted">It moves no fund: all of it is Unallocated's.</p>
      )}
      <p className="small muted">
        From its splits: each one's Fund, or what its account belongs to.
      </p>
      {problem && (
        <p className="small error" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}

/** A transaction's lines as chips, one per fund: "to Emergency", "from Wedding" (long names cut
 * short), or just "Emergency" for a fund on both sides of a trade; the lines in the title. */
export function FundChips({ lines }: { lines?: FundLine[] | null }) {
  if (!lines?.length) return null;
  const funds = [...new Set(lines.map((l) => l.fund))];
  return (
    <span className="tags fund-chips" aria-label="Funds">
      {funds.map((fund) => {
        const mine = lines.filter((l) => l.fund === fund);
        const outs = mine.some((l) => isNegative(l.amount.number));
        const ins = mine.some((l) => !isNegative(l.amount.number));
        const way = outs && ins ? "" : outs ? "from" : "to";
        return (
          <span
            key={fund}
            className={`tag fund-chip ${way === "from" ? "out" : way === "to" ? "in" : "both"}`}
            title={`${fund} ${mine.map((l) => signedMoney(l.amount.number, l.amount.currency)).join(" and ")}`}
            aria-label={way ? `${way} ${fund}` : fund}
          >
            {way && `${way} `}
            <span className="fund-chip-name">{fund}</span>
          </span>
        );
      })}
    </span>
  );
}

/**
 * A review card's fund: a select naming the fund on what the category is (its expense or income
 * split, or a transfer's receiving side), as a whole transaction's fund is; for a trade, From fund
 * and To fund (To following From). Blank, it's what the accounts belong to (said beside it).
 * Splits that name several funds show as chips with Edit… (its page). Only when the book has
 * funds. `suggested` (a sale that takes shares Unallocated doesn't have) is shown as chosen until
 * something is.
 */
export function FundChoice({
  book,
  transaction: t,
  here,
  disabled,
  suggested,
  onChange,
}: {
  book: string;
  transaction: { id: string; date: string; postings: PostingLike[] };
  /** Where Edit… comes back to. */
  here: string;
  disabled?: boolean;
  suggested?: string | null;
  onChange: (postings: PostingLike[]) => void;
}) {
  const { listing, book: fundBook } = useFundBook(book);
  if (!listing || !fundBook || !listing.funds.some((f) => !f.archived)) return null;
  const onSheet = (p: PostingLike) => {
    const type = typeOf(fundBook, p.account);
    return type === "asset" || type === "liability";
  };
  const whole = wholeFundOf(t.postings, fundBook);
  const named = [...new Set(t.postings.map((p) => p.fund).filter((f): f is string => !!f))];
  const shown = (fund: string | null | undefined) => fund || (!named.length && suggested) || "";
  const options = (value: string, kind?: "budget" | "goal") => (
    <>
      <option value="">{kind === "goal" ? "Unallocated" : "By its accounts"}</option>
      <option value={UNALLOCATED}>{UNALLOCATED}</option>
      {pickable(listing, kind, value).map((f) => (
        <option key={f.name} value={f.name}>
          {f.name}
          {!named.length && f.name === suggested ? " (suggested)" : ""}
        </option>
      ))}
    </>
  );
  const isTrade =
    t.postings.length >= 2 &&
    t.postings.every(onSheet) &&
    new Set(t.postings.map((p) => p.units?.currency ?? "")).size === 2;
  if (isTrade) {
    const going = t.postings.filter((p) => p.units && isNegative(p.units.number));
    const coming = t.postings.filter((p) => p.units && !isNegative(p.units.number));
    const fundOf = (ps: PostingLike[]) => {
      const found = [...new Set(ps.map((p) => p.fund ?? ""))];
      return found.length === 1 ? found[0]! : null;
    };
    const from = fundOf(going);
    const to = fundOf(coming);
    if (from === null || to === null)
      return <FundsChipsLink book={book} id={t.id} here={here} funds={named} />;
    const write = (fromFund: string, toFund: string) =>
      onChange(
        t.postings.map((p) => {
          const fund = p.units && isNegative(p.units.number) ? fromFund : toFund;
          return { ...p, fund: fund || null };
        })
      );
    return (
      <span className="fund-choice small fund-trade">
        <label>
          From fund{" "}
          <select
            aria-label="From fund"
            value={shown(from)}
            disabled={disabled}
            onChange={(e) => write(e.target.value, to === from || !to ? e.target.value : to)}
          >
            {options(shown(from), "goal")}
          </select>
        </label>{" "}
        <label>
          To fund{" "}
          <select
            aria-label="To fund"
            value={shown(to)}
            disabled={disabled}
            onChange={(e) => write(from, e.target.value)}
          >
            {options(shown(to), "goal")}
          </select>
        </label>
      </span>
    );
  }
  if (whole === null) return <FundsChipsLink book={book} id={t.id} here={here} funds={named} />;
  const spending = t.postings.some((p) => typeOf(fundBook, p.account) === "expense");
  return (
    <label className="fund-choice small">
      Fund{" "}
      <select
        aria-label="Fund"
        value={shown(whole)}
        disabled={disabled}
        onChange={(e) => onChange(withFund(t.postings, e.target.value || null, fundBook))}
      >
        {options(shown(whole), spending ? undefined : "goal")}
      </select>
    </label>
  );
}

/** The funds a transaction's splits name, as chips: a schedule's, say. */
export function FundNames({ postings }: { postings: { fund?: string | null }[] }) {
  const funds = [...new Set(postings.flatMap((p) => (p.fund ? [p.fund] : [])))];
  if (!funds.length) return null;
  return (
    <span className="tags fund-chips" aria-label="Funds">
      {funds.map((f) => (
        <span key={f} className="tag fund-chip both">
          <span className="fund-chip-name">{f}</span>
        </span>
      ))}
    </span>
  );
}

/** Several funds named on a review card: the names, and Edit… (its page). */
function FundsChipsLink({
  book,
  id,
  here,
  funds,
}: {
  book: string;
  id: string;
  here: string;
  funds: string[];
}) {
  return (
    <p className="fund-choice small">
      <span className="tags fund-chips" aria-label="Funds">
        {funds.map((f) => (
          <span key={f} className="tag fund-chip both">
            <span className="fund-chip-name">{f}</span>
          </span>
        ))}
      </span>{" "}
      <Link href={withBack(`/books/${book}/transactions/${id}`, here)}>Edit…</Link>
    </p>
  );
}

/** Events inside a dialog don't reach what it was opened from (a portal still bubbles through
 * React's tree): a tap here isn't a swipe, and its form isn't the page's. */
const contain = (e: SyntheticEvent) => e.stopPropagation();

/** A dialog over everything: full screen on phones, centered on anything wider. */
export function Dialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const titleId = useId();
  return createPortal(
    <div
      className="dialog-backdrop"
      onPointerDown={contain}
      onPointerMove={contain}
      onPointerUp={contain}
      onClick={contain}
      onKeyDown={(e) => {
        contain(e);
        if (e.key === "Escape") onClose();
      }}
    >
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 id={titleId}>{title}</h2>
        {children}
      </div>
    </div>,
    document.body
  );
}

/** A form in a dialog: submitting it never submits the page's form around the dialog's opener. */
export function DialogForm({
  onSubmit,
  children,
  label,
}: {
  onSubmit: () => void;
  children: ReactNode;
  label?: string;
}) {
  return (
    <form
      className="editor"
      aria-label={label}
      onSubmit={(e) => {
        e.preventDefault();
        // React carries a portal's events up its own tree: without this, the form the dialog
        // was opened from (a transaction's editor) would be submitted too.
        e.stopPropagation();
        onSubmit();
      }}
    >
      {children}
    </form>
  );
}

/** An amount as typed ("$2,500"), as a number the ledger takes, or null if it isn't a positive
 * one. Money is written with its cents; shares as typed. */
export function typedAmount(text: string, currency = "USD"): string | null {
  const clean = text.replace(/[$,\s]/g, "");
  return isDecimal(clean) && !isNegative(clean) && !isZero(clean) ? written(clean, currency) : null;
}

/** A fund's name and balance, as pickers show them: "Emergency · $12,000.00". */
const withBalance = (name: string, value: { number: string; currency: string }) =>
  `${name} · ${money(value)}`;

/** A day as the dialogs show it: "Nov 3". */
const shortDay = (date: string) =>
  new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });

type AmountRow = { key: number; amount: string; currency: string; inDollars: boolean };
let nextAmount = 0;
const amountRow = (currency: string): AmountRow => ({
  key: nextAmount++,
  amount: "",
  currency,
  inDollars: false,
});

/** What a fund (or Unallocated) holds, by commodity, from the funds list. */
const heldBy = (listing: Funds | undefined, name: string) =>
  name === UNALLOCATED
    ? (listing?.unallocated_holdings ?? [])
    : (listing?.funds.find((f) => f.name === name)?.holdings ?? []);

/** One of Move money's amounts: what it moves, in shares (its value beside) or in dollars (what
 * that comes to in shares, at the price on the move's date). */
function MoveAmount({
  book,
  row,
  date,
  operating,
  commodities,
  places,
  removable,
  onChange,
  onRemove,
}: {
  book: string;
  row: AmountRow;
  date: string;
  operating: string;
  commodities: string[];
  places: number;
  removable: boolean;
  onChange: (change: Partial<AmountRow>) => void;
  onRemove: () => void;
}) {
  const share = row.currency !== operating;
  const prices = usePrices(book, share ? row.currency : "", share);
  const price = prices.data?.find((p) => p.date <= date && p.price.currency === operating);
  const typed = row.amount.replace(/[$,\s]/g, "");
  const number = isDecimal(typed) ? Number(typed) : NaN;
  const hint =
    !share || !price || !Number.isFinite(number) || !number
      ? null
      : row.inDollars
        ? `${formatMoney(fixed(typed), operating)} is ${(number / Number(price.price.number)).toFixed(places).replace(/\.?0+$/, "")} ${row.currency} at ${formatMoney(price.price.number, operating)} (${shortDay(price.date)})`
        : `about ${formatMoney((number * Number(price.price.number)).toFixed(2), operating)} at ${formatMoney(price.price.number, operating)} (${shortDay(price.date)})`;
  return (
    <div className="move-amount">
      <div className="move-top">
        <input
          aria-label={`Amount${commodities.length > 1 ? ` of ${share ? row.currency : "Cash"}` : ""}`}
          inputMode="decimal"
          value={row.amount}
          placeholder={!share || row.inDollars ? "0.00" : "0"}
          autoFocus={row.key === 0}
          onChange={(e) => onChange({ amount: e.target.value })}
        />
        {commodities.length > 1 && (
          <select
            aria-label="Of"
            value={row.currency}
            onChange={(e) => onChange({ currency: e.target.value, inDollars: false })}
          >
            {commodities.map((c) => (
              <option key={c} value={c}>
                {c === operating ? "Cash" : c}
              </option>
            ))}
          </select>
        )}
        {removable && (
          <button type="button" className="icon" aria-label="Remove this amount" onClick={onRemove}>
            ×
          </button>
        )}
      </div>
      {share && (
        <span className="segmented" role="group" aria-label={`${row.currency} in`}>
          <button
            type="button"
            aria-pressed={!row.inDollars}
            onClick={() => onChange({ inDollars: false })}
          >
            Shares
          </button>
          <button
            type="button"
            aria-pressed={row.inDollars}
            disabled={!price}
            title={price ? undefined : `${row.currency} has no price on or before ${date}`}
            onClick={() => onChange({ inDollars: true })}
          >
            Dollars
          </button>
        </span>
      )}
      {hint && <p className="small muted">{hint}</p>}
    </div>
  );
}

/** A row's amount in the commodity's own units, as the ledger takes it (null: not one yet). */
function unitsOf(
  row: AmountRow,
  operating: string,
  places: number,
  price: string | undefined
): string | null {
  const typed = typedAmount(row.amount, row.currency === operating ? operating : "USD");
  if (!typed) return null;
  if (row.currency === operating) return typed;
  if (!row.inDollars) return typedAmount(row.amount, row.currency);
  if (!price) return null;
  const shares = (Number(typed) / Number(price)).toFixed(places).replace(/\.?0+$/, "");
  return shares && Number(shares) > 0 ? shares : null;
}

/**
 * Move money (or shares) between funds (either can be Unallocated): from, to, one or more
 * amounts (each of a commodity: in shares or in dollars), date (today) and a note, with what it
 * does spelled out. A share can't be moved from a fund that doesn't have it. Editing a move
 * changes its one amount, and offers Delete.
 */
export function MoveMoneyDialog({
  book,
  start = {},
  move,
  onClose,
}: {
  book: string;
  /** Where it starts from, or goes to; and what, when and why (a cover being replaced). */
  start?: {
    from?: string;
    to?: string;
    amount?: { number: string; currency: string };
    date?: string;
    note?: string;
  };
  /** A move to change. */
  move?: {
    id: string;
    from_fund: string;
    to_fund: string;
    amount: { number: string; currency: string };
    date: string;
    note?: string | null;
    updated_at: string;
  };
  onClose: () => void;
}) {
  const listing = useFunds(book).data;
  const create = useMoveFunds(book);
  const createMany = useMoveFundsBatch(book);
  const patch = usePatchMove(book);
  const remove = useDeleteMove(book);
  const active = listing?.funds.filter((f) => !f.archived) ?? [];
  const operating = listing?.currency ?? move?.amount.currency ?? "USD";
  const first = (not: string) =>
    [UNALLOCATED, ...active.map((f) => f.name)].find((n) => n !== not) ?? "";
  const initialFrom = move?.from_fund ?? start.from ?? UNALLOCATED;
  const [from, setFrom] = useState(initialFrom);
  const [to, setTo] = useState(move?.to_fund ?? start.to ?? first(initialFrom));
  const [rows, setRows] = useState<AmountRow[]>(() => [
    move
      ? { ...amountRow(move.amount.currency), amount: move.amount.number }
      : start.amount
        ? { ...amountRow(start.amount.currency), amount: start.amount.number, key: 0 }
        : { ...amountRow(operating), key: 0 },
  ]);
  const [date, setDate] = useState(move?.date ?? start.date ?? today());
  const [note, setNote] = useState(move?.note ?? start.note ?? "");
  const [error, setError] = useState<string | null>(null);
  const busy = create.isPending || createMany.isPending || patch.isPending || remove.isPending;
  // Prices for dollars typed in, on the move's date (the latest on or before it).
  const client = useQueryClient();
  const priceOf = (c: string) =>
    client
      .getQueryData<{ date: string; price: { number: string; currency: string } }[]>([
        "book",
        book,
        "prices",
        c,
      ])
      ?.find((p) => p.date <= date && p.price.currency === operating)?.price.number;

  // What the From side holds: its shares can be moved; and what's been chosen already.
  const fromHolds = heldBy(listing, from);
  const commodities = [
    ...new Set([
      operating,
      ...fromHolds
        .filter((h) => h.amount.currency !== operating && !isNegative(h.amount.number))
        .map((h) => h.amount.currency)
        .sort(),
      ...rows.map((r) => r.currency),
    ]),
  ];
  // Dollars become shares rounded to the places the book writes them in (at least three).
  const placesOf = (c: string) =>
    Math.min(
      6,
      Math.max(
        3,
        ...(listing
          ? [...listing.funds.flatMap((f) => f.holdings), ...(listing.unallocated_holdings ?? [])]
          : []
        )
          .filter((h) => h.amount.currency === c)
          .map((h) => h.amount.number.split(".")[1]?.length ?? 0)
      )
    );
  const amounts = rows.map((r) => ({
    row: r,
    units: unitsOf(r, operating, placesOf(r.currency), priceOf(r.currency)),
  }));

  const balanceOf = (name: string) =>
    name === UNALLOCATED
      ? listing?.unallocated
      : listing?.funds.find((f) => f.name === name)?.value;
  const options = (keep: string) => {
    const names = [UNALLOCATED, ...active.map((f) => f.name)];
    if (keep && !names.includes(keep)) names.push(keep);
    return names.map((n) => {
      const value = balanceOf(n);
      return (
        <option key={n} value={n}>
          {value ? withBalance(n, value) : n}
          {n !== UNALLOCATED && !active.some((f) => f.name === n) ? " (archived)" : ""}
        </option>
      );
    });
  };
  // A share From doesn't have enough of (counting what this move took, when changing one).
  const short = amounts.find(({ row, units }) => {
    if (!units || row.currency === operating) return false;
    const holds = fromHolds.find((h) => h.amount.currency === row.currency)?.amount.number ?? "0";
    const back =
      move && move.from_fund === from && move.amount.currency === row.currency
        ? move.amount.number
        : "0";
    return isNegative(add(add(holds, back), negate(units)));
  });
  const typedSome = rows.some((r) => r.amount.trim());
  const problem =
    from === to
      ? "Choose two different funds"
      : typedSome && amounts.some(({ row, units }) => row.amount.trim() && !units)
        ? "An amount is a number more than 0, like 2500.00"
        : short
          ? `${from} has ${formatMoney(
              add(
                fromHolds.find((h) => h.amount.currency === short.row.currency)?.amount.number ??
                  "0",
                move && move.from_fund === from && move.amount.currency === short.row.currency
                  ? move.amount.number
                  : "0"
              ),
              short.row.currency
            )}`
          : new Set(rows.map((r) => r.currency)).size !== rows.length
            ? "Each amount is of something different"
            : null;
  const ready = amounts.filter((a) => a.units);
  const effect = ready.length
    ? `${from} ${ready.map((a) => signedMoney(negate(a.units!), a.row.currency)).join(" and ")} → ${to} ${ready.map((a) => signedMoney(a.units!, a.row.currency)).join(" and ")}`
    : null;

  const submit = async () => {
    if (!ready.length || ready.length !== rows.length || problem || busy) return;
    setError(null);
    const body = (a: (typeof ready)[number]) => ({
      date,
      from_fund: from,
      to_fund: to,
      amount: { number: a.units!, currency: a.row.currency },
      note: note.trim() || null,
    });
    try {
      if (move)
        await patch.mutateAsync({
          id: move.id,
          patch: { ...body(ready[0]!), updated_at: move.updated_at },
        });
      else if (ready.length === 1) await create.mutateAsync(body(ready[0]!));
      else await createMany.mutateAsync(ready.map(body));
      onClose();
    } catch (e) {
      setError(explain(e));
    }
  };

  const left = commodities.filter((c) => !rows.some((r) => r.currency === c));
  return (
    <Dialog title={move ? "Change the move" : "Move money"} onClose={onClose}>
      <DialogForm onSubmit={() => void submit()} label="Move money">
        <label>
          From
          <select value={from} onChange={(e) => setFrom(e.target.value)}>
            {options(from)}
          </select>
        </label>
        <label>
          To
          <select value={to} onChange={(e) => setTo(e.target.value)}>
            {options(to)}
          </select>
        </label>
        <fieldset className="move-amounts">
          <legend>Amount</legend>
          {rows.map((r) => (
            <MoveAmount
              key={r.key}
              book={book}
              row={r}
              date={date}
              operating={operating}
              commodities={move ? [r.currency] : commodities}
              places={placesOf(r.currency)}
              removable={rows.length > 1}
              onChange={(change) =>
                setRows((all) => all.map((x) => (x.key === r.key ? { ...x, ...change } : x)))
              }
              onRemove={() => setRows((all) => all.filter((x) => x.key !== r.key))}
            />
          ))}
          {!move && left.length > 0 && (
            <button
              type="button"
              className="plain fund-add"
              onClick={() => setRows((all) => [...all, amountRow(left[0]!)])}
            >
              + Another amount
            </button>
          )}
        </fieldset>
        <label>
          Date
          <input type="date" value={date} required onChange={(e) => setDate(e.target.value)} />
        </label>
        <label>
          <span>
            Note <span className="muted small">(optional)</span>
          </span>
          <input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
        </label>
        <p className={`small${problem ? " error" : " muted"}`} aria-live="polite">
          {problem ?? effect ?? "No account changes: only what the money is for."}
        </p>
        {error && <p className="error">{error}</p>}
        <div className="actions">
          {move && (
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={async () => {
                if (!window.confirm("Delete this move?")) return;
                try {
                  await remove.mutateAsync({ id: move.id, updated_at: move.updated_at });
                  onClose();
                } catch (e) {
                  setError(explain(e));
                }
              }}
            >
              Delete
            </button>
          )}
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="primary"
            disabled={!ready.length || ready.length !== rows.length || !!problem || busy}
          >
            {move ? "Save" : "Move"}
          </button>
        </div>
      </DialogForm>
    </Dialog>
  );
}

/** What's wrong with a fund's name, given the book's funds (`keep`: its own, when renaming). */
export function nameProblem(
  name: string,
  listing: Funds | undefined,
  keep?: string
): string | null {
  const checked = fundName(name);
  if ("problem" in checked) return capitalized(checked.problem);
  const taken = listing?.funds.find(
    (f) => f.name.toLowerCase() === checked.name.toLowerCase() && f.name !== keep
  );
  return taken ? `There's a fund called ${taken.name} already` : null;
}

/** What's wrong with a target as typed (blank is none). */
export const targetProblem = (target: string) =>
  target.trim() && !typedAmount(target) ? "A target is an amount more than 0, like 20000.00" : null;

/**
 * A new budget or goal, starred for whoever made it (on their home page), as an account added is.
 * A budget: its name, the expense account it pays for (optional: more on its page), its amount
 * and period, and what's left at a period's end; its first period starts at the calendar's (this
 * month's first, say), and so does what it owns, so this period's spending counts. A goal: its
 * name, and optionally a description and a target (shown as progress).
 */
export function NewFundDialog({
  book,
  kind,
  listing,
  onCreated,
  onCancel,
}: {
  book: string;
  kind: "budget" | "goal";
  listing: Funds | undefined;
  onCreated: (fund: Fund) => void;
  onCancel: () => void;
}) {
  const create = useCreateFund(book);
  const star = useSetFundStar(book);
  const setBudget = useSetBudget(book);
  const link = useCreateLink(book);
  const settings = useBookSettings(book);
  const accounts = useAccounts(book).data;
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [target, setTarget] = useState("");
  const [account, setAccount] = useState("");
  const [amount, setAmount] = useState("");
  const [period, setPeriod] = useState<Period>({ every: 1, unit: "month" });
  const [custom, setCustom] = useState(false);
  const [leftover, setLeftover] = useState<Leftover>({ value: UNALLOCATED, topUp: false });
  const [error, setError] = useState<string | null>(null);
  const budget = kind === "budget";
  const amountProblem =
    budget && amount && !typedAmount(amount) ? "An amount is more than 0, like 850.00" : null;
  const problem =
    (name.trim() && nameProblem(name, listing)) ||
    (!budget && targetProblem(target)) ||
    amountProblem;
  const ready = !!name.trim() && !problem && (!budget || !!typedAmount(amount));
  const expenses = (accounts ?? [])
    .filter((a) => a.type === "expense" && a.name.includes(":") && !a.close)
    .map((a) => a.name);
  const busy = create.isPending || setBudget.isPending || link.isPending;
  const what = budget ? "budget" : "goal";

  const submit = async () => {
    if (!ready || busy) return;
    setError(null);
    const number = typedAmount(target);
    try {
      const created = await create.mutateAsync({
        name,
        kind,
        muted: false,
        description: description.trim() || null,
        target: !budget && number ? { number, currency: listing?.currency ?? "USD" } : null,
      });
      if (budget) {
        const start = defaultStart(period, today(), settings.data?.week_start ?? 1);
        await setBudget.mutateAsync({
          name: created.name,
          start,
          amount: typedAmount(amount)!,
          ...period,
          ...leftoverBody(leftover),
        });
        if (account) await link.mutateAsync({ account, fund: created.name, date: start });
      }
      await star.mutateAsync({ fund: created.name, starred: true }).catch(() => undefined);
      onCreated(created);
    } catch (e) {
      setError(explain(e));
    }
  };

  return (
    <Dialog title={`New ${what}`} onClose={onCancel}>
      <DialogForm onSubmit={() => void submit()} label={`New ${what}`}>
        <label>
          Name
          <input
            value={name}
            maxLength={60}
            autoFocus
            placeholder={budget ? "e.g. Groceries" : "e.g. Emergency"}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        {budget ? (
          <>
            <label>
              <span>
                Pays for <span className="muted small">(optional: more on its page)</span>
              </span>
              <select
                aria-label="Pays for"
                value={account}
                onChange={(e) => setAccount(e.target.value)}
              >
                <option value="">Only what names it</option>
                {expenses.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
              <span className="small muted">
                Spending there (and under it) is this budget&apos;s.
              </span>
            </label>
            <PeriodFields
              amount={amount}
              onAmount={setAmount}
              period={period}
              onPeriod={setPeriod}
              custom={custom}
              onCustom={setCustom}
            />
            <LeftoverChoice listing={listing} value={leftover} onChange={setLeftover} />
          </>
        ) : (
          <>
            <label>
              <span>
                Description <span className="muted small">(optional)</span>
              </span>
              <input
                value={description}
                maxLength={200}
                placeholder="e.g. Three months of expenses"
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
            <label>
              <span>
                Target <span className="muted small">(optional: shown as progress)</span>
              </span>
              <input
                inputMode="decimal"
                value={target}
                placeholder="0.00"
                onChange={(e) => setTarget(e.target.value)}
              />
            </label>
          </>
        )}
        {problem && <p className="small error">{problem}</p>}
        {error && <p className="error">{error}</p>}
        <div className="actions">
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!ready || busy}>
            Create
          </button>
        </div>
      </DialogForm>
    </Dialog>
  );
}

/** What a fund (or Unallocated) holds, when that's more than money: "$4,000.00 · 100 FXAIX".
 * A holding below zero is red. */
export function HoldingsLine({
  holdings,
  currency,
}: {
  holdings?: { amount: { number: string; currency: string } }[];
  currency: string;
}) {
  if (!holdings?.some((h) => h.amount.currency !== currency)) return null;
  return (
    <p className="small muted fund-holdings">
      {holdings.map((h, i) => (
        <span key={h.amount.currency}>
          {i > 0 && " · "}
          <span className={isNegative(h.amount.number) ? "negative" : undefined}>
            {money(h.amount)}
          </span>
        </span>
      ))}
    </p>
  );
}

/** A fund's progress toward its target: the filled line, and what's to go (display only:
 * nothing fills a fund by itself). */
export function TargetProgress({ fund }: { fund: Fund }) {
  if (!fund.target) return null;
  const left = { ...fund.target, number: add(fund.target.number, negate(fund.value.number)) };
  return (
    <div className="fund-target">
      <BudgetBar
        kind="goal"
        budget={fund.target}
        spent={fund.value}
        label={`${fund.name}'s target`}
      />
      <span className="small muted">
        {leftWords("goal", left)} · target {money(fund.target)}
      </span>
    </div>
  );
}

/** Home's Goals card: the goals the user starred (only when there are any), each with its
 * balance (and progress, with a target), and All goals ›. */
export function GoalsCard({ book }: { book: string }) {
  const { funds } = useStarredFunds(book, "goal");
  if (!funds?.length) return null;
  return (
    <section className="card home-card" aria-label="Goals">
      <h2 className="section-title">Goals</h2>
      <ul className="home-list">
        {funds.map((f) => (
          <li key={f.name}>
            <Link href={`/books/${book}/funds/${encodeURIComponent(f.name)}`} className="home-row">
              <span className="home-row-top">
                <span className="home-row-name">{f.name}</span>
                <span className={`num${isNegative(f.value.number) ? " negative" : ""}`}>
                  {money(f.value)}
                </span>
              </span>
              {f.target && (
                <BudgetBar
                  kind="goal"
                  budget={f.target}
                  spent={f.value}
                  label={`${f.name}'s target`}
                />
              )}
            </Link>
          </li>
        ))}
      </ul>
      <p className="small home-all">
        <Link href={`/books/${book}/goals`}>All goals ›</Link>
      </p>
    </section>
  );
}

import { useState } from "react";
import { Link, useLocation } from "wouter";
import { AskLuButton } from "../components/Lu.js";

import { UNALLOCATED } from "../../shared/funds.js";
import {
  Dialog,
  DialogForm,
  MoveMoneyDialog,
  nameProblem,
  TargetProgress,
  targetProblem,
  typedAmount,
} from "../components/Funds.js";
import { formatMoney, isMoney, isNegative, negate } from "../lib/decimal.js";
import { formatDay, today } from "../lib/format.js";
import { signedMoney } from "../lib/funds.js";
import type { Fund, FundEntry, Funds } from "../lib/ledger.js";
import { withBack } from "../lib/navigation.js";
import { BudgetForm, BudgetGlance } from "../components/Budget.js";
import { FundAccounts } from "../components/BelongsTo.js";
import {
  explain,
  useArchiveFund,
  useBudgetStatus,
  useCanManage,
  useCanWrite,
  useDeleteFund,
  useFundHistory,
  useFunds,
  useFundStars,
  usePatchFund,
  useRenameFund,
  useSetFundStar,
  useUnarchiveFund,
} from "../lib/queries.js";
import { ApiError } from "../lib/ledger.js";
import { Loading } from "../components/Loading.js";
import { Crumbs } from "../components/Crumbs.js";
import { StarButton } from "../components/Star.js";

const money = (a: { number: string; currency: string }) => formatMoney(a.number, a.currency);

type Move = NonNullable<Parameters<typeof MoveMoneyDialog>[0]["move"]>;

/** A move in a fund's history, as the move it is (from, to, how much). */
function moveOf(fund: string, e: FundEntry): Move {
  const into = !isNegative(e.amount.number);
  return {
    id: e.id!,
    from_fund: into ? (e.other ?? UNALLOCATED) : fund,
    to_fund: into ? fund : (e.other ?? UNALLOCATED),
    amount: into ? e.amount : { ...e.amount, number: negate(e.amount.number) },
    date: e.date,
    note: e.note,
    updated_at: e.updated_at!,
  };
}

/** What an entry worked out by the books (not a transaction or a move) says. */
function workedOut(e: FundEntry): string {
  const into = !isNegative(e.amount.number);
  switch (e.kind) {
    case "refill":
      return into ? `Refilled from ${UNALLOCATED}` : `Refilled ${e.other ?? "a budget"}`;
    case "leftover":
      return into
        ? `Left over from ${e.other ?? "a budget"}`
        : `What was left, to ${e.other ?? UNALLOCATED}`;
    case "cover":
      return into ? `Covered by ${UNALLOCATED}` : `Covered ${e.other ?? "a fund"}`;
    case "joined":
      return into ? `${e.other ?? "An account"} joined it` : `${e.other ?? "An account"} left it`;
    default:
      return "";
  }
}

/** How a transaction's change to a fund reads, beside it. */
const READS: Record<string, string> = {
  spent: "spent",
  earned: "earned",
  outflow: "paid in, as spending",
  masked: "spent from it",
  moved: "",
};

/** A fund's history with a transaction's lines together (a trade: what it gave and got). */
function grouped(entries: FundEntry[]): FundEntry[][] {
  const out: FundEntry[][] = [];
  for (const e of entries) {
    const last = out.at(-1);
    if (last && e.kind === "transaction" && last[0]!.kind === "transaction" && last[0]!.id === e.id)
      last.push(e);
    else out.push([e]);
  }
  return out;
}

/**
 * A fund's page, a budget's or a goal's: its balance, target and description; what it holds
 * (each holding's price and value); a budget's period (spent, left, what rolled over, any cover)
 * and Budget… to change it; the accounts it owns (belongs to, with Add… for managers); Move money
 * (from or to it); for managers Settings (name, description, target, muted), Archive… (where
 * what's left goes, and when; once it owns no accounts) or Unarchive, and Delete… (asks first;
 * a goal's takes every mention of it, what it held left Unallocated's; a budget's only with no
 * history); and its history, newest first, with a running balance per commodity: transactions,
 * moves, refills, what was left at a period's end, covers, accounts joining. A transaction opens
 * its page; a move opens to change or delete it.
 */
export function FundPage({ book, name }: { book: string; name: string }) {
  const [, navigate] = useLocation();
  const history = useFundHistory(book, name);
  const listing = useFunds(book);
  const canWrite = useCanWrite(book);
  const canManage = useCanManage(book);
  const unarchive = useUnarchiveFund(book);
  const stars = useFundStars(book);
  const setStar = useSetFundStar(book);
  const [dialog, setDialog] = useState<
    | { kind: "move"; move?: Move }
    | { kind: "settings" }
    | { kind: "archive" }
    | { kind: "budget" }
    | { kind: "account" }
    | { kind: "delete" }
    | null
  >(null);
  const status = useBudgetStatus(book);
  const [error, setError] = useState<string | null>(null);
  const fund = history.data?.fund;
  const entries = history.data?.entries ?? [];
  const budget = fund?.kind === "budget";
  const list = `/books/${book}/${budget ? "budgets" : "goals"}`;
  const here = `/books/${book}/funds/${encodeURIComponent(name)}`;
  const line = status.data?.lines.find((l) => l.fund.toLowerCase() === name.toLowerCase());
  const missing = history.error instanceof ApiError && history.error.status === 404;
  // A fund only used (an imported book's, with no declaration) has no settings to change.
  const declared = !!fund?.updated_at;

  const act = async (run: () => Promise<unknown>) => {
    setError(null);
    try {
      await run();
    } catch (e) {
      setError(explain(e));
    }
  };

  return (
    <main>
      <header className="page-head">
        <Crumbs />
        <h1>
          {fund?.name ?? name}{" "}
          {fund && !fund.archived && (
            <StarButton
              starred={!!stars.data?.some((s) => s.toLowerCase() === fund.name.toLowerCase())}
              disabled={!stars.data || setStar.isPending}
              onToggle={(starred) => setStar.mutate({ fund: fund.name, starred })}
            />
          )}
        </h1>
        {fund && (
          <AskLuButton
            className="plain small"
            items={[{ kind: budget ? "budget" : "fund", book, ref: fund.name, label: fund.name }]}
          />
        )}
        <p className="muted">
          {fund ? (budget ? "Budget" : "Goal") : ""}
          {fund?.muted && " · muted: kept out of the way"}
          {fund?.description && ` · ${fund.description}`}
        </p>
      </header>

      {history.isPending && <Loading />}
      {missing && (
        <p className="card">
          There&apos;s no fund called {name}. <Link href={`/books/${book}/goals`}>All goals</Link>
        </p>
      )}
      {history.error && !missing && <p className="card error">{explain(history.error)}</p>}

      {fund && (
        <div className="stack">
          <section className="card fund-head" aria-label="Balance">
            <div className="account-card-top">
              <span className="muted small">
                {fund.archived ? `Archived ${formatDay(fund.archived)}` : "Balance"}
              </span>
              <span className={`balance${isNegative(fund.value.number) ? " negative" : ""}`}>
                {money(fund.value)}
              </span>
            </div>
            <TargetProgress fund={fund} />
            {fund.holdings.some((h) => h.amount.currency !== fund.value.currency) && (
              <table className="fund-holdings-table" aria-label="Holdings">
                <thead>
                  <tr>
                    <th>Holds</th>
                    <th className="num">Price</th>
                    <th className="num">Value</th>
                  </tr>
                </thead>
                <tbody>
                  {fund.holdings.map((h) => (
                    <tr key={h.amount.currency}>
                      {/* A goal's cash below zero while its shares are worth more is quiet
                          (2026-12-14): only a share below zero, or the balance, is red. */}
                      <td
                        className={
                          isNegative(h.amount.number) && !isMoney(h.amount.currency)
                            ? "negative"
                            : undefined
                        }
                      >
                        {isMoney(h.amount.currency) && h.amount.currency === fund.value.currency
                          ? `Cash ${money(h.amount)}`
                          : money(h.amount)}
                      </td>
                      <td className="num muted small">
                        {h.price ? (
                          <>
                            {money(h.price)}
                            {h.price_date && <span> · {formatDay(h.price_date)}</span>}
                          </>
                        ) : (
                          ""
                        )}
                      </td>
                      <td className="num">{h.value ? money(h.value) : "no price"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {budget && line && <BudgetGlance line={line} />}
            {budget && !line && !fund.archived && (
              <p className="small muted">No amount now: it doesn&apos;t refill.</p>
            )}
            {(canWrite || canManage) && (
              <div className="actions fund-actions">
                {canWrite && !fund.archived && (
                  <button type="button" onClick={() => setDialog({ kind: "move" })}>
                    Move money
                  </button>
                )}
                {canManage && declared && budget && !fund.archived && (
                  <button type="button" onClick={() => setDialog({ kind: "budget" })}>
                    Budget…
                  </button>
                )}
                {canManage && declared && (
                  <button type="button" onClick={() => setDialog({ kind: "settings" })}>
                    Settings
                  </button>
                )}
                {canManage && declared && !fund.archived && (
                  <button type="button" onClick={() => setDialog({ kind: "archive" })}>
                    Archive…
                  </button>
                )}
                {canManage && declared && fund.archived && (
                  <button
                    type="button"
                    disabled={unarchive.isPending}
                    onClick={() =>
                      void act(() =>
                        unarchive.mutateAsync({ name: fund.name, updated_at: fund.updated_at! })
                      )
                    }
                  >
                    Unarchive
                  </button>
                )}
                {canManage && declared && (!budget || fund.entries === 0) && (
                  <button
                    type="button"
                    className="danger"
                    onClick={() => setDialog({ kind: "delete" })}
                  >
                    Delete…
                  </button>
                )}
              </div>
            )}
            {error && <p className="error">{error}</p>}
          </section>

          {dialog?.kind === "budget" && (
            <section className="card" aria-label="Budget">
              <h2 className="section-title">Budget</h2>
              <BudgetForm
                key={line?.version.updated_at ?? fund.name}
                book={book}
                fund={fund.name}
                line={line}
                onDone={() => setDialog(null)}
              />
            </section>
          )}

          {declared && (
            <FundAccounts
              book={book}
              fund={fund}
              listing={listing.data}
              here={here}
              adding={dialog?.kind === "account"}
              onAdding={(on) => setDialog(on ? { kind: "account" } : null)}
            />
          )}
        </div>
      )}

      {fund && (
        <section className="fund-history" aria-label="History">
          <h2 className="section-title">History</h2>
          {entries.length === 0 ? (
            <p className="card done">
              Nothing yet. Move money into it, give it an account, or name it on a
              transaction&apos;s split.
            </p>
          ) : (
            <ol className="ledger" aria-label="History">
              {grouped(entries).map((group) => {
                const e = group[0]!;
                const move = e.kind === "move";
                const txn = e.kind === "transaction";
                const into = !isNegative(e.amount.number);
                const title = move
                  ? `Moved ${into ? "from" : "to"} ${e.other ?? UNALLOCATED}`
                  : txn
                    ? (e.payee ?? e.narration ?? "(no description)")
                    : workedOut(e);
                const detail = move
                  ? (e.note ?? "")
                  : txn
                    ? [
                        e.payee && e.narration,
                        e.reads && READS[e.reads],
                        e.flag === "!" && "unconfirmed",
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : "Worked out by the books";
                return (
                  <li key={`${e.kind}:${e.id ?? e.date}:${e.other ?? ""}`}>
                    <button
                      type="button"
                      className={`ledger-row${e.flag === "!" ? " unconfirmed" : ""}`}
                      disabled={(move && !canWrite) || (!move && !txn)}
                      onClick={() =>
                        move
                          ? setDialog({ kind: "move", move: moveOf(fund.name, e) })
                          : txn && navigate(withBack(`/books/${book}/transactions/${e.id}`, here))
                      }
                    >
                      <span className="ledger-date">{e.date}</span>
                      <span className="ledger-what">
                        <span className="ledger-payee">{title}</span>
                        <span className="ledger-account muted">
                          {detail || (move ? "Move" : "")}
                        </span>
                      </span>
                      <span className="ledger-numbers">
                        {group.map((g) => (
                          <span key={g.amount.currency} className="fund-entry-amount">
                            <span
                              className={`amount ${isNegative(g.amount.number) ? "out" : "in"}`}
                            >
                              {signedMoney(g.amount.number, g.amount.currency)}
                            </span>
                            <span className="muted small">{money(g.balance)}</span>
                          </span>
                        ))}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      )}

      {fund && dialog?.kind === "move" && (
        <MoveMoneyDialog
          book={book}
          start={{ to: fund.name }}
          move={dialog.move}
          onClose={() => setDialog(null)}
        />
      )}
      {fund && dialog?.kind === "settings" && (
        <FundSettings
          book={book}
          fund={fund}
          listing={listing.data}
          onDone={(saved) => {
            setDialog(null);
            if (saved && saved.name !== fund.name)
              navigate(`${list}/${encodeURIComponent(saved.name)}`, { replace: true });
          }}
        />
      )}
      {fund && dialog?.kind === "delete" && (
        <DeleteFund
          book={book}
          fund={fund}
          onClose={() => setDialog(null)}
          onDeleted={() => navigate(list)}
        />
      )}
      {fund && dialog?.kind === "archive" && (
        <ArchiveFund
          book={book}
          fund={fund}
          listing={listing.data}
          last={entries[0]?.date}
          onDone={() => setDialog(null)}
        />
      )}
    </main>
  );
}

/** A fund's settings: its name (renamed everywhere: splits, moves, links, budgets, rules,
 * schedules), description, a goal's target, and whether it's muted (it works, but is kept out of
 * the way: at the foot of its page, out of the pickers' first places, no cover notifications,
 * one "Muted" slice in Reports). */
function FundSettings({
  book,
  fund,
  listing,
  onDone,
}: {
  book: string;
  fund: Fund;
  listing: Funds | undefined;
  onDone: (saved?: Fund) => void;
}) {
  const patch = usePatchFund(book);
  const rename = useRenameFund(book);
  const [name, setName] = useState(fund.name);
  const [description, setDescription] = useState(fund.description ?? "");
  const [target, setTarget] = useState(fund.target?.number ?? "");
  const [muted, setMuted] = useState(!!fund.muted);
  const [error, setError] = useState<string | null>(null);
  const renamed = name.split(/\s+/).filter(Boolean).join(" ") !== fund.name;
  const problem = (renamed && nameProblem(name, listing, fund.name)) || targetProblem(target);
  const busy = patch.isPending || rename.isPending;

  const submit = async () => {
    if (problem || busy) return;
    setError(null);
    const number = typedAmount(target);
    const described = (description.trim() || null) !== (fund.description ?? null);
    const targeted = (number ?? null) !== (fund.target?.number ?? null);
    const muting = muted !== !!fund.muted;
    try {
      let saved = fund;
      if (described || targeted || muting)
        saved = await patch.mutateAsync({
          name: fund.name,
          patch: {
            updated_at: fund.updated_at!,
            ...(described ? { description: description.trim() || null } : {}),
            ...(targeted
              ? { target: number ? { number, currency: fund.value.currency } : null }
              : {}),
            ...(muting ? { muted } : {}),
          },
        });
      if (renamed)
        saved = await rename.mutateAsync({
          name: fund.name,
          to: name,
          updated_at: saved.updated_at!,
        });
      onDone(saved);
    } catch (e) {
      setError(explain(e));
    }
  };

  return (
    <Dialog title="Fund settings" onClose={() => onDone()}>
      <DialogForm onSubmit={() => void submit()} label="Fund settings">
        <label>
          Name
          <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          {renamed && (
            <span className="small muted">
              Every transaction, move, rule and schedule that names it follows.
            </span>
          )}
        </label>
        <label>
          <span>
            Description <span className="muted small">(optional)</span>
          </span>
          <input
            value={description}
            maxLength={200}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        {fund.kind === "goal" && (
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
        )}
        <label className="check">
          <input type="checkbox" checked={muted} onChange={(e) => setMuted(e.target.checked)} />
          <span>
            Muted{" "}
            <span className="muted small">
              It works, but is kept out of the way: at the foot of its page, last in pickers, no
              notifications when it&apos;s covered or overspent, one &ldquo;Muted&rdquo; slice in
              Reports.
            </span>
          </span>
        </label>
        {problem && <p className="small error">{problem}</p>}
        {error && <p className="error">{error}</p>}
        <div className="actions">
          <button type="button" onClick={() => onDone()}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!!problem || busy || !name.trim()}>
            Save
          </button>
        </div>
      </DialogForm>
    </Dialog>
  );
}

/** Delete a fund, once it's confirmed: a goal with every mention of it (its history, links,
 * moves with Unallocated, the splits and rules that name it), what it holds back to
 * Unallocated; transactions stay, reconciled as they were. Cancel has the focus, so a stray tap
 * or Enter doesn't delete. */
function DeleteFund({
  book,
  fund,
  onClose,
  onDeleted,
}: {
  book: string;
  fund: Fund;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const remove = useDeleteFund(book);
  const [error, setError] = useState<string | null>(null);
  const owns = fund.accounts?.length ?? 0;

  const submit = async () => {
    if (remove.isPending) return;
    setError(null);
    try {
      await remove.mutateAsync({ name: fund.name, updated_at: fund.updated_at! });
      onDeleted();
    } catch (e) {
      setError(explain(e));
    }
  };

  return (
    <Dialog title={`Delete ${fund.name}?`} onClose={onClose}>
      <DialogForm onSubmit={() => void submit()} label="Delete">
        {fund.entries === 0 && !owns ? (
          <p className="small">It has no history.</p>
        ) : (
          <>
            <p className="small">
              Its history goes with it
              {fund.entries > 0 && ` (${fund.entries} ${fund.entries === 1 ? "entry" : "entries"})`}
              {owns > 0 &&
                `, and ${owns === 1 ? "the account it owns stops" : `the ${owns} accounts it owns stop`} belonging to it`}
              . What it holds ({money(fund.value)}) goes back to {UNALLOCATED}, and the
              transactions, rules and schedules that name it name no fund.
            </p>
            <p className="small muted">
              The transactions themselves stay as they are, reconciled or not. This can&apos;t be
              undone: to keep its history, archive it instead.
            </p>
          </>
        )}
        {error && <p className="error">{error}</p>}
        <div className="actions cornered">
          <button type="button" autoFocus onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="danger" disabled={remove.isPending}>
            Delete
          </button>
        </div>
      </DialogForm>
    </Dialog>
  );
}

/** Archive a fund: what's left in it goes to Unallocated or another fund, on a day no earlier
 * than its last entry; it leaves the pickers, and its history stays. */
function ArchiveFund({
  book,
  fund,
  listing,
  last,
  onDone,
}: {
  book: string;
  fund: Fund;
  listing: Funds | undefined;
  /** Its newest entry's date. */
  last?: string;
  onDone: () => void;
}) {
  const archive = useArchiveFund(book);
  const [to, setTo] = useState(UNALLOCATED);
  const [date, setDate] = useState(last && last > today() ? last : today());
  const [error, setError] = useState<string | null>(null);
  const others = listing?.funds.filter((f) => !f.archived && f.name !== fund.name) ?? [];
  const early = !!last && date < last;
  const left = fund.value;
  // What's left, when it's more than money: "$1,000.00, 100 FXAIX and 10 VTI, worth $25,000.00".
  const what =
    fund.holdings.length > 1 || fund.holdings.some((h) => h.amount.currency !== left.currency)
      ? `${fund.holdings
          .map((h) => money(h.amount))
          .join(", ")
          .replace(/, ([^,]*)$/, " and $1")}, worth ${money(left)}`
      : money(left);

  const submit = async () => {
    if (early || archive.isPending) return;
    setError(null);
    try {
      await archive.mutateAsync({ name: fund.name, updated_at: fund.updated_at!, date, to });
      onDone();
    } catch (e) {
      setError(explain(e));
    }
  };

  return (
    <Dialog title={`Archive ${fund.name}`} onClose={onDone}>
      <DialogForm onSubmit={() => void submit()} label="Archive">
        <p className="small">
          It leaves the pickers, and its history stays: you can unarchive it later.
          {fund.kind === "budget" && " Its refills end."}
        </p>
        <label>
          {isNegative(left.number)
            ? `What it's short (${what}) comes from`
            : `What's left (${what}) goes to`}
          <select value={to} onChange={(e) => setTo(e.target.value)}>
            <option value={UNALLOCATED}>{UNALLOCATED}</option>
            {others.map((f) => (
              <option key={f.name} value={f.name}>
                {f.name} · {money(f.value)}
              </option>
            ))}
          </select>
        </label>
        <label>
          On
          <input
            type="date"
            value={date}
            min={last}
            required
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        {early && (
          <p className="small error">
            It has entries up to {formatDay(last!)}: archive it then or later.
          </p>
        )}
        {error && <p className="error">{error}</p>}
        <div className="actions">
          <button type="button" onClick={onDone}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={early || archive.isPending}>
            Archive
          </button>
        </div>
      </DialogForm>
    </Dialog>
  );
}

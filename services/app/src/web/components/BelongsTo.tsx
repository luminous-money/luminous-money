/**
 * Belongs to (Budgets and goals): from a day, an account (and what's under it) belongs to a fund,
 * the nearest link up the tree winning. An expense account belongs to a budget (what's spent
 * there is the budget's); any other to a goal (money in it is the goal's: Kael's IRAs are
 * Retirement's); Unallocated keeps a subtree out. `BelongsToCard` is in an account's editor and
 * beside a linked bank account; `FundAccounts` is on a fund's page. Set by managers, from the
 * account's opening (an asset's balance joins then) or another day, saying what it will do
 * before it's saved.
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { UNALLOCATED } from "../../shared/funds.js";
import { formatMoney, isNegative } from "../lib/decimal.js";
import { formatDay, today } from "../lib/format.js";
import { signedMoney } from "../lib/funds.js";
import { pickable } from "../lib/funds.js";
import { api, type FundAccount, type Funds } from "../lib/ledger.js";
import { withBack } from "../lib/navigation.js";
import {
  explain,
  useAccounts,
  useCanManage,
  useCreateLink,
  useDeleteLink,
  useFunds,
  usePatchLink,
} from "../lib/queries.js";
import { Link } from "wouter";

import { PickerField } from "./Loans.js";
import { Loading } from "./Loading.js";

const NONE = "";

/** A link's fund in words. */
const named = (d: Pick<FundAccount, "fund">) =>
  d.fund === UNALLOCATED ? `${UNALLOCATED} (kept out)` : (d.fund ?? "None of its own");

/** Which funds an account can belong to: budgets for an expense account, goals for the rest. */
const kindFor = (type: string | null | undefined): "budget" | "goal" =>
  type === "expense" ? "budget" : "goal";

/** What a preview says it does, in words: "Retirement +$500.00 · Unallocated −$500.00". */
function effectWords(
  listing: Funds,
  changes: {
    fund: string;
    amounts: { number: string; currency: string }[];
    value: { number: string; currency: string };
  }[]
) {
  return changes
    .filter((c) => c.fund !== UNALLOCATED || changes.length === 1)
    .map(
      (c) =>
        `${c.fund} ${c.amounts.map((a) => signedMoney(a.number, a.currency)).join(" and ")}` +
        (c.amounts.length > 1 || c.amounts.some((a) => a.currency !== listing.currency)
          ? ` (${isNegative(c.value.number) ? "" : "+"}${formatMoney(c.value.number, c.value.currency)})`
          : "")
    )
    .join(" · ");
}

export function BelongsToCard({
  book,
  account,
  opened: given,
  bare = false,
}: {
  book: string;
  account: string;
  /** When the account opened: a default from then gets everything in it. */
  opened?: string | null;
  /** Inside something else (a linked bank account): no card or heading of its own. */
  bare?: boolean;
}) {
  const listing = useFunds(book).data;
  const accounts = useAccounts(book).data;
  const found = accounts?.find((a) => a.name === account);
  const opened = given ?? found?.open ?? null;
  const canManage = useCanManage(book);
  const create = useCreateLink(book);
  const patch = usePatchLink(book);
  const remove = useDeleteLink(book);
  const mine = (listing?.owners ?? [])
    .filter((d) => d.account === account)
    .sort((a, b) => a.date.localeCompare(b.date));
  const current = mine.filter((d) => d.date <= today()).at(-1);
  const kind = kindFor(found?.type);
  const active = pickable(listing, kind);
  const [fund, setFund] = useState<string | null>(null);
  const [picked, setDate] = useState<string | null>(null);
  const date = picked ?? opened ?? today();
  const [error, setError] = useState<string | null>(null);
  const chosen = fund ?? current?.fund ?? NONE;
  const same = mine.find((d) => d.date === date);
  const changing =
    fund !== null && (fund || null) !== (same?.fund ?? (same ? null : (current?.fund ?? null)));
  const preview = useQuery({
    queryKey: ["book", book, "funds", "link-preview", account, chosen, date, same?.id],
    queryFn: () =>
      api.previewLink(book, {
        id: same?.id ?? null,
        account,
        fund: chosen || null,
        date,
        delete: false,
      }),
    enabled: changing,
  });
  if (!listing || found?.type === "equity" || (!active.length && !mine.length)) return null;
  const busy = create.isPending || patch.isPending || remove.isPending;

  const save = async () => {
    setError(null);
    try {
      if (same)
        await patch.mutateAsync({
          id: same.id,
          patch: { updated_at: same.updated_at, fund: chosen || null },
        });
      else await create.mutateAsync({ account, fund: chosen || null, date });
      setFund(null);
    } catch (e) {
      setError(explain(e));
    }
  };

  const effect = preview.data;
  const words = effect ? effectWords(listing, effect.changes) : "";

  return (
    <section
      className={bare ? "editor default-fund" : "card editor default-fund"}
      aria-label={`What ${account} belongs to`}
    >
      {!bare && <h2>Belongs to</h2>}
      <p className="small muted">
        {kind === "budget"
          ? `What's spent here (and under it) is its budget's. Without one, the account above it says, else ${UNALLOCATED} pays.`
          : `Money in this account (and under it) is its goal's: what comes in is the goal's, and spending from it spends the goal. Without one, it's ${UNALLOCATED}'s.`}
      </p>
      {mine.length > 0 && (
        <ul className="plain-list small default-list">
          {mine.map((d) => (
            <li key={d.id}>
              <strong>{named(d)}</strong> from {formatDay(d.date)}
              {d === current && <span className="muted"> (now)</span>}
              {canManage && (
                <button
                  type="button"
                  className="icon"
                  aria-label={`Remove the link from ${d.date}`}
                  disabled={busy}
                  onClick={async () => {
                    setError(null);
                    try {
                      await remove.mutateAsync({ id: d.id, updated_at: d.updated_at });
                    } catch (e) {
                      setError(explain(e));
                    }
                  }}
                >
                  ×
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canManage ? (
        <form
          className="editor"
          onSubmit={(e) => {
            e.preventDefault();
            if (changing && !effect?.problem) void save();
          }}
        >
          <div className="pair">
            <label>
              {kind === "budget" ? "Budget" : "Goal"}
              <select
                aria-label="Belongs to"
                value={chosen}
                onChange={(e) => setFund(e.target.value)}
              >
                <option value={NONE}>None of its own</option>
                <option value={UNALLOCATED}>{UNALLOCATED} (keep it out)</option>
                {active.map((f) => (
                  <option key={f.name} value={f.name}>
                    {f.name}
                  </option>
                ))}
                {chosen && chosen !== UNALLOCATED && !active.some((f) => f.name === chosen) && (
                  <option value={chosen}>{chosen} (archived)</option>
                )}
              </select>
            </label>
            <label>
              From
              <input
                type="date"
                value={date}
                required
                onChange={(e) => {
                  setDate(e.target.value);
                  if (fund === null) setFund(chosen);
                }}
              />
            </label>
          </div>
          <p className="small">
            {opened && (
              <button
                type="button"
                className="plain"
                aria-pressed={date === opened}
                onClick={() => (setDate(opened), fund === null && setFund(chosen))}
              >
                Its opening ({formatDay(opened)})
              </button>
            )}{" "}
            <button
              type="button"
              className="plain"
              aria-pressed={date === today()}
              onClick={() => (setDate(today()), fund === null && setFund(chosen))}
            >
              Today
            </button>
          </p>
          {changing && (
            <p className={`small${effect?.problem ? " error" : " muted"}`} aria-live="polite">
              {preview.isPending
                ? "Working out what it does…"
                : preview.error
                  ? explain(preview.error)
                  : effect?.problem
                    ? `Can't: ${effect.problem}.`
                    : words
                      ? `From ${formatDay(date)}: ${words}.`
                      : "No fund changes."}
            </p>
          )}
          {error && <p className="error">{error}</p>}
          <div className="actions">
            <button
              type="submit"
              className="primary"
              disabled={!changing || busy || preview.isPending || !!effect?.problem}
            >
              Save
            </button>
          </div>
        </form>
      ) : (
        !mine.length && <p className="small">None of its own.</p>
      )}
    </section>
  );
}

/**
 * A fund's accounts: those that belong to it today (each opening its page) and, for managers,
 * Add…: an account (expense accounts for a budget, any other for a goal; searched for, not made
 * here) from a day, saying what it will do before it's saved. Add holds the form, still, until
 * the page shows the account. Taking one out is in that account's editor (Belongs to).
 */
export function FundAccounts({
  book,
  fund,
  listing,
  here,
  adding,
  onAdding,
}: {
  book: string;
  fund: { name: string; kind: "budget" | "goal"; accounts?: string[]; archived?: string | null };
  listing: Funds | undefined;
  here: string;
  adding: boolean;
  onAdding: (on: boolean) => void;
}) {
  const accounts = useAccounts(book).data;
  const canManage = useCanManage(book);
  const create = useCreateLink(book);
  const [account, setAccount] = useState("");
  const [date, setDate] = useState(today());
  const [error, setError] = useState<string | null>(null);
  const budget = fund.kind === "budget";
  const choices = (accounts ?? [])
    .filter(
      (a) =>
        a.name.includes(":") &&
        !a.close &&
        a.type !== "equity" &&
        (budget ? a.type === "expense" : a.type !== "expense") &&
        !fund.accounts?.includes(a.name)
    )
    .map((a) => a.name);
  const opened = accounts?.find((a) => a.name === account)?.open ?? null;
  const preview = useQuery({
    queryKey: ["book", book, "funds", "link-preview", account, fund.name, date],
    queryFn: () =>
      api.previewLink(book, { id: null, account, fund: fund.name, date, delete: false }),
    enabled: adding && !!account,
  });
  const effect = preview.data;
  const owned = fund.accounts ?? [];
  const saving = create.isPending;
  if (!owned.length && (!canManage || fund.archived)) return null;

  const save = async () => {
    setError(null);
    try {
      await create.mutateAsync({ account, fund: fund.name, date });
      setAccount("");
      onAdding(false);
    } catch (e) {
      setError(explain(e));
    }
  };

  return (
    <section className="card fund-accounts" aria-label="Accounts">
      <h2 className="section-title">{budget ? "Pays for" : "Owns"}</h2>
      {owned.length ? (
        <ul className="plain-list small">
          {owned.map((a) => (
            <li key={a}>
              <Link href={withBack(`/books/${book}/accounts/${encodeURIComponent(a)}`, here)}>
                {a}
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="small muted">
          {budget
            ? "No account yet: it pays only for what names it."
            : "No account yet: it holds only what's set aside for it."}
        </p>
      )}
      {canManage && !fund.archived && !adding && (
        <button type="button" onClick={() => onAdding(true)}>
          Add…
        </button>
      )}
      {adding && (
        <form
          className="editor"
          aria-label="Add an account"
          aria-busy={saving}
          onSubmit={(e) => {
            e.preventDefault();
            if (account && !saving && !effect?.problem) void save();
          }}
        >
          <fieldset className="plain-fieldset" disabled={saving}>
            <PickerField
              label="Account"
              accounts={choices}
              value={account}
              onChange={setAccount}
              prefer={budget ? ["Expenses"] : ["Assets", "Liabilities"]}
              placeholder="Choose…"
            />
            <label>
              From
              <input type="date" value={date} required onChange={(e) => setDate(e.target.value)} />
            </label>
            {opened && (
              <p className="small">
                <button
                  type="button"
                  className="plain"
                  aria-pressed={date === opened}
                  onClick={() => setDate(opened)}
                >
                  Its opening ({formatDay(opened)})
                </button>{" "}
                <button
                  type="button"
                  className="plain"
                  aria-pressed={date === today()}
                  onClick={() => setDate(today())}
                >
                  Today
                </button>
              </p>
            )}
          </fieldset>
          {account && listing && !saving && (
            <p className={`small${effect?.problem ? " error" : " muted"}`} aria-live="polite">
              {preview.isPending
                ? "Working out what it does…"
                : preview.error
                  ? explain(preview.error)
                  : effect?.problem
                    ? `Can't: ${effect.problem}.`
                    : effect && effectWords(listing, effect.changes)
                      ? `From ${formatDay(date)}: ${effectWords(listing, effect.changes)}.`
                      : "No fund changes now."}
            </p>
          )}
          {saving && <Loading label={`Adding ${account}…`} />}
          {error && <p className="error">{error}</p>}
          <div className="actions">
            <button type="button" disabled={saving} onClick={() => onAdding(false)}>
              Cancel
            </button>
            <button
              type="submit"
              className="primary"
              disabled={!account || saving || preview.isPending || !!effect?.problem}
            >
              Add
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

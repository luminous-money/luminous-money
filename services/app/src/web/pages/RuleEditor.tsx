import { useState } from "react";
import { Link, useLocation } from "wouter";
import { Activity } from "../components/Attribution.js";

import { UNALLOCATED } from "../../shared/funds.js";
import { payeeKey } from "../../shared/payees.js";
import { keyPattern, patternProblem } from "../../shared/rules.js";
import { AccountPicker } from "../components/AccountPicker.js";
import { alphabetical, postable, shortName } from "../lib/accounts.js";
import type { CategoryRule, CategoryRuleIn } from "../lib/appApi.js";
import { isDecimal } from "../lib/decimal.js";
import { today } from "../lib/format.js";
import { pickable } from "../lib/funds.js";
import { useBack, useParam } from "../lib/navigation.js";
import {
  explain,
  useAccountCreation,
  useAccounts,
  useApplyRule,
  useDeleteRule,
  useFunds,
  useRule,
  useSaveRule,
  useTransaction,
} from "../lib/queries.js";
import { simple } from "../lib/split.js";
import { Loading } from "../components/Loading.js";
import { Crumbs } from "../components/Crumbs.js";

const BLANK: CategoryRuleIn = {
  name: "",
  conditions: { account: null, payee: null, contains: null, min: null, max: null },
  account: "",
  payee: null,
  fund: null,
  auto_confirm: false,
};

/** A new rule (blank, or from `?from=<transaction>`: "Remember as a rule…"), or an existing
 * one. After saving, offers to re-apply it to the unconfirmed transactions it covers. */
export function RuleEditor({ book, id }: { book: string; id?: string }) {
  const from = useParam("from");
  const existing = useRule(book, id);
  const source = useTransaction(book, from ?? "");
  const accounts = useAccounts(book);
  const back = useBack(`/books/${book}/rules`);
  const loading = (id && existing.isPending) || (from && (source.isPending || accounts.isPending));

  let initial: CategoryRuleIn = existing.data ?? BLANK;
  const t = source.data;
  const view = t && simple(t);
  if (!existing.data && t && view) {
    // Its payee, if it has one; else its description's words, in order (`keyPattern`), so the
    // same shop with another store number or date matches too.
    const key = payeeKey(t.narration || "");
    initial = {
      name: t.payee || key || "New rule",
      conditions: {
        ...BLANK.conditions,
        account: view.anchor.account,
        ...(t.payee
          ? { payee: t.payee }
          : key
            ? { contains: keyPattern(key), contains_regex: true }
            : {}),
      },
      account: view.counterpart.account,
      payee: t.payee ?? null,
      // The fund its category split named: a rule names it on the category split.
      fund: t.postings.find((p) => p.account === view.counterpart.account)?.fund ?? null,
      auto_confirm: false,
    };
  }

  return (
    <main>
      <header className="page-head">
        <Crumbs />
        <h1>{id ? "Edit rule" : "New rule"}</h1>
        {id && <Activity book={book} kind="rule" item={id} />}
      </header>
      {loading && <Loading />}
      {existing.error && <p className="card error">{explain(existing.error)}</p>}
      {!loading && (
        <Form
          key={existing.data?.updated_at ?? t?.id ?? "new"}
          book={book}
          rule={existing.data}
          initial={initial}
          back={back}
        />
      )}
    </main>
  );
}

function Form({
  book,
  rule,
  initial,
  back,
}: {
  book: string;
  rule?: CategoryRule;
  initial: CategoryRuleIn;
  back: string;
}) {
  const [, navigate] = useLocation();
  const accounts = useAccounts(book);
  const create = useAccountCreation(book);
  const save = useSaveRule(book);
  const remove = useDeleteRule(book);
  const apply = useApplyRule(book);
  const [name, setName] = useState(initial.name);
  const [account, setAccount] = useState(initial.conditions.account ?? "");
  const [payeeIs, setPayeeIs] = useState(initial.conditions.payee ?? "");
  const [contains, setContains] = useState(initial.conditions.contains ?? "");
  const [payeeRegex, setPayeeRegex] = useState(!!initial.conditions.payee_regex);
  const [containsRegex, setContainsRegex] = useState(!!initial.conditions.contains_regex);
  const [min, setMin] = useState(initial.conditions.min ?? "");
  const [max, setMax] = useState(initial.conditions.max ?? "");
  const [category, setCategory] = useState(initial.account);
  const [payee, setPayee] = useState(initial.payee ?? "");
  const [fund, setFund] = useState(initial.fund ?? "");
  const listing = useFunds(book).data;
  const activeFunds = pickable(listing).map((f) => f.name);
  // A fund it names that's been archived since (or isn't there): imports leave it off.
  const fundGone = !!fund && fund !== UNALLOCATED && !!listing && !activeFunds.includes(fund);
  const [autoConfirm, setAutoConfirm] = useState(initial.auto_confirm);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ id: string; covers: number } | null>(null);
  const leaves = accounts.data ? postable(accounts.data, today()) : [];
  const chart = accounts.data ?? [];
  // What can be imported into: open asset and liability leaves.
  const importable = chart
    .filter(
      (a) =>
        (a.type === "asset" || a.type === "liability") &&
        !a.close &&
        a.kind === "leaf" &&
        !a.implicit
    )
    .map((a) => a.name);

  const conditions = {
    account: account || null,
    payee: payeeIs.trim() || null,
    contains: contains.trim() || null,
    min: min.trim() || null,
    max: max.trim() || null,
    // Only where there's a pattern to read so.
    ...(payeeIs.trim() && payeeRegex ? { payee_regex: true } : {}),
    ...(contains.trim() && containsRegex ? { contains_regex: true } : {}),
  };
  const problem = !name.trim()
    ? "Name the rule"
    : ![
          conditions.account,
          conditions.payee,
          conditions.contains,
          conditions.min,
          conditions.max,
        ].some(Boolean)
      ? "Give the rule at least one condition"
      : patternProblem(conditions)
        ? patternProblem(conditions)
        : [conditions.min, conditions.max].some((v) => v && !isDecimal(v))
          ? "Amounts are numbers, like -25.00"
          : !category
            ? "Choose the category"
            : null;

  const submit = async () => {
    setError(null);
    const body = {
      name,
      conditions,
      account: category,
      payee: payee.trim() || null,
      // Unchanged, it's left out: a fund archived since stays on the rule rather than refusing
      // the rest of the edit.
      ...(rule && fund === (rule.fund ?? "") ? {} : { fund: fund || null }),
      auto_confirm: autoConfirm,
    };
    try {
      const result = await save.mutateAsync(
        rule ? { id: rule.id, rule: { ...body, updated_at: rule.updated_at } } : { rule: body }
      );
      if (result.covers > 0) setSaved({ id: result.id, covers: result.covers });
      else navigate(back);
    } catch (e) {
      setError(explain(e));
    }
  };

  if (saved) {
    return (
      <section className="card stack" aria-label="Apply the rule">
        <p>
          Saved. It covers {saved.covers} unconfirmed transaction{saved.covers === 1 ? "" : "s"} not
          yet decided. Categorize {saved.covers === 1 ? "it" : "them"} as {shortName(category)} now?
        </p>
        <div className="actions">
          <button type="button" onClick={() => navigate(back)}>
            Not now
          </button>
          <button
            type="button"
            className="primary"
            disabled={apply.isPending}
            onClick={async () => {
              await apply.mutateAsync(saved.id);
              navigate(back);
            }}
          >
            Apply to {saved.covers}
          </button>
        </div>
      </section>
    );
  }

  return (
    <form className="editor" onSubmit={(e) => (e.preventDefault(), !problem && void submit())}>
      <label>
        Name
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Coffee shops"
        />
      </label>

      <fieldset className="rule">
        <legend>When a transaction…</legend>
        <label>
          Is imported into <span className="muted">(optional)</span>
          <select
            aria-label="Imported into"
            value={account}
            onChange={(e) => setAccount(e.target.value)}
          >
            <option value="">Any account</option>
            {[...importable].sort(alphabetical).map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        </label>
        <label>
          Its payee is <span className="muted">(optional)</span>
          <input
            value={payeeIs}
            onChange={(e) => setPayeeIs(e.target.value)}
            placeholder={payeeRegex ? "e.g. ^costco" : "e.g. Costco Gas"}
          />
        </label>
        <p className="muted small">
          The payee as the bank gave it, ignoring case.{" "}
          {payeeRegex ? "Found anywhere in it; ^ and $ anchor it." : "All of it must match."}
        </p>
        <label className="check">
          <input
            type="checkbox"
            checked={payeeRegex}
            onChange={(e) => setPayeeRegex(e.target.checked)}
          />
          Interpret the payee as a regular expression
        </label>
        <label>
          Its description contains <span className="muted">(optional)</span>
          <input
            value={contains}
            onChange={(e) => setContains(e.target.value)}
            placeholder={containsRegex ? "e.g. amzn\\s+mktp" : "e.g. cafe"}
          />
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={containsRegex}
            onChange={(e) => setContainsRegex(e.target.checked)}
          />
          Interpret the description as a regular expression
        </label>
        <div className="pair">
          <label>
            Amount at least
            <input
              inputMode="decimal"
              value={min}
              onChange={(e) => setMin(e.target.value)}
              placeholder="-100.00"
            />
          </label>
          <label>
            Amount at most
            <input
              inputMode="decimal"
              value={max}
              onChange={(e) => setMax(e.target.value)}
              placeholder="-1.00"
            />
          </label>
        </div>
        <p className="muted small">Money out is negative. A rule needs at least one condition.</p>
      </fieldset>

      <fieldset className="rule">
        <legend>…categorize it as</legend>
        <AccountPicker
          label="Category"
          accounts={leaves}
          value={category}
          create={create}
          onChange={setCategory}
        />
        <label>
          Give it the payee <span className="muted">(optional)</span>
          <input
            value={payee}
            onChange={(e) => setPayee(e.target.value)}
            placeholder="e.g. Corner Cafe"
          />
        </label>
        {(activeFunds.length > 0 || fund) && (
          <label>
            <span>
              Fund <span className="muted">(optional)</span>
            </span>
            <select value={fund} onChange={(e) => setFund(e.target.value)}>
              <option value="">By its accounts</option>
              <option value={UNALLOCATED}>{UNALLOCATED}</option>
              {activeFunds.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
              {fundGone && <option value={fund}>{fund} (archived)</option>}
            </select>
            <span className="small muted">
              Named on the category&apos;s split: what pays for it (spending), or what gets it
              (money in, a transfer). Blank, it&apos;s what the accounts belong to.
            </span>
          </label>
        )}
        {fundGone && (
          <p className="small warning">
            {fund} is archived: what this rule matches is left in Unallocated until you choose
            another fund, or unarchive it.
          </p>
        )}
        <label className="check">
          <input
            type="checkbox"
            checked={autoConfirm}
            onChange={(e) => setAutoConfirm(e.target.checked)}
          />
          Confirm automatically (no review needed)
        </label>
      </fieldset>

      {(error || problem) && <p className={error ? "error" : "muted small"}>{error ?? problem}</p>}

      <div className="actions pinned">
        <Link href={back} className="button">
          Back
        </Link>
        {rule && (
          <button
            type="button"
            disabled={remove.isPending}
            onClick={async () => {
              if (!window.confirm(`Delete the rule "${rule.name}"?`)) return;
              try {
                await remove.mutateAsync(rule);
                navigate(back);
              } catch (e) {
                setError(explain(e));
              }
            }}
          >
            Delete
          </button>
        )}
        <button type="submit" className="primary" disabled={!!problem || save.isPending}>
          Save
        </button>
      </div>
    </form>
  );
}

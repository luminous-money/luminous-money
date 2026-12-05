import type { Account } from "@luminous-money/ledger-client";

import { cashflowAccounts } from "../../shared/cashflow.js";
import { shortName } from "../lib/accounts.js";
import { explain, useSetCashflow } from "../lib/queries.js";
import { Info } from "./Info.js";

/**
 * Whether an asset or liability is a cashflow account (shared/cashflow.ts): a toggle, saying
 * where its answer comes from (its own setting, a parent's, or the default), and a way back to
 * the one it would have. An account editor's card.
 */
export function CashflowCard({
  book,
  account,
  accounts,
}: {
  book: string;
  account: Account;
  accounts: Account[];
}) {
  const set = useSetCashflow(book);
  const answer = cashflowAccounts(accounts)(account.name);
  // What it would be with no setting of its own.
  const inherited = cashflowAccounts(
    accounts.map((a) => (a.name === account.name ? { ...a, cashflow: null } : a))
  )(account.name);
  const own = answer.from === account.name;
  // Saving, it shows what was chosen (the save waits for the book to be read again, so it
  // doesn't flick back before the new answer is here).
  const shown = set.isPending ? (set.variables.cashflow ?? inherited.on) : answer.on;
  const save = (cashflow: boolean | null) =>
    set
      .mutateAsync({ account: account.name, updated_at: account.updated_at!, cashflow })
      .catch(() => undefined);
  const why = (from: string | null) =>
    from ? `as ${shortName(from)} is` : "by default (a bank, cash or card account)";
  return (
    <section className="card editor" aria-label="Cash flow">
      <label className="check">
        <input
          type="checkbox"
          checked={shown}
          disabled={set.isPending}
          onChange={(e) => void save(e.target.checked)}
        />
        <span className="with-info">
          Cashflow account
          <Info label="About cashflow accounts">
            <p>
              Its money is money you can spend, so Reports&apos; cash flow counts what comes into
              and goes out of it: pay that lands here is in, spending from it is out.
            </p>
            <p>
              Not one (a 401(k), a 529, escrow, a loan): what&apos;s moved into it is out, what
              comes back is in, and what happens inside it (dividends, fees, escrow paying the tax
              bill) isn&apos;t cash flow at all.
            </p>
            <p>Set here, it holds for the accounts under it too, unless they say otherwise.</p>
          </Info>
        </span>
      </label>
      <p className="small muted">
        {own ? (
          <>
            Set on this account.{" "}
            <button
              type="button"
              className="plain"
              disabled={set.isPending}
              onClick={() => void save(null)}
            >
              {inherited.on ? "Make it one" : "Make it not one"} {why(inherited.from)}
            </button>
          </>
        ) : (
          `${answer.on ? "One" : "Not one"} ${why(answer.from)}.`
        )}
      </p>
      {set.error && <p className="error small">{explain(set.error)}</p>}
    </section>
  );
}

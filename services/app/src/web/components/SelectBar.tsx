import { useState } from "react";

import { UNALLOCATED } from "../../shared/funds.js";

/** Fund…'s choice to clear the funds splits name, back to what their accounts belong to. */
export const CLEAR_FUND = "\u0000clear";
import { usePopover } from "../lib/popover.js";
import { AccountPicker, type AccountCreation } from "./AccountPicker.js";
import { TagChecklist, type TagChange, type TagChoice } from "./Tags.js";

/** Something Select mode can do to what's selected. Disabled, it says why. */
export type BulkAction = {
  label: string;
  /** Why it can't be done now, if it can't. */
  disabled?: string | false;
} & (
  | { run: () => void; pick?: undefined; editTags?: undefined; pickFund?: undefined }
  /** One that needs an account first ("Categorize as…"): the bar shows a picker. */
  | {
      pick: { accounts: string[]; create?: AccountCreation; prefer?: string[] };
      editTags?: undefined;
      pickFund?: undefined;
      run: (account: string) => void;
    }
  /** Edit tags…: the bar shows the selection's tags as a checklist (`TagChecklist`), the book's
   * others below them. */
  | {
      editTags: { total: number; have: TagChoice[]; choices: TagChoice[] };
      pick?: undefined;
      pickFund?: undefined;
      run: (change: TagChange) => void;
    }
  /** One that needs a fund first ("Fund…"): the bar shows a select of the funds, Unallocated, and
   * clearing what their splits name (run as CLEAR_FUND). */
  | {
      pickFund: { funds: { name: string; label: string }[] };
      pick?: undefined;
      editTags?: undefined;
      run: (fund: string) => void;
    }
);

/**
 * Select mode's bar, sticky across the top of review and ledgers: how many are selected,
 * "Select all" (what's shown: a filtered list's rows, loaded so far), the **Actions** menu (what
 * the page can do in bulk: confirm, categorize, tag, fund, suggest categories…), and "Done". An
 * action that needs an account or a fund opens a picker in the bar; Edit tags… a checklist. What
 * an action did (or why it couldn't) is a toast (`lib/bulk.ts`).
 */
export function SelectBar({
  count,
  shown,
  onSelectAll,
  actions,
  busy,
  onDone,
}: {
  count: number;
  /** How many are shown, for Select all. */
  shown: number;
  /** Select everything shown. */
  onSelectAll: () => void;
  actions: BulkAction[];
  busy: boolean;
  onDone: () => void;
}) {
  const menu = usePopover();
  const [picking, setPicking] = useState<BulkAction | null>(null);
  return (
    <div className="select-bar" role="toolbar" aria-label="Selected">
      <div className="select-bar-row">
        <span className="select-count">{count} selected</span>
        <button type="button" disabled={!shown || count === shown} onClick={onSelectAll}>
          Select all
        </button>
        <div className="menu bulk-actions" ref={menu.ref}>
          <button
            type="button"
            className="primary"
            aria-expanded={menu.open}
            disabled={!count || busy}
            onClick={() => menu.setOpen((o) => !o)}
          >
            Actions ▾
          </button>
          {menu.open && (
            <div className="menu-panel" role="menu" aria-label="Actions">
              {actions.map((action) => (
                <button
                  key={action.label}
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  disabled={!!action.disabled}
                  title={action.disabled || undefined}
                  onClick={() => {
                    menu.setOpen(false);
                    if (action.pick || action.editTags || action.pickFund) setPicking(action);
                    else action.run();
                  }}
                >
                  {action.label}
                  {action.disabled && <span className="small muted"> ({action.disabled})</span>}
                </button>
              ))}
            </div>
          )}
        </div>
        <button type="button" onClick={onDone}>
          Done
        </button>
      </div>
      {picking?.editTags && (
        <div className="select-bar-row">
          <TagChecklist
            {...picking.editTags}
            onSave={(change) => {
              setPicking(null);
              picking.run(change);
            }}
            onCancel={() => setPicking(null)}
          />
        </div>
      )}
      {picking?.pickFund && (
        <div className="select-bar-row">
          <select
            aria-label="Fund"
            className="fund-pick"
            value=""
            autoFocus
            onChange={(e) => {
              setPicking(null);
              picking.run(e.target.value);
            }}
          >
            <option value="" disabled>
              Choose a fund…
            </option>
            <option value={CLEAR_FUND}>By their accounts (clear what they name)</option>
            <option value={UNALLOCATED}>{UNALLOCATED}</option>
            {picking.pickFund.funds.map((f) => (
              <option key={f.name} value={f.name}>
                {f.label}
              </option>
            ))}
          </select>
          <button type="button" className="plain" onClick={() => setPicking(null)}>
            Cancel
          </button>
        </div>
      )}
      {picking?.pick && (
        <div className="select-bar-row">
          <AccountPicker
            label={picking.label.replace(/…$/, "")}
            accounts={picking.pick.accounts}
            prefer={picking.pick.prefer}
            value=""
            create={picking.pick.create}
            initiallyOpen
            onChange={(account) => {
              setPicking(null);
              picking.run(account);
            }}
          />
          <button type="button" className="plain" onClick={() => setPicking(null)}>
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}

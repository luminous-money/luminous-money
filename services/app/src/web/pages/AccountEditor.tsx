import { useState } from "react";
import { Link, useLocation } from "wouter";

import { AccountPicker } from "../components/AccountPicker.js";
import { AccountSettings } from "../components/AccountSettings.js";
import { OutflowCard } from "../components/Outflow.js";
import { CashflowCard } from "../components/Cashflow.js";
import { BelongsToCard } from "../components/BelongsTo.js";
import { NewAccountField } from "../components/NewAccountField.js";
import { displayName, shown, TYPE_LABELS } from "../lib/accounts.js";
import { formatMoney } from "../lib/decimal.js";
import { today } from "../lib/format.js";
import type { PurgePreview } from "../lib/appApi.js";
import type { TreeAccount } from "../lib/ledger.js";
import {
  explain,
  useAccountCreation,
  useAccountTree,
  useArchiveAccount,
  useCanWrite,
  usePurgeAccount,
  usePurgePreview,
  useRemoveAccount,
  useRenameAccount,
  useSetAccount,
  useSummary,
  useUnarchiveAccount,
} from "../lib/queries.js";
import { Loading } from "../components/Loading.js";
import { Crumbs } from "../components/Crumbs.js";
import { ChartTree } from "../components/ChartTree.js";
import { withBack } from "../lib/navigation.js";

const TYPE_NAMES: Record<string, string> = {
  asset: "an asset",
  liability: "a liability",
  equity: "an equity",
  income: "an income",
  expense: "an expense",
};

/**
 * Edit an account: its names (the display name, and the full name: renaming or moving rewrites
 * everything naming it, history included), its settings, and, tucked away below, archiving it
 * and deleting or merging it into another account (its splits move there). System and top-level
 * accounts can't be renamed or deleted.
 */
export function AccountEditor({ book, account }: { book: string; account: string }) {
  const tree = useAccountTree(book);
  const found = tree.data?.find((a) => a.name === account);
  const canWrite = useCanWrite(book);
  if (tree.isPending)
    return (
      <main>
        <Loading page />
      </main>
    );
  if (!found)
    return (
      <main>
        <p className="card">
          There's no {account} in this book.{" "}
          <Link href={`/books/${book}/accounts`}>All accounts</Link>
        </p>
      </main>
    );
  const isRoot = !found.name.includes(":");
  // What they set (lots sold, revaluing) only means something for what's owned.
  const settings = found.kind === "leaf" && !found.implicit && found.type === "asset";
  return (
    <main className="stack">
      <header className="page-head">
        <Crumbs />
        <h1>{displayName(found)}</h1>
        <p className="muted">
          {found.name}
          {found.type && ` · ${TYPE_LABELS[found.type]} account`}
          {found.close && " · archived"}
        </p>
        {found.description && <p className="account-description">{found.description}</p>}
      </header>
      {isRoot ? (
        <p className="card small muted">A top-level account: its name can't be changed.</p>
      ) : (
        <Names book={book} account={found} accounts={tree.data!} />
      )}
      {found.kind === "node" && (
        // Its part of the chart, in a window of its own height (as home's recent transactions).
        <section className="card subaccounts" aria-label="Subaccounts">
          <div className="row-between">
            <h2 className="section-title">Subaccounts</h2>
            {canWrite && !found.close && (
              <Link
                href={withBack(
                  `/books/${book}/accounts/new?under=${encodeURIComponent(found.name)}`,
                  `/books/${book}/accounts/${encodeURIComponent(found.name)}/edit`
                )}
                className="button small-button"
              >
                + Add
              </Link>
            )}
          </div>
          <div className="subaccounts-window chart">
            <ChartTree book={book} accounts={tree.data!} under={found.name} />
          </div>
        </section>
      )}
      {settings && <Settings book={book} account={account} />}
      {!found.close &&
        !found.protected &&
        (found.type === "asset" || found.type === "liability") &&
        found.kind === "leaf" &&
        !found.implicit && <Cards book={book} account={found} />}
      {!isRoot && !found.close && found.type && found.type !== "equity" && (
        <BelongsToCard book={book} account={found.name} opened={found.open} />
      )}
      {!isRoot &&
        !found.close &&
        !found.implicit &&
        (found.type === "asset" || found.type === "liability") && (
          <OutflowCard key={found.updated_at} book={book} account={found} />
        )}
      {!isRoot &&
        !found.close &&
        !found.implicit &&
        (found.type === "asset" || found.type === "liability") && (
          <CashflowCard book={book} account={found} accounts={tree.data!} />
        )}
      {found.close && <Unarchive book={book} account={found} />}
      {!isRoot && (!found.close || !found.protected) && (
        <div className="card disclosures">
          {!found.close && <Archive book={book} account={found} accounts={tree.data!} />}
          {!found.protected && <Remove book={book} account={found} accounts={tree.data!} />}
        </div>
      )}
    </main>
  );
}

/** Both names in one form: the display name is saved first, then the account is renamed. */
function Names({
  book,
  account,
  accounts,
}: {
  book: string;
  account: TreeAccount;
  accounts: TreeAccount[];
}) {
  const [, navigate] = useLocation();
  const rename = useRenameAccount(book, account.name);
  const set = useSetAccount(book, account.name);
  const [display, setDisplay] = useState(account.display_name ?? "");
  const [description, setDescription] = useState(account.description ?? "");
  const [name, setName] = useState(account.name);
  const relabeled =
    !account.implicit &&
    ((account.display_name ?? "") !== display.trim() ||
      (account.description ?? "") !== description.trim());
  const renamed = name !== account.name;
  const exists = renamed && accounts.some((a) => a.name === name);
  const pending = rename.isPending || set.isPending;
  const error = set.error ?? rename.error;
  return (
    <form
      className="card editor"
      aria-label="Name"
      // Awaited rather than `onSuccess`: once renamed, the refetched chart no longer has the old
      // name, so this form unmounts before a mutation callback would run.
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          let updatedAt = account.updated_at ?? undefined;
          if (relabeled)
            updatedAt = (
              await set.mutateAsync({
                updated_at: account.updated_at!,
                display_name: display.trim() || null,
                description: description.trim() || null,
              } as never)
            ).updated_at!;
          if (renamed) {
            await rename.mutateAsync({ to: name, updated_at: updatedAt });
            navigate(`/books/${book}/accounts/${encodeURIComponent(name)}/edit`);
          }
        } catch {
          // shown from the mutations' errors
        }
      }}
    >
      <h2 className="section-title">Name</h2>
      {!account.implicit && (
        <label>
          Display name
          <input
            value={display}
            onChange={(e) => setDisplay(e.target.value)}
            aria-label="Display name"
            placeholder={account.name.split(":").at(-1)!.replace(/-/g, " ")}
          />
          <span className="small muted">
            On cards and in lists. Empty: the last part of its name.
          </span>
        </label>
      )}
      {!account.implicit && (
        <label>
          Description <span className="muted">(optional)</span>
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            aria-label="Description"
            maxLength={500}
            placeholder="What it's for"
          />
        </label>
      )}
      {account.protected ? (
        <p className="small muted">
          A system account (or part of a brokerage): the app relies on its full name, so it can't be
          renamed or deleted.
        </p>
      ) : (
        <>
          <NewAccountField
            label="Full name"
            name={name}
            onName={setName}
            current={account}
            // Checked as a new name against everything but itself and what's under it.
            accounts={accounts.filter(
              (a) => a.name !== account.name && !a.name.startsWith(`${account.name}:`)
            )}
          />
          <p className="small muted">
            Renaming or moving it rewrites everything that names it
            {account.kind === "node" ? " or an account under it" : ""}, history included.
          </p>
          {exists && (
            <p className="small error">
              {name} already exists. To put everything of {displayName(account)} in it, merge them
              below.
            </p>
          )}
        </>
      )}
      {error && <p className="error">{explain(error)}</p>}
      <div className="actions">
        <button
          type="submit"
          className="primary"
          disabled={(!relabeled && !renamed) || exists || pending}
        >
          {pending ? "Saving…" : renamed ? "Save and rename" : "Save"}
        </button>
      </div>
    </form>
  );
}

function Settings({ book, account }: { book: string; account: string }) {
  const summary = useSummary(book, [account]);
  const info = summary.data?.[0];
  return info ? <AccountSettings book={book} account={info} /> : null;
}

const BRANDS: [CardBrand, string][] = [
  ["visa", "Visa"],
  ["mastercard", "Mastercard"],
  ["amex", "Amex"],
  ["discover", "Discover"],
  ["other", "Other"],
];
type CardBrand = "visa" | "mastercard" | "amex" | "discover" | "other";
type Card = { brand?: CardBrand | null; last_four: string };

/** The payment cards an asset or liability account is paid with (M16), so a receipt's card
 * names its account: a brand (optional) and the last four. A card is one account's. */
function Cards({ book, account }: { book: string; account: TreeAccount }) {
  const set = useSetAccount(book, account.name);
  const [brand, setBrand] = useState<CardBrand | "">("");
  const [last, setLast] = useState("");
  const cards: Card[] = account.cards ?? [];
  const valid = /^\d{4}$/.test(last);
  const save = (next: Card[]) =>
    set.mutateAsync({ updated_at: account.updated_at!, cards: next } as never);
  const label = (c: Card) =>
    `${BRANDS.find(([b]) => b === c.brand)?.[1] ?? "Card"} ending ${c.last_four}`;
  return (
    <section className="card editor" aria-label="Payment cards">
      <h2 className="section-title">Payment cards</h2>
      <p className="small muted">
        A receipt paid with one of these is this account&apos;s: a card held by two people has two.
      </p>
      {cards.length > 0 && (
        <ul className="card-list">
          {cards.map((c) => (
            <li key={`${c.brand}-${c.last_four}`}>
              <span>{label(c)}</span>
              <button
                type="button"
                className="plain small"
                aria-label={`Remove the ${label(c)}`}
                disabled={set.isPending}
                onClick={() => void save(cards.filter((x) => x !== c)).catch(() => undefined)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid) return;
          save([...cards, { brand: brand || null, last_four: last }]).then(
            () => (setLast(""), setBrand("")),
            () => undefined
          );
        }}
      >
        <label>
          Brand
          <select value={brand} onChange={(e) => setBrand(e.target.value as CardBrand | "")}>
            <option value="">Any</option>
            {BRANDS.map(([value, name]) => (
              <option key={value} value={value}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Last four
          <input
            inputMode="numeric"
            maxLength={4}
            value={last}
            onChange={(e) => setLast(e.target.value.replace(/\D/g, ""))}
            placeholder="0000"
          />
        </label>
        <button type="submit" disabled={!valid || set.isPending}>
          Add card
        </button>
      </form>
      {set.error && <p className="error small">{explain(set.error)}</p>}
    </section>
  );
}

const leafNames = (accounts: TreeAccount[], except: string) =>
  accounts
    .filter(
      (a) =>
        a.kind === "leaf" &&
        !a.implicit &&
        !a.close &&
        a.name !== except &&
        !a.name.startsWith(`${except}:`)
    )
    .map((a) => a.name);

function Unarchive({ book, account }: { book: string; account: TreeAccount }) {
  const unarchive = useUnarchiveAccount(book, account.name);
  return (
    <section className="card editor" aria-label="Archived">
      <h2 className="section-title">Archived</h2>
      <p className="small muted">
        Since {account.close}. It's kept out of pickers, home and imports.
      </p>
      {unarchive.error && <p className="error">{explain(unarchive.error)}</p>}
      <div className="actions">
        <button
          type="button"
          className="primary"
          disabled={unarchive.isPending}
          onClick={() => unarchive.mutate(undefined)}
        >
          Unarchive
        </button>
      </div>
    </section>
  );
}

function Archive({
  book,
  account,
  accounts,
}: {
  book: string;
  account: TreeAccount;
  accounts: TreeAccount[];
}) {
  const archive = useArchiveAccount(book, account.name);
  const [date, setDate] = useState(today());
  const [transfer, setTransfer] = useState("");
  const left = account.total.filter((a) => Number(a.number) !== 0);
  return (
    <details>
      <summary>
        <span>Archive</span>
        <span className="small muted">Keep its history, but out of the way</span>
      </summary>
      <form
        className="editor"
        aria-label="Archive"
        onSubmit={(e) => {
          e.preventDefault();
          archive.mutate({
            date,
            transfer_to: transfer || undefined,
            updated_at: account.updated_at ?? undefined,
          });
        }}
      >
        <p className="small muted">
          It stays in reports, but leaves pickers, home and imports
          {account.kind === "node" ? ", with every account under it" : ""}. A bank feed into it
          stops.
        </p>
        {left.length > 0 && (
          <p className="small warning">
            {left.map((a) => formatMoney(shown(a.number, account.type), a.currency)).join(" · ")} is
            still in it.
          </p>
        )}
        <label>
          Archive on
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        {account.kind === "leaf" && left.length > 0 && (
          <div className="picker-field">
            <span className="small muted">Move what's left to (optional)</span>
            <AccountPicker
              label="Move what's left to (optional)"
              accounts={leafNames(accounts, account.name)}
              value={transfer}
              onChange={setTransfer}
            />
          </div>
        )}
        {archive.error && <p className="error">{explain(archive.error)}</p>}
        <div className="actions">
          <button type="submit" className="primary" disabled={archive.isPending}>
            {transfer ? "Move it and archive" : "Archive"}
          </button>
        </div>
      </form>
    </details>
  );
}

function Remove({
  book,
  account,
  accounts,
}: {
  book: string;
  account: TreeAccount;
  accounts: TreeAccount[];
}) {
  const [, navigate] = useLocation();
  const remove = useRemoveAccount(book, account.name);
  const purge = usePurgeAccount(book, account.name);
  const create = useAccountCreation(book);
  const [substitute, setSubstitute] = useState("");
  // With transactions: move them to another account, or delete them too.
  const [mode, setMode] = useState<"move" | "purge">("move");
  const [typed, setTyped] = useState("");
  const target = accounts.find((a) => a.name === substitute);
  const otherType = target && target.type !== account.type;
  const needsSubstitute = account.splits > 0;
  const purging = needsSubstitute && mode === "purge";
  const preview = usePurgePreview(book, account.name, purging);
  // Moving needs somewhere to move to; deleting them too, the notice of what goes, read first.
  const chosen = !needsSubstitute || (purging ? !!preview.data : !!substitute);
  const ready = typed === account.name && chosen;
  const error = purging ? purge.error : remove.error;
  const busy = remove.isPending || purge.isPending;
  return (
    <details>
      <summary>
        <span>Delete or merge</span>
        <span className="small muted">
          {needsSubstitute
            ? `Its ${account.splits} split${account.splits === 1 ? "" : "s"} move elsewhere, or go too`
            : "It has no transactions"}
        </span>
      </summary>
      <form
        className="editor"
        aria-label="Delete or merge"
        onSubmit={async (e) => {
          e.preventDefault();
          const done = purging
            ? purge.mutateAsync(account.updated_at ?? undefined)
            : remove.mutateAsync(substitute || undefined);
          await done
            .then(() =>
              navigate(
                substitute && !purging
                  ? `/books/${book}/accounts/${encodeURIComponent(substitute)}`
                  : `/books/${book}/accounts`
              )
            )
            .catch(() => undefined); // shown from the mutation's error
        }}
      >
        {needsSubstitute && (
          <fieldset className="check-row">
            <legend>Its transactions</legend>
            <div className="segmented" role="radiogroup" aria-label="Its transactions">
              {(
                [
                  ["move", "Move them to another account"],
                  ["purge", "Delete them too"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={mode === value}
                  className={mode === value ? "on" : ""}
                  onClick={() => setMode(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          </fieldset>
        )}
        {!needsSubstitute ? (
          <p className="small">It has no transactions, so it simply goes.</p>
        ) : purging ? (
          <PurgeNotice account={account} accounts={accounts} preview={preview.data} />
        ) : (
          <p className="small">
            {account.kind === "node"
              ? `Deleting ${displayName(account)} deletes every account under it, and moves all ${account.splits} of their splits into one account. Or cancel, and delete the accounts under it one by one.`
              : `Its ${account.splits} split${account.splits === 1 ? "" : "s"} move to another account, so every other account's balance stays the same. That's also how to merge it into another account.`}
          </p>
        )}
        {preview.error && purging && <p className="error">{explain(preview.error)}</p>}
        {needsSubstitute && !purging && (
          <div className="picker-field">
            <span className="small muted">Move its splits to</span>
            <AccountPicker
              label="Move its splits to"
              accounts={leafNames(accounts, account.name)}
              value={substitute}
              onChange={setSubstitute}
              create={create}
            />
          </div>
        )}
        {otherType && !purging && (
          <p className="small warning">
            {substitute} is {TYPE_NAMES[target.type ?? ""] ?? "a different kind of"} account, and{" "}
            {account.name} is {TYPE_NAMES[account.type ?? ""] ?? "another kind"}: what these amounts
            mean changes.
          </p>
        )}
        <label>
          Type its full name ({account.name}) to delete it
          <input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            aria-label="Name of the account to delete"
            autoComplete="off"
          />
        </label>
        {error && <p className="error">{explain(error)}</p>}
        <div className="actions">
          <button type="submit" className="danger" disabled={!ready || busy}>
            {purging
              ? "Delete it and its transactions"
              : substitute
                ? `Merge into ${displayName({ name: substitute })}`
                : "Delete"}
          </button>
        </div>
      </form>
    </details>
  );
}

/** Deleting an account with its transactions, said plainly first: they go from every account
 * they touch, and these are the accounts whose balances change (and whose reconciled
 * statements stop holding). */
function PurgeNotice({
  account,
  accounts,
  preview,
}: {
  account: TreeAccount;
  accounts: TreeAccount[];
  preview: PurgePreview | undefined;
}) {
  if (!preview) return <p className="small muted">Working out what goes with it…</p>;
  const name = (n: string) => displayName(accounts.find((a) => a.name === n) ?? { name: n });
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const under = preview.accounts.filter((n) => n !== account.name);
  return (
    <div className="danger-notice" role="alert" aria-label="What goes">
      <p>
        <strong>
          This deletes {plural(preview.transactions, "transaction")} for good, from every account
          they touch.
        </strong>{" "}
        {under.length > 0 &&
          `${under.map(name).join(", ")}, under it, go${under.length === 1 ? "es" : ""} too. `}
        It can't be undone, except from a backup.
      </p>
      {preview.affected.length ? (
        <>
          <p>These accounts change:</p>
          <ul>
            {preview.affected.map((a) => {
              const type = accounts.find((x) => x.name === a.account)?.type;
              return (
                <li key={a.account}>
                  <strong>{name(a.account)}</strong>:{" "}
                  {a.change.length
                    ? a.change
                        .map((c) => {
                          const n = shown(c.number, type);
                          return `${n.startsWith("-") ? "" : "+"}${formatMoney(n, c.currency)}`;
                        })
                        .join(", ")
                    : "no change in balance"}{" "}
                  ({plural(a.transactions, "transaction")})
                  {a.reconciled > 0 &&
                    `; ${plural(a.reconciled, "reconciled split")}, so its statements stop holding`}
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        <p>No other account changes.</p>
      )}
    </div>
  );
}

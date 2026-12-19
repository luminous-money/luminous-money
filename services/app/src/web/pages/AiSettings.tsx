/**
 * A book's AI (M16): on or off, the provider and the API key it uses (a person's: shared
 * connections; never shown again), whether receipts are itemized by default, whether the AI may
 * open accounts (how eagerly, with what guidance), and whether it suggests tags (HSA tracking).
 * Managers change them, putting one of their own keys in the book; a key's owner can always take
 * it out; members see them. If the ai service is down, it says so: nothing AI is offered until
 * it's back.
 */
import { useState } from "react";

import { formatUsd, type AiSettings as Settings, type Eagerness } from "../lib/ai.js";
import {
  explain,
  useAiHealth,
  useAiKeys,
  useAiSettings,
  useAiUsage,
  useBooks,
  useClearAiKey,
  useDeleteAiKey,
  useMembers,
  usePatchAi,
  useRole,
  useSetAiKey,
} from "../lib/queries.js";
import { Loading } from "../components/Loading.js";
import { Crumbs } from "../components/Crumbs.js";
import {
  useLuSettings,
  useLuStatus,
  useLuUsage,
  usePatchLuSettings,
  type LuSettings,
  type LuSettingsPatch,
} from "../lib/lu.js";
import { Link } from "wouter";

const EAGERNESS: [Eagerness, string][] = [
  ["reluctant", "Reluctant: only when nothing fits"],
  ["average", "Average: when nothing fits well"],
  ["aggressive", "Aggressive: whenever a new one describes it better"],
];

export function AiSettings({ book }: { book: string }) {
  return (
    <main className="stack">
      <header className="page-head">
        <Crumbs />
        <h1>AI</h1>
        <p className="muted">Reading receipts into transactions, for this book.</p>
      </header>
      <AiSettingsPanel book={book} />
    </main>
  );
}

/** The page's settings, also a migration's AI step. */
export function AiSettingsPanel({ book }: { book: string }) {
  const health = useAiHealth();
  const settings = useAiSettings(book, !!health.data);
  const role = useRole(book);
  const manage = role === "owner" || role === "manage";
  return (
    <>
      {health.isPending && <Loading />}
      {health.data === null && (
        <p className="card">
          The AI service isn't running, so nothing AI is offered. Everything else works as usual.
        </p>
      )}
      {settings.error && <p className="card error">{explain(settings.error)}</p>}
      {settings.data && (
        <Form
          key={settings.data.updated_at ?? "new"}
          book={book}
          settings={settings.data}
          manage={manage}
        />
      )}
      {health.data && <LuKey providers={health.data.providers} />}
      {health.data && <Costs book={book} />}
    </>
  );
}

/**
 * Lu (Lu's milestone): on or off, and one of your keys (or a new one pasted, kept as yours) that
 * pays for your chats with Lu wherever they reach, its model, and a monthly limit. Without a key
 * it can't be on; off, Lu isn't offered anywhere. Its costs are under Costs.
 */
function LuKey({ providers }: { providers: string[] }) {
  const status = useLuStatus();
  const settings = useLuSettings(status.data?.reason !== "down");
  const keys = useAiKeys();
  const patch = usePatchLuSettings();
  const [pasting, setPasting] = useState(false);
  const [key, setKey] = useState("");
  const [limit, setLimit] = useState<string | null>(null);
  if (status.data?.reason === "down" || !settings.data) return null;
  const lu = settings.data;
  // The fake provider (test stacks) needs no key.
  const keyed = lu.credential.set || lu.provider === "fake";
  const on = keyed && lu.enabled;
  const change = (p: Omit<LuSettingsPatch, "updated_at">) =>
    patch.mutate(
      { ...p, updated_at: lu.updated_at },
      { onSuccess: () => (setPasting(false), setKey("")) }
    );
  return (
    <section className="card editor" aria-label="Lu">
      <h2 className="section-title">Lu</h2>
      <p className="small muted">
        Lu, the assistant, works with all your books as you. Your chats with it, its routines and
        its nightly look back are paid by your key, wherever they reach.
      </p>
      <label className="check">
        <input
          type="checkbox"
          checked={on}
          disabled={!keyed || patch.isPending}
          onChange={(e) => change({ enabled: e.target.checked })}
        />
        Enabled
      </label>
      {providers.length > 1 && (
        <label>
          Lu runs on
          <select
            value={lu.provider}
            onChange={(e) => change({ provider: e.target.value as LuSettings["provider"] })}
          >
            {providers.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Lu&apos;s key
        <select
          value={pasting ? "new" : (lu.credential.id ?? "")}
          onChange={(e) =>
            e.target.value === "new"
              ? setPasting(true)
              : (setPasting(false), change({ credential_id: e.target.value || null }))
          }
        >
          <option value="">None</option>
          {(keys.data ?? []).map((k) => (
            <option key={k.id} value={k.id}>
              Your key …{k.hint}
            </option>
          ))}
          <option value="new">Paste a new key…</option>
        </select>
      </label>
      {pasting && (
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            change({ api_key: key });
          }}
        >
          <input
            type="password"
            autoComplete="off"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="sk-ant-…"
            aria-label="API key"
          />
          <button type="submit" disabled={key.length < 8 || patch.isPending}>
            Use it
          </button>
        </form>
      )}
      {on && (
        <>
          <label>
            Lu&apos;s model
            <select value={lu.model} onChange={(e) => change({ model: e.target.value })}>
              {[...new Set([lu.model, ...lu.models])].map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>
          <label>
            Lu&apos;s limit a month ($; empty for none)
            <input
              type="number"
              min="0"
              step="1"
              value={limit ?? (lu.limit_usd === null ? "" : String(lu.limit_usd))}
              onChange={(e) => setLimit(e.target.value)}
              onBlur={() => {
                if (limit === null) return;
                const value = limit.trim() === "" ? null : Number(limit);
                if (value !== lu.limit_usd) change({ limit_usd: value });
                setLimit(null);
              }}
            />
          </label>
        </>
      )}
      <p className={lu.ready ? "small" : "small muted"} role="status">
        {lu.ready
          ? "Lu is ready: the circle in the corner opens it."
          : keyed
            ? "Lu is off: it isn't offered anywhere."
            : "Lu needs a key to be turned on."}
      </p>
      {patch.error && <p className="error">{explain(patch.error)}</p>}
    </section>
  );
}

/** The costs' rows: what each is, and what it counts (one, many). */
const BOOK_COSTS = {
  extract: ["Reading receipts", "receipt", "receipts"],
  categorize: ["Categorizing", "request", "requests"],
  "loan-table": ["Reading loan schedules", "schedule", "schedules"],
} as const;
const LU_COSTS = {
  chat: ["Chats", "chat", "chats"],
  routine: ["Routines", "run", "runs"],
  reflect: ["Looking back (learning)", "night", "nights"],
} as const;

type CostRow = { what: string; count: number; unit: string; usd: number | null };

/**
 * What AI has cost this month (UTC), estimated from what each call reported: the book's (its
 * receipts, categorizing, loan schedules) and yours with Lu (in every book), a chat counted once
 * however many messages it took.
 */
function Costs({ book }: { book: string }) {
  const usage = useAiUsage(book);
  const luStatus = useLuStatus();
  const lu = useLuUsage(!!luStatus.data && luStatus.data.reason !== "down");
  if (!usage.data) return null;
  const name = new Date(`${usage.data.month}-01T00:00:00Z`).toLocaleString(undefined, {
    month: "long",
    timeZone: "UTC",
  });
  const rows = (
    operations: { operation: string; count: number; usd: number | null }[],
    labels: Record<string, readonly [string, string, string]>
  ): CostRow[] =>
    operations.map((o) => {
      const [what, one, many] = labels[o.operation] ?? [o.operation, "", ""];
      return { what, count: o.count, usd: o.usd, unit: o.count === 1 ? one : many };
    });
  const groups = [
    { title: "This book", rows: rows(usage.data.operations, BOOK_COSTS) },
    { title: "Lu (yours, in every book)", rows: rows(lu.data?.operations ?? [], LU_COSTS) },
  ].filter((g) => g.rows.length > 0);
  const all = groups.flatMap((g) => g.rows);
  const total = all.some((r) => r.usd === null) ? null : all.reduce((n, r) => n + (r.usd ?? 0), 0);
  return (
    <section className="card" aria-label="Costs">
      <h2 className="section-title">Costs</h2>
      {all.length === 0 ? (
        <p className="muted">Nothing yet in {name}.</p>
      ) : (
        <>
          <table className="costs-table">
            <caption className="small muted">So far in {name}</caption>
            {groups.map((g) => (
              <tbody key={g.title}>
                <tr>
                  <th colSpan={3} scope="rowgroup">
                    {g.title}
                  </th>
                </tr>
                {g.rows.map((r) => (
                  <tr key={r.what}>
                    <th scope="row">{r.what}</th>
                    <td>
                      {r.count} {r.unit}
                    </td>
                    <td>{formatUsd(r.usd)}</td>
                  </tr>
                ))}
              </tbody>
            ))}
            <tfoot>
              <tr>
                <th scope="row">Total</th>
                <td />
                <td>{formatUsd(total)}</td>
              </tr>
            </tfoot>
          </table>
          <p className="small muted">
            An estimate at Anthropic&apos;s list prices, from what each call reported; the Claude
            Console&apos;s billing has the real figure.
          </p>
        </>
      )}
    </section>
  );
}

/** Whose key the book uses, as a phrase: "your key", "Jess's key", "the book's key". */
function useWhose(book: string, settings: Settings) {
  const members = useMembers(book);
  const { mine, owner_id } = settings.credential;
  if (mine) return "your key";
  if (!owner_id) return "the book's key";
  const name = members.data?.members.find((m) => m.user_id === owner_id)?.name;
  return name ? `${name}${name.endsWith("s") ? "'" : "'s"} key` : "another member's key";
}

/** The book's API key: whose it uses (never which), a manager's choice of their own or a new
 * one of theirs, and taking it out (a manager, or the key's owner). */
function KeyChoice({
  book,
  settings,
  manage,
}: {
  book: string;
  settings: Settings;
  manage: boolean;
}) {
  const setKey = useSetAiKey(book);
  const clearKey = useClearAiKey(book);
  const keys = useAiKeys(manage);
  const whose = useWhose(book, settings);
  const [key, setKeyText] = useState("");
  const { set, hint, mine } = settings.credential;
  // A book uses one key: the caller's others, to choose from.
  const others = (keys.data ?? []).filter((k) => !k.books.includes(book));
  const [chosen, setChosen] = useState("");
  const error = setKey.error ?? clearKey.error;
  return (
    <div className="key-choice">
      <p className="small">
        {set ? (
          <>
            Uses {whose}, <span className="muted">…{hint}</span>
          </>
        ) : (
          <span className="muted">No API key yet.</span>
        )}{" "}
        {set && (manage || mine) && (
          <button
            type="button"
            className="plain"
            disabled={clearKey.isPending}
            onClick={() => clearKey.mutate(undefined)}
          >
            {mine && !manage ? "Take yours out" : "Remove"}
          </button>
        )}
      </p>
      {manage && others.length > 0 && (
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (chosen)
              setKey.mutate({ credential_id: chosen }, { onSuccess: () => setChosen("") });
          }}
        >
          <label>
            One of your keys
            <select value={chosen} onChange={(e) => setChosen(e.target.value)}>
              <option value="">Choose…</option>
              {others.map((k) => (
                <option key={k.id} value={k.id}>
                  …{k.hint}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" disabled={!chosen || setKey.isPending}>
            Use it here
          </button>
        </form>
      )}
      {manage && (
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (key.trim())
              setKey.mutate({ api_key: key.trim() }, { onSuccess: () => setKeyText("") });
          }}
        >
          <label>
            {set ? "A new key of yours" : "Your API key"}
            <input
              type="password"
              autoComplete="off"
              value={key}
              onChange={(e) => setKeyText(e.target.value)}
              placeholder="sk-ant-…"
              aria-label="API key"
            />
          </label>
          <button type="submit" disabled={!key.trim() || setKey.isPending}>
            {set ? "Replace" : "Save"}
          </button>
        </form>
      )}
      <p className="small muted">
        A key is yours: kept encrypted on your server and never shown again, used in the books you
        put it in (each book&apos;s spending is below, and the Claude Console bills you). From the
        Claude Console (API keys).
      </p>
      {error && <p className="error">{explain(error)}</p>}
    </div>
  );
}

/** The caller's own keys: the books using each, and deleting one (from all of them). */
function YourKeys() {
  const keys = useAiKeys();
  const books = useBooks();
  const remove = useDeleteAiKey();
  if (!keys.data?.length) return null;
  const name = (id: string) => books.data?.find((b) => b.id === id)?.name ?? "another book";
  return (
    <section className="card" aria-label="Your keys">
      <h2 className="section-title">Your keys</h2>
      <ul className="plain-list">
        {keys.data.map((k) => (
          <li key={k.id} className="row-between">
            <span>
              …{k.hint}
              <span className="small muted block">
                {k.books.length ? `Used in ${k.books.map(name).join(", ")}` : "Not used in a book"}
              </span>
            </span>
            <button
              type="button"
              className="plain danger"
              disabled={remove.isPending}
              onClick={() => {
                if (
                  window.confirm(
                    k.books.length
                      ? "Delete this key? The books using it will have none."
                      : "Delete this key?"
                  )
                )
                  remove.mutate(k.id);
              }}
            >
              Delete
            </button>
          </li>
        ))}
      </ul>
      {remove.error && <p className="error">{explain(remove.error)}</p>}
    </section>
  );
}

function Form({ book, settings, manage }: { book: string; settings: Settings; manage: boolean }) {
  const patch = usePatchAi(book);
  const health = useAiHealth();
  const [guidance, setGuidance] = useState(settings.guidance ?? "");
  // With Lu deployed, the book's memories are its guidance (Lu's decision 3).
  const luStatus = useLuStatus();
  const luThere = !!luStatus.data && luStatus.data.reason !== "down";
  const change = (changes: Partial<Settings>) =>
    patch.mutate({ ...changes, updated_at: settings.updated_at } as never);
  const providers = health.data?.providers ?? ["claude"];
  const error = patch.error;
  return (
    <>
      <section className="card editor" aria-label="AI">
        <label className="check">
          <input
            type="checkbox"
            checked={settings.enabled}
            disabled={!manage || patch.isPending}
            onChange={(e) => change({ enabled: e.target.checked })}
          />
          Use AI in this book
        </label>
        <p className="small muted">
          {settings.ready
            ? "Ready: the camera at the top of every page captures a receipt."
            : settings.enabled
              ? "Almost: it needs the provider's API key."
              : "Off: receipts are made from what you type."}
        </p>
        <label>
          Provider
          <select
            value={settings.provider}
            disabled={!manage || patch.isPending}
            onChange={(e) => change({ provider: e.target.value as Settings["provider"] })}
          >
            {providers.map((p) => (
              <option key={p} value={p}>
                {p === "claude" ? "Claude (Anthropic)" : p === "fake" ? "Fake (test stacks)" : p}
              </option>
            ))}
          </select>
        </label>
        {settings.provider === "claude" && (
          <KeyChoice book={book} settings={settings} manage={manage} />
        )}
      </section>
      <YourKeys />

      <section className="card editor" aria-label="Receipts">
        <h2 className="section-title">Receipts</h2>
        <label className="check">
          <input
            type="checkbox"
            checked={settings.itemize}
            disabled={!manage || patch.isPending}
            onChange={(e) => change({ itemize: e.target.checked })}
          />
          Itemize receipts: a split for each line
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={settings.create_accounts}
            disabled={!manage || patch.isPending}
            onChange={(e) => change({ create_accounts: e.target.checked })}
          />
          Let the AI open accounts it thinks a receipt needs
        </label>
        {settings.create_accounts && (
          <>
            <label>
              How eagerly
              <select
                value={settings.eagerness}
                disabled={!manage || patch.isPending}
                onChange={(e) => change({ eagerness: e.target.value as Eagerness })}
              >
                {EAGERNESS.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {luThere ? (
              <p className="small">
                Guidance is the book&apos;s memories now: categorizing reads them, and so does Lu.{" "}
                <Link href="/lu">Memories</Link>
              </p>
            ) : (
              <label>
                Guidance
                <textarea
                  rows={4}
                  value={guidance}
                  disabled={!manage}
                  onChange={(e) => setGuidance(e.target.value)}
                  onBlur={() =>
                    guidance.trim() !== (settings.guidance ?? "") &&
                    change({ guidance: guidance.trim() || null })
                  }
                  placeholder="I like detailed, deep hierarchies: say what, not why."
                />
              </label>
            )}
          </>
        )}
      </section>

      <section className="card editor" aria-label="Tags">
        <h2 className="section-title">Tags</h2>
        <label className="check">
          <input
            type="checkbox"
            checked={settings.suggest_tags}
            disabled={!manage || patch.isPending}
            onChange={(e) => change({ suggest_tags: e.target.checked })}
          />
          Suggest tags
        </label>
        <p className="small muted">
          The book&rsquo;s own tags, where its history says so, and #hsa-fsa-eligible on what an HSA
          or FSA can pay for. Amazon&rsquo;s &ldquo;FSA or HSA eligible&rdquo; items are tagged
          either way.
        </p>
      </section>
      {error && <p className="error">{explain(error)}</p>}
      {!manage && <p className="small muted">Only a manager of the book can change these.</p>}
    </>
  );
}

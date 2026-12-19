/**
 * A book's Amazon (the Amazon orders spike, 2026-11-06): the Amazon account it reads (a person's
 * sign-in, shared connections: its email, password and authenticator setup key are its owner's,
 * who puts it in the books they manage), the book's own choices (how far back to read, which
 * cards' charges are its, and where payments other than a card come from), Sync now, and what it
 * read: each charge with the order behind it.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";

import type { StoredCharge } from "../../shared/orders.js";
import { AccountPicker } from "../components/AccountPicker.js";
import { postable } from "../lib/accounts.js";
import { appApi } from "../lib/appApi.js";
import { formatAmount, formatFullDay, formatWhen, today } from "../lib/format.js";
import { explain, useAccountCreation, useAccounts, useMembers, useRole } from "../lib/queries.js";
import {
  amazonUrl,
  shopsApi,
  type AmazonCharge,
  type AmazonConnection,
  type AmazonPatch,
  type OwnAmazonLogin,
} from "../lib/shops.js";
import { Loading } from "../components/Loading.js";
import { Crumbs } from "../components/Crumbs.js";

type Choice = "include" | "exclude" | "";

/** Each card's choice, from the connection's lists. */
const choicesOf = (c: AmazonConnection): Map<string, Choice> =>
  new Map<string, Choice>([
    ...c.cards.map((card) => [card.last4, ""] as [string, Choice]),
    ...c.include_cards.map((n) => [n, "include"] as [string, Choice]),
    ...c.exclude_cards.map((n) => [n, "exclude"] as [string, Choice]),
  ]);

const listOf = (choices: Map<string, Choice>, choice: Choice) =>
  [...choices]
    .filter(([, c]) => c === choice)
    .map(([n]) => n)
    .sort();

const same = (a: string[], b: string[]) => a.join() === [...b].sort().join();

const keys = {
  health: ["shops", "health"] as const,
  logins: ["shops", "logins"] as const,
  amazon: (book: string) => ["shops", book, "amazon"] as const,
  sync: (book: string) => ["shops", book, "amazon", "sync"] as const,
  charges: (book: string) => ["shops", book, "amazon", "charges"] as const,
  inBook: (book: string) => ["orders", book, "amazon"] as const,
};

export function AmazonPage({ book }: { book: string }) {
  const health = useQuery({ queryKey: keys.health, queryFn: shopsApi.health });
  const connection = useQuery({
    queryKey: keys.amazon(book),
    queryFn: () => shopsApi.amazon(book),
    enabled: !!health.data,
  });
  const role = useRole(book);
  const manage = role === "owner" || role === "manage";
  const write = manage || role === "write";
  return (
    <main className="stack">
      <header className="page-head">
        <Crumbs />
        <h1>Amazon</h1>
        <p className="muted">
          Your Amazon charges and the orders behind them, read from Amazon. A first version: it
          reads them, and doesn&apos;t write anything to the books yet.
        </p>
      </header>
      {health.isPending && <Loading />}
      {health.data === null && (
        <p className="card">The shops service isn&apos;t running, so Amazon can&apos;t be read.</p>
      )}
      {connection.error && <p className="card error">{explain(connection.error)}</p>}
      {connection.data && (
        <>
          <SignIn
            key={`sign-in-${connection.data.login?.id ?? "none"}`}
            book={book}
            connection={connection.data}
            manage={manage}
          />
          <Settings
            key={connection.data.updated_at ?? "new"}
            book={book}
            connection={connection.data}
            manage={manage}
          />
          <Sync book={book} connection={connection.data} write={write} />
          <Charges book={book} />
        </>
      )}
    </main>
  );
}

function Settings({
  book,
  connection: c,
  manage,
}: {
  book: string;
  connection: AmazonConnection;
  manage: boolean;
}) {
  const client = useQueryClient();
  const accounts = useAccounts(book);
  const create = useAccountCreation(book);
  const names = accounts.data ? postable(accounts.data, today()) : [];
  const [from, setFrom] = useState(c.sync_from ?? "");
  const [other, setOther] = useState(c.other_payments);
  const [rewards, setRewards] = useState(c.rewards ?? "");
  const [choices, setChoices] = useState(() => choicesOf(c));
  const [newCard, setNewCard] = useState("");
  // A card neither included nor excluded, while some are included: its charges aren't read (the
  // bell says so of a new one).
  const leftOut = (last4: string) =>
    choices.get(last4) === "" && [...choices.values()].includes("include");
  const choose = (last4: string, choice: Choice) =>
    setChoices((m) => new Map(m).set(last4, choice));
  const addCard = () => {
    const last4 = newCard.trim();
    if (!/^\d{2,6}$/.test(last4))
      return setMessage({ kind: "error", text: "A card is its last four digits, like 1234" });
    setMessage(null);
    choose(last4, "include");
    setNewCard("");
  };
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const save = async () => {
    const patch: AmazonPatch = { updated_at: c.updated_at };
    if ((from || null) !== c.sync_from) patch.sync_from = from || null;
    if (other !== c.other_payments) patch.other_payments = other;
    if ((rewards || null) !== c.rewards) patch.rewards = rewards || null;
    const include = listOf(choices, "include");
    const exclude = listOf(choices, "exclude");
    if (!same(include, c.include_cards)) patch.include_cards = include;
    if (!same(exclude, c.exclude_cards)) patch.exclude_cards = exclude;
    setBusy(true);
    setMessage(null);
    try {
      const saved = await shopsApi.patchAmazon(book, patch);
      client.setQueryData(keys.amazon(book), saved);
      void client.invalidateQueries({ queryKey: keys.charges(book) });
    } catch (e) {
      setMessage({ kind: "error", text: explain(e) });
      void client.invalidateQueries({ queryKey: keys.amazon(book) });
    } finally {
      setBusy(false);
    }
  };

  const forget = async () => {
    if (!c.updated_at) return;
    if (!window.confirm("Forget this book's Amazon: its settings, and everything read for it?"))
      return;
    try {
      await shopsApi.forgetAmazon(book, c.updated_at);
      void client.invalidateQueries({ queryKey: ["shops", book] });
    } catch (e) {
      setMessage({ kind: "error", text: explain(e) });
    }
  };

  return (
    <form
      className="card editor"
      aria-label="This book's Amazon"
      onSubmit={(e) => (e.preventDefault(), void save())}
    >
      <h2 className="section-title">This book&apos;s Amazon</h2>
      <label>
        Read charges from
        <input
          type="date"
          value={from}
          disabled={!manage}
          onChange={(e) => setFrom(e.target.value)}
        />
      </label>
      <p className="small muted">The first sync reads back to here (the last 30 days if blank).</p>
      <div className="field">
        <span className="field-label">Gift cards and other payments come from</span>
        <AccountPicker
          label="Gift cards and other payments come from"
          accounts={names}
          value={other}
          onChange={setOther}
          prefer={["Income"]}
          disabled={!manage}
          create={create}
        />
      </div>
      <div className="field">
        <span className="field-label">Rewards points come from</span>
        <AccountPicker
          label="Rewards points come from"
          accounts={names}
          value={rewards}
          onChange={setRewards}
          prefer={["Income"]}
          disabled={!manage}
          create={create}
        />
      </div>
      <p className="small muted">
        Blank: as gift cards and other payments. A part of a charge paid other than by card comes
        from these, so the bank&apos;s amount still balances.
      </p>
      <fieldset className="amazon-cards">
        <legend>Which charges are this book&apos;s</legend>
        <p className="small muted">
          By the card each was paid with: only the cards marked Include (every card, if none is),
          and never one marked Exclude. A charge paid with no card at all (a gift card or points) is
          always kept. Cards show up here once a sync has seen them; to choose before the first one,
          add a card by its last four.
        </p>
        {choices.size > 0 && (
          <ul>
            {[...choices.keys()].map((last4) => {
              const card = c.cards.find((x) => x.last4 === last4);
              const label = card?.label ?? `Card ending ${last4}`;
              return (
                <li key={last4}>
                  <span>
                    {label}
                    {card && (
                      <span className="small muted">
                        {" "}
                        · {card.charges} {card.charges === 1 ? "charge" : "charges"}
                        {card.last_seen && `, latest ${formatFullDay(card.last_seen)}`}
                      </span>
                    )}
                    {leftOut(last4) && <span className="small warning"> · left out</span>}
                  </span>
                  <select
                    aria-label={label}
                    value={choices.get(last4)}
                    disabled={!manage}
                    onChange={(e) => choose(last4, e.target.value as Choice)}
                  >
                    <option value="">—</option>
                    <option value="include">Include</option>
                    <option value="exclude">Exclude</option>
                  </select>
                </li>
              );
            })}
          </ul>
        )}
        {manage && (
          <div className="amazon-card-add">
            <input
              inputMode="numeric"
              aria-label="Card's last four"
              placeholder="Card's last four"
              value={newCard}
              onChange={(e) => setNewCard(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addCard())}
            />
            <button type="button" onClick={addCard}>
              Add a card
            </button>
          </div>
        )}
      </fieldset>
      {message && <p className={message.kind}>{message.text}</p>}
      {manage && (
        <div className="actions">
          {c.updated_at && (
            <button type="button" onClick={() => void forget()}>
              Forget
            </button>
          )}
          <button type="submit" className="primary" disabled={busy}>
            Save
          </button>
        </div>
      )}
    </form>
  );
}

/** "Jess's", "Kael's". */
const possessive = (name: string) => `${name}${name.endsWith("s") ? "'" : "'s"}`;

/**
 * The Amazon account the book reads: whose it is (only its owner sees which), its owner's
 * changes to it, and a manager's choice of one of their own (or a new one). A sign-in's owner can
 * always take it out of the book.
 */
function SignIn({
  book,
  connection: c,
  manage,
}: {
  book: string;
  connection: AmazonConnection;
  manage: boolean;
}) {
  const client = useQueryClient();
  const members = useMembers(book);
  const logins = useQuery({
    queryKey: keys.logins,
    queryFn: shopsApi.logins,
    enabled: manage || !!c.login?.mine,
  });
  const login = c.login;
  const own = logins.data?.find((l) => l.id === login?.id);
  const [choosing, setChoosing] = useState(!login);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const refresh = (saved?: AmazonConnection) => {
    if (saved) client.setQueryData(keys.amazon(book), saved);
    void client.invalidateQueries({ queryKey: keys.amazon(book) });
    void client.invalidateQueries({ queryKey: keys.logins });
  };
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setMessage(null);
    try {
      await work();
    } catch (e) {
      setMessage(explain(e));
      refresh();
    } finally {
      setBusy(false);
    }
  };
  /** Use a sign-in in the book (or, with null, none). */
  const use = (id: string | null) =>
    run(async () => {
      const current = client.getQueryData<AmazonConnection>(keys.amazon(book)) ?? c;
      refresh(await shopsApi.patchAmazon(book, { updated_at: current.updated_at, login_id: id }));
    });
  const owner = login?.owner_id
    ? members.data?.members.find((m) => m.user_id === login.owner_id)?.name
    : null;
  return (
    <section className="card editor" aria-label="Amazon account">
      <h2 className="section-title">Amazon account</h2>
      {!c.sealing && (
        <p className="error small">
          The shops service has no key to keep a password with (SHOPS_ENCRYPTION_KEY or
          AI_ENCRYPTION_KEY): it can&apos;t be set up until it has one.
        </p>
      )}
      {login ? (
        <p>
          {login.mine
            ? `Yours: ${login.email}`
            : login.owner_id
              ? `${owner ? possessive(owner) : "Another member's"} Amazon account`
              : `The book's own: ${login.email ?? "an Amazon account"}`}
          {!login.has_password && (
            <span className="error small block">It has no password yet.</span>
          )}
        </p>
      ) : (
        <p className="muted">No Amazon account yet.</p>
      )}
      {login && (manage || login.mine) && (
        <div className="actions">
          {manage && !choosing && (
            <button type="button" onClick={() => setChoosing(true)}>
              Use another…
            </button>
          )}
          <button type="button" className="plain" disabled={busy} onClick={() => void use(null)}>
            {login.mine && !manage ? "Take yours out of this book" : "Stop using it here"}
          </button>
        </div>
      )}
      {own && <EditLogin login={own} onSaved={() => refresh()} />}
      {manage && choosing && (
        <ChooseLogin
          logins={(logins.data ?? []).filter((l) => l.id !== login?.id)}
          busy={busy}
          onUse={(id) => void use(id).then(() => setChoosing(false))}
          onAdd={(fields) =>
            void run(async () => {
              const added = await shopsApi.addLogin(fields);
              const current = client.getQueryData<AmazonConnection>(keys.amazon(book)) ?? c;
              refresh(
                await shopsApi.patchAmazon(book, {
                  updated_at: current.updated_at,
                  login_id: added.id,
                })
              );
              setChoosing(false);
            })
          }
          onCancel={login ? () => setChoosing(false) : undefined}
        />
      )}
      {message && <p className="error">{message}</p>}
      {!manage && !login?.mine && (
        <p className="small muted">A manager of the book chooses its Amazon account.</p>
      )}
    </section>
  );
}

/** One of the caller's own sign-ins, to choose for the book, or a new one. */
function ChooseLogin({
  logins,
  busy,
  onUse,
  onAdd,
  onCancel,
}: {
  logins: OwnAmazonLogin[];
  busy: boolean;
  onUse: (id: string) => void;
  onAdd: (fields: { email: string; password?: string; otp_secret?: string }) => void;
  onCancel?: () => void;
}) {
  const [chosen, setChosen] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [otp, setOtp] = useState("");
  return (
    <div className="key-choice">
      {logins.length > 0 && (
        <form
          className="inline-form"
          onSubmit={(e) => (e.preventDefault(), chosen && onUse(chosen))}
        >
          <label>
            One of your Amazon accounts
            <select value={chosen} onChange={(e) => setChosen(e.target.value)}>
              <option value="">Choose…</option>
              {logins.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.email}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" disabled={!chosen || busy}>
            Use it here
          </button>
        </form>
      )}
      <form
        className="editor"
        aria-label="Add an Amazon account"
        onSubmit={(e) => {
          e.preventDefault();
          onAdd({ email, ...(password ? { password } : {}), ...(otp ? { otp_secret: otp } : {}) });
        }}
      >
        <h3 className="section-title">{logins.length ? "Or add another of yours" : "Add yours"}</h3>
        <LoginFields
          email={email}
          setEmail={setEmail}
          password={password}
          setPassword={setPassword}
          otp={otp}
          setOtp={setOtp}
        />
        <div className="actions">
          {onCancel && (
            <button type="button" onClick={onCancel}>
              Cancel
            </button>
          )}
          <button type="submit" className="primary" disabled={!email.trim() || !password || busy}>
            Add and use it here
          </button>
        </div>
      </form>
    </div>
  );
}

/** The caller's own sign-in in the book: its email, password and setup key, changed (every
 * book using it starts over), or deleted (from every book). */
function EditLogin({ login, onSaved }: { login: OwnAmazonLogin; onSaved: () => void }) {
  const [email, setEmail] = useState(login.email);
  const [password, setPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const save = async () => {
    const patch: Parameters<typeof shopsApi.patchLogin>[1] = { updated_at: login.updated_at };
    if (email !== login.email) patch.email = email;
    if (password) patch.password = password;
    if (otp) patch.otp_secret = otp;
    setBusy(true);
    setMessage(null);
    try {
      await shopsApi.patchLogin(login.id, patch);
      setPassword("");
      setOtp("");
      onSaved();
    } catch (e) {
      setMessage(explain(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    const others =
      login.books.length > 1 ? " It's used in other books too: none will have it." : "";
    if (!window.confirm(`Delete this Amazon account here?${others} What was read stays.`)) return;
    try {
      await shopsApi.deleteLogin(login.id, login.updated_at);
      onSaved();
    } catch (e) {
      setMessage(explain(e));
    }
  };
  return (
    <form
      className="editor"
      aria-label="Your Amazon account"
      onSubmit={(e) => (e.preventDefault(), void save())}
    >
      <LoginFields
        email={email}
        setEmail={setEmail}
        password={password}
        setPassword={setPassword}
        otp={otp}
        setOtp={setOtp}
        has={login}
      />
      {login.books.length > 1 && (
        <p className="small muted">
          Used in {login.books.length} of your books: a change is for all of them.
        </p>
      )}
      {message && <p className="error">{message}</p>}
      <div className="actions">
        <button type="button" className="plain danger" onClick={() => void remove()}>
          Delete
        </button>
        <button type="submit" className="primary" disabled={busy}>
          Save
        </button>
      </div>
    </form>
  );
}

function LoginFields({
  email,
  setEmail,
  password,
  setPassword,
  otp,
  setOtp,
  has,
}: {
  email: string;
  setEmail: (v: string) => void;
  password: string;
  setPassword: (v: string) => void;
  otp: string;
  setOtp: (v: string) => void;
  /** An existing sign-in: what it has set. */
  has?: { has_password: boolean; has_otp_secret: boolean };
}) {
  return (
    <>
      <label>
        Email
        <input
          type="email"
          autoComplete="off"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </label>
      <label>
        Password
        <input
          type="password"
          autoComplete="new-password"
          value={password}
          placeholder={has?.has_password ? "Set: type a new one to replace it" : ""}
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>
      <label>
        Authenticator setup key
        <input
          autoComplete="off"
          spellCheck={false}
          value={otp}
          placeholder={
            has?.has_otp_secret ? "Set: type a new one to replace it" : "Like JBSW Y3DP EHPK 3PXP…"
          }
          onChange={(e) => setOtp(e.target.value)}
        />
      </label>
      <p className="small muted">
        So it can make Amazon&apos;s two-step codes itself. On Amazon: Your Account → Login &amp;
        security → 2-Step Verification → Add new app, then &ldquo;Can&apos;t scan the
        barcode?&rdquo; shows the key. Add the same key to your authenticator app too, and use its
        code to finish on Amazon. Yours: kept encrypted, never shown again, and used only in the
        books you put it in.
      </p>
    </>
  );
}

const STATUS: Record<AmazonConnection["status"], string> = {
  new: "Not synced yet",
  ok: "Synced",
  login: "Amazon didn't let it log in",
  failed: "The last sync failed",
};

function Sync({
  book,
  connection: c,
  write,
}: {
  book: string;
  connection: AmazonConnection;
  write: boolean;
}) {
  const client = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const sync = useQuery({
    queryKey: keys.sync(book),
    queryFn: () => shopsApi.syncState(book),
    refetchInterval: (query) => (query.state.data?.state === "running" ? 1500 : false),
  });
  const running = sync.data?.state === "running";
  // Once a sync finishes: what it read, and the connection's status.
  const was = useRef(running);
  useEffect(() => {
    if (was.current && !running) {
      void client.invalidateQueries({ queryKey: keys.charges(book) });
      void client.invalidateQueries({ queryKey: keys.inBook(book) });
      void client.invalidateQueries({ queryKey: keys.amazon(book), exact: true });
    }
    was.current = running;
  }, [running, book, client]);
  const start = async () => {
    setError(null);
    try {
      client.setQueryData(keys.sync(book), await shopsApi.sync(book));
    } catch (e) {
      setError(explain(e));
    }
  };
  const ready = c.has_password;
  return (
    <section className="card" aria-label="Sync">
      <h2 className="section-title">Sync</h2>
      <p>
        <strong>{STATUS[c.status]}</strong>
        {c.last_sync_at && <span className="muted"> · last {formatWhen(c.last_sync_at)}</span>}
      </p>
      {c.status_detail && (
        <p className={`small ${c.status === "ok" ? "muted" : "error"}`}>{c.status_detail}</p>
      )}
      {running && <p className="small">{sync.data?.step}</p>}
      {sync.data?.state === "failed" && sync.data.error !== c.status_detail && (
        <p className="small error">{sync.data.error}</p>
      )}
      {error && <p className="small error">{error}</p>}
      {write && (
        <div className="actions">
          <button
            type="button"
            className="primary"
            disabled={!ready || running}
            title={ready ? undefined : "Choose an Amazon account first"}
            onClick={() => void start()}
          >
            {running ? "Syncing…" : "Sync now"}
          </button>
        </div>
      )}
    </section>
  );
}

const TOTALS: [string, string][] = [
  ["subtotal", "Items"],
  ["shipping_total", "Shipping"],
  ["free_shipping", "Free shipping"],
  ["promotion_applied", "Promotions"],
  ["coupon_savings", "Coupons"],
  ["subscription_discount", "Subscribe & Save"],
  ["multibuy_discount", "Multibuy"],
  ["amazon_discount", "Amazon discount"],
  ["gift_wrap", "Gift wrap"],
  ["total_before_tax", "Before tax"],
  ["estimated_tax", "Tax"],
  ["gift_card", "Gift card"],
  ["reward_points", "Rewards points"],
  ["grand_total", "Order total"],
  ["refund_total", "Refunded"],
];

const usd = (amount: string) => formatAmount(Number(amount), "USD", true);

function Charges({ book }: { book: string }) {
  const charges = useQuery({ queryKey: keys.charges(book), queryFn: () => shopsApi.charges(book) });
  // What the book made of each (itemized into a transaction, or waiting): app's, by charge.
  const inBook = useQuery({
    queryKey: keys.inBook(book),
    queryFn: () => appApi.orders(book, "amazon"),
    refetchInterval: (q) => (q.state.data?.some((c) => c.state === "waiting") ? 15_000 : false),
  });
  if (charges.error) return <p className="card error">{explain(charges.error)}</p>;
  if (!charges.data) return null;
  const perOrder = new Map<string, number>();
  for (const c of charges.data)
    if (c.order_number) perOrder.set(c.order_number, (perOrder.get(c.order_number) ?? 0) + 1);
  const states = new Map((inBook.data ?? []).map((c) => [c.id, c]));
  const itemized = (inBook.data ?? []).filter((c) => c.state === "read").length;
  const waiting = (inBook.data ?? []).filter((c) => c.state === "waiting").length;
  return (
    <section className="card" aria-label="Charges">
      <h2 className="section-title">Charges read ({charges.data.length})</h2>
      {inBook.data && inBook.data.length > 0 && (
        <p className="small muted">
          {itemized} itemized in the book{waiting ? `, ${waiting} waiting` : ""}. Each is read into
          its transaction from the bank, or made as its own until the bank&apos;s copy comes in, and
          goes to review.
        </p>
      )}
      {charges.data.length === 0 && <p className="muted">None yet: Sync now reads them.</p>}
      <ul className="amazon-charges">
        {charges.data.map((c) => (
          <Charge
            key={c.id}
            book={book}
            charge={c}
            of={perOrder.get(c.order_number ?? "") ?? 1}
            inBook={states.get(c.id)}
          />
        ))}
      </ul>
    </section>
  );
}

function Charge({
  book,
  charge: c,
  of,
  inBook,
}: {
  book: string;
  charge: AmazonCharge;
  of: number;
  inBook: StoredCharge | undefined;
}) {
  const refund = Number(c.amount) > 0;
  const order = c.order;
  const link = amazonUrl(c.order_link ?? order?.link ?? null);
  return (
    <li className="amazon-charge">
      <details>
        <summary>
          <span className="amazon-charge-date">{formatFullDay(c.date)}</span>
          <span className="amazon-charge-what">
            {order?.items.length
              ? order.items.map((i) => i.title).join(" · ")
              : c.order_number
                ? `Order ${c.order_number}`
                : (c.seller ?? "No order")}
            <span className="small muted">
              {" "}
              {c.payment_method ?? "?"}
              {of > 1 ? ` · one of ${of} charges for this order` : ""}
            </span>
          </span>
          <span className="amazon-charge-amount">
            {refund ? `+${usd(c.amount)} refund` : usd(c.amount.replace(/^-/, ""))}
          </span>
        </summary>
        <div className="amazon-order small">
          {inBook?.state === "read" && inBook.transaction_id && (
            <p>
              <Link href={`/books/${book}/transactions/${inBook.transaction_id}`}>
                Itemized in the book
              </Link>
              {inBook.detail && <span className="muted"> · {inBook.detail}</span>}
            </p>
          )}
          {inBook?.state === "waiting" && <p className="muted">Waiting: {inBook.detail}</p>}
          {c.order_number && (
            <p>
              Order{" "}
              {link ? (
                <a href={link} target="_blank" rel="noreferrer">
                  {c.order_number}
                </a>
              ) : (
                c.order_number
              )}
              {order?.placed && `, placed ${formatFullDay(order.placed)}`}
              {order?.cancelled && " (cancelled)"}
            </p>
          )}
          {!order && c.order_number && <p className="muted">Its order hasn&apos;t been read.</p>}
          {order && (
            <>
              <ul>
                {order.items.map((i, n) => (
                  <li key={n}>
                    {i.quantity && i.quantity > 1 ? `${i.quantity} × ` : ""}
                    {amazonUrl(i.link) ? (
                      <a href={amazonUrl(i.link)!} target="_blank" rel="noreferrer">
                        {i.title}
                      </a>
                    ) : (
                      i.title
                    )}
                    {i.price && ` · ${usd(i.price)}`}
                  </li>
                ))}
              </ul>
              <p className="muted">
                {TOTALS.filter(([k]) => order.totals[k] !== null && order.totals[k] !== undefined)
                  .map(([k, label]) => `${label} ${usd(order.totals[k]!)}`)
                  .join(" · ")}
              </p>
              {order.shipments.length > 1 && (
                <p className="muted">{order.shipments.length} shipments</p>
              )}
              {order.parse_failures.length > 0 && (
                <p className="error">Couldn&apos;t read: {order.parse_failures.join("; ")}</p>
              )}
            </>
          )}
        </div>
      </details>
    </li>
  );
}

/**
 * Lu, the in-app assistant: the magic circle in the bottom right, and the chat it opens, a
 * full-length panel docked on the right of a wide screen (the page narrows beside it), a
 * full-screen modal on a phone. None of it shows until Lu is ready (a key of the person's chosen
 * for it: Kael, 2026-12-01).
 *
 * The chat speaks the app's language: Lu's links are chips that open what they name, its blocks
 * are the app's own lists and bars, and the working set (what the chat is about) sits above it,
 * to add to or take from.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation, useSearch } from "wouter";

import { formatMoney } from "../lib/decimal.js";
import { api, type JournalRow } from "../lib/ledger.js";
import {
  luApi,
  useChat,
  useChats,
  useLu,
  useNotices,
  type Block,
  type ChatEvent,
  type ChatView,
  type Item,
  type ItemIn,
  type LuFile,
} from "../lib/lu.js";
import { markdown, pageFromPath, type Inline, type MarkBlock } from "../lib/luText.js";
import { explain, useBooks, useBudgetStatus, useFunds, useSummary } from "../lib/queries.js";
import { BudgetGlance } from "./Budget.js";
import { JournalList } from "./JournalList.js";

const WIDE = "(min-width: 64rem)";

function useWide(): boolean {
  const [wide, setWide] = useState(() => matchMedia(WIDE).matches);
  useEffect(() => {
    const media = matchMedia(WIDE);
    const changed = () => setWide(media.matches);
    media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  }, []);
  return wide;
}

/** The Lu mark (the app's logo's letters). */
export function LuMark({ size = 22 }: { size?: number }) {
  return (
    <svg viewBox="1.6 2.6 13.9 10.1" width={size} height={size * 0.73} aria-hidden="true">
      <path
        fill="currentColor"
        d="M3.261 12.273Q2.692 12.273 2.351 11.931Q2.009 11.59 2.009 11.021V3.806Q2.009 3.419 2.271 3.237Q2.533 3.055 2.829 3.055Q3.124 3.055 3.363 3.237Q3.602 3.419 3.602 3.806V10.27Q3.602 10.611 3.739 10.736Q3.875 10.862 4.194 10.862H6.538Q6.903 10.862 7.073 11.089Q7.244 11.317 7.244 11.567Q7.244 11.84 7.073 12.056Q6.903 12.273 6.538 12.273Z M13.548 6.31Q13.548 5.991 13.765 5.775Q13.981 5.558 14.322 5.558Q14.641 5.558 14.869 5.775Q15.096 5.991 15.096 6.31V9.519Q15.096 10.884 14.231 11.635Q13.366 12.386 11.796 12.386Q10.227 12.386 9.362 11.635Q8.497 10.884 8.497 9.519V6.31Q8.497 5.991 8.725 5.775Q8.952 5.558 9.271 5.558Q9.612 5.558 9.829 5.775Q10.045 5.991 10.045 6.31V9.405Q10.045 10.179 10.5 10.577Q10.955 10.975 11.796 10.975Q12.638 10.975 13.093 10.577Q13.548 10.179 13.548 9.405Z"
      />
    </svg>
  );
}

/**
 * The circle: bottom right, above any action bar stuck to the bottom (so Confirm is never under
 * it), hidden while a dialog or the camera is open, while the phone's keyboard is up, and while
 * Lu is open. A dot when a routine's run or something Lu learned is waiting.
 */
export function LuCircle() {
  const { ready, open, setOpen } = useLu();
  const notices = useNotices(ready);
  const [lift, setLift] = useState(0);
  const [keyboard, setKeyboard] = useState(false);
  const [working, setWorking] = useState(false);

  useEffect(() => {
    if (!ready) return;
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // Any action bar in the corner's reach (the circle and a little room above it), stuck to
        // the bottom or not: the circle rises above it.
        const reach = innerHeight - 6.5 * 16;
        let highest = 0;
        for (const bar of document.querySelectorAll<HTMLElement>(".actions.pinned")) {
          const box = bar.getBoundingClientRect();
          if (box.height && box.top < innerHeight && box.bottom > reach)
            highest = Math.max(highest, innerHeight - box.top);
        }
        setLift(highest);
        const viewport = window.visualViewport;
        setKeyboard(!!viewport && viewport.height < innerHeight * 0.7);
      });
    };
    measure();
    const observer = new MutationObserver(measure);
    observer.observe(document.body, { childList: true, subtree: true });
    addEventListener("scroll", measure, { passive: true });
    addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    const running = () => setWorking(!!document.querySelector(".lu-panel[data-running='true']"));
    const runningObserver = new MutationObserver(running);
    runningObserver.observe(document.body, {
      attributes: true,
      subtree: true,
      attributeFilter: ["data-running"],
    });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      runningObserver.disconnect();
      removeEventListener("scroll", measure);
      removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("resize", measure);
    };
  }, [ready]);

  if (!ready || open || keyboard) return null;
  const waiting = (notices.data ?? []).length;
  return (
    <button
      type="button"
      className={`lu-circle${working ? " working" : ""}`}
      style={lift ? { bottom: `calc(${lift}px + 0.75rem)` } : undefined}
      onClick={() => setOpen(true)}
      aria-label={waiting ? `Lu (${waiting} new)` : "Lu"}
      title="Lu"
    >
      <LuMark size={24} />
      {waiting > 0 && <span className="lu-dot" aria-hidden="true" />}
    </button>
  );
}

/** Lu's panel: docked beside the page on a wide screen, a full-screen modal on a phone. */
export function LuPanel() {
  const { ready, open, chat, setOpen, openChat } = useLu();
  const wide = useWide();
  const [listing, setListing] = useState(false);

  // Docked, the page narrows beside it; as a modal, the page behind is inert, and the phone's
  // Back closes it.
  useEffect(() => {
    if (!open) return;
    document.body.classList.toggle("lu-docked", wide);
    const shell = document.querySelector<HTMLElement>(".shell");
    if (!wide && shell) shell.inert = true;
    const escape = (e: KeyboardEvent) => e.key === "Escape" && !wide && setOpen(false);
    addEventListener("keydown", escape);
    let pushed = false;
    const back = () => setOpen(false);
    if (!wide) {
      history.pushState({ ...history.state, lu: true }, "");
      pushed = true;
      addEventListener("popstate", back);
    }
    return () => {
      document.body.classList.remove("lu-docked");
      if (shell) shell.inert = false;
      removeEventListener("keydown", escape);
      removeEventListener("popstate", back);
      if (pushed && history.state?.lu) history.back();
    };
  }, [open, wide, setOpen]);

  // ⌘J or Ctrl+J opens and closes it.
  useEffect(() => {
    if (!ready) return;
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") {
        e.preventDefault();
        setOpen(!open);
      }
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [ready, open, setOpen]);

  if (!open) return null;
  return createPortal(
    <aside
      className={`lu-panel ${wide ? "docked" : "modal"}`}
      role={wide ? "complementary" : "dialog"}
      aria-modal={wide ? undefined : true}
      aria-label="Lu"
    >
      {listing || !chat ? (
        <ChatList
          onOpen={(id) => {
            openChat(id);
            setListing(false);
          }}
          onClose={() => setOpen(false)}
          onBack={chat ? () => setListing(false) : undefined}
        />
      ) : (
        <ChatPane
          key={chat}
          id={chat}
          onList={() => setListing(true)}
          onClose={() => setOpen(false)}
          wide={wide}
        />
      )}
    </aside>,
    document.body
  );
}

function PanelHead({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  return (
    <header className="lu-head">
      <span className="lu-head-mark">
        <LuMark size={18} />
      </span>
      {children}
      <button type="button" className="icon-button" onClick={onClose} aria-label="Close Lu">
        ✕
      </button>
    </header>
  );
}

/** Your chats, newest first; notices on top (a routine's run, something Lu learned). */
function ChatList({
  onOpen,
  onClose,
  onBack,
}: {
  onOpen: (id: string) => void;
  onClose: () => void;
  onBack?: () => void;
}) {
  const [q, setQ] = useState("");
  const chats = useChats(q);
  const notices = useNotices();
  const [, navigate] = useLocation();
  const newChat = async () => onOpen((await luApi.createChat()).id);
  return (
    <>
      <PanelHead onClose={onClose}>
        {onBack ? (
          <button type="button" className="link-button lu-title" onClick={onBack}>
            ‹ Back to the chat
          </button>
        ) : (
          <span className="lu-title">Lu</span>
        )}
        <button type="button" className="primary small-button" onClick={() => void newChat()}>
          New chat
        </button>
      </PanelHead>
      <div className="lu-scroll">
        {(notices.data ?? []).length > 0 && (
          <section className="lu-notices" aria-label="From Lu">
            <div className="lu-notices-head">
              <h2 className="section-title">From Lu</h2>
              <button
                type="button"
                className="link-button small"
                onClick={() => void luApi.readNotices().then(() => notices.refetch())}
              >
                Clear
              </button>
            </div>
            <ul>
              {notices.data!.map((n) => (
                <li key={n.id}>
                  <span>{n.text}</span>{" "}
                  {n.chat_id && n.kind === "routine" && (
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => onOpen(n.chat_id!)}
                    >
                      Open
                    </button>
                  )}
                  {n.kind === "learning" && n.memory_id && (
                    <button
                      type="button"
                      className="link-button"
                      onClick={() =>
                        void luApi
                          .deleteMemory(n.memory_id!)
                          .then(() => luApi.readNotices(n.id))
                          .then(() => notices.refetch())
                      }
                    >
                      Forget it
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
        <input
          type="search"
          className="lu-search"
          placeholder="Search chats"
          aria-label="Search chats"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        {chats.isPending && <p className="muted small">Loading…</p>}
        {chats.data?.length === 0 && (
          <p className="muted">
            {q ? "No chat by that name." : "No chats yet. Ask Lu anything about your books."}
          </p>
        )}
        <ul className="lu-chats">
          {chats.data?.map((c) => (
            <li key={c.id}>
              <button type="button" className="lu-chat-row" onClick={() => onOpen(c.id)}>
                <span className="lu-chat-title">
                  {c.routine_id ? "↻ " : ""}
                  {c.title}
                </span>
                <span className="small muted">{new Date(c.last_at).toLocaleDateString()}</span>
              </button>
            </li>
          ))}
        </ul>
        <p className="small">
          <button
            type="button"
            className="link-button"
            onClick={() => {
              navigate("/lu");
              if (!matchMedia(WIDE).matches) onClose();
            }}
          >
            Memories, skills and routines ›
          </button>
        </p>
      </div>
    </>
  );
}

function ChatPane({
  id,
  onList,
  onClose,
  wide,
}: {
  id: string;
  onList: () => void;
  onClose: () => void;
  wide: boolean;
}) {
  const { view, writing, running, error } = useChat(id);
  const { page, setOpen, openChat } = useLu();
  const [location] = useLocation();
  const search = useSearch();
  const books = useBooks();
  const where = page ?? pageFromPath(location, search, books.data ?? []);
  const timeline = useRef<HTMLDivElement>(null);
  const near = useRef(true);

  // Follow the end while it's in view.
  useEffect(() => {
    const el = timeline.current;
    if (el && near.current) el.scrollTop = el.scrollHeight;
  }, [view?.events.length, writing]);

  // On a phone, following a link sets the modal aside (the circle brings it back).
  const followed = () => {
    if (!wide) setOpen(false);
  };

  return (
    <div className="lu-chat" data-running={running ? "true" : "false"}>
      <PanelHead onClose={onClose}>
        <button type="button" className="link-button lu-title" onClick={onList} title="Your chats">
          <span className="lu-title-text">{view?.chat.title ?? "…"}</span> ▾
        </button>
        <button
          type="button"
          className="small-button"
          onClick={() => void luApi.createChat().then((made) => openChat(made.id))}
        >
          New
        </button>
      </PanelHead>
      {error && <p className="card error">{error}</p>}
      {view && <Tray chat={id} items={view.items} onFollow={followed} />}
      <div
        className="lu-scroll lu-timeline"
        ref={timeline}
        onScroll={(e) => {
          const el = e.currentTarget;
          near.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        aria-live="polite"
      >
        {view && view.events.length === 0 && (
          <p className="muted lu-hello">
            Ask about your books, or have Lu change them. It sees {where.title}
            {where.book_name ? ` in ${where.book_name}` : ""}.
          </p>
        )}
        {view && <Timeline view={view} onFollow={followed} />}
        {running && (
          <div className="lu-writing">
            {writing ? (
              <Markdown text={writing} onFollow={followed} />
            ) : (
              <p className="muted">Lu is working…</p>
            )}
          </div>
        )}
      </div>
      {view && <Composer chat={id} running={running} page={where} />}
    </div>
  );
}

/** The chat's working set, folded to a line until opened. */
function Tray({ chat, items, onFollow }: { chat: string; items: Item[]; onFollow: () => void }) {
  const [open, setOpen] = useState(false);
  const { selection } = useLu();
  const missing = selection.filter(
    (s) => !items.some((i) => i.kind === s.kind && i.ref === s.ref && i.book === s.book)
  );
  if (!items.length && !missing.length) return null;
  const counts = new Map<string, number>();
  for (const i of items) counts.set(i.kind, (counts.get(i.kind) ?? 0) + 1);
  const summary = [...counts].map(([kind, n]) => `${n} ${kind}${n === 1 ? "" : "s"}`).join(" · ");
  return (
    <section className="lu-tray" aria-label="Working set">
      <div className="lu-tray-head">
        <button
          type="button"
          className="link-button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          Working set{summary ? ` · ${summary}` : ""} {open ? "▴" : "▾"}
        </button>
        {missing.length > 0 && (
          <button
            type="button"
            className="link-button small"
            onClick={() => void luApi.addItems(chat, missing)}
          >
            + Add selected ({missing.length})
          </button>
        )}
      </div>
      {open && (
        <ul className="lu-items">
          {items.map((item) => (
            <li key={item.id}>
              <ItemLink item={item} onFollow={onFollow} />
              <button
                type="button"
                className="icon-button small"
                aria-label={`Remove ${item.label}`}
                onClick={() => void luApi.removeItem(chat, item.id)}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function itemPath(item: ItemIn): string | null {
  const book = `/books/${encodeURIComponent(item.book)}`;
  switch (item.kind) {
    case "transaction":
      return `${book}/transactions/${encodeURIComponent(item.ref)}`;
    case "account":
      return `${book}/accounts/${item.ref}`;
    case "budget":
    case "fund":
      return `${book}/funds/${encodeURIComponent(item.ref)}`;
    case "rule":
    case "schedule":
    case "loan":
      return `${book}/${item.kind}s/${encodeURIComponent(item.ref)}`;
    case "tag":
      return `${book}/transactions?tag=${encodeURIComponent(item.ref)}`;
    default:
      return null;
  }
}

function ItemLink({ item, onFollow }: { item: ItemIn; onFollow: () => void }) {
  const path = itemPath(item);
  return path ? (
    <Link href={path} className="lu-chip" onClick={onFollow}>
      {item.label}
    </Link>
  ) : (
    <span className="lu-chip">{item.label}</span>
  );
}

/** What happened in the chat, in order: what was said, done and shown. */
function Timeline({ view, onFollow }: { view: ChatView; onFollow: () => void }) {
  // 👍/👎 go on each turn's last answer, not on what Lu said between steps.
  const finals = useMemo(() => {
    const out = new Set<number>();
    let last: number | null = null;
    for (const e of view.events) {
      if (e.kind === "message" && e.payload.role === "assistant") last = e.seq;
      if (e.kind === "turn" && e.payload.state === "ended" && last !== null) {
        out.add(last);
        last = null;
      }
    }
    return out;
  }, [view.events]);
  return (
    <ol className="lu-events">
      {view.events.map((event) => (
        <EventView
          key={event.seq}
          chat={view.chat.id}
          event={event}
          final={finals.has(event.seq)}
          onFollow={onFollow}
        />
      ))}
    </ol>
  );
}

function EventView({
  chat,
  event,
  final,
  onFollow,
}: {
  chat: string;
  event: ChatEvent;
  final: boolean;
  onFollow: () => void;
}) {
  const [feedback, setFeedback] = useState(event.feedback);
  switch (event.kind) {
    case "message": {
      const { role, content } = event.payload;
      const blocks = typeof content === "string" ? [{ type: "text", text: content }] : content;
      if (role === "user") {
        const said = blocks
          .filter((b) => b.type === "text")
          .map((b) => String(b.text))
          .join("\n");
        const files = blocks.filter((b) => b.type === "lu_file");
        if (!said && !files.length) return null;
        return (
          <li className="lu-you">
            {files.map((f) => (
              <a
                key={String(f.file_id)}
                className="lu-chip"
                href={`/api/lu/v1/files/${String(f.file_id)}`}
                target="_blank"
                rel="noreferrer"
              >
                📎 {String(f.name)}
              </a>
            ))}
            {said && <p>{said}</p>}
          </li>
        );
      }
      if (role !== "assistant") return null;
      const said = blocks
        .filter((b) => b.type === "text")
        .map((b) => String(b.text))
        .join("\n\n")
        .trim();
      if (!said) return null;
      const rate = (value: 1 | -1) => {
        const next = feedback === value ? null : value;
        setFeedback(next);
        void luApi.feedback(chat, event.seq, next);
      };
      return (
        <li className="lu-said">
          <Markdown text={said} onFollow={onFollow} />
          {final && (
            <span className="lu-rate">
              <button
                type="button"
                className={`icon-button small${feedback === 1 ? " on" : ""}`}
                aria-pressed={feedback === 1}
                aria-label="Good answer"
                onClick={() => rate(1)}
              >
                👍
              </button>
              <button
                type="button"
                className={`icon-button small${feedback === -1 ? " on" : ""}`}
                aria-pressed={feedback === -1}
                aria-label="Bad answer"
                onClick={() => rate(-1)}
              >
                👎
              </button>
            </span>
          )}
        </li>
      );
    }
    case "action": {
      const { line, book, ref } = event.payload;
      const path =
        book && ref
          ? itemPath({ kind: ref.kind as ItemIn["kind"], book, ref: ref.ref, label: "" })
          : null;
      return (
        <li className="lu-did">
          <span aria-hidden="true">✓ </span>
          {path ? (
            <Link href={path} onClick={onFollow}>
              {line}
            </Link>
          ) : (
            line
          )}
        </li>
      );
    }
    case "block":
      return (
        <li className="lu-block">
          <BlockView chat={chat} block={event.payload} onFollow={onFollow} />
        </li>
      );
    case "items": {
      const { added, removed, by } = event.payload;
      const who = by === "lu" ? "Lu" : "You";
      return (
        <li className="lu-note small muted">
          {added.length > 0 && `${who} added ${added.length} to the working set. `}
          {removed.length > 0 && `${who} removed ${removed.map((r) => r.label).join(", ")}.`}
        </li>
      );
    }
    case "error":
      return <li className="lu-error small">{event.payload.detail}</li>;
    case "turn":
      if (event.payload.state !== "ended") return null;
      return (
        <li className="lu-cost small muted">
          {event.payload.cost?.usd === null
            ? "An unknown amount"
            : event.payload.cost?.usd
              ? `$${event.payload.cost.usd < 0.01 ? event.payload.cost.usd.toFixed(4) : event.payload.cost.usd.toFixed(2)}`
              : ""}
          {event.payload.stop_reason === "stopped" && " · stopped"}
        </li>
      );
  }
}

/** Lu's Markdown: safe (no HTML), with its links as chips into the app. */
export function Markdown({ text, onFollow }: { text: string; onFollow?: () => void }) {
  const blocks = useMemo(() => markdown(text), [text]);
  return <div className="lu-md">{blocks.map((b, i) => markBlock(b, i, onFollow))}</div>;
}

function markBlock(block: MarkBlock, key: number, onFollow?: () => void): ReactNode {
  const kids = (inlines: Inline[]) => inlines.map((n, i) => markInline(n, i, onFollow));
  switch (block.type) {
    case "p":
      return <p key={key}>{kids(block.children)}</p>;
    case "h":
      return (
        <p key={key} className="lu-md-h">
          <strong>{kids(block.children)}</strong>
        </p>
      );
    case "ul":
      return (
        <ul key={key}>
          {block.items.map((item, i) => (
            <li key={i}>{kids(item)}</li>
          ))}
        </ul>
      );
    case "ol":
      return (
        <ol key={key}>
          {block.items.map((item, i) => (
            <li key={i}>{kids(item)}</li>
          ))}
        </ol>
      );
    case "pre":
      return <pre key={key}>{block.text}</pre>;
  }
}

function markInline(node: Inline, key: number, onFollow?: () => void): ReactNode {
  switch (node.type) {
    case "text":
      return <span key={key}>{node.text}</span>;
    case "code":
      return <code key={key}>{node.text}</code>;
    case "strong":
      return <strong key={key}>{node.children.map((n, i) => markInline(n, i, onFollow))}</strong>;
    case "em":
      return <em key={key}>{node.children.map((n, i) => markInline(n, i, onFollow))}</em>;
    case "link":
      return (
        <Link
          key={key}
          href={node.path}
          className={`lu-chip lu-chip-${node.kind}`}
          onClick={onFollow}
        >
          {node.text}
        </Link>
      );
  }
}

/** A block Lu showed: the app's own rows and bars, live. */
function BlockView({
  chat,
  block,
  onFollow,
}: {
  chat: string;
  block: Block;
  onFollow: () => void;
}) {
  switch (block.type) {
    case "transactions":
      return <TransactionsBlock chat={chat} block={block} onFollow={onFollow} />;
    case "accounts":
      return (
        <AccountsBlock
          book={String(block.book)}
          accounts={(block.accounts as string[]) ?? []}
          onFollow={onFollow}
        />
      );
    case "budgets":
      return <BudgetsBlock book={String(block.book)} funds={block.funds as string[] | null} />;
    case "goals":
      return (
        <GoalsBlock
          book={String(block.book)}
          funds={block.funds as string[] | null}
          onFollow={onFollow}
        />
      );
    case "ask":
      return (
        <AskBlock
          chat={chat}
          question={String(block.question)}
          choices={(block.choices as string[]) ?? []}
        />
      );
    default:
      return null;
  }
}

/** A transaction as the journal's rows read it. */
function asRow(t: {
  id: string;
  date: string;
  flag?: string | null;
  payee?: string | null;
  narration?: string | null;
  postings: {
    account: string;
    units?: { number: string; currency: string } | null;
    tags?: string[];
  }[];
  updated_at: string;
}): JournalRow {
  return {
    id: t.id,
    date: t.date,
    flag: t.flag ?? "*",
    payee: t.payee ?? null,
    narration: t.narration ?? null,
    tags: [...new Set(t.postings.flatMap((p) => p.tags ?? []))].sort(),
    funds: [],
    postings: t.postings.map((p) => ({ account: p.account, amount: p.units ?? null })),
    updated_at: t.updated_at,
  } as JournalRow;
}

function TransactionsBlock({
  chat,
  block,
  onFollow,
}: {
  chat: string;
  block: Block;
  onFollow: () => void;
}) {
  const book = String(block.book);
  const ids = block.ids as string[] | null;
  const filter = (block.filter ?? {}) as { q?: string; tags?: string[]; accounts?: string[] };
  const [rows, setRows] = useState<JournalRow[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [location] = useLocation();
  useEffect(() => {
    let gone = false;
    (async () => {
      if (ids?.length) {
        const found = await api.transactionsById(book, ids.slice(0, 200));
        if (!gone) setRows(found.map(asRow));
      } else {
        const page = await api.journal(book, undefined, {
          q: filter.q,
          tags: filter.tags ?? [],
          accounts: filter.accounts ?? [],
        });
        if (!gone) setRows(page.rows.slice(0, 100));
      }
    })().catch((e: unknown) => !gone && setProblem(explain(e)));
    return () => {
      gone = true;
    };
    // The block's own parameters never change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const add = () =>
    void luApi.addItems(
      chat,
      (rows ?? []).map((r) => ({
        kind: "transaction",
        book,
        ref: r.id,
        label: `${r.payee ?? r.narration ?? "(no description)"} · ${r.date}`,
      }))
    );
  return (
    <div className="lu-list" onClick={onFollow}>
      <div className="lu-list-head small">
        <span>{block.title ? String(block.title) : `${rows?.length ?? "…"} transactions`}</span>
        {rows && rows.length > 0 && (
          <button
            type="button"
            className="link-button small"
            onClick={(e) => (e.stopPropagation(), add())}
          >
            + Working set
          </button>
        )}
      </div>
      {problem && <p className="small error">{problem}</p>}
      {rows && (
        <JournalList
          book={book}
          rows={rows}
          here={location}
          label={String(block.title ?? "Transactions")}
        />
      )}
    </div>
  );
}

function AccountsBlock({
  book,
  accounts,
  onFollow,
}: {
  book: string;
  accounts: string[];
  onFollow: () => void;
}) {
  const summary = useSummary(book, accounts);
  return (
    <ul className="lu-list lu-accounts">
      {(summary.data ?? []).map((a) => {
        const amount = a.value ?? a.balance[0];
        return (
          <li key={a.name}>
            <Link href={`/books/${encodeURIComponent(book)}/accounts/${a.name}`} onClick={onFollow}>
              {a.display_name ?? a.name}
            </Link>
            <span className="num">
              {amount ? formatMoney(amount.number, amount.currency) : "—"}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function BudgetsBlock({ book, funds }: { book: string; funds: string[] | null }) {
  const status = useBudgetStatus(book);
  const lines = (status.data?.lines ?? []).filter((l) => !funds || funds.includes(l.fund));
  return (
    <div className="lu-list">
      {lines.map((line) => (
        <div key={line.fund} className="lu-budget">
          <strong className="small">{line.fund}</strong>
          <BudgetGlance line={line} />
        </div>
      ))}
      {status.data && !lines.length && <p className="small muted">No budget by that name.</p>}
    </div>
  );
}

function GoalsBlock({
  book,
  funds,
  onFollow,
}: {
  book: string;
  funds: string[] | null;
  onFollow: () => void;
}) {
  const listing = useFunds(book);
  const goals = (listing.data?.funds ?? []).filter(
    (f) => f.kind === "goal" && (!funds || funds.includes(f.name))
  );
  return (
    <ul className="lu-list lu-accounts">
      {goals.map((f) => (
        <li key={f.name}>
          <Link
            href={`/books/${encodeURIComponent(book)}/funds/${encodeURIComponent(f.name)}`}
            onClick={onFollow}
          >
            {f.name}
          </Link>
          <span className="num">{formatMoney(f.value.number, f.value.currency)}</span>
        </li>
      ))}
    </ul>
  );
}

function AskBlock({
  chat,
  question,
  choices,
}: {
  chat: string;
  question: string;
  choices: string[];
}) {
  const { page } = useLu();
  const [answered, setAnswered] = useState<string | null>(null);
  return (
    <div className="lu-ask">
      <p>{question}</p>
      <div className="lu-choices">
        {choices.map((choice) => (
          <button
            key={choice}
            type="button"
            disabled={!!answered}
            className={answered === choice ? "primary" : undefined}
            onClick={() => {
              setAnswered(choice);
              void luApi.say(chat, choice, page);
            }}
          >
            {choice}
          </button>
        ))}
      </div>
    </div>
  );
}

/** What sends, on this device's keyboard. */
const SEND_KEYS = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘↵" : "Ctrl+↵";

/** What you say: text, files, and (once) what Lu sees of the page. */
function Composer({
  chat,
  running,
  page,
}: {
  chat: string;
  running: boolean;
  page: ReturnType<typeof pageFromPath>;
}) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<LuFile[]>([]);
  const [sharePage, setSharePage] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  const send = async () => {
    if ((!text.trim() && !files.length) || busy || running) return;
    setBusy(true);
    setProblem(null);
    try {
      await luApi.say(
        chat,
        text.trim(),
        sharePage ? page : null,
        files.map((f) => f.id)
      );
      setText("");
      setFiles([]);
    } catch (e) {
      setProblem(explain(e));
    } finally {
      setBusy(false);
    }
  };
  const upload = async (list: FileList | null) => {
    for (const file of Array.from(list ?? [])) {
      try {
        const sent = await luApi.upload(file);
        setFiles((f) => [...f, sent]);
      } catch (e) {
        setProblem(explain(e));
      }
    }
  };

  return (
    <form
      className="lu-composer"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      {problem && <p className="small error">{problem}</p>}
      <div className="lu-composer-chips">
        <button
          type="button"
          className={`lu-sees${sharePage ? "" : " off"}`}
          aria-pressed={sharePage}
          onClick={() => setSharePage(!sharePage)}
          title={
            sharePage
              ? "Lu sees this page: tap so it doesn't"
              : "Lu doesn't see this page: tap so it does"
          }
        >
          {sharePage ? "Sees" : "Doesn't see"}: {page.title}
          {page.book_name ? ` · ${page.book_name}` : ""}
        </button>
        {files.map((f) => (
          <span key={f.id} className="lu-chip">
            📎 {f.name}{" "}
            <button
              type="button"
              className="icon-button small"
              aria-label={`Remove ${f.name}`}
              onClick={() => setFiles(files.filter((x) => x.id !== f.id))}
            >
              ×
            </button>
          </span>
        ))}
      </div>
      <div className="lu-input">
        <button
          type="button"
          className="icon-button"
          aria-label="Send a file"
          onClick={() => picker.current?.click()}
        >
          📎
        </button>
        <input
          ref={picker}
          type="file"
          hidden
          multiple
          accept="image/jpeg,image/png,image/gif,image/webp,application/pdf,text/csv,text/plain,.csv,.txt"
          onChange={(e) => {
            void upload(e.target.files);
            e.target.value = "";
          }}
        />
        <textarea
          rows={1}
          value={text}
          placeholder="Ask Lu…"
          aria-label="Message Lu"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            // Enter is a new line; with Ctrl or ⌘, it sends.
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void send();
            }
          }}
        />
        {running ? (
          <button type="button" onClick={() => void luApi.stop(chat)}>
            Stop
          </button>
        ) : (
          <button
            type="submit"
            className="primary"
            disabled={busy || (!text.trim() && !files.length)}
            aria-keyshortcuts="Control+Enter Meta+Enter"
          >
            Send
            <kbd className="send-keys" aria-hidden="true">
              {SEND_KEYS}
            </kbd>
          </button>
        )}
      </div>
    </form>
  );
}

/** "Ask Lu about this", in an item's ⋯: a new chat about it. Nothing without Lu. */
export function AskLuButton({
  items,
  label = "Ask Lu about this",
  className,
}: {
  items: ItemIn[];
  label?: string;
  className?: string;
}) {
  const { ready, ask } = useLu();
  if (!ready) return null;
  return (
    <button type="button" className={className} onClick={() => void ask(items)}>
      {label}
    </button>
  );
}

/** Select mode's actions for Lu: a new chat with what's selected, or adding it to the open one.
 * None without Lu. */
export function useLuActions(items: ItemIn[]) {
  const { ready, ask, addToChat } = useLu();
  if (!ready) return [];
  const none = !items.length && "Select something first";
  return [
    { label: "Ask Lu…", disabled: none, run: () => void ask(items) },
    { label: "Add to chat", disabled: none, run: () => void addToChat(items) },
  ];
}

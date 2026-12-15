/**
 * Lu's settings (Lu's milestone): what it remembers (yours, and your books'), the skills it
 * loads (yours, and your books'), your routines, and what it's said to you. Its key, model and
 * monthly limit are on the AI page, beside your other keys (its "Lu" section).
 */
import { useState } from "react";
import { Link } from "wouter";

import { explain, useBooks } from "../lib/queries.js";
import {
  luApi,
  ROUTINE_EVENTS,
  useLuChange,
  useMemories,
  useNotices,
  useRoutines,
  useSkills,
  type Memory,
  type Routine,
  type Schedule,
  type Skill,
} from "../lib/lu.js";
import { Loading } from "../components/Loading.js";
import { useLu } from "../lib/lu.js";

const EVENT_WORDS: Record<(typeof ROUTINE_EVENTS)[number], string> = {
  sync: "new transactions arrive (a bank sync or an import)",
  receipt: "a receipt is captured",
  review: "the review queue reaches 25",
  budget: "a budget passes its target or its amount",
  month: "a month begins",
};

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** Which books the person can write: where a book's memory, skill or routine can go. */
function useWritableBooks() {
  const books = useBooks();
  return (books.data ?? []).filter((b) => b.role !== "read");
}

export function LuSettingsPage() {
  const { ready } = useLu();
  const books = useBooks();
  const book = books.data?.[0]?.id;
  return (
    <main className="stack">
      <header className="page-head">
        <h1>Lu</h1>
        <p className="muted">
          What Lu remembers, the skills it loads, and the routines it runs for you. Its key, model
          and monthly limit are on{" "}
          {book ? <Link href={`/books/${book}/ai`}>the AI page</Link> : "the AI page"}.
        </p>
      </header>
      {!ready && (
        <p className="card">
          Lu isn&apos;t set up: choose one of your API keys for it, and turn it on, on the AI page
          (Lu).
        </p>
      )}
      <Notices />
      <Memories />
      <Skills />
      <Routines />
    </main>
  );
}

function Notices() {
  const notices = useNotices();
  if (!notices.data?.length) return null;
  return (
    <section className="card" aria-label="From Lu">
      <div className="row-between">
        <h2 className="section-title">From Lu</h2>
        <button
          type="button"
          className="plain"
          onClick={() => void luApi.readNotices().then(() => notices.refetch())}
        >
          Clear
        </button>
      </div>
      <ul className="plain-list">
        {notices.data.map((n) => (
          <li key={n.id}>
            {n.text} <span className="small muted">{new Date(n.created_at).toLocaleString()}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Memories() {
  const memories = useMemories();
  const writable = useWritableBooks();
  const [text, setText] = useState("");
  const [scope, setScope] = useState("");
  const add = useLuChange(
    (args: { text: string; book: string | null }) => luApi.addMemory(args.text, args.book),
    ["memories"]
  );
  const remove = useLuChange(luApi.deleteMemory, ["memories"]);
  const groups = new Map<string, Memory[]>();
  for (const m of memories.data ?? []) {
    const key = m.book_name ? `${m.book_name}'s` : "Yours";
    groups.set(key, [...(groups.get(key) ?? []), m]);
  }
  return (
    <section className="card editor" aria-label="Memories">
      <h2 className="section-title">Memories</h2>
      <p className="small muted">
        Yours follow you to every book. A book&apos;s are read by everyone in it, and by its AI when
        it categorizes (they took over its guidance).
      </p>
      {memories.isPending && <Loading />}
      {memories.error && <p className="error">{explain(memories.error)}</p>}
      {memories.data?.length === 0 && <p className="muted">Nothing yet.</p>}
      {[...groups].map(([group, list]) => (
        <div key={group}>
          <h3 className="small">{group}</h3>
          <ul className="plain-list">
            {list.map((m) => (
              <MemoryRow key={m.id} memory={m} onDelete={() => remove.mutate(m.id)} />
            ))}
          </ul>
        </div>
      ))}
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim())
            add.mutate(
              { text: text.trim(), book: scope || null },
              { onSuccess: () => setText("") }
            );
        }}
      >
        <label>
          Remember
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Corner Market is groceries, not dining."
          />
        </label>
        <label>
          For
          <select value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="">Just me</option>
            {writable.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} (everyone in it)
              </option>
            ))}
          </select>
        </label>
        <div className="actions">
          <button type="submit" disabled={!text.trim() || add.isPending}>
            Add
          </button>
        </div>
        {add.error && <p className="error">{explain(add.error)}</p>}
      </form>
    </section>
  );
}

function MemoryRow({ memory, onDelete }: { memory: Memory; onDelete: () => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(memory.text);
  const save = useLuChange(
    (t: string) => luApi.editMemory(memory.id, t, memory.updated_at),
    ["memories"]
  );
  return (
    <li className="row-between">
      {editing ? (
        <form
          className="grow"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(text, { onSuccess: () => setEditing(false) });
          }}
        >
          <input value={text} onChange={(e) => setText(e.target.value)} aria-label="Memory" />
          {save.error && <p className="error small">{explain(save.error)}</p>}
        </form>
      ) : (
        <span>
          {memory.text}
          <span className="small muted block">
            {memory.source === "reflect"
              ? "Learned from your chats"
              : memory.source === "guidance"
                ? "From the AI's guidance"
                : memory.source === "lu"
                  ? "Saved by Lu"
                  : "Added by you"}
          </span>
        </span>
      )}
      {memory.can_edit && (
        <span className="actions">
          <button type="button" className="plain" onClick={() => setEditing(!editing)}>
            {editing ? "Cancel" : "Edit"}
          </button>
          <button type="button" className="plain danger" onClick={onDelete}>
            Forget
          </button>
        </span>
      )}
    </li>
  );
}

function Skills() {
  const skills = useSkills();
  const writable = useWritableBooks();
  const [adding, setAdding] = useState(false);
  const remove = useLuChange(luApi.deleteSkill, ["skills"]);
  return (
    <section className="card editor" aria-label="Skills">
      <div className="row-between">
        <h2 className="section-title">Skills</h2>
        <button type="button" onClick={() => setAdding(!adding)}>
          {adding ? "Cancel" : "New skill"}
        </button>
      </div>
      <p className="small muted">
        Instructions Lu loads by name when a task needs them: a month-end close, how you split a
        shared bill. Ask Lu to make one, or write it here.
      </p>
      {adding && <SkillForm books={writable} onDone={() => setAdding(false)} />}
      {skills.data?.length === 0 && !adding && <p className="muted">None yet.</p>}
      <ul className="plain-list">
        {skills.data?.map((s) => (
          <SkillRow key={s.id} skill={s} onDelete={() => remove.mutate(s.id)} />
        ))}
      </ul>
    </section>
  );
}

function SkillRow({ skill, onDelete }: { skill: Skill; onDelete: () => void }) {
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState(skill.body);
  const save = useLuChange(
    (b: string) => luApi.editSkill(skill.id, { body: b, updated_at: skill.updated_at }),
    ["skills"]
  );
  return (
    <li>
      <div className="row-between">
        <button type="button" className="plain" aria-expanded={open} onClick={() => setOpen(!open)}>
          <strong>{skill.name}</strong>{" "}
          <span className="muted small">{skill.book_name ? `${skill.book_name}'s` : "yours"}</span>
        </button>
        {skill.can_edit && (
          <button type="button" className="plain danger" onClick={onDelete}>
            Delete
          </button>
        )}
      </div>
      <p className="small muted">{skill.description}</p>
      {open && (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(body);
          }}
        >
          <textarea
            rows={8}
            value={body}
            disabled={!skill.can_edit}
            onChange={(e) => setBody(e.target.value)}
            aria-label={`${skill.name}'s instructions`}
          />
          {skill.can_edit && (
            <div className="actions">
              <button type="submit" disabled={save.isPending || body === skill.body}>
                Save
              </button>
            </div>
          )}
          {save.error && <p className="error">{explain(save.error)}</p>}
        </form>
      )}
    </li>
  );
}

function SkillForm({
  books,
  onDone,
}: {
  books: { id: string; name: string }[];
  onDone: () => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [body, setBody] = useState("");
  const [book, setBook] = useState("");
  const add = useLuChange(luApi.addSkill, ["skills"]);
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate({ name, description, body, book: book || null }, { onSuccess: onDone });
      }}
    >
      <label>
        Name
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="month-end-close"
          required
        />
      </label>
      <label>
        What it&apos;s for
        <input
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Closing a month: reconcile, review, check budgets."
          required
        />
      </label>
      <label>
        Instructions
        <textarea rows={6} value={body} onChange={(e) => setBody(e.target.value)} required />
      </label>
      <label>
        For
        <select value={book} onChange={(e) => setBook(e.target.value)}>
          <option value="">Just me</option>
          {books.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name} (everyone in it)
            </option>
          ))}
        </select>
      </label>
      <div className="actions">
        <button type="submit" className="primary" disabled={add.isPending}>
          Save skill
        </button>
      </div>
      {add.error && <p className="error">{explain(add.error)}</p>}
    </form>
  );
}

const describe = (r: Routine) =>
  [
    r.schedule &&
      (r.schedule.every === "day"
        ? `every day at ${r.schedule.at}`
        : r.schedule.every === "week"
          ? `every ${WEEKDAYS[r.schedule.weekday ?? 1]} at ${r.schedule.at}`
          : `on the ${r.schedule.day}${["st", "nd", "rd"][((r.schedule.day ?? 1) - 1) % 10] ?? "th"} of each month at ${r.schedule.at}`),
    ...r.events.map((e) => `when ${EVENT_WORDS[e]}`),
  ]
    .filter(Boolean)
    .join("; ") || "by hand";

function Routines() {
  const routines = useRoutines();
  const books = useBooks();
  const [adding, setAdding] = useState(false);
  const { openChat } = useLu();
  const run = useLuChange(luApi.runRoutine, ["chats", "routines"]);
  const edit = useLuChange(
    (args: { id: string; patch: Record<string, unknown> }) =>
      luApi.editRoutine(args.id, args.patch),
    ["routines"]
  );
  const remove = useLuChange(luApi.deleteRoutine, ["routines"]);
  const bookName = (id: string | null) => books.data?.find((b) => b.id === id)?.name;
  return (
    <section className="card editor" aria-label="Routines">
      <div className="row-between">
        <h2 className="section-title">Routines</h2>
        <button type="button" onClick={() => setAdding(!adding)}>
          {adding ? "Cancel" : "New routine"}
        </button>
      </div>
      <p className="small muted">
        A prompt Lu runs by hand, on a schedule, or after something happens in a book. Each run is a
        chat of its own, paid by your key, and stops at its ceiling.
      </p>
      {adding && <RoutineForm onDone={() => setAdding(false)} />}
      {routines.data?.length === 0 && !adding && <p className="muted">None yet.</p>}
      <ul className="plain-list">
        {routines.data?.map((r) => (
          <li key={r.id}>
            <div className="row-between">
              <span>
                <strong>{r.name}</strong>
                {r.paused && (
                  <span className="muted small">
                    {" "}
                    · paused{r.failures >= 3 ? " after three failed runs" : ""}
                  </span>
                )}
                <span className="small muted block">
                  {describe(r)}
                  {r.book_id ? ` · ${bookName(r.book_id) ?? r.book_id}` : ""} · up to $
                  {r.max_usd.toFixed(2)} a run
                  {r.last_run_at ? ` · last ran ${new Date(r.last_run_at).toLocaleString()}` : ""}
                </span>
              </span>
              <span className="actions">
                <button
                  type="button"
                  className="plain"
                  disabled={run.isPending}
                  onClick={() => run.mutate(r.id, { onSuccess: (chat) => openChat(chat.id) })}
                >
                  Run now
                </button>
                <button
                  type="button"
                  className="plain"
                  onClick={() =>
                    edit.mutate({
                      id: r.id,
                      patch: { paused: !r.paused, updated_at: r.updated_at },
                    })
                  }
                >
                  {r.paused ? "Resume" : "Pause"}
                </button>
                <button type="button" className="plain danger" onClick={() => remove.mutate(r.id)}>
                  Delete
                </button>
              </span>
            </div>
            <p className="small">{r.prompt}</p>
          </li>
        ))}
      </ul>
      {(run.error || edit.error || remove.error) && (
        <p className="error">{explain(run.error ?? edit.error ?? remove.error)}</p>
      )}
    </section>
  );
}

function RoutineForm({ onDone }: { onDone: () => void }) {
  const books = useBooks();
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [book, setBook] = useState(books.data?.[0]?.id ?? "");
  const [every, setEvery] = useState<"" | Schedule["every"]>("");
  const [at, setAt] = useState("08:00");
  const [weekday, setWeekday] = useState(1);
  const [day, setDay] = useState(1);
  const [events, setEvents] = useState<string[]>([]);
  const [max, setMax] = useState("0.50");
  const add = useLuChange(luApi.addRoutine, ["routines"]);
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate(
          {
            name,
            prompt,
            book: book || undefined,
            schedule: every
              ? {
                  every,
                  at,
                  ...(every === "week" ? { weekday } : {}),
                  ...(every === "month" ? { day } : {}),
                }
              : null,
            events,
            max_usd: Number(max),
          },
          { onSuccess: onDone }
        );
      }}
    >
      <label>
        Name
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Weekly review"
          required
        />
      </label>
      <label>
        What Lu does
        <textarea
          rows={4}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Categorize what's new by my rules and history; tell me what needs me."
          required
        />
      </label>
      <label>
        Book
        <select value={book} onChange={(e) => setBook(e.target.value)}>
          <option value="">None</option>
          {(books.data ?? []).map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      </label>
      <fieldset>
        <legend>On a schedule</legend>
        <select
          value={every}
          onChange={(e) => setEvery(e.target.value as typeof every)}
          aria-label="How often"
        >
          <option value="">Never</option>
          <option value="day">Every day</option>
          <option value="week">Every week</option>
          <option value="month">Every month</option>
        </select>
        {every === "week" && (
          <select
            value={weekday}
            onChange={(e) => setWeekday(Number(e.target.value))}
            aria-label="On"
          >
            {WEEKDAYS.map((w, i) => (
              <option key={w} value={i}>
                {w}
              </option>
            ))}
          </select>
        )}
        {every === "month" && (
          <input
            type="number"
            min={1}
            max={28}
            value={day}
            onChange={(e) => setDay(Number(e.target.value))}
            aria-label="On the day"
          />
        )}
        {every && (
          <input type="time" value={at} onChange={(e) => setAt(e.target.value)} aria-label="At" />
        )}
      </fieldset>
      {book && (
        <fieldset>
          <legend>After</legend>
          {ROUTINE_EVENTS.map((event) => (
            <label key={event} className="check">
              <input
                type="checkbox"
                checked={events.includes(event)}
                onChange={(e) =>
                  setEvents(
                    e.target.checked ? [...events, event] : events.filter((x) => x !== event)
                  )
                }
              />
              {EVENT_WORDS[event]}
            </label>
          ))}
        </fieldset>
      )}
      <label>
        At most, a run ($)
        <input
          type="number"
          min="0.05"
          max="20"
          step="0.05"
          value={max}
          onChange={(e) => setMax(e.target.value)}
        />
      </label>
      <div className="actions">
        <button type="submit" className="primary" disabled={add.isPending}>
          Save routine
        </button>
      </div>
      {add.error && <p className="error">{explain(add.error)}</p>}
    </form>
  );
}

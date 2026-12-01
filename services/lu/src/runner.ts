/**
 * The turn runner: one turn of a chat, from the person's message (or a routine's prompt) to Lu's
 * answer. It asks `ai` for a model step on the person's key, runs the tools the model asks for as
 * the person (each call to the ledger, `app` and `ai` with their `X-User-Id` and `X-Acting-Via:
 * lu;chat=…`), adds their results, and steps again until the model is done, the person stops it,
 * or a ceiling is reached. Everything is appended to the chat as it happens, and told to the
 * panels following it.
 *
 * A turn doesn't depend on any request: closing the panel or losing the connection doesn't stop
 * it. A restart does (the chat says so when `lu` starts again).
 */
import { luVia } from "./via.js";

import {
  api,
  done,
  domainsOn,
  explain,
  loadSkill,
  offeredOn,
  refusal,
  ApiError,
  TOOLS,
  type Context,
  type Fetch,
  type Tool,
} from "@luminous-money/tools";
import type { AiCost, ChatTool, LuOperation } from "@luminous-money/ai-api";

import type { AiPort } from "./ai.js";
import type { Bus } from "./bus.js";
import type { Chat, LuDb, Routine } from "./db.js";
import { KINDS, type Files } from "./files.js";
import { LU_TOOLS, type Block, type LuContext, type LuTool, type Role } from "./lutools.js";
import { SYSTEM } from "./prompt.js";
import { REFLECT_TOOLS } from "./reflect.js";

/** The person a turn acts for: their ID and the headers `auth` vouched for (name, email). */
export type Person = { id: string; headers: Record<string, string> };

export type RunnerDeps = {
  db: LuDb;
  bus: Bus;
  files: Files;
  ai: AiPort;
  services: { ledgerUrl: string; appUrl: string; aiUrl: string };
  maxSteps: number;
  roleOf: (user: string, book: string) => Promise<Role | null>;
  fetcher?: Fetch;
};

/** The shared tools Lu offers (all but none, so far: Lu's surface has everything). */
export const SHARED = TOOLS.filter((t) => offeredOn(t, "lu"));
const DOMAINS = domainsOn(SHARED, "lu");

const schemaOf = (input: Record<string, unknown>, required?: string[]) => ({
  type: "object",
  properties: input,
  ...(required?.length ? { required } : {}),
});

/** Every tool, as the model is told of them: the same list in every chat (cached once). */
export const TOOL_DEFS: ChatTool[] = [
  {
    name: "load_skill",
    description:
      "Load a skill: how a part of Luminous Money works and what its tools need, or one of the " +
      `person's own skills by name. The app's: ${DOMAINS.join(", ")}. A tool says its skill first ` +
      "(`[loans] …`) and refuses until it's loaded.",
    input_schema: schemaOf({ domain: { type: "string", description: "Which skill." } }, ["domain"]),
  },
  ...SHARED.map((t) => ({
    name: t.name,
    description: `[${t.domain}] ${t.description}`,
    input_schema: schemaOf(t.input, t.required),
  })),
  ...LU_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: schemaOf(t.input, t.required),
  })),
];

const SHARED_BY_NAME = new Map(SHARED.map((t) => [t.name, t]));
const LU_BY_NAME = new Map(LU_TOOLS.map((t) => [t.name, t]));

/** At most this much of a tool's answer goes to the model (characters). */
const RESULT_LIMIT = 60_000;

type Block_ = { type: string; [key: string]: unknown };
type Message = { role: string; content: unknown };

/** A tool's result, as the model reads it. */
function resultText(result: unknown): string {
  const text =
    result === undefined || result === null
      ? "Done."
      : typeof result === "string"
        ? result
        : JSON.stringify(result);
  return text.length > RESULT_LIMIT
    ? `${text.slice(0, RESULT_LIMIT)}… (cut at ${RESULT_LIMIT} characters: ask for less, with a limit or a narrower filter)`
    : text;
}

/** What a write was about, for its line's link: a transaction, an account, a fund, a rule… */
function refOf(tool: string, args: Record<string, unknown>, result: unknown) {
  const r = (result ?? {}) as { id?: unknown; postings?: unknown };
  const id = typeof r.id === "string" ? r.id : null;
  if (id && (Array.isArray(r.postings) || tool.endsWith("transaction") || tool.includes("receipt")))
    return { kind: "transaction", ref: id };
  for (const kind of ["rule", "schedule", "loan"])
    if (tool.includes(kind) && (id || typeof args.id === "string"))
      return { kind, ref: id ?? String(args.id) };
  if (tool.includes("account") && typeof args.account === "string")
    return { kind: "account", ref: args.account };
  if ((tool.includes("fund") || tool.includes("budget")) && typeof args.fund === "string")
    return { kind: "fund", ref: args.fund };
  return null;
}

/** A file in a message, as the model reads it. */
function fileBlock(files: Files, db: LuDb, user: string, block: Block_): Block_ {
  const found = db.file(user, String(block.file_id));
  const kind = found && KINDS[found.type];
  if (!found || !kind)
    return { type: "text", text: `(A file Lu can't read: ${String(block.name ?? "?")})` };
  const bytes = files.read(found.id);
  if (kind.what === "image")
    return {
      type: "image",
      source: { type: "base64", media_type: found.type, data: bytes.toString("base64") },
    };
  if (kind.what === "pdf")
    return {
      type: "document",
      title: found.name,
      source: { type: "base64", media_type: "application/pdf", data: bytes.toString("base64") },
    };
  return {
    type: "document",
    title: found.name,
    source: { type: "text", media_type: "text/plain", data: bytes.toString("utf8") },
  };
}

/** The transcript as the model is sent it: files read in (`file_id` noted beside each). */
export function forModel(files: Files, db: LuDb, user: string, messages: Message[]): Message[] {
  return messages.map((m) => {
    if (m.role !== "user" || !Array.isArray(m.content)) return m;
    if (!(m.content as Block_[]).some((b) => b.type === "lu_file")) return m;
    return {
      ...m,
      content: (m.content as Block_[]).flatMap((b) =>
        b.type === "lu_file"
          ? [
              { type: "text", text: `(File ${String(b.name)}, file_id ${String(b.file_id)}:)` },
              fileBlock(files, db, user, b),
            ]
          : [b]
      ),
    };
  });
}

export class Runner {
  private readonly turns = new Map<string, AbortController>();

  constructor(private readonly deps: RunnerDeps) {}

  isRunning(chat: string): boolean {
    return this.turns.has(chat);
  }

  /** Stop a chat's turn at its next step. */
  stop(chat: string): boolean {
    const turn = this.turns.get(chat);
    turn?.abort();
    return !!turn;
  }

  /** How many turns are running (for /health). */
  get running(): number {
    return this.turns.size;
  }

  /** The services as the person, through Lu (attribution). */
  private context(person: Person, chat: Chat, routine: string | null): Context {
    const { services, fetcher } = this.deps;
    const as = {
      id: person.id,
      headers: { ...person.headers, "x-acting-via": luVia(chat.id, routine) },
    };
    return {
      ledger: api(`${services.ledgerUrl}/api/ledger/v1`, as, fetcher),
      app: api(`${services.appUrl}/api/app/v1`, as, fetcher),
      ai: api(`${services.aiUrl}/api/ai/v1`, as, fetcher),
    };
  }

  /**
   * Run a turn (the person's message and its context already appended). Resolves when it ends,
   * saying whether it ended well; callers that don't wait let it run on.
   */
  async run(
    chat: Chat,
    person: Person,
    {
      operation = chat.operation,
      ceiling = null,
      routine = null,
    }: { operation?: LuOperation; ceiling?: number | null; routine?: Routine | null } = {}
  ): Promise<{ ok: boolean; cost: number; detail?: string }> {
    const { db, bus, files, ai, maxSteps, roleOf } = this.deps;
    if (this.turns.has(chat.id)) return { ok: false, cost: 0, detail: "already answering" };
    const abort = new AbortController();
    this.turns.set(chat.id, abort);
    const emit = (kind: Parameters<LuDb["append"]>[1], payload: unknown) => {
      const event = db.append(chat.id, kind, payload);
      bus.publish(chat.id, { type: "event", event });
      return event;
    };
    db.setState(chat.id, "running");
    bus.publish(chat.id, { type: "state", state: "running" });
    emit("turn", { state: "started" });

    const services = this.context(person, chat, routine?.id ?? null);
    let endAfterTools = false;
    const ctx: LuContext = {
      ...services,
      db,
      user: person.id,
      chat,
      files,
      block: (block: Block) => void emit("block", block),
      itemsChanged: (change) => void emit("items", { ...change, by: "lu" }),
      roleIn: (book) => roleOf(person.id, book),
      runRoutine: async (r, trigger) => this.onRoutine?.(r, trigger) ?? null,
      endTurn: () => {
        endAfterTools = true;
      },
    };
    const loaded = db.loaded(chat.id);
    const ownSkills = Object.fromEntries(
      db
        .skills(person.id, await this.booksOf(services))
        .map((s) => [s.name, `# ${s.name}\n\n${s.description}\n\n${s.body}`])
    );

    let spent = 0;
    let unknown = false;
    let stopReason: string | null = null;
    let failure: string | null = null;
    const count = (cost: AiCost | null) => {
      if (!cost) return;
      if (cost.usd === null) unknown = true;
      spent += cost.usd ?? 0;
      db.addCost(chat.id, cost.usd);
    };

    try {
      for (let step = 0; step < maxSteps; step++) {
        if (abort.signal.aborted) {
          stopReason = "stopped";
          break;
        }
        const result = await ai.step(
          person.id,
          {
            chat_id: chat.id,
            operation,
            system: SYSTEM,
            tools: TOOL_DEFS,
            messages: forModel(files, db, person.id, db.transcript(chat.id)),
          },
          (text) => bus.publish(chat.id, { type: "delta", text }),
          abort.signal
        );
        count(result.cost);
        if (!result.ok) {
          if (abort.signal.aborted) stopReason = "stopped";
          else failure = result.detail;
          break;
        }
        const content = result.message.content as Block_[];
        emit("message", { role: "assistant", content });
        stopReason = result.message.stop_reason;
        if (stopReason === "refusal") {
          failure = "Claude declined to answer this.";
          break;
        }
        if (stopReason !== "tool_use") break;

        const uses = content.filter((b) => b.type === "tool_use");
        const answers: Block_[] = [];
        // Reads side by side; anything that changes something on its own, in order.
        const quick = (name: string) => /^(read_|show_|load_skill|ask$)/.test(name);
        for (let i = 0; i < uses.length;) {
          let end = i + 1;
          if (quick(String(uses[i]!.name)))
            while (end < uses.length && quick(String(uses[end]!.name))) end++;
          const group = uses.slice(i, end);
          i = end;
          answers.push(
            ...(await Promise.all(
              group.map((use) =>
                this.tool(ctx, use, loaded, ownSkills, (line) => emit("action", line))
              )
            ))
          );
        }
        db.setLoaded(chat.id, loaded);
        emit("message", { role: "user", content: answers });
        if (ceiling !== null && spent >= ceiling) {
          failure = `This run reached its ceiling (about $${ceiling.toFixed(2)}).`;
          stopReason = "ceiling";
          break;
        }
        if (endAfterTools) break;
        if (step === maxSteps - 1) failure = `Lu stopped after ${maxSteps} steps.`;
      }
    } catch (error) {
      console.error(`chat ${chat.id}: the turn failed:`, error);
      failure = "Something went wrong running this turn.";
    } finally {
      this.turns.delete(chat.id);
    }
    if (failure) emit("error", { detail: failure });
    emit("turn", {
      state: "ended",
      stop_reason: stopReason,
      cost: { usd: unknown ? null : spent },
    });
    db.setState(chat.id, "idle");
    bus.publish(chat.id, { type: "state", state: "idle" });
    return { ok: !failure, cost: spent, ...(failure ? { detail: failure } : {}) };
  }

  /** Set by the routines: how `write_run_routine` starts a run. */
  onRoutine?: (routine: Routine, trigger: unknown) => Promise<Chat | null>;

  private async booksOf(services: Context): Promise<string[]> {
    try {
      return ((await services.ledger.get("/books")) as { id: string }[]).map((b) => b.id);
    } catch {
      return [];
    }
  }

  /** One tool call: its result for the model, and a line under the answer for a write. */
  private async tool(
    ctx: LuContext,
    use: Block_,
    loaded: Set<string>,
    ownSkills: Record<string, string>,
    line: (payload: unknown) => void
  ): Promise<Block_> {
    const name = String(use.name);
    const args = (use.input ?? {}) as Record<string, unknown>;
    const answer = (content: string, isError = false): Block_ => ({
      type: "tool_result",
      tool_use_id: use.id,
      content,
      ...(isError ? { is_error: true } : {}),
    });
    if (typeof args.book === "string") this.deps.db.reached(ctx.chat.id, args.book);

    // A look back only reads, and records memories and skills.
    if (ctx.chat.operation === "reflect" && !REFLECT_TOOLS.has(name))
      return answer(`${name} isn't for looking back: only reading, and memories and skills.`, true);
    if (name === "load_skill") {
      const loading = loadSkill(loaded, String(args.domain), DOMAINS, ownSkills);
      return answer(loading.text, loading.isError);
    }
    const shared: Tool | undefined = SHARED_BY_NAME.get(name);
    const own: LuTool | undefined = LU_BY_NAME.get(name);
    if (!shared && !own) return answer(`There's no tool called ${name}.`, true);
    if (shared) {
      const refused = refusal(loaded, shared);
      if (refused) return answer(refused, true);
    }
    try {
      const result = shared ? await shared.run(ctx, args) : await own!.run(ctx, args);
      const writes = shared ? !name.startsWith("read_") : !!own!.write;
      if (writes) {
        const said = shared
          ? done(shared, args, result)
          : (own!.summarize?.(args, result) ?? name.replace(/_/g, " "));
        if (said)
          line({
            line: said,
            tool: name,
            book: typeof args.book === "string" ? args.book : null,
            ref: refOf(name, args, result),
          });
      }
      return answer(resultText(result));
    } catch (error) {
      if (error instanceof ApiError) return answer(explain(error), true);
      console.error(`chat ${ctx.chat.id}: ${name} failed:`, error);
      return answer(
        `${name} failed: ${error instanceof Error ? error.message : "it couldn't be run"}.`,
        true
      );
    }
  }
}

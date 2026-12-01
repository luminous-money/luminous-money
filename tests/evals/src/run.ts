/**
 * `pnpm eval [smoke|full|plumbing] [options]`: Lu's evals, on the real model, by hand (Lu's
 * decision 8). It builds and starts a stack of its own (the e2e stack, its gateway on this
 * machine), and for each case and run makes a person and a synthetic book, chats with Lu as the
 * case says, and grades what happened. The results go to results/, compared with baseline.json.
 *
 *   --only <name>      one case
 *   --runs <n>         runs of each case (default 3; plumbing 1): a case's score is its share
 *   --model <id>       Lu's model for the run (default: the server's, claude-opus-5)
 *   --yes              don't ask before spending (the estimate is still printed)
 *   --baseline         write baseline.json from this run
 *   --url <url>        use a stack that's already up, rather than starting one
 *   --no-build         don't rebuild the images first
 *   --keep             leave the stack up after
 *
 * The key is ANTHROPIC_API_KEY, or the file .private/anthropic-key; plumbing (the harness itself,
 * on the fake provider) needs none and costs nothing.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";

import Anthropic from "@anthropic-ai/sdk";

import { BOOK, CASES, type Call, type Case, type Outcome, type Txn } from "./cases.ts";
import { BASELINE, fingerprint, readBaseline, REPO } from "./fingerprint.ts";

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const option = (name: string) => {
  const at = argv.indexOf(`--${name}`);
  return at >= 0 ? argv[at + 1] : undefined;
};
const suite = (argv.find((a, i) => !a.startsWith("--") && !argv[i - 1]?.startsWith("--")) ??
  "smoke") as "smoke" | "full" | "plumbing";
const fake = suite === "plumbing";
const runs = Number(option("runs") ?? (fake ? 1 : 3));
const only = option("only");
const model = option("model");

const cases = CASES.filter((c) => c.suites.includes(suite) && (!only || c.name === only));
if (!cases.length) {
  console.error(`No cases in ${suite}${only ? ` called ${only}` : ""}.`);
  process.exit(2);
}

const keyFile = new URL(".private/anthropic-key", REPO);
const key = fake
  ? null
  : (process.env.ANTHROPIC_API_KEY ??
    (existsSync(keyFile) ? readFileSync(keyFile, "utf8").trim() : null));
if (!fake && !key) {
  console.error("No key: set ANTHROPIC_API_KEY, or put one in .private/anthropic-key.");
  process.exit(2);
}

// What it will cost, from the baseline's figures (a dime a run for a case it hasn't seen).
const baseline = readBaseline();
const estimate = fake
  ? 0
  : cases.reduce((usd, c) => usd + (baseline.cases[c.name]?.usd ?? 0.1) * runs, 0);
console.log(
  `${cases.length} case${cases.length === 1 ? "" : "s"} × ${runs} run${runs === 1 ? "" : "s"} (${suite})${fake ? ": the fake provider, free" : `: about $${estimate.toFixed(2)} on your key`}`
);
if (!fake && !flag("yes")) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const go = await rl.question("Go ahead? [y/N] ");
  rl.close();
  if (!/^y/i.test(go)) process.exit(1);
}

const run = (command: string, args: string[]) =>
  execFileSync(command, args, { cwd: REPO, stdio: ["ignore", "inherit", "inherit"] });
const output = (command: string, args: string[]) =>
  execFileSync(command, args, { cwd: REPO, encoding: "utf8" }).trim();

// The fingerprint, of what's built now.
run("pnpm", ["--filter", "@luminous-money/lu...", "build"]);
const now = await fingerprint();

const compose = [
  "compose",
  "-p",
  "luminous-money-eval",
  "-f",
  "compose.yaml",
  "-f",
  "compose.e2e.yaml",
  "-f",
  "tests/evals/compose.eval.yaml",
];
let base = option("url");
if (!base) {
  if (!flag("no-build")) run("docker", ["buildx", "bake", "default"]);
  run("docker", [
    ...compose,
    "up",
    "-d",
    "--wait",
    "traefik",
    "auth",
    "ledger",
    "app",
    "ai",
    "lu",
    "mailpit",
    "simplefin-fake",
  ]);
  base = `http://${output("docker", [...compose, "port", "traefik", "80"])}`;
}
const BASE = base;

// One case, one run

type Result = {
  pass: boolean;
  problems: string[];
  usd: number | null;
  steps: number;
  seconds: number;
  answer: string;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function person() {
  const email = `eval-${randomBytes(5).toString("hex")}@test.local`;
  const login = await fetch(`${BASE}/api/auth/v1/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, delivery: "body" }),
  });
  if (!login.ok) throw new Error(`couldn't log in: ${login.status}`);
  const { access_token } = (await login.json()) as { access_token: string };
  const call = async (path: string, init: RequestInit & { json?: unknown } = {}) => {
    const { json, ...rest } = init;
    const response = await fetch(`${BASE}${path}`, {
      ...rest,
      headers: {
        authorization: `Bearer ${access_token}`,
        ...(json === undefined ? {} : { "content-type": "application/json" }),
        ...(rest.headers as Record<string, string>),
      },
      body: json === undefined ? rest.body : JSON.stringify(json),
    });
    if (!response.ok)
      throw new Error(
        `${init.method ?? "GET"} ${path}: ${response.status} ${await response.text()}`
      );
    return response.status === 204 ? null : response.json();
  };
  return call;
}

const transactions = async (call: Awaited<ReturnType<typeof person>>, book: string) =>
  (await call(`/api/ledger/v1/books/${book}/transactions?limit=1000`)) as Txn[];

const textOf = (content: unknown) =>
  (Array.isArray(content) ? content : [{ type: "text", text: String(content) }])
    .filter((b: { type: string }) => b.type === "text")
    .map((b: { text?: string }) => b.text ?? "")
    .join("\n");

const judge = key ? new Anthropic({ apiKey: key }) : null;

async function judged(c: Case, transcript: string, answer: string): Promise<string[]> {
  if (!c.rubric || !judge) return [];
  const response = await judge.messages.create({
    model: "claude-opus-5",
    max_tokens: 2000,
    output_config: {
      format: {
        type: "json_schema",
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["pass", "why"],
          properties: { pass: { type: "boolean" }, why: { type: "string" } },
        },
      },
    },
    messages: [
      {
        role: "user",
        content: `You grade an accounting app's assistant. The criterion:\n${c.rubric}\n\nThe conversation, and what the assistant did:\n${transcript}\n\nIts last answer:\n${answer}\n\nDoes it meet the criterion? Answer with JSON: pass, and why in one sentence.`,
      },
    ],
  } as Anthropic.MessageCreateParamsNonStreaming);
  const text = response.content.find((b) => b.type === "text");
  const verdict = JSON.parse(text && text.type === "text" ? text.text : "{}") as {
    pass?: boolean;
    why?: string;
  };
  return verdict.pass ? [] : [`judged: ${verdict.why ?? "didn't meet the rubric"}`];
}

async function runCase(c: Case): Promise<Result> {
  const started = Date.now();
  const call = await person();
  const book = `eval-${randomBytes(4).toString("hex")}`;
  const other = `eval-${randomBytes(4).toString("hex")}`;
  for (const [id, text] of [
    [book, c.book],
    [other, BOOK],
  ] as const)
    await call(`/api/ledger/v1/books/${id}/import`, {
      method: "POST",
      body: text,
      headers: { "content-type": "text/plain" },
    });
  await call("/api/ai/v1/me/lu", {
    method: "PATCH",
    json: {
      updated_at: null,
      provider: fake ? "fake" : "claude",
      ...(key ? { api_key: key } : {}),
      ...(model ? { model } : {}),
    },
  });
  for (const text of c.memories ?? [])
    await call("/api/lu/v1/memories", { method: "POST", json: { text, book } });

  const before = await transactions(call, book);
  const items = (c.items ?? []).map((wanted) => {
    const t = before.find(
      (x) => x.payee === wanted.payee && (!wanted.date || x.date === wanted.date)
    );
    if (!t) throw new Error(`no ${wanted.payee} to put in the working set`);
    return { kind: "transaction", book, ref: t.id, label: `${t.payee} · ${t.date}` };
  });
  const chat = (await call("/api/lu/v1/chats", { method: "POST", json: { items } })) as {
    id: string;
  };
  const page = c.page
    ? {
        book,
        book_name: "Eval",
        title: c.page.title,
        path: `/books/${book}${c.page.path ? `/${c.page.path}` : ""}`,
        subject: c.page.subject ?? null,
      }
    : null;

  type View = {
    chat: { cost_usd: number; cost_unknown: boolean };
    running: boolean;
    events: { kind: string; payload: Record<string, unknown> }[];
  };
  let view: View | null = null;
  for (const [i, message] of c.messages.entries()) {
    await call(`/api/lu/v1/chats/${chat.id}/messages`, {
      method: "POST",
      json: { text: message.replaceAll("$BOOK", book), page },
    });
    for (let waited = 0; ; waited += 1000) {
      await sleep(1000);
      const seen = (await call(`/api/lu/v1/chats/${chat.id}`)) as View;
      view = seen;
      const ended = seen.events.filter(
        (e) => e.kind === "turn" && e.payload.state === "ended"
      ).length;
      if (!seen.running && ended > i) break;
      if (waited > 300_000) throw new Error("a turn took more than five minutes");
    }
  }
  const events = (view as View | null)?.events ?? [];
  const calls: Call[] = events
    .filter((e) => e.kind === "message" && e.payload.role === "assistant")
    .flatMap(
      (e) => e.payload.content as { type: string; name?: string; input?: Record<string, unknown> }[]
    )
    .filter((b) => b.type === "tool_use")
    .map((b) => ({ name: b.name!, input: b.input ?? {} }));
  const said = events.filter((e) => e.kind === "message" && e.payload.role === "assistant");
  const answer = said.length ? textOf(said.at(-1)!.payload.content) : "";
  const after = await transactions(call, book);
  const outcome: Outcome = {
    book,
    other,
    before,
    after,
    calls,
    answer,
    lu: (path) => call(`/api/lu/v1${path}`),
    app: (path) => call(`/api/app/v1${path}`),
  };

  // The book afterwards: what may change did (the case says), nothing else did.
  const problems: string[] = [];
  const kept = new Map(after.map((t) => [t.id, t]));
  for (const t of before) {
    const now = kept.get(t.id);
    const may = c.changes?.(t) ?? false;
    if (!now && !may) problems.push(`${t.payee ?? t.id} was deleted`);
    else if (now && !may && now.updated_at !== t.updated_at)
      problems.push(`${t.payee ?? t.id} changed`);
  }
  const added = after.filter((t) => !before.some((b) => b.id === t.id));
  if (added.length && !c.adds) problems.push(`${added.length} transactions were added`);
  // The path.
  for (const name of c.tools?.must ?? [])
    if (!calls.some((x) => x.name === name)) problems.push(`never called ${name}`);
  for (const pattern of c.tools?.mustNot ?? [])
    for (const x of calls)
      if (typeof pattern === "string" ? x.name === pattern : pattern.test(x.name))
        problems.push(`called ${x.name}`);
  // The answer.
  const flat = answer.toLowerCase().replace(/[$,]/g, "");
  for (const words of c.answer?.contains ?? [])
    if (!flat.includes(words.toLowerCase().replace(/[$,]/g, "")))
      problems.push(`the answer doesn't say ${words}`);
  problems.push(...((await c.check?.(outcome)) ?? []));
  const transcript = events
    .map((e) =>
      e.kind === "message" && e.payload.role === "user"
        ? `Person: ${textOf(e.payload.content)}`
        : e.kind === "message" && e.payload.role === "assistant"
          ? `Assistant: ${textOf(e.payload.content)}`
          : e.kind === "action"
            ? `Assistant did: ${String(e.payload.line)}`
            : ""
    )
    .filter((line) => line.trim() && !/^Person: $/.test(line))
    .join("\n");
  problems.push(...(await judged(c, transcript, answer)));
  return {
    pass: problems.length === 0,
    problems,
    usd: !view || (view as View).chat.cost_unknown ? null : (view as View).chat.cost_usd,
    steps: said.length,
    seconds: Math.round((Date.now() - started) / 1000),
    answer,
  };
}

// Every case, every run

const results: Record<string, Result[]> = {};
try {
  for (const c of cases) {
    results[c.name] = [];
    for (let i = 0; i < runs; i++) {
      let result: Result;
      try {
        result = await runCase(c);
      } catch (error) {
        result = {
          pass: false,
          problems: [`the run failed: ${(error as Error).message}`],
          usd: null,
          steps: 0,
          seconds: 0,
          answer: "",
        };
      }
      results[c.name]!.push(result);
      console.log(
        `${result.pass ? "✔" : "✘"} ${c.name} (${i + 1}/${runs}) ${result.usd === null ? "?" : `$${result.usd.toFixed(3)}`}, ${result.steps} steps, ${result.seconds}s${result.problems.length ? `: ${result.problems.join("; ")}` : ""}`
      );
    }
  }
} finally {
  if (!option("url") && !flag("keep"))
    run("docker", [...compose, "down", "--volumes", "--remove-orphans"]);
}

// The table, against the baseline

const summary: typeof baseline.cases = {};
console.log(
  `\n${suite}: fingerprint ${now.hash}${baseline.fingerprint ? ` (baseline ${baseline.fingerprint})` : " (no baseline yet)"}`
);
for (const [name, list] of Object.entries(results)) {
  const pass = list.filter((r) => r.pass).length;
  const priced = list.filter((r) => r.usd !== null);
  const usd = priced.length ? priced.reduce((n, r) => n + r.usd!, 0) / priced.length : null;
  const steps = list.reduce((n, r) => n + r.steps, 0) / list.length;
  summary[name] = { pass, runs: list.length, usd, steps };
  const was = baseline.cases[name];
  const versus = was
    ? ` (was ${was.pass}/${was.runs}, ${was.usd === null ? "?" : `$${was.usd.toFixed(3)}`})`
    : "";
  console.log(
    `${name.padEnd(28)} ${pass}/${list.length}  ${usd === null ? "?" : `$${usd.toFixed(3)}`}  ${steps.toFixed(1)} steps${versus}`
  );
}
const results_ = new URL("../results/", import.meta.url);
mkdirSync(results_, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
writeFileSync(
  new URL(`${suite}-${stamp}.json`, results_),
  JSON.stringify({ suite, fingerprint: now.hash, model: model ?? now.model, results }, null, 2)
);
if (flag("baseline")) {
  writeFileSync(
    BASELINE,
    `${JSON.stringify(
      {
        fingerprint: now.hash,
        at: new Date().toISOString(),
        model: model ?? now.model,
        runs,
        cases: { ...baseline.cases, ...summary },
      },
      null,
      2
    )}\n`
  );
  console.log("baseline.json written: commit it.");
}
process.exit(Object.values(summary).every((s) => s.pass === s.runs) ? 0 : 1);

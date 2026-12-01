/**
 * What the model sees, as one hash (Lu's decision 8): Lu's system prompt, its tools as sent (with
 * the skills they load), and the request `ai` makes of the model (the default model, and the chat
 * step's settings). A change that leaves it alone can't change how Lu behaves, so it needs no eval
 * run; one that changes it is worth one (`pnpm eval`).
 *
 *   node src/fingerprint.ts           print it (Lu must be built: `pnpm --filter @luminous-money/lu... build`)
 *   node src/fingerprint.ts --check   compare with baseline.json: a notice (GitHub's annotation)
 *                                     when they differ; never a failure
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export const REPO = new URL("../../../", import.meta.url);
export const BASELINE = new URL("../baseline.json", import.meta.url);

const hash = (value: unknown) =>
  createHash("sha256")
    .update(typeof value === "string" ? value : JSON.stringify(value))
    .digest("hex")
    .slice(0, 16);

/** Source text without its comments and spacing: rewording a comment isn't a change to Lu. */
const code = (text: string) =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\s+/g, " ")
    .trim();

export type Fingerprint = {
  hash: string;
  parts: { system: string; tools: string; request: string; model: string };
  model: string;
};

export async function fingerprint(): Promise<Fingerprint> {
  const { SYSTEM } = (await import(new URL("services/lu/dist/prompt.js", REPO).href)) as {
    SYSTEM: string;
  };
  const { TOOL_DEFS } = (await import(new URL("services/lu/dist/runner.js", REPO).href)) as {
    TOOL_DEFS: unknown[];
  };
  const claude = readFileSync(new URL("services/ai/src/providers/claude.ts", REPO), "utf8");
  const chat = claude.slice(claude.indexOf("async chat("));
  const settings = readFileSync(new URL("services/ai/src/providers/claude.ts", REPO), "utf8")
    .split("\n")
    .filter((line) => /SYSTEM_MESSAGES|FALLBACKS|cachedThrough|systemAsContext/.test(line))
    .join("\n");
  const config = readFileSync(new URL("services/ai/src/config.ts", REPO), "utf8");
  const model = /AI_CLAUDE_CHAT_MODEL", "str", "([^"]+)"/.exec(config)?.[1] ?? "unknown";
  const parts = {
    system: hash(SYSTEM),
    tools: hash(TOOL_DEFS),
    request: hash(code(chat) + code(settings)),
    model: hash(model),
  };
  return { hash: hash(parts), parts, model };
}

export type Baseline = {
  fingerprint: string | null;
  at: string | null;
  model: string | null;
  runs: number;
  cases: Record<string, { pass: number; runs: number; usd: number | null; steps: number }>;
};

export const readBaseline = (): Baseline => JSON.parse(readFileSync(BASELINE, "utf8")) as Baseline;

if (import.meta.url === `file://${process.argv[1]}`) {
  const now = await fingerprint();
  if (process.argv.includes("--check")) {
    const baseline = readBaseline();
    if (baseline.fingerprint === now.hash)
      console.log(`Lu's fingerprint is the baseline's (${now.hash}): no eval run needed.`);
    else
      console.log(
        `::notice title=Lu's evals::What Lu's model sees changed (${baseline.fingerprint ?? "no baseline"} → ${now.hash}): run \`pnpm eval\` or the Eval workflow, and compare with the baseline.`
      );
  } else console.log(JSON.stringify(now, null, 2));
}

/**
 * Skills and gating, as both surfaces do it (the MCP server's plan, "Skills and gating"): every
 * tool listed from the start, each refusing until its domain's skill (and the base) is loaded,
 * so the list never changes and a prompt cache never starts over.
 */
import { SKILLS } from "./skills.js";
import { DOMAINS, type Domain, type Tool } from "./tool.js";
import { ApiError } from "./upstream.js";

/** `load_skill`'s answer, marking it loaded: the base first, if it wasn't yet. `extra` holds
 * skills of the surface's own (Lu's: the person's and their books'), by name. */
export function loadSkill(
  loaded: Set<string>,
  name: string,
  offered: readonly string[] = DOMAINS,
  extra: Record<string, string> = {}
): { text: string; isError: boolean } {
  const known = offered.includes(name) || name in extra;
  if (!known)
    return {
      text: `There's no ${String(name)} skill: one of ${[...offered, ...Object.keys(extra)].join(", ")}.`,
      isError: true,
    };
  const body = (SKILLS as Record<string, string>)[name] ?? extra[name]!;
  const first = !loaded.has("base") && name !== "base";
  loaded.add("base").add(name);
  return { text: first ? `${SKILLS.base}\n\n---\n\n${body}` : body, isError: false };
}

/** Why `tool` refuses now (its skill isn't loaded), or null if it may run. */
export function refusal(loaded: Set<string>, tool: Tool): string | null {
  for (const domain of new Set<Domain>(["base", tool.domain]))
    if (!loaded.has(domain))
      return `Load the ${domain} skill first: load_skill("${domain}"). It says how this works.`;
  return null;
}

/** What a refusal from the ledger or `app` says to the model. Anything else is thrown on. */
export function explain(error: unknown): string {
  if (!(error instanceof ApiError)) throw error;
  if (error.status === 409)
    return (
      `Refused (409): ${error.message}. It changed since you read it, or it conflicts: read it ` +
      "again, check the change still makes sense, and retry with the new `updated_at`."
    );
  if (error.status === 404) return `Not found (404): ${error.message}.`;
  if (error.status === 403) return `Not allowed (403): ${error.message}.`;
  return `Refused (${error.status}): ${error.message}.`;
}

import { describe, expect, it } from "vitest";

import {
  ApiError,
  domainsOn,
  done,
  explain,
  loadSkill,
  offeredOn,
  refusal,
  SKILLS,
  TOOLS,
} from "../src/index.js";

const tool = (name: string) => TOOLS.find((t) => t.name === name)!;

describe("the tools", () => {
  it("say what a write did, from their own words or their name", () => {
    expect(done(tool("write_add_transaction"), {}, {})).toBe("Added transaction");
    expect(done(tool("delete_rule"), {}, null)).toBe("Deleted rule");
    expect(done(tool("write_rename_book"), { name: "Home" }, {})).toBe("Renamed the book to Home");
  });

  it("are offered where they say: Lu's settings tools aren't the MCP server's", () => {
    expect(offeredOn(tool("write_book_settings"), "lu")).toBe(true);
    expect(offeredOn(tool("write_book_settings"), "mcp")).toBe(false);
    expect(offeredOn(tool("read_books"), "mcp")).toBe(true);
    expect(domainsOn(TOOLS, "mcp")).not.toContain("settings");
    expect(domainsOn(TOOLS, "lu")).toContain("settings");
    expect(SKILLS.settings).toMatch(/^# Luminous Money: settings/);
  });

  it("refuse until their skill is loaded, the base first", () => {
    const loaded = new Set<string>();
    expect(refusal(loaded, tool("read_loans"))).toMatch(/Load the base skill first/);
    const first = loadSkill(loaded, "loans");
    expect(first.text).toContain(SKILLS.base);
    expect(refusal(loaded, tool("read_loans"))).toBeNull();
    expect(loadSkill(loaded, "month-end", undefined, { "month-end": "# Close" }).text).toBe(
      "# Close"
    );
    expect(loadSkill(loaded, "nope").isError).toBe(true);
  });

  it("say a refusal so the model can act on it", () => {
    expect(explain(new ApiError(409, "stale"))).toMatch(/read it again/);
    expect(explain(new ApiError(403, "read only"))).toBe("Not allowed (403): read only.");
  });
});

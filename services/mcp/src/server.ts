/**
 * One MCP session's server: every tool listed from the start (the list never changes, so a
 * client's prompt cache never has to start over), each refusing until its domain's skill is
 * loaded in the session (docs/milestones/mcp-server/PLAN.md, "Skills and gating").
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool as McpTool,
} from "@modelcontextprotocol/sdk/types.js";

import {
  domainsOn,
  explain,
  INSTRUCTIONS,
  loadSkill,
  offeredOn,
  refusal,
  type Context,
  type Tool,
} from "@luminous-money/tools";

const VERSION = process.env.LUMINOUS_MONEY_VERSION ?? "dev";

const loadSkillTool = (domains: string[]): McpTool => ({
  name: "load_skill",
  title: "Load a Luminous Money skill",
  description:
    "Load a skill: how a part of Luminous Money works, and what its tools need. Load `base` " +
    "first, before any other tool; then the domain a tool names (`[loans] …`) before using it.",
  inputSchema: {
    type: "object",
    properties: { domain: { type: "string", enum: domains, description: "Which skill." } },
    required: ["domain"],
  },
  annotations: { readOnlyHint: true, openWorldHint: false },
});

/** How a tool is listed: its domain first, and annotations that say what its name does. */
export function listed(tool: Tool): McpTool {
  const kind = tool.name.split("_")[0];
  return {
    name: tool.name,
    description: `[${tool.domain}] ${tool.description}`,
    inputSchema: {
      type: "object",
      properties: tool.input,
      ...(tool.required?.length ? { required: tool.required } : {}),
    },
    annotations: {
      readOnlyHint: kind === "read",
      ...(kind === "read" ? {} : { destructiveHint: kind === "delete" || !tool.additive }),
      openWorldHint: false,
    },
  };
}

const text = (t: string, isError = false): CallToolResult => ({
  content: [{ type: "text", text: t }],
  ...(isError ? { isError: true } : {}),
});

/** A session's server, with the tools offered to outside clients (Lu's own stay Lu's). */
export function sessionServer(all: Tool[], context: () => Context): Server {
  const tools = all.filter((t) => offeredOn(t, "mcp"));
  const domains = domainsOn(tools, "mcp");
  const byName = new Map(tools.map((t) => [t.name, t]));
  const loaded = new Set<string>();
  const server = new Server(
    { name: "luminous-money", title: "Luminous Money", version: VERSION },
    { capabilities: { tools: {} }, instructions: INSTRUCTIONS }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [loadSkillTool(domains), ...tools.map(listed)],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    const { name, arguments: args = {} } = request.params;
    if (name === "load_skill") {
      const loading = loadSkill(loaded, String(args.domain), domains);
      return text(loading.text, loading.isError);
    }
    const tool = byName.get(name);
    if (!tool) return text(`There's no tool called ${name}.`, true);
    const refused = refusal(loaded, tool);
    if (refused) return text(refused, true);
    try {
      const result = await tool.run(context(), args);
      return text(result === undefined || result === null ? "Done." : JSON.stringify(result));
    } catch (error) {
      return text(explain(error), true);
    }
  });

  return server;
}

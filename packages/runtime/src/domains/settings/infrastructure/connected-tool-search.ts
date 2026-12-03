import {
  defineExtension,
  defineTool,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { createToolSearchTool } from "@earendil-works/pi-durable/tool-search";

/**
 * Every connected service's tool name starts with this word, so on its own it
 * matches all of them equally and ranks whichever service is listed first.
 */
const SHARED_NAME_WORD = /\bmcp\b/gi;

type Found = { name: string; description: string };

function line(tool: Found) {
  return `- ${tool.name}: ${tool.description.trim().split(/\r?\n/)[0]}`;
}

/**
 * Pi's `tool_search`, changed so a bot never reads a service as missing when
 * it is not:
 * - Tools a conversation loaded earlier are searched too, and reported as
 *   already available. Pi searches only tools not loaded yet, so a bot that
 *   searched for a service it loaded days ago found other services' tools.
 * - "mcp" is left out of the query: it is in every connected tool's name, so
 *   it matched them all and loaded unrelated ones.
 */
export function createConnectedToolSearch() {
  const search = createToolSearchTool();
  return defineExtension({
    name: "tool-search",
    tools: [
      defineTool({
        ...search,
        async execute(args, api, context) {
          const query = args.query.replace(SHARED_NAME_WORD, " ");
          if (args.query.trim() && !query.trim())
            return {
              output: [
                {
                  type: "text",
                  text: "No matching tools found. Search with a service's name or what the tool does.",
                },
              ],
              details: { loaded: [], available: [] },
            };
          const agent = await api.agent(context);
          const offered = agent.tools.filter((tool) => tool.deferred);
          const candidates: ToolRegistration[] = [
            ...agent.deferred,
            ...offered,
          ];
          // Pi's search reads its candidates from `agent().deferred` only.
          const widened = new Proxy(api, {
            get(target, key) {
              if (key === "agent")
                return async () => ({ ...agent, deferred: candidates });
              const value: unknown = Reflect.get(target, key, target);
              return typeof value === "function" ? value.bind(target) : value;
            },
          });
          const result = await search.execute(
            { ...args, query },
            widened,
            context,
          );
          if (!("output" in result)) return result;
          const matched = ((result.details as { loaded?: string[] } | null)
            ?.loaded ?? []) as string[];
          const found = (name: string) =>
            candidates.find((tool) => tool.name === name)!;
          const already = matched
            .filter((name) => offered.some((tool) => tool.name === name))
            .map(found);
          const added = matched
            .filter((name) => !offered.some((tool) => tool.name === name))
            .map(found);
          if (!matched.length) return result;
          const parts = [];
          if (added.length)
            parts.push(
              `Loaded ${added.length} tool${added.length === 1 ? "" : "s"}. They are available from your next call:\n${added.map(line).join("\n")}`,
            );
          if (already.length)
            parts.push(
              `Already available to you; call ${already.length === 1 ? "it" : "them"} directly:\n${already.map(line).join("\n")}`,
            );
          return {
            output: [{ type: "text", text: parts.join("\n\n") }],
            details: {
              loaded: added.map((tool) => tool.name),
              available: already.map((tool) => tool.name),
            },
            ...(added.length
              ? { control: { addTools: added.map((tool) => tool.name) } }
              : {}),
          };
        },
      }),
    ],
  });
}

import { expect, test } from "bun:test";

import type { ToolRegistration } from "@earendil-works/pi-durable";

import { createConnectedToolSearch } from "../src/domains/settings/infrastructure/connected-tool-search.ts";

function tool(name: string, description: string): ToolRegistration {
  return {
    name,
    description,
    parameters: { type: "object", properties: {} },
    deferred: true,
    execute: async () => ({ output: [] }),
  } as unknown as ToolRegistration;
}

const executor = ["search", "call", "skills"].map((name) =>
  tool(
    `mcp_c_0a575b9a_${name}`,
    `Executor: ${name} tools of the apps Executor hosts`,
  ),
);
const fizzy = ["get_board", "delete_card", "delete_column", "search_cards"].map(
  (name) => tool(`mcp_c_996fc553_${name}`, `Fizzy: ${name.replace("_", " ")}`),
);

async function search(query: string, loaded: ToolRegistration[]) {
  const [searchTool] = createConnectedToolSearch().tools!;
  const all = [...executor, ...fizzy];
  const api = {
    agent: async () => ({
      tools: [tool("memory_recall", "Recall"), ...loaded].map((t) =>
        loaded.includes(t) ? t : { ...t, deferred: undefined },
      ),
      deferred: all.filter((t) => !loaded.includes(t)),
    }),
  };
  const result = await searchTool.execute(
    { query } as never,
    api as never,
    {} as never,
  );
  if (!("output" in result)) throw new Error("Search parked.");
  const text = (result.output ?? [])
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("");
  return {
    text,
    details: result.details as { loaded: string[]; available: string[] },
    added: result.control?.addTools ?? [],
  };
}

test("a service loaded earlier is reported as available, not replaced by other services' tools", async () => {
  const result = await search("Executor MCP search", executor);
  expect(result.details.available[0]).toBe("mcp_c_0a575b9a_search");
  expect(result.details.available).toEqual(
    expect.arrayContaining(executor.map((t) => t.name)),
  );
  expect(result.text).toContain("Already available to you; call them directly");
  expect(result.added).not.toContain("mcp_c_0a575b9a_search");
});

test("a service not loaded yet is loaded as before", async () => {
  const result = await search("executor", []);
  expect(result.details.loaded).toEqual(executor.map((t) => t.name));
  expect(result.added).toEqual(executor.map((t) => t.name));
  expect(result.text).toStartWith("Loaded 3 tools.");
});

test("the word every connected tool name shares matches nothing on its own", async () => {
  const result = await search("MCP", []);
  expect(result.added).toEqual([]);
  expect(result.text).toContain("No matching tools found");
  const fizzyOnly = await search("mcp board", []);
  expect(fizzyOnly.details.loaded).toEqual(["mcp_c_996fc553_get_board"]);
});

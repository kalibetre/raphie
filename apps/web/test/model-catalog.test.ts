import { test } from "bun:test";
import assert from "node:assert/strict";

import type { RuntimeSettings } from "@raphie/contracts";

import {
  connectionHue,
  modelCatalog,
  modelFacts,
  shortModelName,
} from "../src/domains/conversations/application/model-catalog.ts";

const settings: RuntimeSettings = {
  telemetryEnabled: true,
  provider: "openrouter",
  providerEnabled: true,
  credentialSource: "saved",
  modelId: "anthropic/haiku",
  providers: [{ id: "openrouter", name: "OpenRouter" }],
  connections: [
    {
      id: "openrouter",
      provider: "openrouter",
      name: "OpenRouter",
      credentialSource: "saved",
    },
  ],
  models: [
    {
      id: "anthropic/haiku",
      name: "Claude Haiku",
      provider: "openrouter",
      connectionId: "openrouter",
      connectionName: "OpenRouter",
      contextWindow: 100,
      maxOutputTokens: 50,
      reasoning: false,
      inputModalities: ["text"],
    },
    {
      id: "openai/gpt",
      name: "GPT",
      provider: "openrouter",
      connectionId: "openrouter",
      connectionName: "OpenRouter",
      contextWindow: 200,
      maxOutputTokens: 50,
      reasoning: true,
      inputModalities: ["text"],
    },
  ],
};

const ids = (models: RuntimeSettings["models"]) => models.map((m) => m.id);

test("search covers every model by name, id and provider name", () => {
  const search = (query: string) =>
    ids(modelCatalog(settings, query, [], []).results);
  assert.deepEqual(search("  CLAUDE "), ["anthropic/haiku"]);
  assert.deepEqual(search("openai"), ["openai/gpt"]);
  // Words match independently, in any order and across fields.
  assert.deepEqual(search("haiku openrouter"), ["anthropic/haiku"]);
  assert.deepEqual(search("nothing like it"), []);
  assert.equal(modelCatalog(settings, "  ", [], []).searching, false);
  assert.deepEqual(modelCatalog(undefined, "gpt", [], []).results, []);
});

test("your models list favorites, then recent, and always the chat's model", () => {
  const catalog = (favorites: string[], recent: string[], current?: string) =>
    ids(modelCatalog(settings, "", favorites, recent, current).yours);
  assert.deepEqual(
    catalog(["openrouter:openai/gpt"], ["openrouter:anthropic/haiku"]),
    ["openai/gpt", "anthropic/haiku"],
  );
  // A favorite from a connection the bot no longer has is not offered.
  assert.deepEqual(catalog(["other:anthropic/haiku"], []), []);
  assert.deepEqual(catalog([], [], "openrouter:openai/gpt"), ["openai/gpt"]);
  assert.deepEqual(
    catalog([], ["openrouter:openai/gpt"], "openrouter:openai/gpt"),
    ["openai/gpt"],
  );
});

test("every model is listed under its provider's name, sorted by name", () => {
  const groups = modelCatalog(
    {
      ...settings,
      models: [
        { ...settings.models[1]!, id: "x-ai/grok" },
        ...settings.models,
        { ...settings.models[0]!, id: "llama", provider: "ollama" },
      ],
    },
    "",
    [],
    [],
  ).groups;
  assert.deepEqual(
    groups.map((g) => [g.label, ids(g.models)]),
    [
      ["Anthropic", ["anthropic/haiku"]],
      ["ollama", ["llama"]],
      ["OpenAI", ["openai/gpt"]],
      ["xAI", ["x-ai/grok"]],
    ],
  );
});

test("connections are named only when two or more could be confused", () => {
  const personal = {
    ...settings.models[0]!,
    connectionId: "personal",
    connectionName: "Personal",
  };
  const work = { ...personal, connectionId: "work", connectionName: "Work" };
  const data = { ...settings, models: [personal, work] };
  assert.equal(modelCatalog(settings, "", [], []).showConnections, false);
  assert.equal(modelCatalog(data, "", [], []).showConnections, true);
  assert.deepEqual(modelCatalog(data, "", ["work:anthropic/haiku"], []).yours, [
    work,
  ]);
  assert.deepEqual(modelCatalog(data, "personal", [], []).results, [personal]);
  assert.equal(connectionHue("work"), connectionHue("work"));
  assert.notEqual(connectionHue("work"), connectionHue("personal"));
});

test("a row's facts are its context window and price per million tokens", () => {
  const model = settings.models[0]!;
  assert.equal(modelFacts({ ...model, contextWindow: 200_000 }), "200K");
  assert.equal(
    modelFacts({
      ...model,
      contextWindow: 1_048_576,
      pricing: { input: 3, output: 15 },
    }),
    "1M · $3/$15",
  );
  assert.equal(
    modelFacts({
      ...model,
      contextWindow: 0,
      pricing: { input: 0, output: 0 },
    }),
    "Free",
  );
});

test("the composer drops a model's provider prefix unless two would then match", () => {
  assert.equal(shortModelName("Anthropic: Claude Fable"), "Claude Fable");
  assert.equal(shortModelName("GPT-6 Luna"), "GPT-6 Luna");
  assert.equal(
    shortModelName("Anthropic: Claude Fable", [
      { name: "Anthropic: Claude Fable" },
      { name: "Bedrock: Claude Fable" },
    ]),
    "Anthropic: Claude Fable",
  );
});

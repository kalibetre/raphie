import type { RuntimeSettings } from "@raphie/contracts";

type Model = RuntimeSettings["models"][number];

/** A model's name without its provider prefix ("Anthropic: Claude Fable"
 * reads "Claude Fable"), unless another model would then read the same. */
export function shortModelName(name: string, models: { name: string }[] = []) {
  const short = name.replace(/^[^:]{1,40}:\s+/, "");
  if (short === name) return name;
  const clash = models.some(
    (m) => m.name !== name && m.name.replace(/^[^:]{1,40}:\s+/, "") === short,
  );
  return clash ? name : short;
}

/** Favorites and recent models are remembered by connection and model, so
 * the same model through two connections stays two choices. */
export const modelKey = (model: Pick<Model, "connectionId" | "id">) =>
  `${model.connectionId}:${model.id}`;

const providerNames: Record<string, string> = {
  "aion-labs": "AionLabs",
  ai21: "AI21",
  amazon: "Amazon",
  anthropic: "Anthropic",
  baidu: "Baidu",
  "bytedance-seed": "ByteDance Seed",
  cohere: "Cohere",
  deepseek: "DeepSeek",
  google: "Google",
  "meta-llama": "Meta",
  microsoft: "Microsoft",
  minimax: "MiniMax",
  mistralai: "Mistral",
  moonshotai: "Moonshot AI",
  nousresearch: "Nous Research",
  nvidia: "NVIDIA",
  openai: "OpenAI",
  openrouter: "OpenRouter",
  perplexity: "Perplexity",
  qwen: "Qwen",
  "x-ai": "xAI",
  "z-ai": "Z.ai",
};

/** The family a model belongs to: the "vendor/" prefix of a routed model id,
 * otherwise the service that serves it. */
export const modelFamily = (model: Pick<Model, "id" | "provider">) =>
  model.id.includes("/")
    ? model.id.split("/")[0]!.replace(/^~/, "")
    : model.provider;

export const familyName = (family: string) => providerNames[family] ?? family;

/** A stable hue for a connection, so its dot keeps one colour everywhere
 * without storing one. FNV-1a over the id. */
export function connectionHue(connectionId: string) {
  let hash = 2166136261;
  for (const char of connectionId) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 360;
}

const yoursLimit = 5;

export type ModelGroup = { family: string; label: string; models: Model[] };

/** What the picker lists: while searching, every match; otherwise the
 * owner's favorites and recent models, then every model by provider. */
export function modelCatalog(
  data: RuntimeSettings | undefined,
  search: string,
  favorites: string[],
  recent: string[],
  current?: string,
) {
  const models = data?.models ?? [];
  const byKey = new Map(models.map((model) => [modelKey(model), model]));
  const connections = new Set(models.map((model) => model.connectionId));
  // Every word must match somewhere, so "work sonnet" finds Sonnet via Work.
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const results = words.length
    ? models.filter((model) => {
        const text =
          `${model.name} ${model.id} ${familyName(modelFamily(model))} ${model.connectionName}`.toLowerCase();
        return words.every((word) => text.includes(word));
      })
    : [];
  const remembered = [...new Set([...favorites, ...recent])]
    .flatMap((key) => byKey.get(key) ?? [])
    .slice(0, yoursLimit);
  // The chat's model is always within reach, even if never starred or chosen.
  const chosen = current ? byKey.get(current) : undefined;
  const yours =
    chosen && !remembered.includes(chosen)
      ? [chosen, ...remembered].slice(0, yoursLimit)
      : remembered;
  const groups = new Map<string, ModelGroup>();
  for (const model of models) {
    const family = modelFamily(model);
    const group = groups.get(family) ?? {
      family,
      label: familyName(family),
      models: [],
    };
    group.models.push(model);
    groups.set(family, group);
  }
  return {
    searching: words.length > 0,
    results,
    yours,
    groups: [...groups.values()].sort((a, b) => a.label.localeCompare(b.label)),
    /** Connection names only help when there is more than one to tell apart. */
    showConnections: connections.size > 1,
  };
}

const tokens = (count: number) =>
  count >= 1_000_000
    ? `${Number((count / 1_000_000).toPrecision(2))}M`
    : `${Math.round(count / 1000)}K`;

const usd = (amount: number) => `$${Number(amount.toPrecision(2))}`;

const free = (model: Model) =>
  model.pricing?.input === 0 && model.pricing.output === 0;

/** A short line for the row: context window and price per million tokens. */
export function modelFacts(model: Model) {
  const facts = model.contextWindow > 0 ? [tokens(model.contextWindow)] : [];
  if (model.pricing)
    facts.push(
      free(model)
        ? "Free"
        : `${usd(model.pricing.input)}/${usd(model.pricing.output)}`,
    );
  return facts.join(" · ");
}

/** The same facts in words, for the row's tooltip. */
export function modelDetails(model: Model) {
  const details = [`${model.id} via ${model.connectionName}`];
  if (model.contextWindow > 0)
    details.push(`${tokens(model.contextWindow)} token context`);
  if (model.pricing)
    details.push(
      free(model)
        ? "free"
        : `${usd(model.pricing.input)} input / ${usd(model.pricing.output)} output per million tokens`,
    );
  return details.join(" · ");
}

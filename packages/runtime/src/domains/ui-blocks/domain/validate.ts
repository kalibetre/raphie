import type { UiChildren, UiNode, UiPropKind, UiType } from "@raphie/contracts";
import { UI_CATALOG } from "@raphie/contracts/ui-blocks";

/** A block's source past this is not read: it is shown as code. */
export const MAX_BLOCK_SOURCE = 64_000;

/** Components one block holds; the rest are left out. */
export const MAX_BLOCK_NODES = 400;

/** How deeply components nest. */
const MAX_DEPTH = 8;

/** How long text may be, by kind; longer text is cut, never refused. */
const LENGTHS = { title: 300, body: 2_000, word: 40 } as const;

/** Names or columns one list holds. */
const MAX_WORDS = 20;

/** The most a count can be: clients hold it in 32 bits. */
const MAX_COUNT = 99_999;

/** A date, or a date and time with its UTC offset. */
const MOMENT =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))?$/;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export type BlockReading =
  | {
      /** Its components, and what was wrong with what the bot wrote. */
      nodes: UiNode[];
      problems: string[];
      /** Something is not drawn as written: worth asking the bot to correct. */
      serious: boolean;
    }
  /** Nothing in it could be drawn. */
  | { problem: string };

/** `text` cut to `most` characters with an ellipsis; a pair is never split. */
function cut(text: string, most: number) {
  const characters = Array.from(text.trim());
  return characters.length > most
    ? `${characters
        .slice(0, most - 1)
        .join("")
        .trimEnd()}…`
    : characters.join("");
}

/** `url` if a client may open it: an absolute http or https address. */
function safeUrl(value: unknown) {
  if (typeof value !== "string") return undefined;
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.href
      : undefined;
  } catch {
    return undefined;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function words(value: unknown, most: number) {
  const text =
    typeof value === "string"
      ? value
      : typeof value === "number" && Number.isFinite(value)
        ? String(value)
        : undefined;
  const kept = text === undefined ? "" : cut(text, most);
  return kept || undefined;
}

function isRealDate(value: string) {
  const at = Date.parse(value.slice(0, 10));
  return (
    !Number.isNaN(at) &&
    new Date(at).toISOString().slice(0, 10) === value.slice(0, 10)
  );
}

/** `value` as a prop of `kind` holds it, or undefined when it cannot. */
function readProp(kind: UiPropKind, value: unknown): unknown {
  if (typeof kind === "object") {
    const numeric = typeof kind.oneOf[0] === "number";
    const given = numeric && typeof value === "string" ? Number(value) : value;
    return kind.oneOf.includes(given as string | number) ? given : undefined;
  }
  switch (kind) {
    case "title":
    case "body":
    case "word":
      return words(value, LENGTHS[kind]);
    case "url":
      return safeUrl(value);
    case "time":
      return typeof value === "string" &&
        MOMENT.test(value.trim()) &&
        isRealDate(value.trim()) &&
        !Number.isNaN(Date.parse(value.trim()))
        ? value.trim()
        : undefined;
    case "date":
      return typeof value === "string" &&
        DATE.test(value.trim()) &&
        isRealDate(value.trim())
        ? value.trim()
        : undefined;
    case "flag":
      return typeof value === "boolean" ? value : undefined;
    case "count": {
      const number = typeof value === "string" ? Number(value) : value;
      return typeof number === "number" && Number.isFinite(number)
        ? Math.min(MAX_COUNT, Math.max(0, Math.trunc(number)))
        : undefined;
    }
    case "words": {
      const list = (Array.isArray(value) ? value : [value])
        .map((each) => words(each, LENGTHS.word))
        .filter((each) => each !== undefined)
        .slice(0, MAX_WORDS);
      return list.length ? list : undefined;
    }
    case "link": {
      if (!isObject(value)) return undefined;
      const text = words(value.text, LENGTHS.title);
      const url = safeUrl(value.url);
      return text && url ? { text, url } : undefined;
    }
    case "more": {
      if (!isObject(value)) return undefined;
      const text = words(value.text, LENGTHS.title);
      const url = safeUrl(value.url);
      return text ? { text, ...(url ? { url } : {}) } : undefined;
    }
  }
}

const isType = (type: unknown): type is UiType =>
  typeof type === "string" && Object.hasOwn(UI_CATALOG, type);

/** Whether a component of `type` may stand among `children`. */
function fits(children: UiChildren, type: UiType) {
  if (Array.isArray(children)) return children.includes(type);
  const place = UI_CATALOG[type].place;
  if (children === "blocks") return place === "block" || place === "inline";
  return children === "inline" && place === "inline";
}

function described(children: UiChildren) {
  if (Array.isArray(children)) return children.join(" or ");
  return children === "inline" ? "inline components" : "components";
}

/** Props that say nothing on their own: a container with only these and no children is empty. */
const QUIET_PROPS = new Set(["gap", "columns", "source", "color", "url"]);

/** Reads one block's components, noting what was wrong as it goes. */
class Reader {
  problems: string[] = [];

  nodes = 0;

  /** Components left out because the block was full. */
  full = false;

  /**
   * Something the bot wrote is not drawn as written, beyond a prop left out:
   * a component the catalog lacks, one out of place or one missing a prop it
   * needs. Worth asking the bot to correct.
   */
  serious = false;

  /** `items` as they may stand among `children`, past the first `most`. */
  list(
    items: unknown[],
    children: UiChildren,
    path: string,
    depth: number,
    most = Infinity,
  ) {
    const nodes: UiNode[] = [];
    let omitted = 0;
    for (const item of items) {
      for (const node of this.node(item, children, path, depth)) {
        if (nodes.length < most) nodes.push(node);
        else omitted++;
      }
    }
    return { nodes, omitted };
  }

  /** What `raw` is drawn as among `children`: one node, or what is left of it. */
  node(
    raw: unknown,
    children: UiChildren,
    path: string,
    depth: number,
  ): UiNode[] {
    if (this.nodes >= MAX_BLOCK_NODES) {
      this.full = true;
      return [];
    }
    if (typeof raw === "string") return this.text(raw, children, path);
    if (!isObject(raw)) {
      this.problems.push(`${path}: ${JSON.stringify(raw)} is not a component.`);
      return [];
    }
    const { type } = raw;
    const at = `${path} > ${typeof type === "string" ? type : "?"}`;
    if (!isType(type)) {
      this.serious = true;
      this.problems.push(
        `${at}: there is no component "${String(type)}"; it is drawn as text.`,
      );
      return this.salvage(raw, children, at, depth);
    }
    if (!fits(children, type)) {
      this.serious = true;
      this.problems.push(
        `${at}: ${type} cannot stand here, only ${described(children)}; it is drawn as text.`,
      );
      return this.salvage(raw, children, at, depth);
    }
    const spec = UI_CATALOG[type];
    const props: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(raw)) {
      if (name === "type" || name === "children") continue;
      const prop = (spec.props as Record<string, { kind: UiPropKind }>)[name];
      if (!prop) {
        this.problems.push(
          `${at}: ${type} has no prop "${name}"; it is left out.`,
        );
        continue;
      }
      const read = readProp(prop.kind, value);
      if (read === undefined)
        this.problems.push(
          `${at}: ${name} ${JSON.stringify(value)} is not valid; it is left out.`,
        );
      else props[name] = read;
    }
    const missing = Object.entries(
      spec.props as Record<string, { required?: true }>,
    )
      .filter(([name, prop]) => prop.required && !(name in props))
      .map(([name]) => name);
    if (missing.length) {
      this.serious = true;
      this.problems.push(
        `${at}: ${type} needs ${missing.join(" and ")}; it is drawn as text.`,
      );
      return this.salvage(raw, children, at, depth);
    }
    this.nodes++;
    if (spec.children === "none") {
      if (raw.children !== undefined)
        this.problems.push(
          `${at}: ${type} holds no children; they are left out.`,
        );
      return [{ type, ...props } as UiNode];
    }
    if (depth >= MAX_DEPTH) {
      this.problems.push(
        `${at}: components nest too deeply; its children are left out.`,
      );
      return [{ type, ...props, children: [] } as UiNode];
    }
    const given =
      raw.children === undefined
        ? []
        : Array.isArray(raw.children)
          ? raw.children
          : [raw.children];
    const kept = this.list(
      given,
      spec.children,
      at,
      depth + 1,
      "most" in spec ? spec.most : Infinity,
    );
    // A container with nothing in it and nothing of its own to say, such as
    // a section with no title and no children, would draw an empty frame.
    if (
      !kept.nodes.length &&
      Object.keys(props).every((name) => QUIET_PROPS.has(name))
    ) {
      this.nodes--;
      this.problems.push(`${at}: ${type} holds nothing; it is left out.`);
      return [];
    }
    return [
      {
        type,
        ...props,
        children: kept.nodes,
        ...(kept.omitted ? { omitted: kept.omitted } : {}),
      } as UiNode,
    ];
  }

  /** A string standing for a text component, where text may stand. */
  text(raw: string, children: UiChildren, path: string): UiNode[] {
    const text = words(raw, LENGTHS.body);
    if (!text) return [];
    if (!fits(children, "text")) {
      this.problems.push(
        `${path}: text cannot stand here, only ${described(children)}; it is left out.`,
      );
      return [];
    }
    this.nodes++;
    return [{ type: "text", text }];
  }

  /**
   * What is left of a component that cannot be drawn: its text, then its
   * children, wherever they may stand in its place.
   */
  salvage(
    raw: Record<string, unknown>,
    children: UiChildren,
    path: string,
    depth: number,
  ): UiNode[] {
    const said = [raw.text, raw.title, raw.label].find(
      (each) => typeof each === "string" && each.trim(),
    ) as string | undefined;
    const nodes = said ? this.text(said, children, path) : [];
    if (Array.isArray(raw.children) && depth < MAX_DEPTH)
      nodes.push(...this.list(raw.children, children, path, depth + 1).nodes);
    return nodes;
  }
}

/**
 * `source` with the JSON mistakes bots make most mended: comments and
 * trailing commas removed, and an unfinished string, object or list closed
 * at the end. Text inside strings is left as it is.
 */
export function mendJson(source: string) {
  let out = "";
  const open: string[] = [];
  let inString = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    if (inString) {
      out += c;
      if (c === "\\") out += source[++i] ?? "";
      else if (c === '"') inString = false;
      continue;
    }
    if (c === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    if (c === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end < 0 ? source.length : end + 1;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "{" || c === "[") open.push(c === "{" ? "}" : "]");
    else if (c === "}" || c === "]") {
      // A comma before a closing bracket is a trailing comma.
      out = out.replace(/,\s*$/, "");
      open.pop();
    }
    out += c;
  }
  if (inString) out += '"';
  out = out.replace(/,\s*$/, "");
  return out + open.reverse().join("");
}

/**
 * The components a `ui` block's source holds, checked against the catalog:
 * one component, or a list of them. What cannot be drawn is drawn as text or
 * left out, and noted in `problems`; a block with nothing left to draw is a
 * problem itself.
 */
export function readBlock(source: string): BlockReading {
  if (source.length > MAX_BLOCK_SOURCE)
    return {
      problem: `The block is longer than ${MAX_BLOCK_SOURCE} characters.`,
    };
  let value: unknown;
  let mended = false;
  try {
    value = JSON.parse(source);
  } catch (error) {
    // The mistakes bots make most, mended without asking them.
    try {
      value = JSON.parse(mendJson(source));
      mended = true;
    } catch {
      return {
        problem: `The block is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
  const reader = new Reader();
  const { nodes } = reader.list(
    Array.isArray(value) ? value : [value],
    "blocks",
    "block",
    0,
  );
  if (reader.full)
    reader.problems.push(
      `The block holds more than ${MAX_BLOCK_NODES} components; the rest are left out.`,
    );
  if (mended)
    reader.problems.unshift(
      "The block's JSON had a trailing comma, a comment or a missing closing bracket; it was mended.",
    );
  return nodes.length
    ? { nodes, problems: reader.problems, serious: reader.serious }
    : {
        problem: reader.problems.length
          ? `Nothing in the block can be drawn. ${reader.problems.join(" ")}`
          : "The block is empty.",
      };
}

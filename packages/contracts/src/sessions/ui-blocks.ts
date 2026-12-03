import type { CardTimelineItem } from "./cards.ts";

/**
 * The catalog of components a bot composes UI blocks from, and the tree the
 * runtime stores for each block once it is checked. The catalog is the one
 * description of every component: the runtime validates against it and
 * writes the bot's instructions from it, and clients draw what it allows.
 */

/** How a component reads: plain, good news, something for the owner, or a problem. */
export type UiTone = "neutral" | "good" | "attention" | "bad";

/**
 * A board column's colour, by name. Each client draws its own shade of it
 * for light and dark, so a colour from another service never clashes.
 */
export type UiColor =
  "gray" | "blue" | "green" | "yellow" | "orange" | "red" | "pink" | "purple";

/** A link out of a block. Its url is always http or https. */
export type UiLink = { text: string; url: string };

/** What a block leaves out, and where to see it. */
export type UiMore = { text: string; url?: string };

/**
 * What a prop holds, and how long its text may be. Text that is too long is
 * cut, never refused: a bot cannot count characters.
 * - `title`: wrapping text, such as a title or a warning.
 * - `body`: a paragraph or a code listing.
 * - `word`: a word or two drawn inline, such as a badge.
 * - `url`: an absolute http or https address.
 * - `time`: ISO 8601 with a UTC offset, or a date for an all-day event, as written.
 * - `date`: a calendar date, `YYYY-MM-DD`.
 * - `flag`, `count`: a boolean, and a whole number from 0.
 * - `words`: a list of short texts, such as names.
 * - `link`, `more`: a {@link UiLink} and a {@link UiMore}.
 */
export type UiPropKind =
  | "title"
  | "body"
  | "word"
  | "url"
  | "time"
  | "date"
  | "flag"
  | "count"
  | "words"
  | "link"
  | "more"
  | { oneOf: readonly (string | number)[] };

export type UiPropSpec = {
  kind: UiPropKind;
  required?: true;
  /** For the bot: what the prop is for, when its name does not say. */
  about?: string;
};

/**
 * Where a component may stand:
 * - `block`: in any component that holds blocks.
 * - `inline`: also inside a row, a field or a table cell.
 * - `{ within }`: only directly inside that component.
 */
export type UiPlace = "block" | "inline" | { within: string };

/**
 * What a component holds:
 * - `none`: no children.
 * - `blocks`: any block or inline component.
 * - `inline`: inline components only.
 * - a list: only those components.
 */
export type UiChildren = "none" | "blocks" | "inline" | readonly string[];

export type UiComponentSpec = {
  /** For the bot: what the component is for, in one sentence. */
  about: string;
  place: UiPlace;
  props: Readonly<Record<string, UiPropSpec>>;
  children: UiChildren;
  /** Children it shows; the rest are counted in the node's `omitted`. */
  most?: number;
};

const TONES = ["neutral", "good", "attention", "bad"] as const;

const COLORS = [
  "gray",
  "blue",
  "green",
  "yellow",
  "orange",
  "red",
  "pink",
  "purple",
] as const;

/** Every component a bot can use, by its `type`. Nothing else is drawn. */
export const UI_CATALOG = {
  section: {
    about:
      "A titled group of items, such as one account's results. Most blocks are one section.",
    place: "block",
    props: {
      title: { kind: "title" },
      url: { kind: "url", about: "Where the whole set can be seen." },
      source: {
        kind: "word",
        about: "The account or service everything in it came from.",
      },
      warning: {
        kind: "title",
        about: "What could not be read, such as an account that failed.",
      },
      more: { kind: "more", about: "What the section leaves out." },
    },
    children: "blocks",
    most: 40,
  },
  stack: {
    about: "Children one under another, with no title.",
    place: "block",
    props: { gap: { kind: { oneOf: ["tight", "normal"] } } },
    children: "blocks",
    most: 40,
  },
  row: {
    about:
      "One item on one line, such as a ticket: its key, link, badges and age.",
    place: "block",
    props: {
      source: {
        kind: "word",
        about: "Its account or service, when the block mixes several.",
      },
    },
    children: "inline",
    most: 12,
  },
  grid: {
    about:
      "Children side by side in columns, such as stats. One column on a phone.",
    place: "block",
    props: { columns: { kind: { oneOf: [2, 3, 4] }, required: true } },
    children: "blocks",
    most: 12,
  },
  divider: {
    about: "A line between two parts.",
    place: "block",
    props: {},
    children: "none",
  },
  heading: {
    about: "A heading inside a block.",
    place: "block",
    props: { text: { kind: "title", required: true } },
    children: "none",
  },
  text: {
    about: "Plain text.",
    place: "inline",
    props: {
      text: { kind: "body", required: true },
      tone: { kind: { oneOf: TONES } },
    },
    children: "none",
  },
  meta: {
    about: "Secondary text, such as an age, a place or an author.",
    place: "inline",
    props: { text: { kind: "title", required: true } },
    children: "none",
  },
  code: {
    about: "A code listing or a command.",
    place: "block",
    props: {
      text: { kind: "body", required: true },
      language: { kind: "word" },
    },
    children: "none",
  },
  link: {
    about: "A link out, such as an item's title.",
    place: "inline",
    props: {
      text: { kind: "title", required: true },
      url: { kind: "url", required: true },
    },
    children: "none",
  },
  badge: {
    about: "A status in a word or two.",
    place: "inline",
    props: {
      text: { kind: "word", required: true },
      tone: {
        kind: { oneOf: TONES },
        about:
          "good for done or passing, attention when the owner should look, bad for failing or urgent.",
      },
    },
    children: "none",
  },
  tag: {
    about: "A label, such as a ticket's.",
    place: "inline",
    props: { text: { kind: "word", required: true } },
    children: "none",
  },
  key: {
    about: 'An identifier, such as "AF-512" or "#214".',
    place: "inline",
    props: { text: { kind: "word", required: true } },
    children: "none",
  },
  people: {
    about: "Who it is assigned to or who wrote it, drawn as initials.",
    place: "inline",
    props: { names: { kind: "words", required: true } },
    children: "none",
  },
  date: {
    about: "A calendar date. A due date past today reads as overdue.",
    place: "inline",
    props: {
      value: { kind: "date", required: true },
      due: { kind: "flag", about: "It is a due date. Leave it out once done." },
    },
    children: "none",
  },
  progress: {
    about: "How far a checklist has got.",
    place: "inline",
    props: {
      done: { kind: "count", required: true },
      total: { kind: "count", required: true },
    },
    children: "none",
  },
  stat: {
    about: "A headline number.",
    place: "block",
    props: {
      label: { kind: "word", required: true },
      value: { kind: "word", required: true },
      tone: { kind: { oneOf: TONES } },
    },
    children: "none",
  },
  field: {
    about:
      "One labelled fact about an item, such as its status, assignee or due date.",
    place: "block",
    props: { label: { kind: "word", required: true } },
    children: "inline",
    most: 12,
  },
  checklist: {
    about: "A list of steps, in order.",
    place: "block",
    props: {},
    children: ["step"],
    most: 40,
  },
  step: {
    about: "One step of a checklist.",
    place: { within: "checklist" },
    props: {
      text: { kind: "title", required: true },
      done: { kind: "flag" },
    },
    children: "none",
  },
  table: {
    about: "Items compared across the same columns.",
    place: "block",
    props: { columns: { kind: "words", required: true } },
    children: ["table-row"],
    most: 40,
  },
  "table-row": {
    about:
      "One row of a table: one inline component or string per column, in order.",
    place: { within: "table" },
    props: {},
    children: "inline",
    most: 12,
  },
  timeline: {
    about:
      "Events of one or more days, in any order: it sorts them, merges one read from two calendars and marks overlaps and free time.",
    place: "block",
    props: {
      title: { kind: "title" },
      warning: {
        kind: "title",
        about: "A calendar that could not be read.",
      },
    },
    children: ["event"],
    most: 40,
  },
  event: {
    about: "One event of a timeline.",
    place: { within: "timeline" },
    props: {
      title: { kind: "title", required: true },
      start: { kind: "time", required: true },
      end: { kind: "time" },
      url: { kind: "url" },
      source: { kind: "word", about: "The calendar it came from." },
      link: { kind: "link", about: 'One more link, such as "Join".' },
    },
    children: "none",
  },
  board: {
    about:
      "A project's columns in the board's order, empty ones too, each holding its rows.",
    place: "block",
    props: { title: { kind: "title" }, url: { kind: "url" } },
    children: ["column"],
    most: 12,
  },
  column: {
    about: "One column of a board, such as a status.",
    place: { within: "board" },
    props: {
      title: { kind: "word", required: true },
      color: { kind: { oneOf: COLORS } },
      count: {
        kind: "count",
        about: "Every item in it, when it holds more than the rows given.",
      },
    },
    children: ["row"],
    most: 10,
  },
} as const satisfies Record<string, UiComponentSpec>;

export type UiType = keyof typeof UI_CATALOG;

type Catalog = typeof UI_CATALOG;

type ValueOf<K> = K extends "count"
  ? number
  : K extends "flag"
    ? boolean
    : K extends "words"
      ? string[]
      : K extends "link"
        ? UiLink
        : K extends "more"
          ? UiMore
          : K extends { oneOf: readonly (infer V)[] }
            ? V
            : string;

type Props<P> = {
  -readonly [
    K in keyof P as P[K] extends { required: true } ? K : never
  ]: P[K] extends { kind: infer Kind } ? ValueOf<Kind> : never;
} & {
  -readonly [
    K in keyof P as P[K] extends { required: true } ? never : K
  ]?: P[K] extends { kind: infer Kind } ? ValueOf<Kind> : never;
};

/**
 * A timeline's events laid out as the runtime reads them: sorted, one event
 * read from two calendars merged, overlaps badged and free time between
 * them, with the calendars they came from. Clients draw it as a day.
 */
export type UiSchedule = { sources: string[]; items: CardTimelineItem[] };

type NodeOf<T extends UiType> = { type: T } & Props<Catalog[T]["props"]> &
  (T extends "timeline"
    ? {
        /** Worked out by the runtime from the events; absent when they could not be read. */
        schedule?: UiSchedule;
      }
    : unknown) &
  (T extends "section"
    ? {
        /**
         * Opens what the section shows in the app it lives in, such as a T3
         * Code thread, from its title; its address may use that app's own
         * scheme. Only Raphie sets it, for work it follows: a bot's own
         * blocks never carry one.
         */
        open?: UiLink;
      }
    : unknown) &
  (Catalog[T]["children"] extends "none"
    ? unknown
    : {
        children: UiNode[];
        /** Children past the component's most, which were left out. */
        omitted?: number;
      });

/** One checked component of a UI block, with its checked children. */
export type UiNode = { [T in UiType]: NodeOf<T> }[UiType];

/** The node of one component type. */
export type UiNodeOf<T extends UiType> = Extract<UiNode, { type: T }>;

/**
 * A reply in order: markdown, and the UI blocks written between it. A block
 * that could not be read at all stays in the markdown as a code block.
 */
export type ReplyPart =
  { kind: "markdown"; text: string } | { kind: "ui"; nodes: UiNode[] };

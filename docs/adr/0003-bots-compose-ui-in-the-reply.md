# Bots compose UI in their reply, from a closed catalog of components

Status: accepted

Bots rarely use cards. The `show_card` tool asks for a separate call after the bot has read the data, with every item re-encoded into one of four fixed shapes, and the reply rules tell the bot to write lists and tables. A markdown list costs nothing, so the bot writes one. The four shapes also limit what a bot can show: a review summary with a table and a few stats, or a pull request next to its checks, fits none of them.

So cards go away. Instead, a bot composes **UI blocks** inside its reply: fenced `ui` blocks of JSON, each a tree of **components** from a closed catalog that Raphie defines. The runtime parses and validates each block, and the web workspace and the desktop app draw it. Markdown stays the base of every reply: a UI block is one part of it, not a replacement for it.

````md
Two things need you today: the 14:00 clashes with your 1:1, and AF-512's CI is red.

```ui
{"type": "section", "title": "Waiting on you", "children": [
  {"type": "row", "children": [
    {"type": "link", "text": "Fix token refresh", "url": "https://github.com/acme/api/pull/88"},
    {"type": "badge", "text": "CI failing", "tone": "bad"},
    {"type": "meta", "text": "3d"}
  ]}
]}
```
````

## Decisions

- **The syntax is JSON in a fenced `ui` block.** It carries nothing from any UI library, so the bot has no React or HTML habits to fall back on: no `className`, no `onClick`, no components it remembers from elsewhere. Bots already write fenced blocks for Mermaid, and JSON is the format they write most reliably.
- **The catalog lives in `@raphie/contracts`, as one definition (`UI_CATALOG`).** Each component has a `type`, its props, where it may stand and the children it accepts. The same definition produces the node types both clients render, the runtime's validation, and the catalog section of Raphie's instructions for every bot. Nothing is described twice, so the prompt cannot drift from what clients draw.
- **Props say what something means, never how it looks.** Tones, sizes and colours are enums that each client maps to its own theme in light and dark. A bot cannot set a colour, a size in pixels, a font or a style.
- **The runtime parses; clients only draw.** The runtime turns each block into a validated tree that is part of the message, in the contracts. Web and desktop render the same tree, so the two clients stay at parity, and the desktop app, which is native Rust, needs no parser of its own.
- **The owner never sees a broken block.** What a bot gets wrong is handled in three layers, cheapest first:
  1. **Mended without the bot.** Trailing commas, comments and a missing closing bracket at the end are fixed before the JSON is read.
  2. **Corrected by the bot, once, in the same turn.** When a block still cannot be read, or uses a component that is not in the catalog, is out of place or lacks a prop it needs, the runtime asks the bot for only the corrected blocks before the turn completes, and splices them into the reply. The owner sees the placeholder until then. It is one round per reply, never a loop; a prop left out is not worth one. The round runs as the turn it corrects, so its model calls count toward that turn.
  3. **Left out with a line saying so.** A block that is still unreadable is replaced by "Part of this reply couldn't be shown." A component that is still unknown is drawn as its text and children, and an unknown prop is dropped.

  Everything the bot wrote that was not drawn as written is recorded in the activity journal (`ui.invalid`), with whether a correction was asked for and what remained after it, so we can measure how often bots stray.

- **A UI block is drawn once it is complete.** While the reply streams, an unfinished block shows as a placeholder, never as half-parsed JSON.
- **Every component has a text form.** Telegram, Slack and Discord cannot draw UI blocks, so each node writes itself as markdown or plain text: a section becomes a heading and its rows a list.
- **The prose around a block says what matters, and never repeats it.** A block is the answer's detail; the sentences before it are the answer. Raphie's instructions say so next to the catalog, as `show_card`'s result does today.
- **A UI block takes no input.** It shows what the bot read, with links out, as cards did. Questions stay with `ask_owner` and approvals with the approval flow.
- **Raphie composes its own UI from the same components.** Linked work, which the runtime shows without the bot, becomes a tree of catalog components built in code. One renderer draws everything.
- **`show_card` and cards are removed** once the timeline and board components carry over their logic. The four card kinds become a timeline, a board, and compositions of primitives.

## The catalog

Components that show an item accept an optional `source` (the account or service it came from). Times are ISO 8601 with a UTC offset; dates are `YYYY-MM-DD`. URLs must be http or https and copied from a tool result.

**Layout**

| type      | props                                                                                               | children          |
| --------- | --------------------------------------------------------------------------------------------------- | ----------------- |
| `section` | `title?`, `url?`, `warning?` (what could not be read), `more?` (`{text, url?}`: what it leaves out) | any               |
| `stack`   | `gap?`: `tight` \| `normal`                                                                         | any               |
| `row`     | none. Its children sit on one line and wrap at narrow widths                                        | inline components |
| `grid`    | `columns`: 2 \| 3 \| 4. One column at mobile width                                                  | any               |
| `divider` | none                                                                                                | none              |

**Text**

| type      | props                                        | children |
| --------- | -------------------------------------------- | -------- |
| `heading` | `text`                                       | none     |
| `text`    | `text`, `tone?`                              | none     |
| `meta`    | `text`. Secondary, such as an age or a place | none     |
| `code`    | `text`, `language?`                          | none     |

**Data**

| type        | props                                                                                            | children                                |
| ----------- | ------------------------------------------------------------------------------------------------ | --------------------------------------- |
| `link`      | `text`, `url`                                                                                    | none                                    |
| `badge`     | `text`, `tone?`: `neutral` \| `good` \| `attention` \| `bad`                                     | none                                    |
| `tag`       | `text`                                                                                           | none                                    |
| `key`       | `text`. An identifier such as `AF-512` or `#214`                                                 | none                                    |
| `people`    | `names`: string[]. Drawn as initials                                                             | none                                    |
| `date`      | `value`, `due?`: boolean. Drawn in the owner's time zone; a due date past today reads as overdue | none                                    |
| `stat`      | `label`, `value`, `tone?`                                                                        | none                                    |
| `progress`  | `done`, `total`                                                                                  | none                                    |
| `checklist` | none                                                                                             | `step`                                  |
| `step`      | `text`, `done?`                                                                                  | none                                    |
| `table`     | `columns`: string[]                                                                              | `table-row`                             |
| `table-row` | none                                                                                             | one inline component or text per column |
| `field`     | `label`. A labelled fact about one item                                                          | inline components                       |

**Smart components**, which keep the logic `buildCard` has today:

| type       | props            | children                                                                                                                                           |
| ---------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `timeline` | `title?`         | `event` (`title`, `start`, `end?`, `url?`, `source?`, `link?`). Sorts events, merges one read from two calendars, and marks overlaps and free time |
| `board`    | `title?`, `url?` | `column` (`title`, `color?`, `count?`), each holding `row`s. Columns keep the order given, empty ones too                                          |

The runtime enforces the limits instead of the bot: each component holds at most its catalog's `most` children (40 rows or events in a section, timeline or table, 10 in a board column), a block at most 400 components nested 8 deep, and text is cut to its kind's length. Children past the limit are counted in their parent's `omitted`, which clients show as "and N more".

Images are not a component: a bot sends a file or image with `send_file`, which already shows it in the reply.

## Considered options

- **Keep `show_card` and strengthen the prompt** (remove the conflicting reply rule, remind the bot in MCP results). Rejected as the whole answer: a card still costs a separate tool call while a list costs nothing, so the bot still drifts. The reply rule is fixed anyway; see Consequences.
- **Build cards from tool results in code**, with one reader per service. Rejected: deterministic, but each service needs code that breaks when its results change, and the bot can still show only the shapes those readers make.
- **MDX or JSX tags in the reply.** Rejected: the syntax invites React habits, so the bot writes components and props that do not exist. Static-only parsing would keep it safe, but not on topic.
- **Markdown directives or Markdoc.** Rejected: safe, but bots write both less reliably than JSON, and an unknown directive is just as easy to invent.
- **A self-contained HTML page per answer**, drawn in a sandboxed frame with the app's theme variables, as T3 Code's `html_render` does. Rejected: it can show anything and nothing in it is invalid, but each page costs a separate call, a headless browser preview and thousands of tokens, the desktop app has no web view to draw it in, and channels would get at most a screenshot. Bespoke visuals are not what owners ask Raphie for; everyday answers are.
- **A tool with a strict, provider-enforced schema.** Rejected: it would make an invalid component impossible to write, but it brings back the separate call, bots write worse prose inside JSON strings, and strict schemas handle a large recursive union poorly. Validating and degrading gets close enough without those costs.

## Consequences

- `@raphie/contracts` gains the catalog and the UI node types, and a turn's `replyParts`. `SessionCard` and the observation's `cards` are removed; the timeline item types (`CardEvent`, `CardTimelineItem`) stay, since a timeline's `schedule` carries them.
- The runtime reads `ui` blocks when it serves a reply, not when it stores one: a turn keeps its answer as written, so older replies and catalog changes need no migration. When it serves a timeline, it lays the events out in the owner's time zone with the logic cards had, as the timeline's `schedule`. Channels get the text form when the reply is delivered.
- `show_card` is removed. The `Cards` store stays for what Raphie shows itself, such as linked work, and for cards bots showed before; both are converted into components when served and added to the turn's parts after the reply. A section Raphie makes can carry an `open` link to the app its work lives in, which a bot's blocks never accept.
- The web workspace draws the tree with shadcn components; the desktop app draws it in Rune. A timeline with a schedule is drawn by the day view cards had. Both ship in the same change.
- Raphie's instructions for every bot replace their **Cards** section with the generated catalog and its rules. Every reply style sends items read with a tool to a UI block rather than a markdown list or table.
- In `CONTEXT.md`, **Card** is replaced by **UI block** and **Component**.
- Whether bots use UI blocks when they should is measured, not assumed: a small set of owner prompts (today's calendar, open pull requests, one ticket, a question with no items) run against a real model on request, never in `validate`, since each run costs tokens.

## Open questions

- Whether a UI block should be able to show a chart. Left out until there is a reply that needs one.

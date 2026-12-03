import type { UiNode, UiNodeOf, UiTone } from "@raphie/contracts";
import { UI_CATALOG } from "@raphie/contracts/ui-blocks";
import { ArrowUpRight, Check } from "lucide-react";
import {
  type ComponentProps,
  type ComponentType,
  createElement,
  type ReactNode,
  useEffect,
  useState,
} from "react";
import type { Components, ExtraProps } from "react-markdown";

import { appHref, onTheWeb } from "../../../shared/browser/app-link";
import {
  fencedCode,
  HighlightedCode,
} from "../../../shared/syntax/highlighted-code";
import { Badge } from "../../../shared/ui/badge";
import { Button } from "../../../shared/ui/button";
import { ScrollArea } from "../../../shared/ui/scroll-area";
import { Separator } from "../../../shared/ui/separator";
import { Skeleton } from "../../../shared/ui/skeleton";
import { dueLabel, initials, localDate } from "../application/card-facts";
import { ShownCard } from "./shown-card";

type PreProps = ComponentProps<"pre"> & ExtraProps;

const TONES: Record<UiTone, string> = {
  neutral: "bg-muted text-muted-foreground",
  good: "bg-(--accent-soft) text-(--accent)",
  attention: "bg-(--attention-soft) text-(--attention)",
  bad: "bg-muted text-(--error)",
};

const clock = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});

/** A calendar date written YYYY-MM-DD, read the same in any zone. */
const dated = (date: string, options: Intl.DateTimeFormatOptions) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, {
    timeZone: "UTC",
    ...options,
  });

/** Opens in a new tab; the runtime only passes http and https addresses. */
function Out({
  href,
  className,
  children,
}: {
  href: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <a
      className={className}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
    >
      {children}
    </a>
  );
}

const Arrow = () => (
  <ArrowUpRight className="ui-block-arrow" size={12} aria-hidden="true" />
);

/** What a component left out past its most. */
function Omitted({ count }: { count?: number }) {
  return count ? <p className="ui-block-omitted">and {count} more</p> : null;
}

/** An inline component: drawn on a line with others, in a row, field or cell. */
function Inline({ node, today }: { node: UiNode; today: string }) {
  switch (node.type) {
    case "text":
      return (
        <span className="ui-block-text" data-tone={node.tone}>
          {node.text}
        </span>
      );
    case "meta":
      return <span className="ui-block-meta">{node.text}</span>;
    case "link":
      return (
        <Out className="ui-block-link" href={node.url}>
          {node.text}
        </Out>
      );
    case "badge":
      return (
        <Badge variant="secondary" className={TONES[node.tone ?? "neutral"]}>
          {node.text}
        </Badge>
      );
    case "tag":
      return <span className="ui-block-tag">{node.text}</span>;
    case "key":
      return <span className="ui-block-key">{node.text}</span>;
    case "people":
      return (
        <span
          className="ui-block-people"
          role="img"
          aria-label={node.names.join(", ")}
          title={node.names.join(", ")}
        >
          {node.names.map((name) => (
            <span key={name} className="ui-block-avatar" aria-hidden="true">
              {initials(name)}
            </span>
          ))}
        </span>
      );
    case "date": {
      if (!node.due)
        return (
          <time className="ui-block-meta" dateTime={node.value}>
            {dated(node.value, { day: "numeric", month: "short" })}
          </time>
        );
      const due = dueLabel(node.value, today);
      return due.soon ? (
        <Badge variant="secondary" className={TONES[due.tone]}>
          {due.label}
        </Badge>
      ) : (
        <span className="ui-block-meta">{due.label}</span>
      );
    }
    case "progress":
      return (
        <span
          className="ui-block-progress"
          role="img"
          aria-label={`${node.done} of ${node.total} done`}
        >
          <span className="ui-block-progress-track" aria-hidden="true">
            <span
              className="ui-block-progress-fill"
              style={{
                width: `${node.total ? Math.min(100, (node.done / node.total) * 100) : 0}%`,
              }}
            />
          </span>
          <span aria-hidden="true">
            {node.done}/{node.total}
          </span>
        </span>
      );
    default:
      return <Block node={node} today={today} />;
  }
}

function Inlines({ nodes, today }: { nodes: UiNode[]; today: string }) {
  return nodes.map((node, n) => <Inline key={n} node={node} today={today} />);
}

/** One item on one line: its link leads, the small parts wrap after it. */
function Row({ node, today }: { node: UiNodeOf<"row">; today: string }) {
  return (
    <div className="ui-block-row">
      <Inlines nodes={node.children} today={today} />
      {node.source && <span className="ui-block-meta">{node.source}</span>}
    </div>
  );
}

/**
 * A section's title, linked to its page, or to the app what it shows lives
 * in: linked work opens in its own app, handed to the system, and a web app
 * in a tab. Only Raphie sets such an app link.
 */
function Titled({
  title,
  url,
  open,
}: {
  title: string;
  url?: string;
  open?: { text: string; url: string };
}) {
  if (url)
    return (
      <Out className="ui-block-out" href={url}>
        {title}
        <Arrow />
      </Out>
    );
  const opens = appHref(open?.url);
  if (!opens) return title;
  return (
    <a
      className="ui-block-out"
      href={opens}
      title={open?.text}
      {...(onTheWeb(opens)
        ? { target: "_blank", rel: "noopener noreferrer" }
        : {})}
    >
      {title}
      <Arrow />
    </a>
  );
}

function Section({
  node,
  today,
}: {
  node: UiNodeOf<"section">;
  today: string;
}) {
  return (
    <section className="ui-block-section" aria-label={node.title}>
      {(node.title || node.source) && (
        <header className="ui-block-head">
          {node.title && (
            <h3 className="ui-block-heading">
              <Titled title={node.title} url={node.url} open={node.open} />
            </h3>
          )}
          {node.source && <p className="ui-block-about">{node.source}</p>}
        </header>
      )}
      {node.warning && (
        <p className="ui-block-warning" role="note">
          {node.warning}
        </p>
      )}
      <Children nodes={node.children} today={today} />
      <Omitted count={node.omitted} />
      {node.more &&
        (node.more.url ? (
          <Out className="ui-block-more ui-block-out" href={node.more.url}>
            {node.more.text}
            <Arrow />
          </Out>
        ) : (
          <p className="ui-block-more">{node.more.text}</p>
        ))}
    </section>
  );
}

function Table({ node, today }: { node: UiNodeOf<"table">; today: string }) {
  return (
    <div className="ui-block-table">
      <ScrollArea orientation="horizontal" viewportLabel="Table">
        <table className="ui-block-table-grid">
          <thead>
            <tr>
              {node.columns.map((column, n) => (
                <th key={n} scope="col" className="ui-block-th">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {node.children.map((row, r) => (
              <tr key={r}>
                {node.columns.map((_, c) => {
                  const cell =
                    row.type === "table-row" ? row.children[c] : undefined;
                  return (
                    <td key={c} className="ui-block-td">
                      {cell && <Inline node={cell} today={today} />}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollArea>
      <Omitted count={node.omitted} />
    </div>
  );
}

/** An event's start over its end, in this device's zone, or "All day". */
function When({ event }: { event: UiNodeOf<"event"> }) {
  if (event.start.length === 10)
    return <span className="ui-block-when">All day</span>;
  const end = event.end ? Date.parse(event.end) : Number.NaN;
  return (
    <span className="ui-block-when">
      <time dateTime={event.start}>
        {clock.format(Date.parse(event.start))}
      </time>
      {!Number.isNaN(end) && (
        <time className="ui-block-when-end" dateTime={event.end}>
          {clock.format(end)}
        </time>
      )}
    </span>
  );
}

/** The calendar day an event falls on here, for grouping a timeline. */
const dayOf = (event: UiNodeOf<"event">) =>
  event.start.length === 10 ? event.start : localDate(Date.parse(event.start));

function Timeline({
  node,
  today,
}: {
  node: UiNodeOf<"timeline">;
  today: string;
}) {
  const events = node.children
    .filter((each): each is UiNodeOf<"event"> => each.type === "event")
    .toSorted((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const days = Map.groupBy(events, dayOf);
  return (
    <section className="ui-block-section" aria-label={node.title ?? "Events"}>
      {node.title && (
        <header className="ui-block-head">
          <h3 className="ui-block-heading">{node.title}</h3>
        </header>
      )}
      {node.warning && (
        <p className="ui-block-warning" role="note">
          {node.warning}
        </p>
      )}
      {[...days].map(([day, list]) => (
        <div key={day}>
          {(days.size > 1 || !node.title) && (
            <h4 className="ui-block-group">
              {day === today
                ? "Today"
                : dated(day, {
                    weekday: "long",
                    day: "numeric",
                    month: "long",
                  })}
            </h4>
          )}
          <ul className="ui-block-events">
            {list.map((event, n) => (
              <li key={n} className="ui-block-event">
                <When event={event} />
                <span className="ui-block-main">
                  {event.url ? (
                    <Out className="ui-block-link" href={event.url}>
                      {event.title}
                    </Out>
                  ) : (
                    <span>{event.title}</span>
                  )}
                  {event.source && (
                    <span className="ui-block-meta">{event.source}</span>
                  )}
                </span>
                {event.link && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="ui-block-second h-8 px-3 text-xs"
                    nativeButton={false}
                    render={
                      <a
                        href={event.link.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      />
                    }
                  >
                    {event.link.text}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
      <Omitted count={node.omitted} />
    </section>
  );
}

function Board({ node, today }: { node: UiNodeOf<"board">; today: string }) {
  const columns = node.children.filter(
    (each): each is UiNodeOf<"column"> => each.type === "column",
  );
  return (
    <section className="ui-block-section" aria-label={node.title ?? "Board"}>
      {node.title && (
        <header className="ui-block-head">
          <h3 className="ui-block-heading">
            {node.url ? (
              <Out className="ui-block-out" href={node.url}>
                {node.title}
                <Arrow />
              </Out>
            ) : (
              node.title
            )}
          </h3>
        </header>
      )}
      {columns.length > 1 && (
        <>
          {/* The board at a glance: each column as wide as its share. */}
          <div className="ui-block-spread" aria-hidden="true">
            {columns.map((column, n) => {
              const count =
                column.count ?? column.children.length + (column.omitted ?? 0);
              return count > 0 ? (
                <span
                  key={n}
                  className="ui-block-spread-part"
                  data-color={column.color ?? "gray"}
                  style={{ flexGrow: count }}
                />
              ) : null;
            })}
          </div>
          <ul className="ui-block-legend" aria-label="Columns">
            {columns.map((column, n) => (
              <li key={n} className="ui-block-legend-item">
                <span
                  className="ui-block-dot"
                  data-color={column.color ?? "gray"}
                  aria-hidden="true"
                />
                {column.title}
                <strong className="ui-block-legend-count">
                  {column.count ??
                    column.children.length + (column.omitted ?? 0)}
                </strong>
              </li>
            ))}
          </ul>
        </>
      )}
      {columns.map((column, n) => {
        const count =
          column.count ?? column.children.length + (column.omitted ?? 0);
        return (
          <section key={n} aria-label={column.title}>
            <h4 className="ui-block-group">
              <span className="ui-block-column-title">
                <span
                  className="ui-block-dot"
                  data-color={column.color ?? "gray"}
                  aria-hidden="true"
                />
                {column.title}
              </span>
              <span>{count}</span>
            </h4>
            <Children nodes={column.children} today={today} />
            {count > column.children.length && (
              <p className="ui-block-omitted">
                {count - column.children.length} more in {column.title}
              </p>
            )}
          </section>
        );
      })}
      <Omitted count={node.omitted} />
    </section>
  );
}

/** A block component: one that takes the width of its parent. */
function Block({ node, today }: { node: UiNode; today: string }) {
  switch (node.type) {
    case "section":
      return <Section node={node} today={today} />;
    case "stack":
      return (
        <div className="ui-block-stack" data-gap={node.gap ?? "normal"}>
          <Children nodes={node.children} today={today} />
          <Omitted count={node.omitted} />
        </div>
      );
    case "row":
      return <Row node={node} today={today} />;
    case "grid":
      return (
        <div className="ui-block-grid" data-columns={node.columns}>
          <Children nodes={node.children} today={today} />
        </div>
      );
    case "divider":
      return <Separator className="ui-block-divider" />;
    case "heading":
      return <h4 className="ui-block-subheading">{node.text}</h4>;
    case "code":
      return (
        // Code takes the reply's own code style.
        <div className="ui-block-code markdown">
          <HighlightedCode code={node.text} language={node.language ?? ""} />
        </div>
      );
    case "stat":
      return (
        <div className="ui-block-stat">
          <span className="ui-block-stat-value" data-tone={node.tone}>
            {node.value}
          </span>
          <span className="ui-block-stat-label">{node.label}</span>
        </div>
      );
    case "field":
      return (
        <div className="ui-block-field">
          <span className="ui-block-field-label">{node.label}</span>
          <span className="ui-block-field-value">
            <Inlines nodes={node.children} today={today} />
          </span>
        </div>
      );
    case "checklist":
      return (
        <ul className="ui-block-steps">
          {node.children.map((step, n) =>
            step.type === "step" ? (
              <li
                key={n}
                className="ui-block-step"
                data-done={step.done || undefined}
              >
                <span className="ui-block-check" aria-hidden="true">
                  {step.done && <Check size={10} strokeWidth={3} />}
                </span>
                <span className="sr-only">
                  {step.done ? "Done: " : "To do: "}
                </span>
                <span className="ui-block-step-label">{step.text}</span>
              </li>
            ) : null,
          )}
          {node.omitted ? (
            <li className="ui-block-omitted">and {node.omitted} more</li>
          ) : null}
        </ul>
      );
    case "table":
      return <Table node={node} today={today} />;
    case "timeline":
      return <Timeline node={node} today={today} />;
    case "board":
      return <Board node={node} today={today} />;
    default:
      // An inline component standing alone takes a line of its own; one
      // that only stands inside its parent is drawn there.
      return UI_CATALOG[node.type].place === "inline" ? (
        <p className="ui-block-line">
          <Inline node={node} today={today} />
        </p>
      ) : null;
  }
}

function Children({ nodes, today }: { nodes: UiNode[]; today: string }) {
  return nodes.map((node, n) => <Block key={n} node={node} today={today} />);
}

/**
 * A UI block the bot composed in its reply, drawn from the components the
 * runtime checked against Raphie's catalog. Read-only, with links out, and
 * laid out for a phone at every width.
 */
export function UiBlock({
  nodes,
  at,
}: {
  nodes: UiNode[];
  /** When the reply was said: what a schedule is read as of. */
  at: number;
}) {
  const [today, setToday] = useState(() => localDate(Date.now()));
  useEffect(() => {
    // A due date turns over at midnight.
    const timer = setInterval(() => setToday(localDate(Date.now())), 60_000);
    return () => clearInterval(timer);
  }, []);
  // A timeline the runtime laid out is drawn as a day, in its own frame, as
  // the card it replaces was; the components around it share one frame.
  const runs: (UiNode[] | UiNodeOf<"timeline">)[] = [];
  for (const node of nodes) {
    if (node.type === "timeline" && node.schedule) runs.push(node);
    else if (Array.isArray(runs.at(-1))) (runs.at(-1) as UiNode[]).push(node);
    else runs.push([node]);
  }
  return runs.map((run, n) =>
    Array.isArray(run) ? (
      <div key={n} className="ui-block">
        <Children nodes={run} today={today} />
      </div>
    ) : (
      <ShownCard
        key={n}
        shown={{
          id: `timeline-${n}`,
          conversationId: "",
          turnId: "",
          createdAt: at,
          card: {
            type: "timeline",
            title: run.title ?? "Events",
            ...(run.warning ? { warning: run.warning } : {}),
            sources: run.schedule!.sources,
            items: run.schedule!.items,
          },
        }}
      />
    ),
  );
}

/** Where a UI block is still being written: drawn once it is complete. */
export function UiBlockPending() {
  return (
    <div className="ui-block ui-block-pending" role="status">
      <span className="sr-only">Preparing a block…</span>
      <Skeleton className="h-4 w-2/5" />
      <Skeleton className="h-3 w-4/5" />
      <Skeleton className="h-3 w-3/5" />
    </div>
  );
}

/**
 * `components` for a bot's words while it writes them: a UI block shows as a
 * placeholder until the reply is complete and the runtime has read it.
 */
export function pendingUi(components: Components = {}): Components {
  const Pre = components.pre as ComponentType<PreProps> | undefined;
  return {
    ...components,
    pre: (props) =>
      fencedCode(props.children)?.language === "ui" ? (
        <UiBlockPending />
      ) : Pre ? (
        createElement(Pre, props)
      ) : (
        <pre>{props.children}</pre>
      ),
  };
}

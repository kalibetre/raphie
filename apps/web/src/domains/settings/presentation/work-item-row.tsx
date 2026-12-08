import type { ScheduledJob, WorkItem, WorkLink } from "@raphie/contracts";
import { ChevronDown, ChevronUp, ExternalLink, GitBranch } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { Button } from "../../../shared/ui/button";
import { botLabel } from "../../conversations/application/handoffs";
import { markdownComponents } from "../../conversations/presentation/markdown-components";
import type { WorkChange } from "../application/work-draft";
import {
  ago,
  linkedHref,
  linkedState,
  workSource,
  workSummary,
} from "../application/work-list";

const statusLabel: Record<WorkItem["status"], string> = {
  active: "Active",
  waiting: "Waiting",
  deferred: "Deferred",
  done: "Done",
  dropped: "Dropped",
};

const outcomeLabel = {
  completed: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
} as const;

const when = (at: number) =>
  new Date(at).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

/** A time of day when `at` is today, else its month and day. */
function soon(at: number, now: number) {
  const date = new Date(at);
  return date.toDateString() === new Date(now).toDateString()
    ? date.toLocaleTimeString(undefined, { timeStyle: "short" })
    : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Where an item is drawn on the Work page, so a link can bring it into view. */
export const workItemAnchor = (id: string) => `work-item-${id}`;

/** What one item can have done to it from the page. */
export type WorkRowActions = {
  onEdit: () => void;
  onChange: (change: WorkChange) => void;
  /** Stops its running background work. */
  onCancel: () => void;
  /** Runs its scheduled job now. */
  onRunJob: (jobId: string) => void;
  /** Opens Scheduled jobs, where a job's item is changed. */
  onEditJob: () => void;
};

/**
 * One work item as a line in the list: its title, where it came from, and
 * one line on where it stands. Open, it shows its actions in a header that
 * stays in view, then its facts, latest result, and prompt or notes.
 */
export function WorkItemRow({
  item,
  bot,
  job,
  open,
  now,
  pending,
  onToggle,
  ...actions
}: {
  item: WorkItem;
  /** The bot's name, for who opened or closed it. */
  bot: string;
  /** Its scheduled job, when it follows one. */
  job?: ScheduledJob;
  open: boolean;
  now: number;
  pending: boolean;
  onToggle: () => void;
} & WorkRowActions) {
  const summary = workSummary(item);
  const closed = item.status === "done" || item.status === "dropped";
  // Opening or closing swaps the control that was pressed for another, so
  // keyboard focus follows to it rather than falling back to the page.
  const article = useRef<HTMLElement>(null);
  const toggled = useRef(false);
  useEffect(() => {
    if (!toggled.current) return;
    toggled.current = false;
    if (document.activeElement && document.activeElement !== document.body)
      return;
    article.current
      ?.querySelector<HTMLElement>(open ? ".work-row-close" : ".work-row-line")
      ?.focus();
  }, [open]);
  const toggle = () => {
    toggled.current = true;
    onToggle();
  };
  const stamp = item.run
    ? "Working"
    : closed && item.closed
      ? ago(item.closed.at, now)
      : item.reminderAt !== undefined
        ? `Reminder ${soon(item.reminderAt, now)}`
        : item.nextAt !== undefined
          ? `Next ${soon(item.nextAt, now)}`
          : ago(item.updatedAt, now);
  return (
    <article
      ref={article}
      className="work-row"
      id={workItemAnchor(item.id)}
      aria-label={item.title}
      data-open={open || undefined}
      data-status={item.run ? "working" : item.status}
    >
      {open ? (
        <OpenItem
          item={item}
          bot={bot}
          job={job}
          pending={pending}
          onToggle={toggle}
          {...actions}
        />
      ) : (
        <button
          type="button"
          className="work-row-line"
          aria-expanded={false}
          onClick={toggle}
        >
          <span className="work-row-dot" aria-hidden="true" />
          <span className="work-row-title">
            <Source item={item} />
            {item.title}
          </span>
          <span className="work-row-when">{stamp}</span>
          {(summary.waiting || summary.said) && (
            <span className="work-row-summary">
              {summary.waiting && (
                <span className="work-row-waiting">
                  Waiting on {summary.waiting}
                </span>
              )}
              {summary.waiting && summary.said && " · "}
              {summary.said}
            </span>
          )}
        </button>
      )}
    </article>
  );
}

/**
 * The tag before a title for an item that came from a job or another bot,
 * or whose work runs in another app.
 */
function Source({ item }: { item: WorkItem }) {
  const origin = item.origin;
  if (!origin)
    return item.link ? (
      <span className="work-row-source" data-source="linked">
        {item.link.app}
      </span>
    ) : null;
  return (
    <span className="work-row-source" data-source={workSource(item)}>
      {origin.kind === "job"
        ? "Job"
        : origin.kind === "handoff-sent"
          ? `To ${botLabel(origin.bot)}`
          : `From ${botLabel(origin.bot)}`}
    </span>
  );
}

function OpenItem({
  item,
  bot,
  job,
  pending,
  onToggle,
  onEdit,
  onChange,
  onCancel,
  onRunJob,
  onEditJob,
}: {
  item: WorkItem;
  bot: string;
  job?: ScheduledJob;
  pending: boolean;
  onToggle: () => void;
} & WorkRowActions) {
  const by = (actor: "bot" | "owner") => (actor === "bot" ? bot : "you");
  const closed = item.status === "done" || item.status === "dropped";
  const running = !!item.run;
  // A scheduled job's item follows the job; it is changed there.
  const fromJob = item.origin?.kind === "job" ? item.origin.jobId : undefined;
  // A handoff's item reopens with its next request, not by hand.
  const handoff = workSource(item) === "handoff";
  const hasActions = running || !!fromJob || !closed || (closed && !handoff);
  const facts = [
    item.status === "waiting" && item.waitingOn
      ? {
          key: "waiting",
          text: `Waiting on ${item.waitingOn}`,
          tone: "attention",
        }
      : // A closed item's status is in who closed it, below.
        !closed && {
          key: "status",
          text: running ? "Working" : statusLabel[item.status],
        },
    item.reminderAt !== undefined && {
      key: "reminder",
      text: `Reminder ${when(item.reminderAt)}`,
    },
    item.nextAt !== undefined && {
      key: "next",
      text: `Next run ${when(item.nextAt)}`,
    },
    item.result?.outcome && {
      key: "last",
      text: `Last run ${outcomeLabel[item.result.outcome]}`,
      tone: item.result.outcome === "failed" ? "error" : undefined,
    },
    item.origin?.kind === "handoff-sent" && {
      key: "handoff",
      text: `Handed to ${botLabel(item.origin.bot)} · its result comes back to the chat`,
    },
    item.origin?.kind === "handoff-received" && {
      key: "handoff",
      text: `A task from ${botLabel(item.origin.bot)} · the result goes back to it`,
    },
    {
      key: "opened",
      text: `Opened by ${by(item.opened.by)}, ${when(item.opened.at)}`,
    },
    item.closed && {
      key: "closed",
      text: `${statusLabel[item.status]} by ${by(item.closed.by)}, ${when(item.closed.at)}`,
    },
    { key: "id", text: item.id },
  ].filter((fact) => !!fact);
  return (
    <>
      <header className="work-row-head">
        <div className="work-row-head-title">
          <span className="work-row-dot" aria-hidden="true" />
          <h3 className="work-row-heading">
            <Source item={item} />
            {item.title}
          </h3>
          <Button
            variant="ghost"
            size="icon-sm"
            className="work-row-close"
            aria-label={`Close ${item.title}`}
            aria-expanded
            onClick={onToggle}
          >
            <ChevronUp size={15} aria-hidden="true" />
          </Button>
        </div>
        {hasActions && (
          <div className="automation-actions">
            {running && (
              <Button
                variant="outline"
                size="sm"
                disabled={pending}
                onClick={onCancel}
              >
                Stop run
              </Button>
            )}
            {fromJob ? (
              <>
                {!running && job && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={pending}
                    onClick={() => onRunJob(fromJob)}
                  >
                    Run now
                  </Button>
                )}
                <Button variant="ghost" size="sm" onClick={onEditJob}>
                  Edit job
                </Button>
              </>
            ) : !closed ? (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pending}
                  onClick={() => onChange({ status: "done" })}
                >
                  Mark done
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={pending}
                  onClick={onEdit}
                >
                  Edit
                </Button>
                {!handoff && !running && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={pending}
                    onClick={() =>
                      onChange({
                        status:
                          item.status === "deferred" ? "active" : "deferred",
                      })
                    }
                  >
                    {item.status === "deferred" ? "Make active" : "Defer"}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={pending}
                  onClick={() => onChange({ status: "dropped" })}
                >
                  Drop
                </Button>
              </>
            ) : handoff ? null : (
              <Button
                variant="ghost"
                size="sm"
                disabled={pending}
                onClick={() => onChange({ status: "active" })}
              >
                Reopen
              </Button>
            )}
          </div>
        )}
      </header>
      <div className="work-row-body">
        <ul className="work-row-facts" aria-label="Details">
          {facts.map((fact) => (
            <li
              key={fact.key}
              className="work-row-fact"
              data-tone={"tone" in fact ? fact.tone : undefined}
            >
              {fact.text}
            </li>
          ))}
        </ul>
        {item.link && <LinkedWork link={item.link} />}
        {item.result && (
          <section className="work-row-result" aria-label="Latest result">
            <p className="work-row-label">
              Latest result · {when(item.result.at)}
            </p>
            <p className="work-row-result-text">{item.result.text}</p>
          </section>
        )}
        {/* A job's item keeps (part of) the job's prompt as its notes: it
            shows the job's whole prompt once the jobs are in, else those. */}
        {fromJob
          ? (job?.prompt || item.notes) && (
              <LongText label="Prompt" text={job?.prompt || item.notes} />
            )
          : item.notes && <LongText label="Notes" text={item.notes} />}
      </div>
    </>
  );
}

/**
 * A prompt or notes as formatted text, held to a few lines with a fade when
 * it runs longer than that once drawn.
 */
function LongText({ label, text }: { label: string; text: string }) {
  const [all, setAll] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element || all) return;
    const measure = () =>
      setOverflows(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, all]);
  return (
    <section className="work-row-text" aria-label={label}>
      <p className="work-row-label">{label}</p>
      <div
        ref={box}
        className="work-row-markdown markdown"
        data-clamped={!all || undefined}
        data-overflows={overflows || undefined}
      >
        <ReactMarkdown
          components={markdownComponents}
          remarkPlugins={[remarkGfm]}
        >
          {text}
        </ReactMarkdown>
      </div>
      {overflows && (
        <Button
          variant="ghost"
          size="sm"
          className="work-row-more"
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? (
            <>
              <ChevronUp size={14} aria-hidden="true" /> Show less
            </>
          ) : (
            <>
              <ChevronDown size={14} aria-hidden="true" /> Show all
              {` ${label.toLowerCase()}`}
            </>
          )}
        </Button>
      )}
    </section>
  );
}

/** Where the item's work runs in another app: its state, branch, pull requests and a way there. */
function LinkedWork({ link }: { link: WorkLink }) {
  const state = linkedState(link);
  const href = linkedHref(link.url);
  return (
    <section className="work-row-linked" aria-label={`In ${link.app}`}>
      <p className="work-row-label">In {link.app}</p>
      <div className="work-row-linked-head">
        <span className="work-row-linked-title">{link.title}</span>
        {state && (
          <span
            className="work-row-linked-state"
            data-tone={
              link.needsOwner
                ? "attention"
                : link.state === "failed"
                  ? "error"
                  : undefined
            }
          >
            {state}
          </span>
        )}
      </div>
      {link.branch && (
        <p className="work-row-linked-branch">
          <GitBranch aria-hidden="true" />
          <code>{link.branch}</code>
        </p>
      )}
      {!!link.pullRequests?.length && (
        <ul className="work-row-linked-pulls" aria-label="Pull requests">
          {link.pullRequests.map((pull) => (
            <li key={pull.url}>
              <a href={pull.url} target="_blank" rel="noreferrer">
                {pull.label}
              </a>
              {pull.state && (
                <span className="work-row-linked-pull-state">{pull.state}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {href && (
        <a className="work-row-linked-open" href={href}>
          Open in {link.app}
          <ExternalLink aria-hidden="true" />
        </a>
      )}
    </section>
  );
}

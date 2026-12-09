import { Activity as ActivityIcon, Download, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { ActivityEvent } from "../../../infrastructure/http/api-client";
import { Button } from "../../../shared/ui/button";
import { CodeBlock } from "../../../shared/ui/code-block";
import { ScrollArea } from "../../../shared/ui/scroll-area";

export function Activity({
  events,
  focus,
  onShowAll,
}: {
  events: ActivityEvent[];
  /** One run's events, from a reply's link, and the step to open in it. */
  focus?: { run: string; step?: string };
  onShowAll?: () => void;
}) {
  const [filter, setFilter] = useState("");
  const focused = useRef<HTMLDetailsElement>(null);
  const shown = useRef(false);
  // Bring the step the link named into view once, when it first loads.
  useEffect(() => {
    if (shown.current || !focused.current) return;
    shown.current = true;
    focused.current.scrollIntoView({ block: "center" });
  });
  const visible = events
    .filter((e) =>
      `${e.summary} ${e.type} ${e.runId ?? ""}`
        .toLowerCase()
        .includes(filter.toLowerCase()),
    )
    .toReversed();
  const named = (event: ActivityEvent) =>
    !!focus?.step && event.operationId === focus.step;
  // The named step's failure if it had one, else its latest event.
  const target = (
    visible.find((e) => named(e) && isFailure(e)) ?? visible.find(named)
  )?.id;

  function download() {
    const url = URL.createObjectURL(
      new Blob(
        [
          JSON.stringify(
            { exportedAt: new Date().toISOString(), events },
            null,
            2,
          ),
        ],
        { type: "application/json" },
      ),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = `raphie-activity-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section className="activity-panel" aria-label="Activity journal">
      <div className="panel-heading">
        <div>
          <h2>{focus ? "One reply’s events" : "Recent events"}</h2>
          <p>
            {focus
              ? "Newest first, everything the bot did for that reply."
              : "Newest first, across this bot’s conversations."}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Export activity"
          onClick={download}
        >
          <Download size={16} />
        </Button>
      </div>
      {focus && onShowAll && (
        <div className="activity-focus">
          <span>Showing one reply</span>
          <Button variant="ghost" size="xs" onClick={onShowAll}>
            <X />
            Show all activity
          </Button>
        </div>
      )}
      <label className="search-field">
        <Search size={14} />
        <input
          aria-label="Filter activity"
          placeholder="Filter events…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
      </label>
      <div className="journal-meta">
        <span>{visible.length} events</span>
        <span>{Intl.DateTimeFormat().resolvedOptions().timeZone}</span>
      </div>
      <ScrollArea className="activity-scroll" viewportLabel="Activity events">
        <div className="activity-list">
          {visible.length === 0 ? (
            <div className="activity-empty">
              <ActivityIcon size={22} />
              <p>
                {filter
                  ? "No matching events."
                  : "Activity will appear here when you start a conversation."}
              </p>
            </div>
          ) : (
            visible.map((event) => (
              <details
                className={`event ${named(event) ? "event-focus" : ""}`}
                key={event.id}
                open={event.id === target || undefined}
                ref={event.id === target ? focused : undefined}
              >
                <summary>
                  <span
                    className={`event-dot ${isFailure(event) ? "event-error" : ""}`}
                  />
                  <span className="event-main">
                    <span>{event.summary}</span>
                    <time
                      dateTime={new Date(event.at).toISOString()}
                      title={new Date(event.at).toISOString()}
                    >
                      {new Date(event.at).toLocaleTimeString(undefined, {
                        hour: "2-digit",
                        minute: "2-digit",
                        second: "2-digit",
                        hour12: false,
                        fractionalSecondDigits: 3,
                      })}
                    </time>
                  </span>
                </summary>
                <div className="event-detail">
                  <dl>
                    <dt>Event</dt>
                    <dd>{event.type}</dd>
                    <dt>UTC</dt>
                    <dd>{new Date(event.at).toISOString()}</dd>
                    <dt>Run</dt>
                    <dd>{event.runId ?? "—"}</dd>
                    <dt>Attempt</dt>
                    <dd>{event.attemptId}</dd>
                    <dt>Operation</dt>
                    <dd>{event.operationId ?? "—"}</dd>
                    <dt>Plugin</dt>
                    <dd>{event.pluginId ?? "—"}</dd>
                  </dl>
                  <CodeBlock copy={details(event.detailsJson)}>
                    {details(event.detailsJson)}
                  </CodeBlock>
                </div>
              </details>
            ))
          )}
        </div>
      </ScrollArea>
    </section>
  );
}

function isFailure(event: ActivityEvent) {
  return event.type.includes("failed") || event.type.includes("uncertain");
}

/** An event's details, laid out for reading. */
function details(json: string) {
  return JSON.stringify(JSON.parse(json), null, 2);
}

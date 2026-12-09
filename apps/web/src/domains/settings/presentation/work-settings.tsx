import type { ScheduledJob, WorkItem } from "@raphie/contracts";
import { ChevronDown, ChevronRight, Plus, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "../../../shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../../shared/ui/dialog";
import { Input } from "../../../shared/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../../shared/ui/select";
import { Textarea } from "../../../shared/ui/textarea";
import {
  changed,
  type Draft,
  reminderInput,
  type WorkChange,
} from "../application/work-draft";
import {
  groupOpen,
  matchesWork,
  type WorkSource,
  workSource,
} from "../application/work-list";
import { useBotAutomation } from "../infrastructure/use-bot-automation";
import {
  useWorkCancel,
  useWorkChange,
  useWorkItems,
} from "../infrastructure/use-work-items";
import { SettingsStatus } from "./settings-status";
import { workItemAnchor, WorkItemRow } from "./work-item-row";

/** How many closed items show before "Show more". */
const CLOSED_PAGE = 20;

const sources: { key: WorkSource | "all"; label: string }[] = [
  { key: "all", label: "All" },
  { key: "chat", label: "From chat" },
  { key: "job", label: "Jobs" },
  { key: "handoff", label: "Handoffs" },
];

/**
 * A bot's work items as a list to triage: searched and filtered by where
 * they came from, grouped by where they stand, one open at a time. `focus`
 * is an item a link asked for: once it is drawn, it is opened, brought into
 * view and marked for a moment.
 */
export function WorkSettings({
  bot,
  focus,
  onJobs,
}: {
  bot: string;
  focus?: string;
  /** Opens Scheduled jobs, where a job's item is changed. */
  onJobs: () => void;
}) {
  const open = useWorkItems(false);
  const closed = useWorkItems(true);
  const jobs = useBotAutomation<ScheduledJob>("jobs");
  const [query, setQuery] = useState("");
  const [source, setSource] = useState<WorkSource | "all">("all");
  const [openId, setOpenId] = useState<string>();
  const [showParked, setShowParked] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  const [closedShown, setClosedShown] = useState(CLOSED_PAGE);
  // Relative times ("5m") move on with the lists' own refreshes.
  const now = Date.now();
  // A link opens its item once, not again with each refresh of the lists.
  const shownFocus = useRef<string>(undefined);
  const [scrollTo, setScrollTo] = useState<string>();
  const openList = open.data?.items;
  const closedList = closed.data?.items;
  useEffect(() => {
    if (!focus || !openList || !closedList) return;
    if (shownFocus.current === focus) return;
    const item = [...openList, ...closedList].find((i) => i.id === focus);
    if (!item) return;
    shownFocus.current = focus;
    setQuery("");
    setSource("all");
    setOpenId(focus);
    if (item.status === "deferred") setShowParked(true);
    if (item.status === "done" || item.status === "dropped") {
      setShowClosed(true);
      const at = closedList.indexOf(item);
      setClosedShown((shown) => Math.max(shown, at + 1));
    }
    setScrollTo(focus);
  }, [focus, openList, closedList]);
  // Once its row is drawn open, bring it into view and mark it.
  useEffect(() => {
    if (!scrollTo) return;
    let timer = 0;
    const frame = window.requestAnimationFrame(() => {
      const target = document.getElementById(workItemAnchor(scrollTo));
      if (!target) return;
      target.scrollIntoView({ block: "start" });
      target.dataset.focused = "true";
      timer = window.setTimeout(() => delete target.dataset.focused, 1600);
    });
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      const target = document.getElementById(workItemAnchor(scrollTo));
      if (target) delete target.dataset.focused;
    };
  }, [scrollTo]);
  const change = useWorkChange();
  const cancel = useWorkCancel();
  const [draft, setDraft] = useState<Draft>();
  const [error, setError] = useState("");
  const pending =
    change.isPending || cancel.isPending || jobs.mutation.isPending;

  async function save(id: string | undefined, input: WorkChange) {
    setError("");
    try {
      await change.mutateAsync({ id, input });
      return true;
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not save this item.",
      );
      return false;
    }
  }

  if (!open.data)
    return (
      <SettingsStatus
        title="Work"
        message={open.error ? "Could not load work items." : "Loading work…"}
        onRetry={open.error ? () => void open.refetch() : undefined}
      />
    );
  const shown = (item: WorkItem) =>
    (source === "all" || workSource(item) === source) &&
    matchesWork(item, query);
  const openItems = open.data.items.filter(shown);
  const closedItems = (closed.data?.items ?? []).filter(shown);
  const groups = groupOpen(openItems);
  const searching = !!query.trim() || source !== "all";
  const jobOf = (item: WorkItem) => {
    const origin = item.origin;
    return origin?.kind === "job"
      ? jobs.data?.items.find((job) => job.id === origin.jobId)
      : undefined;
  };
  const row = (item: WorkItem) => (
    <WorkItemRow
      key={item.id}
      item={item}
      bot={bot}
      job={jobOf(item)}
      open={openId === item.id}
      now={now}
      pending={pending}
      onToggle={() => setOpenId(openId === item.id ? undefined : item.id)}
      onEdit={() => {
        const reminder = item.origin
          ? undefined
          : reminderInput(item.reminderAt);
        setDraft({
          id: item.id,
          title: item.title,
          notes: item.notes,
          reminder,
          started: { title: item.title, notes: item.notes, reminder },
        });
      }}
      onChange={(input) => void save(item.id, input)}
      onCancel={() =>
        void cancel
          .mutateAsync(item.id)
          .catch((cause: unknown) =>
            setError(
              cause instanceof Error
                ? cause.message
                : "Could not cancel the run.",
            ),
          )
      }
      onRunJob={(jobId) => {
        setError("");
        void jobs.mutation
          .mutateAsync({ id: jobId, input: { action: "run" } })
          .catch((cause: unknown) =>
            setError(
              cause instanceof Error ? cause.message : "Could not run the job.",
            ),
          );
      }}
      onEditJob={onJobs}
    />
  );
  const section = (title: string, items: WorkItem[]) =>
    items.length > 0 && (
      <section className="work-section" aria-label={title}>
        <h2 className="work-section-title">
          {title} <span className="work-section-count">{items.length}</span>
        </h2>
        <div className="work-list">{items.map(row)}</div>
      </section>
    );
  const folded = (
    title: string,
    items: WorkItem[],
    shownNow: boolean,
    setShown: (next: boolean) => void,
    limit = items.length,
  ) =>
    items.length > 0 && (
      <section className="work-section" aria-label={title}>
        {/* A search or filter shows what it found in every group, so
            the group can't be folded meanwhile. */}
        <h2 className="work-section-title">
          {searching ? (
            <>
              {title} <span className="work-section-count">{items.length}</span>
            </>
          ) : (
            <button
              type="button"
              className="work-section-toggle"
              aria-expanded={shownNow}
              onClick={() => setShown(!shownNow)}
            >
              {shownNow ? (
                <ChevronDown size={14} aria-hidden="true" />
              ) : (
                <ChevronRight size={14} aria-hidden="true" />
              )}
              {title} <span className="work-section-count">{items.length}</span>
              {!shownNow && (
                <span className="work-section-peek" aria-hidden="true">
                  {items
                    .slice(0, 3)
                    .map((i) => i.title)
                    .join(", ")}
                </span>
              )}
            </button>
          )}
        </h2>
        {shownNow && (
          <div className="work-list">
            {items.slice(0, limit).map(row)}
            {items.length > limit && (
              <button
                type="button"
                className="work-list-more"
                onClick={() => setClosedShown(limit + CLOSED_PAGE)}
              >
                Show {Math.min(CLOSED_PAGE, items.length - limit)} more
              </button>
            )}
          </div>
        )}
      </section>
    );
  const nothingOpen = !open.data.items.length;
  return (
    <>
      <div className="work-toolbar">
        <div className="work-search">
          <Search className="work-search-icon" size={14} aria-hidden="true" />
          <Input
            type="search"
            aria-label="Search work"
            className="pl-8"
            placeholder={`Search ${open.data.items.length + (closed.data?.items.length ?? 0)} items…`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <Button
          size="sm"
          onClick={() => setDraft({ title: "", notes: "", reminder: "" })}
        >
          <Plus size={15} aria-hidden="true" /> New item
        </Button>
      </div>
      <div
        className="work-filters"
        role="group"
        aria-label="Where it came from"
      >
        {sources.map(({ key, label }) => {
          const count =
            key === "all"
              ? open.data.items.length
              : open.data.items.filter((i) => workSource(i) === key).length;
          return (
            <button
              key={key}
              type="button"
              className="work-filter"
              aria-pressed={source === key}
              onClick={() => setSource(key)}
            >
              {label} <span className="work-filter-count">{count}</span>
            </button>
          );
        })}
      </div>
      {/* Above the list, so a failed change shows where it was made. */}
      {!draft && error && (
        <p role="alert" className="settings-error">
          {error}
        </p>
      )}
      {nothingOpen && !searching ? (
        <p className="work-empty">
          Nothing open. {bot} opens an item when something you ask for will take
          longer than one reply. Ask {bot} about any item in the chat, or change
          one here.
        </p>
      ) : searching && !openItems.length && !closedItems.length ? (
        <p className="work-empty">
          Nothing matches{query.trim() ? ` “${query.trim()}”` : ""}.
        </p>
      ) : null}
      {section("Working now", groups.working)}
      {section("Waiting", groups.waiting)}
      {section("Open", groups.active)}
      {folded("Parked", groups.parked, showParked || searching, setShowParked)}
      {folded(
        "Done",
        closedItems,
        showClosed || searching,
        setShowClosed,
        closedShown,
      )}
      <Dialog
        open={!!draft}
        onOpenChange={(next) => {
          if (!next && !pending) {
            setDraft(undefined);
            setError("");
          }
        }}
      >
        <DialogContent
          className="job-dialog sm:max-w-[560px]"
          showCloseButton={!pending}
        >
          <DialogHeader>
            <DialogTitle>{draft?.id ? "Edit item" : "New item"}</DialogTitle>
            <DialogDescription>
              {draft?.id
                ? `Update what ${bot} is keeping track of.`
                : `Something for ${bot} to keep track of. It looks items up when your messages call for it.`}
            </DialogDescription>
          </DialogHeader>
          <form
            className="settings-form automation-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (!draft) return;
              const change = changed(draft);
              // Nothing changed: nothing to send, so the bot's edits stay.
              if (!change) return setDraft(undefined);
              if (typeof change.reminderAt === "number") {
                if (
                  !Number.isFinite(change.reminderAt) ||
                  reminderInput(change.reminderAt) !== draft.reminder
                ) {
                  setError("Choose a valid local reminder time.");
                  return;
                }
                if (change.reminderAt <= Date.now()) {
                  setError("Choose a reminder time in the future.");
                  return;
                }
              }
              void save(draft.id, change).then(
                (saved) => saved && setDraft(undefined),
              );
            }}
          >
            <label htmlFor="work-title">Title</label>
            <Input
              id="work-title"
              value={draft?.title ?? ""}
              onChange={(e) =>
                setDraft((d) => d && { ...d, title: e.target.value })
              }
              required
              maxLength={80}
              placeholder="Flights to Lisbon"
            />
            <label htmlFor="work-notes">Notes</label>
            <Textarea
              id="work-notes"
              value={draft?.notes ?? ""}
              onChange={(e) =>
                setDraft((d) => d && { ...d, notes: e.target.value })
              }
              maxLength={2000}
              placeholder="What it is about, and anything to keep in mind."
            />
            {draft && !draft.id && (
              <>
                <label htmlFor="work-status">Status</label>
                <Select
                  value={draft.deferred ? "deferred" : "active"}
                  onValueChange={(value) =>
                    setDraft(
                      (d) => d && { ...d, deferred: value === "deferred" },
                    )
                  }
                >
                  <SelectTrigger id="work-status">
                    <SelectValue>
                      {draft.deferred ? "Deferred" : "Active"}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="active">Active</SelectItem>
                    <SelectItem value="deferred">Deferred</SelectItem>
                  </SelectContent>
                </Select>
              </>
            )}
            {draft?.reminder !== undefined && (
              <>
                <label htmlFor="work-reminder">Reminder (optional)</label>
                <Input
                  id="work-reminder"
                  name="reminder"
                  type="datetime-local"
                  aria-describedby="work-reminder-help"
                  value={draft.reminder}
                  onChange={(e) =>
                    setDraft((d) => d && { ...d, reminder: e.target.value })
                  }
                />
                <p id="work-reminder-help" className="automation-note">
                  Uses your device’s time zone. The reminder appears in your
                  private chat.
                </p>
                {draft.reminder && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={pending}
                    onClick={() => setDraft((d) => d && { ...d, reminder: "" })}
                  >
                    Clear reminder
                  </Button>
                )}
              </>
            )}
            {error && (
              <p role="alert" className="settings-error">
                {error}
              </p>
            )}
            <DialogFooter className="mt-2">
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => {
                  setDraft(undefined);
                  setError("");
                }}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={pending || !draft?.title.trim()}>
                {draft?.id ? "Save" : "Add item"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

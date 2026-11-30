import { expect, test } from "bun:test";

import type { ScheduledJob, WorkItem } from "@raphie/contracts";
import { renderToStaticMarkup } from "react-dom/server";

import { WorkItemRow } from "../src/domains/settings/presentation/work-item-row";

const now = Date.UTC(2026, 10, 26, 9);

const item: WorkItem = {
  id: "w-3",
  title: "Flights to Lisbon",
  status: "waiting",
  waitingOn: "you to pick a date",
  notes: "Two options found.",
  result: { text: "Sent both options", at: Date.UTC(2026, 10, 25, 9) },
  opened: { at: Date.UTC(2026, 10, 24, 9), by: "bot" },
  updatedAt: Date.UTC(2026, 10, 25, 9),
};

const render = (each: WorkItem, open = true, job?: ScheduledJob) =>
  renderToStaticMarkup(
    <WorkItemRow
      item={each}
      bot="Raphie"
      job={job}
      open={open}
      now={now}
      pending={false}
      onToggle={() => {}}
      onEdit={() => {}}
      onChange={() => {}}
      onCancel={() => {}}
      onRunJob={() => {}}
      onEditJob={() => {}}
    />,
  );

test("closed, an item is one line: its title, what it waits on, its latest result", () => {
  const html = render(item, false);
  expect(html).toContain("Flights to Lisbon");
  expect(html).toContain("Waiting on you to pick a date");
  expect(html).toContain("Sent both options");
  expect(html).toContain("1d");
  // Its notes and actions wait until it is opened.
  expect(html).not.toContain("Two options found.");
  expect(html).not.toContain("Mark done");
});

test("open, an item says what it waits on and can be finished, edited, deferred or dropped", () => {
  const html = render(item);
  for (const text of [
    "Waiting on you to pick a date",
    "Two options found.",
    "Sent both options",
    "Opened by Raphie",
    "w-3",
    "Mark done",
    "Edit",
    "Defer",
    "Drop",
  ])
    expect(html).toContain(text);
  expect(html).not.toContain("Reopen");
});

test("a closed item says who closed it and can only be reopened", () => {
  const html = render({
    ...item,
    status: "dropped",
    waitingOn: undefined,
    closed: { at: Date.UTC(2026, 10, 26, 8), by: "owner" },
  });
  expect(html).toContain("Dropped by you");
  expect(html).toContain("Reopen");
  expect(html).not.toContain("Waiting on");
  expect(html).not.toContain("Mark done");
});

test("a running item says so and can be stopped", () => {
  const running = {
    ...item,
    status: "active" as const,
    waitingOn: undefined,
    run: { startedAt: now, turnId: "t-9" },
  };
  expect(render(running, false)).toContain("Working");
  expect(render(running)).toContain("Stop run");
  expect(render(item)).not.toContain("Stop run");
});

test("a job's item shows the job's prompt, how its last run ended, and sends changes to the job", () => {
  const prompt = Array.from({ length: 12 }, (_, i) => `- check site ${i}`).join(
    "\n",
  );
  const html = render(
    {
      ...item,
      status: "active",
      waitingOn: undefined,
      notes: "",
      origin: { kind: "job", jobId: "job-1" },
      result: { ...item.result!, outcome: "failed" },
    },
    true,
    { id: "job-1", prompt } as ScheduledJob,
  );
  expect(html).toContain("Prompt");
  expect(html).toContain("check site 11");
  expect(html).toContain("Last run Failed");
  expect(html).toContain("Run now");
  expect(html).toContain("Edit job");
  // Held to a few lines; "Show all" appears once it is drawn too tall.
  expect(html).toContain('data-clamped="true"');
  expect(html).not.toContain("Mark done");
});

test("a job's item shows its prompt once, from its notes until the jobs load", () => {
  const prompt = "Check the prices.";
  const jobItem = {
    ...item,
    status: "active" as const,
    waitingOn: undefined,
    notes: prompt,
    origin: { kind: "job" as const, jobId: "job-1" },
  };
  const before = render(jobItem);
  expect(before).toContain("Prompt");
  expect(before).not.toContain(">Notes<");
  expect(before).not.toContain("Run now");
  // The runtime keeps only the start of a long prompt as notes.
  const loaded = render({ ...jobItem, notes: "Check the" }, true, {
    id: "job-1",
    prompt,
  } as ScheduledJob);
  expect(loaded.match(/Check the/g)).toHaveLength(1);
  expect(loaded).toContain("Check the prices.");
  expect(loaded).toContain("Run now");
});

test("a closed handoff item has no actions row", () => {
  const html = render({
    ...item,
    status: "done",
    waitingOn: undefined,
    closed: { at: now, by: "bot" },
    origin: {
      kind: "handoff-sent",
      handoffId: "h-1",
      bot: { id: "r", name: "Research" },
    },
  });
  expect(html).not.toContain("automation-actions");
  expect(html).not.toContain("Reopen");
});

test("an item whose work runs in another app shows it, its branch and pull requests", () => {
  const linked: WorkItem = {
    ...item,
    waitingOn: "T3 Code",
    link: {
      app: "T3 Code",
      ref: "5f1c2a90",
      title: "Reproduce the checkout timeout",
      url: "t3-thread://v2/env/5f1c2a90",
      state: "running",
      needsOwner: true,
      branch: "fix/checkout-timeout",
      pullRequests: [
        {
          label: "acme/shop#42",
          url: "https://github.com/acme/shop/pull/42",
          state: "open",
        },
      ],
    },
  };
  const closed = render(linked, false);
  expect(closed).toContain('data-source="linked"');
  expect(closed).toContain("T3 Code");
  const html = render(linked);
  for (const text of [
    "In T3 Code",
    "Reproduce the checkout timeout",
    "Needs you",
    "fix/checkout-timeout",
    'href="https://github.com/acme/shop/pull/42"',
    "acme/shop#42",
    'href="t3-thread://v2/env/5f1c2a90"',
    "Open in T3 Code",
  ])
    expect(html).toContain(text);
  // An address the browser shouldn't follow gets no link.
  const unsafe = render({
    ...linked,
    link: { ...linked.link!, url: "javascript://alert(1)" },
  });
  expect(unsafe).not.toContain("Open in T3 Code");
});

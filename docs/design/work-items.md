# Work items: design

Status: proposed, November 26, 2026. Decisions: [ADR 0001](../adr/0001-one-chat-per-bot-with-work-items.md), [ADR 0002](../adr/0002-work-items-own-their-runs.md). Background: [research](../research/README.md). Terms follow [CONTEXT.md](../../CONTEXT.md).

## Goal

A bot has one chat, but several things going on: a request it is still chasing, a job that runs every morning, a task another bot handed it. A **work item** is the bot's record of one of them. It lets the bot answer "what's going on?" from a durable list instead of from a summary, keep each piece of work's context apart, and bring results back to the chat when they are ready.

## The record

One Pi document per bot, `raphie.work-items`, in the bot's root conversation (like scheduled jobs).

| Field              | Meaning                                                                                            |
| ------------------ | -------------------------------------------------------------------------------------------------- |
| `id`               | Short and stable, such as `w-12`, so the bot and the owner can name it                             |
| `title`            | A few words, set by whoever opens it; the owner can rename it                                      |
| `status`           | `active`, `waiting`, `done` or `dropped`                                                           |
| `waitingOn`        | While waiting: the owner, another bot, a time, or something outside, in a few words                |
| `origin`           | `request` (from the chat), `job`, `handoff-sent` or `handoff-received`, with the job or handoff id |
| `source`           | The chat message that started it, when there is one, so results can quote it                       |
| `notes`            | The bot's short running notes, replaced as it goes; the owner can edit them                        |
| `result`           | The latest result: text, when, and the chat message that carried it                                |
| `sessionId`        | Its background session, once it has one; kept while the item is open                               |
| `nextAt`           | When it next wakes on its own: a job's next run, or a follow-up the bot set                        |
| `opened`, `closed` | When, and by whom (the bot, the owner, or the runtime)                                             |

Statuses stay few on purpose. `active` means the bot or its background session is working on it; `waiting` means it is blocked on `waitingOn`; `done` and `dropped` are closed. Closed items are kept and listed apart.

## Who changes it

- **The bot**, with tools: `work_open` (title, notes, optionally the message it comes from), `work_update` (status, waiting on, notes, result), `work_close` (done or dropped, with a result), `work_read` (one item in full, open or closed) and `work_list` (closed ones too, with a search). Opening an item is the bot's judgement: something that will outlive this turn. A request settled in the same turn never becomes one.
- **The owner**, from the chat ("drop the flight one") or the Work page: open, rename, edit notes, close, drop, and **Cancel** its running background work.
- **The runtime**: a scheduled job opens its item when the job is saved and keeps `nextAt` and `result` current; a handoff opens an item on each side; an item's session finishing a turn updates its `result`.

## In every turn

Each chat message carries one line in `messageContext`, beside the sent time, not in the instructions (it changes often, and changing the instructions would miss the prompt cache):

```
[Open work: 5 items (1 running, 1 waiting, 2 active, 1 deferred); work_list shows them.]
```

It counts the open items and where they stand; a job's item counts as a job whatever its status. The items themselves stay out of the message: an earlier version listed up to 20 of them, about 1,500 tokens, and the chat history kept a copy for every message. The bot looks them up with `work_list` (the bot's own items first, then running jobs, then idle jobs, each newest activity first; up to 50, then found by `query`) and `work_read` when a message concerns ongoing work and before it changes an item. `work_open` refuses a title already open (case, spacing, punctuation and Unicode form aside; job items excepted) and names that item, so the bot needn't check first. Instructions tell the bot that earlier lookups in the conversation may be stale, to quote an item's source message when its result comes back, and not to open items for one-turn requests.

## Background sessions

An item that needs work done outside the chat gets its own session, created on first use and kept while the item is open, so follow-ups keep its context.

- **Starting it.** `work_start` (item id, brief) sends the brief to the item's session as a turn, like a handoff to oneself. The chat's turn ends at once; the bot tells the owner it is on it.
- **Following up.** `work_start` on an item with a session sends another turn to that same session. The owner's "any news on this?" quoting the item's source message lets the bot find the item.
- **Results.** When the session's turn finishes, its answer becomes the item's `result` and comes back to the chat as a marked turn, framed as data, after any reply the chat is in the middle of. The chat's model then tells the owner in a message of its own, under a tab that quotes the request that started the item. Approvals and questions from the session dock on the chat's composer.
- **Cancel** stops the item's running turn only. **Stop** in the chat stops only the chat's reply.
- **Keeping sessions.** The cleanup at start removes sessions the owner can't write in. An item's session is marked (`ChatConversation.work = itemId`) and kept while its item exists, closed or not, so its history stays readable.

## Scheduled jobs

A job is an item with `origin: job`. Each run is a turn in the item's session (with the saved instruction, as now), so the job keeps its own history between runs. The run's answer posts into the chat as the bot's message, marked with the job's name and linked to the item; the chat's model does not rewrite it. Removing the job closes the item; pausing it sets the item to `waiting` until resumed.

This reverses the chat runs from PR #163: the chat holds each run's result, not its prompt and full reply.

## Handoffs

A handoff from the bot's chat opens an item on each side, and each handoff has its own session on the receiving side. The sender's item (`handoff-sent`) waits on the other bot while a request is out and keeps each result; closing it while it runs cancels the handoff, and a result that ends on a closed item isn't posted to the chat. The receiver's item (`handoff-received`) runs with the task's turn in that session and closes with its answer. Both reopen only with a follow-up. The in-chat cards, the composer's delegates and the `handoff_*` tools stay as the live view of a task, keyed by the handoff.

## Owner surfaces

- **Work page** (web and desktop, same PR): open items first, then Done; each opens to its notes, result, source message and a link to its messages in the chat. Actions: rename, edit notes, close, drop, Cancel. Never beside the chat.
- **Chat**: work shows up only when it needs the owner and when it ends. A result is the bot's own message, with a provenance tab under its name (the item, a quote of the request that started it or "scheduled", and a DONE / FAILED / CANCELLED stamp); the tab opens its item on the Work page, and Copy, Reply and the time sit under each finished bot reply, shown on hover. Questions and approvals, the chat's and its background work's, dock on the composer, oldest first (Skip sends the top one to the back; folding leaves a one-line bar until something new arrives); the transcript marks where each was asked and keeps a receipt of the answer, and the sidebar counts them per bot.
- **API** (`@raphie/contracts`): `GET /work-items?status=open|closed&q=`, `GET /work-items/:id`, `POST /work-items` (owner opens one), `PATCH /work-items/:id` (title, notes, status), `POST /work-items/:id/cancel`, and an SSE stream like `/sessions/events`.

## Other interactions

- **Reset** deletes all items with the chat and jobs.
- **Rewind** (not built) tells the bot which items its rewound turns opened, so it doesn't open them twice.
- **Memory** is unchanged: lasting facts go to memory; work items hold what is in progress.

## Slices

Each slice ships on its own, with web and desktop together where it has a screen.

1. **Record and tools.** The document, `work_open/update/close/read/list`, the per-message list, instructions, and the API read endpoints. The bot can track threads; nothing runs in the background yet.
2. **Work page** on web and desktop, with the owner's actions.
3. **Background sessions**: `work_start`, results back to the chat, Cancel, keeping item sessions in the cleanup. Done in #168; results quote the request that started the item since #175.
4. **Jobs as items**: runs in the item's session, results posted to the chat, PR #163's chat runs removed. Done: a job's item follows the job's lifecycle, and the owner changes it through the job, not the Work page.
5. **Handoffs as items** on both sides; the handoff list folds into work items. Done: each handoff has its own session on the receiving side, and both sides keep an item. The in-chat cards, the composer's delegates and the `handoff_*` tools stay: they are the live view of a task, and the Work page lists the items.
6. **Approvals and questions in the chat** from background sessions. Done: the chat's snapshot carries each open item's pending approvals and questions, which dock on the composer with the chat's own (#177, #178); the end of the chat marks each one, and an answered question leaves a receipt where it was answered (#180).

## Open questions

- **Posting without a model turn.** Settled in slice 4: a `write` submission to the chat's conversation adds the post to the model context with no request, and the chat records it as a finished bot message. The home channel gets the run's reply from the run itself, so it is sent once.
- **One session, two received handoffs.** Settled in slice 5: one session per handoff, so Cancel on one received item never stops another. A new task no longer sees earlier tasks' context, so briefs must stand alone.
- **A post during a chat reply.** Settled: a job's result shows to the owner at once. When the chat is idle, the note the model reads is written at once too. While the chat is replying, the note is held on the post's turn (`held`), and the chat's next message takes every held note to the model, oldest first, ahead of its own words (`carries`); each note says when it was posted. A message whose reply may go where others read it, such as a group home, leaves them held. A message withdrawn before the model read it, such as a queued one that Stop removes, hands its notes back. So a post never lands mid-reply, and it reaches the model exactly once, even with messages queued, a reply stopped or one that failed. A background item's result is a turn of its own, queued as a follow-up, so it waits for the reply too. Both are covered in `work-items.test.ts`.
- **Jobs crowding the list.** Settled after slice 6: `work_list` puts the bot's own items ahead of running jobs and running jobs ahead of idle ones, and its last line counts the jobs left out apart from other items. Messages now carry only a count.
- **Late results on a closed item.** Settled in #168: closing an item, by the owner or the bot, stops its running turn, and a run that ends on a closed item records its result without posting it to the chat.
- **Too many items.** If the bot opens items too eagerly the list becomes noise. The instructions and the duplicate check in `work_open` are the first defence; measure how many items real use creates before adding rules.
- **Matching follow-ups.** "How's the Lisbon thing going?" without a quote relies on the bot matching titles. Search in `work_list` helps; transcript search (from the research) would help more.

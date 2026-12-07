---
status: proposed
---

# Clients reach every runtime; runtimes stay independent

One runtime runs every bot today. The owner wants bots on different machines: the main bot on a laptop, where its tools and repositories are, and an always-on bot on a home lab server. Neither machine is reliably up, the home lab included, so no single machine can be the entry point. Runtimes therefore stay **independent**: each runs its own bots and knows nothing of the others. A **client** is paired with each of the owner's runtimes and shows every bot of every runtime it is paired with. A bot whose runtime the client can't reach shows as **offline**.

## What each runtime owns

- **Everything about its bots**: profile, chat, sessions, memory, workspace, work items, schedules, channels and encrypted credentials. Nothing is copied to another runtime, and nothing needs syncing.
- **The every-bot instructions.** Raphie's instructions for the tools every bot has ship with each release. A bot follows those of the runtime it runs on, and clients show them with each bot, so two runtimes on different releases each show their own.
- **The owner profile belongs to each bot.** What a bot knows about the owner (name, what to call them, time zone, a few lines about them) is kept in that bot's profile, and the owner and that bot keep it together under its self-updates. When the owner creates a bot, they can copy another bot's owner profile into it once; the copies aren't kept in step. This replaces the one owner profile every bot shared, which [ADR 0004](0004-no-default-bot.md) left among the install's stores.
- **A channel identity is the owner's to keep on one runtime.** A runtime refuses a Telegram, Slack or Discord bot that one of its own bots already uses, but can't see another runtime's.

## How clients reach runtimes

- **A client pairs with each runtime through that runtime's web address over HTTPS**, such as a tailnet name, the way a device is approved today. A runtime port stays on loopback, as [remote access](../../apps/docs/src/content/docs/operate/remote-access.mdx) requires, and each web host keeps its own sign-in and devices.
- **The desktop app keeps a list of runtimes**, each with its address and device token in the keychain, and asks each one for its bots.
- **The web workspace reaches other runtimes through the web host that serves it.** The browser keeps one origin and one sign-in. That web host pairs with each other runtime as a device, keeps the token on the server, and passes requests for that runtime's bots through.
- **A client shows one list of bots, each labelled with the runtime it runs on.** It keeps its last copy of each runtime's bots, so a bot whose runtime can't be reached is still listed, as offline.
- **A bot is addressed through its runtime.** Bot ids are UUIDs ([ADR 0004](0004-no-default-bot.md)), so they don't collide, but a client never needs one runtime to know another's bots.

## Handoffs between runtimes: open

A bot handing work to a bot on another runtime is wanted, and isn't decided here. Today's handoffs stay within one runtime. The rough direction, to settle in its own ADR:

- Runtimes would call each other only for handoffs, through the existing handoff interface, which already has the sender poll the receiver for results.
- The token would reach only the handoff routes and only the work this runtime handed off, and a client paired with both runtimes would set it up.
- A handoff to an offline runtime would wait until it is back, instead of giving up after the current four tries.

## Considered options

- **Runtimes link as peers.** Each runtime shows every bot by forwarding to the others and keeps a copy of their registries; the owner profile is synced, newest revision wins. Rejected: it makes runtimes trust each other with a new kind of token and a two-sided linking step, and adds registry sync, request and stream forwarding, and a merge rule, all for a combined view a client can build by itself.
- **One runtime as the hub, the others behind it.** Rejected: the hub is the only way in, and both machines go down. If the laptop were the hub, every bot would be unreachable while it sleeps.
- **A small always-on hub with no bots, such as a VPS.** Rejected for now: one more machine to run, just to keep a single entry point.
- **The browser signs in to each runtime's web host directly.** Rejected: sign-in cookies are per origin, so the browser would hold bearer tokens for every runtime, and each web host would have to accept cross-origin requests.
- **Replicating each bot's state to every runtime.** Rejected: two writers to a chat or a work item need conflict resolution that Pi Durable's transactions don't provide, and credentials are encrypted under each machine's own key.

## Consequences

- **The owner profile moves into each bot.** An existing install copies its shared owner profile into every bot once, on its next start. The `/api/owner` route gives way to one per bot, and the every-bot instructions move out of the owner profile into what a runtime says about itself.
- **A web host paired with another runtime opens that runtime's bots to anyone signed in to it.** Signing in to the laptop's web host reaches the home lab's bots too, short of managing the home lab's access, which a device can't do. Unpairing on either side ends it.
- **An offline bot's own work goes on, or pauses, with its machine.** A bot on a sleeping laptop doesn't answer Telegram or run its schedules until the laptop wakes. Nothing moves it elsewhere automatically.
- **Moving a bot to another runtime is its own step**, done later: it copies the bot's folder. Provider keys, MCP grants and channel tokens are encrypted under the old machine's key, so the owner enters them again on the new machine.
- **Docs gain a guide to using several runtimes.** The [system overview](../../apps/docs/src/content/docs/architecture/overview.mdx) and [state](../../apps/docs/src/content/docs/architecture/state.mdx) pages stop saying that one runtime owns every bot, and the owner profile is described per bot.

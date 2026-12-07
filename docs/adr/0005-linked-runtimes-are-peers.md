---
status: proposed
---

# Bots run on linked runtimes, and the runtimes are peers

One runtime runs every bot today. The owner wants bots on different machines: the main bot on a laptop, where its tools and repositories are, and an always-on bot on a home lab server. Neither machine is reliably up, the home lab included, so no single machine can be the entry point. A runtime can therefore **link** with other runtimes the owner runs, and every linked runtime is a **peer**. Each bot **runs on** exactly one runtime, and any reachable runtime shows every bot: its own directly, and a reachable peer's by forwarding to it. A bot whose runtime can't be reached shows as **offline**. Clients don't change, so the web workspace and the desktop app get this together.

## What each runtime owns, and what peers share

- **A bot's state stays on the runtime it runs on**: its chat, sessions, memory, workspace, work items, schedules, channels and encrypted credentials. Nothing of it is copied to a peer. A bot already keeps its state in its own folder, which is what makes this cheap.
- **Each runtime is the only writer of its own bots' registry entries.** Peers keep a read-only copy, so they can list an offline bot by name. With one writer per entry, the registry never needs merging.
- **The owner profile is the one thing both sides edit.** It keeps its revisions, and the newest one wins on each peer.
- **A channel identity is claimed by one runtime.** A Telegram, Slack or Discord bot attached on one peer is refused on another. Raphie checks the claim against each reachable peer, and against its copy of an unreachable one.
- **A bot's id is unique across peers.** Every bot has a UUID and none is special ([ADR 0004](0004-no-default-bot.md)), so a bot id names one bot on whichever runtime it runs. A runtime may run no bots at all.

## How runtimes reach each other

- **Peers talk through each other's web address over HTTPS**, such as a tailnet name, with a token issued for the link. A runtime port stays on loopback, as [remote access](../../apps/docs/src/content/docs/operate/remote-access.mdx) requires.
- **Linking is approved on both machines by the owner**, the same way a device is approved. Either side can unlink.
- **A link token can't manage access.** It can't sign in, approve a device, or list or disconnect devices. It reaches bot routes, their live events and peer sync, and nothing else. This follows the rule that access management answers only to a signed-in browser.
- **Sign-in is not shared.** Each web host keeps its own administrator and devices, and a client pairs with each runtime it uses. The desktop app keeps the address of every runtime it has paired with and uses whichever one answers.
- **A request forwarded to a peer carries the owner's authority.** An approval given in a client connected to the laptop, for a bot that runs on the home lab, is the owner's decision, as if it had been given on the home lab.

## Considered options

- **One runtime as the hub, the others behind it.** Rejected: the hub is the only way in, and the always-on machine goes down often. If the laptop were the hub, every bot would be unreachable while it sleeps.
- **A small always-on hub with no bots, such as a VPS.** Rejected for now: it means one more machine to run, just to keep a single entry point. It stays possible later, since a hub is a peer that runs no bots.
- **Clients connect to several independent installs.** Rejected: the web workspace is served from one origin, so showing another install's bots needs cross-origin sign-in. Handoffs between installs wouldn't work, and the owner profile would be kept twice.
- **Replicating each bot's state to every peer.** Rejected: two writers to a chat or a work item need conflict resolution that Pi Durable's transactions don't provide, and credentials are encrypted under each machine's own key.

## Consequences

- **The bot registry gains a "runs on" runtime for each entry**, and each runtime's stable installation ID becomes its identity to its peers.
- **Handoffs between bots on different runtimes are delivered to the peer.** While the peer is offline, the sending bot's item keeps waiting and delivery resumes when the peer is back, instead of giving up after the current four tries. Delivery keeps one event ID, so the receiving bot still admits one turn.
- **An offline bot's own work goes on, or pauses, with its machine.** A bot on a sleeping laptop doesn't answer Telegram or run its schedules until the laptop wakes. Nothing moves it elsewhere automatically.
- **Moving a bot to another runtime is its own step**, done later: it copies the bot's folder and changes where it runs. Provider keys, MCP grants and channel tokens are encrypted under the old machine's key, so the owner enters them again on the new machine.
- **Live events for a peer's bot are forwarded as a stream**, so a client sees streaming replies, approvals and unread state the same way for every bot.
- **Docs gain a guide to linking runtimes.** The [system overview](../../apps/docs/src/content/docs/architecture/overview.mdx) and [state](../../apps/docs/src/content/docs/architecture/state.mdx) pages stop saying that one runtime owns every bot.

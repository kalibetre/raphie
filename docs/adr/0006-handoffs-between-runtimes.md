---
status: accepted
---

# Handoffs between runtimes go through one-way handoff links

[ADR 0005](0005-clients-reach-independent-runtimes.md) kept runtimes independent and left handoffs between them open. The owner wants the laptop's bot, which has their repositories, and the home lab's always-on bot to hand each other work the way two bots on one runtime do. Today a handoff reaches its target through in-process calls on the runtime that runs both bots, so a bot on another runtime can't be offered at all.

A **handoff link** lets one runtime's bots hand tasks to another runtime's bots. It goes one way: the home lab giving the laptop a link lets the laptop's bots hand work to the home lab's bots, not the reverse. Apart from its links, a runtime still knows nothing of the others.

## Decision

- **Only the sending runtime calls the other.** A handoff already runs as a durable task on the sender that delivers the brief, polls the target's turn every 2 seconds and reports the result back in its own conversation. Across runtimes the same task makes the same calls over HTTPS: deliver, poll, stop, and read the session for `handoff_read`. The receiving runtime never calls back. A link therefore needs only the sender to reach the target, which is the direction a laptop on a tailnet can always manage.
- **A link has its own token, and it only reaches handoffs.** The receiving runtime issues a link token. Its web host accepts that token only on the handoff-link routes and passes the request to its runtime as coming from that link, never from the owner. With the token, a runtime can:
  - list the bots it may hand work to: id, name, description, whether each can search the web, and its MCP connections' names;
  - deliver a brief to a bot, as the handoff's first request or a follow-up;
  - see, stop and read only the turns and sessions of handoffs it sent itself.

  It can't read a chat, change a setting or approve a tool. A device token isn't reused, because it carries the owner's full access to every bot.

- **Links are made from a client paired with both runtimes.** For each paired runtime, under **Settings → Account → Handoffs between runtimes**, the owner turns on **Hand tasks to** it. The client asks that runtime for a link token and gives it, with the address it paired through, to the runtime it comes from: the runtime its web host serves, or for the desktop app the runtime on the same machine. That address already works from that machine. The other direction is turned on from a client of the other runtime.
- **Either side ends a link.** The receiving runtime lists the runtimes that may hand its bots work, and revoking one turns its token away at once. Unpairing does the same. The sending runtime stops offering a link's bots the moment it's refused, and shows it as refused until the owner turns it off.
- **The sending runtime keeps a copy of the other runtime's bot list.** It refreshes the copy through the link while it can, so a bot is told about the other runtime's bots, with each runtime's name, even while that runtime is down. If two bots share a name, the tool takes `Name (runtime)`.
- **A handoff to an unreachable runtime waits.** While the other runtime can't be reached, or answers that it's busy, delivering and polling keep retrying, with the wait growing to one minute, and with no limit on attempts. The card shows **Waiting for** that runtime's name. The handoff still fails at once when the bot is gone or the link is refused. Cancelling a waiting handoff ends it on the sender's side, and stops the other bot's turn if it's already running.
- **A handoff records where the other bot runs.** The handoff, the turn that carries it, and the session it opens name the other bot's runtime as well as the bot. Clients use that to open **View in** on the right runtime, and they show the runtime name next to the bot whenever it differs from the bot you're looking at.
- **The rules stay the same.** A handoff still doesn't carry the owner's authority. The receiving session stays in Ask mode, so its approvals go to the owner on the receiving runtime's clients. A handed-off task can't be handed on, and only the brief and the reply cross between runtimes.

## Considered options

- **Reuse the device token a web host holds after pairing.** Rejected: it opens every bot and acts as the owner, and it lives in the web host, not in the runtime that runs the handoff.
- **The receiving runtime pushes the result back.** Rejected: it needs both runtimes to reach each other. The home lab often can't reach a sleeping or roaming laptop, and polling already works.
- **Clients relay handoffs between runtimes.** Rejected: no client is always on, and a handoff has to go on while the owner is away.
- **A runtime sends handoffs through its own web host's paired runtimes.** Rejected: it ties the runtime to its web host and to a token with full access, and the desktop app has no web host.
- **Give up after four tries, as today.** Rejected: a laptop asleep overnight would fail every handoff sent to it.

## Consequences

- **The runtime gains an outbound HTTP client and a store of links**, each with an address, a token encrypted under the machine's key, and its copy of the other runtime's bots. The receiving runtime keeps the links it issued.
- **The web host learns a second kind of bearer token.** It must refuse a link token on every route other than the handoff-link ones. Tests cover that refusal.
- **Contracts change.** `Handoff.to`, the turn's handoff and the session's `handedOffBy` gain an optional runtime `{ id, name }`, absent for a bot on the same runtime. Web and desktop both show it and both offer the link setting.
- **A link exposes a bot's description and capabilities to the other runtime.** Only the owner can turn a link on, because it takes a client signed in to both runtimes.
- **A link reaches its target only through an address that works from the sending machine.** If the address used for pairing works only from the client, such as a loopback address through an SSH tunnel, the link shows as unreachable until the owner pairs through an address the runtime can use.
- **Docs change.** The handoffs guide and the several-runtimes guide drop "within one runtime", and the security page describes link tokens.

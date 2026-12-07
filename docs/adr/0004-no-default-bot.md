---
status: proposed
---

# Every bot is equal: no default bot

Raphie began with one bot, whose stores sat at the top of the data directory. When bots arrived, that bot became the **default bot**: its id is `default`, it keeps the old layout, the unprefixed `/api/*` routes reach it, it can't be deleted, and settings for the whole install (the telemetry switch, the install identity, an MCP connection from environment variables) live in its stores. None of this is something the owner asked for, and [bots on several runtimes](0005-clients-reach-independent-runtimes.md) would give every runtime its own `default`. So the default bot goes: every bot has a UUID and its own folder under `bots/<id>/`, and the install's own settings move out of any bot.

- **The first bot is an ordinary bot.** A fresh install's first start creates one, named Raphie, the same way the owner creates any other, and onboarding introduces it as before. Like every bot, it may update its own owner profile until the owner turns that off ([ADR 0005](0005-clients-reach-independent-runtimes.md) gave each bot its own).
- **Any bot can be deleted, the last one too.** A runtime may have no bots, such as when the owner's bots run on [their other runtimes](0005-clients-reach-independent-runtimes.md). Deleting the bot the owner is looking at takes them to another; deleting the last one takes them back to onboarding, which creates a new bot. The first bot is seeded once per install, so a restart doesn't bring a deleted one back.
- **The data directory's top level holds only the install's stores:** the bot registry with each bot's owner profile, sign-in, traces, the install identity and the install's settings, which start with the telemetry switch.
- **Bots are reached only at `/api/bots/:id/*`.** Install routes, such as traces and the telemetry switch, stay at `/api/*` and belong to no bot.
- **`RAPHIE_MODEL` sets the starting model of every new bot**, not just the first one.
- **The MCP connection from environment variables is removed.** It was kept only for the default bot until imported, and saved connections replace it.

## Considered options

- **Give the default bot a UUID but leave its stores where they are.** Rejected: one bot would still be laid out differently, and moving a bot to another runtime, which copies its folder, would need a special case for it.
- **Keep the default bot and qualify ids by runtime once runtimes are linked.** Rejected: it keeps a special bot nobody chose, and pushes a two-part id into every handoff, route and client.

## Consequences

- **An existing install moves its default bot once, on its next start.** The bot gets a UUID, and its stores, attachments and workspace move into `bots/<id>/` before any bot opens. Its containers are stopped first, since they mount the old path. Encrypted credentials move unchanged, because their encryption is bound to their key and record, not to a bot id or path. Its memory stays under the scope it was kept in, here and in Hindsight, instead of one named after its new id, as every other bot's is. An interrupted move finishes on the next start.
- **Records in other bots that name `default` aren't rewritten.** An open handoff between the default bot and another bot stops working after the move, so close those first. Closed ones keep the old name in their history. Traces recorded before the move keep `bot.id = default`. The moved bot keeps its colour, but its face, drawn from its id, changes.
- **Clients stop assuming a bot called `default`.** The web workspace and the desktop app open the first bot in the list, ask install routes for traces and the telemetry switch, and drop `default` from saved preferences.
- **Tests that start one gateway without a bot host keep their unprefixed routes**, which no production install serves.

import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import type { JsonObject } from "@earendil-works/pi-durable";

import { Gateway } from "../src/bootstrap/agent-runtime.ts";
import { BotHost } from "../src/bootstrap/bot-host.ts";
import { startServer } from "../src/bootstrap/http-server.ts";
import { unreachableWait } from "../src/domains/handoffs/domain/handoff-link.ts";
import { MAX_LINKED_TASKS_PER_BOT } from "../src/domains/handoffs/domain/handoff.ts";
import { InstallSettingsStore } from "../src/domains/settings/infrastructure/install-settings.ts";
import { chatModel } from "./chat-model.ts";
import { memoryCredentialKeyStore } from "./credential-store.ts";

async function until(check: () => Promise<boolean>, tries = 800) {
  for (let n = 0; n < tries; n++) {
    if (await check()) return;
    await delay(10);
  }
  throw new Error("Handoff work did not settle.");
}

const LAPTOP = "aaaaaaaa-0000-4000-8000-000000000001";
const HOMELAB = "bbbbbbbb-0000-4000-8000-000000000002";

/** One runtime: its first bot hands every owner message to "Research". */
const LAPTOP_NAME = "Sam’s laptop 💻";

async function runtime(
  id: string,
  name: string,
  bot = "Research",
  pauseOn?: { text: string; until: Promise<void> },
) {
  const directory = await mkdtemp(join(tmpdir(), `raphie-link-${name}-`));
  const install = new InstallSettingsStore(
    join(directory, "install.sqlite"),
    name,
  );
  const host = await BotHost.open(
    directory,
    async (botId, path) => {
      const gateway = await Gateway.open({
        directory: path,
        botId,
        deferResume: true,
        ...chatModel({
          ...(pauseOn ? { pauseOn } : {}),
          toolFor: (text): { name: string; args: JsonObject } | undefined =>
            text.startsWith("Ask")
              ? {
                  name: "handoff_create",
                  args: {
                    bot,
                    title: "Compare memory backends",
                    brief: "Compare Hindsight and Honcho.",
                  },
                }
              : text.startsWith("Follow up ")
                ? {
                    name: "handoff_follow_up",
                    args: { id: text.slice(10).trim(), brief: "Add Mem0." },
                  }
                : undefined,
        }),
      });
      return { gateway, close: () => gateway.close() };
    },
    {
      keyStore: memoryCredentialKeyStore(),
      handoffPollMs: 20,
      handoffLinkRefreshMs: 0,
    },
    { identity: { id, directory }, settings: install },
  );
  const [first] = host.list();
  return {
    host,
    first: first!,
    close: async () => {
      await host.close();
      install.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

/** The laptop holds a link the home lab granted, through the home lab's server. */
async function linked() {
  // A name outside Latin-1 must still cross in a header.
  const laptop = await runtime(LAPTOP, LAPTOP_NAME);
  const homelab = await runtime(HOMELAB, "homelab");
  const research = await homelab.host.create({
    name: "Research",
    description: "Study sources carefully.",
    personality: "Cite sources.",
  });
  let server = await startServer(homelab.host, { port: 0 });
  const port = server.server.port!;
  const issued = homelab.host.links!.grant(laptop.host.self());
  const link = await laptop.host.links!.add({
    address: server.url,
    token: issued.token,
  });
  const chief = laptop.host.runtime(laptop.first.id);
  return {
    laptop,
    homelab,
    research,
    issued,
    link,
    chief,
    actor: chief.gateway.actors.establish("web"),
    stop: () => server.close(),
    start: async () => {
      server = await startServer(homelab.host, { port });
    },
    url: () => server.url,
    close: async () => {
      await server.close().catch(() => {});
      await laptop.close();
      await homelab.close();
    },
  };
}

test("a bot hands a task to a bot on another runtime and the result comes back", async () => {
  const { laptop, homelab, research, link, chief, actor, close } =
    await linked();
  try {
    expect(link).toMatchObject({
      runtime: { id: HOMELAB, name: "homelab" },
      state: "reachable",
    });
    expect(link.bots.map((bot) => bot.name)).toContain("Research");
    const handoffs = chief.handoffs!;
    expect(handoffs.targets()).toContainEqual({
      id: research.id,
      name: "Research",
      runtime: { id: HOMELAB, name: "homelab" },
    });

    const owner = await chief.gateway.sessions.submit(actor, {
      eventId: "owner-1",
      text: "Ask Research to compare memory backends.",
    });
    await until(async () => (await handoffs.read())[0]?.status === "completed");
    const [handoff] = await handoffs.read();
    expect(handoff.to).toEqual({
      id: research.id,
      name: "Research",
      runtime: { id: HOMELAB, name: "homelab" },
    });

    // On the home lab, the task's session names the bot and the runtime it came from.
    const recipient = homelab.host.runtime(research.id).gateway;
    const tasks = (await recipient.chats.state()).conversations.filter(
      (c) => !c.chat,
    );
    expect(tasks).toHaveLength(1);
    expect(tasks[0].handedOffBy).toEqual({
      id: laptop.first.id,
      name: laptop.first.name,
      runtime: { id: LAPTOP, name: LAPTOP_NAME },
      sessionId: owner.sessionId,
    });
    expect(handoff.toSessionId).toBe(tasks[0].sessionId);

    // The result returns to the conversation it came from, as one marked turn.
    await until(async () =>
      (await chief.gateway.chats.state()).turns.some(
        (turn) => turn.handoff?.kind === "result",
      ),
    );
    const result = (await chief.gateway.chats.state()).turns.find(
      (turn) => turn.handoff?.kind === "result",
    )!;
    expect(result.handoff).toMatchObject({
      id: handoff.id,
      bot: { id: research.id, runtime: { id: HOMELAB } },
      outcome: "completed",
    });
    expect(result.text).toContain("Compare Hindsight and Honcho.");

    // The sending bot reads the other runtime's session through the link.
    const { turns } = await handoffs.transcript(handoff.id);
    expect(turns[0]).toMatchObject({
      from: "you",
      text: "Compare Hindsight and Honcho.",
      status: "done",
    });

    // A follow-up continues in the same session on the other runtime.
    await until(async () =>
      (await chief.gateway.chats.state()).turns.every(
        (turn) => turn.status !== "pending",
      ),
    );
    await chief.gateway.sessions.submit(actor, {
      eventId: "owner-2",
      text: `Follow up ${handoff.id}`,
      sessionId: owner.sessionId,
    });
    await until(
      async () =>
        (await handoffs.read())[0]?.requests[1]?.outcome === "completed",
    );
    const after = await recipient.chats.state();
    expect(after.conversations.filter((c) => !c.chat)).toHaveLength(1);
    expect(after.turns.map((turn) => turn.text)).toEqual([
      "Compare Hindsight and Honcho.",
      "Add Mem0.",
    ]);
  } finally {
    await close();
  }
});

test("a link token reaches only the handoff routes and the tasks its runtime handed off", async () => {
  const { homelab, research, issued, url, close } = await linked();
  try {
    const call = (path: string, token = issued.token, method = "GET") =>
      fetch(`${url()}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          "x-raphie-client": "web",
        },
      });
    expect((await call("/api/handoff-link/v1/bots")).status).toBe(200);
    expect(
      (await call("/api/handoff-link/v1/bots", "rhl_nope.nope")).status,
    ).toBe(401);
    // The owner's chat with Research isn't a task the laptop handed off.
    const recipient = homelab.host.runtime(research.id).gateway;
    const own = await recipient.sessions.submit(
      recipient.actors.establish("web"),
      { eventId: "owner-own", text: "Hello" },
    );
    await until(async () =>
      (await recipient.chats.state()).turns.every((t) => t.status === "done"),
    );
    const base = `/api/handoff-link/v1/bots/${research.id}`;
    expect(
      (await call(`${base}/sessions/${own.sessionId}/transcript`)).status,
    ).toBe(404);
    expect((await call(`${base}/turns/${own.id}`)).status).toBe(404);
    expect(
      (
        await call(
          `${base}/sessions/${own.sessionId}/stop`,
          issued.token,
          "POST",
        )
      ).status,
    ).toBe(404);

    // Revoked, the token is turned away at once.
    homelab.host.links!.revokeGrant(issued.grant.id);
    expect((await call("/api/handoff-link/v1/bots")).status).toBe(401);
  } finally {
    await close();
  }
});

test("a revoked link stops offering the other runtime's bots", async () => {
  const { laptop, homelab, research, issued, chief, close } = await linked();
  try {
    homelab.host.links!.revokeGrant(issued.grant.id);
    // A refresh that is refused marks the link, and its bots are no longer offered.
    await laptop.host.links!.refresh();
    expect(laptop.host.links!.view().links[0]?.state).toBe("refused");
    expect(
      chief.handoffs!.targets().some((peer) => peer.id === research.id),
    ).toBe(false);
  } finally {
    await close();
  }
});

test("a handoff to a runtime that can't be reached waits until it is back", async () => {
  const { homelab, research, chief, actor, stop, start, close } =
    await linked();
  try {
    await stop();
    const handoffs = chief.handoffs!;
    await chief.gateway.sessions.submit(actor, {
      eventId: "owner-1",
      text: "Ask Research to compare memory backends.",
    });
    await until(async () => (await handoffs.read()).length === 1);
    await until(async () => (await handoffs.list())[0]?.unreachable === true);
    expect((await handoffs.list())[0]?.status).toBe("working");

    await start();
    await until(
      async () => (await handoffs.read())[0]?.status === "completed",
      1200,
    );
    expect(
      (await homelab.host.runtime(research.id).gateway.chats.state()).turns,
    ).toHaveLength(1);
    expect((await handoffs.list())[0]?.unreachable).toBeUndefined();
  } finally {
    await close();
  }
});

test("the wait for an unreachable runtime grows to a minute and never gives up", () => {
  expect([1, 2, 3, 4, 7, 50].map(unreachableWait)).toEqual([
    1000, 2000, 4000, 8000, 60000, 60000,
  ]);
});

test("a runtime that answers with its own reason fails the handoff instead of waiting", async () => {
  const laptop = await runtime(LAPTOP, LAPTOP_NAME);
  const fake = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) =>
      new URL(request.url).pathname.endsWith("/bots")
        ? Response.json({
            runtime: { id: HOMELAB, name: "homelab" },
            bots: [
              {
                id: "remote-research",
                name: "Research",
                description: "",
                webSearch: false,
                connections: [],
              },
            ],
          })
        : Response.json(
            {
              code: "no_model",
              error:
                "Connect a model provider in Settings before sending a message.",
            },
            { status: 503 },
          ),
  });
  try {
    await laptop.host.links!.add({
      address: `http://127.0.0.1:${fake.port}`,
      token:
        "rhl_aaaaaaaa-0000-4000-8000-000000000009.secretsecretsecretsecret",
    });
    const chief = laptop.host.runtime(laptop.first.id);
    const handoffs = chief.handoffs!;
    await chief.gateway.sessions.submit(chief.gateway.actors.establish("web"), {
      eventId: "owner-1",
      text: "Ask Research to compare memory backends.",
    });
    // Four tries, a second, two and four apart, then it fails with the reason.
    await until(
      async () => (await handoffs.read())[0]?.status === "failed",
      1500,
    );
    const result = (await chief.gateway.chats.state()).turns.find(
      (turn) => turn.handoff?.kind === "result",
    );
    expect(result?.text).toContain("Connect a model provider");
    expect(laptop.host.links!.view().links[0]?.state).toBe("reachable");
  } finally {
    await fake.stop(true);
    await laptop.close();
  }
});

/** A runtime that lists one bot and answers everything else with `rest`. */
function fakeRuntime(rest: () => Response, bots?: unknown) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) =>
      new URL(request.url).pathname.endsWith("/bots")
        ? Response.json({
            runtime: { id: HOMELAB, name: "homelab" },
            bots: bots ?? [
              {
                id: "remote-research",
                name: "Research",
                description: "",
                webSearch: false,
                connections: [],
              },
            ],
          })
        : rest(),
  });
}

const FAKE_TOKEN =
  "rhl_aaaaaaaa-0000-4000-8000-000000000009.secretsecretsecretsecret";

test("a handoff waiting for an unreachable runtime can be cancelled", async () => {
  const laptop = await runtime(LAPTOP, LAPTOP_NAME);
  const fake = fakeRuntime(() => new Response("down", { status: 502 }));
  try {
    await laptop.host.links!.add({
      address: `http://127.0.0.1:${fake.port}`,
      token: FAKE_TOKEN,
    });
    const chief = laptop.host.runtime(laptop.first.id);
    const handoffs = chief.handoffs!;
    await chief.gateway.sessions.submit(chief.gateway.actors.establish("web"), {
      eventId: "owner-1",
      text: "Ask Research to compare memory backends.",
    });
    await until(async () => (await handoffs.list())[0]?.unreachable === true);
    const [waiting] = await handoffs.read();
    expect(waiting?.toSessionId).toBeNull();
    await handoffs.cancel(waiting!.id);
    const [cancelled] = await handoffs.read();
    expect(cancelled?.status).toBe("cancelled");
    expect(cancelled?.requests[0]?.outcome).toBe("cancelled");
  } finally {
    await fake.stop(true);
    await laptop.close();
  }
});

test("a link refuses a runtime that doesn't answer with its bots", async () => {
  const laptop = await runtime(LAPTOP, LAPTOP_NAME);
  const fake = fakeRuntime(() => Response.json({}), {});
  try {
    const refused = await laptop.host
      .links!.add({
        address: `http://127.0.0.1:${fake.port}`,
        token: FAKE_TOKEN,
      })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(String(refused)).toContain("didn't answer with its bots");
    expect(laptop.host.links!.view().links).toEqual([]);
  } finally {
    await fake.stop(true);
    await laptop.close();
  }
});

test("a result that arrives after a cancel here isn't reported", async () => {
  const laptop = await runtime(LAPTOP, LAPTOP_NAME);
  let answer: (() => void) | undefined;
  const answered = new Promise<void>((resolve) => (answer = resolve));
  let asked = false;
  const fake = fakeRuntime(() => new Response("down", { status: 502 }));
  // The other runtime takes the brief, then answers the poll only once the
  // owner has cancelled here; stopping its turn finds it unreachable.
  fake.reload({
    fetch: async (request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/bots"))
        return Response.json({
          runtime: { id: HOMELAB, name: "homelab" },
          bots: [
            {
              id: "remote-research",
              name: "Research",
              description: "",
              webSearch: false,
              connections: [],
            },
          ],
        });
      if (path.endsWith("/handoffs"))
        return Response.json({ id: "turn-1", sessionId: "remote-session" });
      if (path.includes("/turns/")) {
        asked = true;
        await answered;
        return Response.json({ status: "done", answer: "Hindsight." });
      }
      return new Response("down", { status: 502 });
    },
  });
  try {
    await laptop.host.links!.add({
      address: `http://127.0.0.1:${fake.port}`,
      token: FAKE_TOKEN,
    });
    const chief = laptop.host.runtime(laptop.first.id);
    const handoffs = chief.handoffs!;
    await chief.gateway.sessions.submit(chief.gateway.actors.establish("web"), {
      eventId: "owner-1",
      text: "Ask Research to compare memory backends.",
    });
    await until(async () => asked);
    const [handoff] = await handoffs.read();
    await handoffs.cancel(handoff!.id);
    answer!();
    await delay(300);
    const [after] = await handoffs.read();
    expect(after?.status).toBe("cancelled");
    const turns = (await chief.gateway.chats.state()).turns;
    expect(turns.some((turn) => turn.handoff?.kind === "result")).toBe(false);
  } finally {
    answer?.();
    await fake.stop(true);
    await laptop.close();
  }
});

test("a proxy's 403 leaves a link waiting; only the link's own refusal ends it", async () => {
  const laptop = await runtime(LAPTOP, LAPTOP_NAME);
  let refuse = false;
  const fake = fakeRuntime(() =>
    refuse
      ? Response.json(
          { error: "Unrecognized link.", code: "link_unrecognized" },
          { status: 401 },
        )
      : new Response("Forbidden by proxy", { status: 403 }),
  );
  try {
    await laptop.host.links!.add({
      address: `http://127.0.0.1:${fake.port}`,
      token: FAKE_TOKEN,
    });
    const chief = laptop.host.runtime(laptop.first.id);
    await chief.gateway.sessions.submit(chief.gateway.actors.establish("web"), {
      eventId: "owner-1",
      text: "Ask Research to compare memory backends.",
    });
    await until(
      async () => laptop.host.links!.view().links[0]?.state === "unreachable",
    );
    expect((await chief.handoffs!.read())[0]?.status).toBe("working");
    refuse = true;
    await until(
      async () => laptop.host.links!.view().links[0]?.state === "refused",
      1500,
    );
  } finally {
    await fake.stop(true);
    await laptop.close();
  }
});

test("a new link to the same runtime withdraws the grant it replaces", async () => {
  const { laptop, homelab, issued, url, close } = await linked();
  try {
    const again = homelab.host.links!.grant(laptop.host.self());
    await laptop.host.links!.add({ address: url(), token: again.token });
    expect(homelab.host.links!.view().grants.map((g) => g.id)).toEqual([
      again.grant.id,
    ]);
    expect(laptop.host.links!.view().links.map((l) => l.id)).toEqual([
      again.grant.id,
    ]);
    expect(issued.grant.id).not.toBe(again.grant.id);
  } finally {
    await close();
  }
});

test("a grant records its runtime's contact at most once a minute", async () => {
  const { homelab, issued, close } = await linked();
  try {
    const first = homelab.host.links!.admit(issued.token);
    await delay(5);
    const second = homelab.host.links!.admit(issued.token);
    expect(second?.usedAt).toBe(first?.usedAt);
  } finally {
    await close();
  }
});

test("a linked runtime can't run more than its share of tasks in one bot", async () => {
  let release: (() => void) | undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  const homelab = await runtime(HOMELAB, "homelab", "Research", {
    text: "Busy",
    until: held,
  });
  try {
    const bot = homelab.first.id;
    const issued = homelab.host.links!.grant({ id: LAPTOP, name: "laptop" });
    const inbound = homelab.host.inbound();
    const send = (n: number) =>
      inbound.submit(issued.grant, bot, {
        eventId: `handoff:h${n}:0`,
        text: `Busy ${n}`,
        handoff: {
          id: `h${n}`,
          kind: "task",
          bot: { id: "chief", name: "Chief" },
          title: "Busy work",
        },
      });
    for (let n = 0; n < MAX_LINKED_TASKS_PER_BOT; n++) await send(n);
    const gateway = homelab.host.runtime(bot).gateway;
    await until(
      async () =>
        (await gateway.chats.state()).turns.filter(
          (turn) => turn.status === "pending",
        ).length === MAX_LINKED_TASKS_PER_BOT,
    );
    const refused = await send(MAX_LINKED_TASKS_PER_BOT).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(String(refused)).toContain("already has");
    // The same brief again is a retry, not a new task.
    await send(0);
  } finally {
    release?.();
    await homelab.close();
  }
});

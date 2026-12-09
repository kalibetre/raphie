import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  BUILT_IN_INSTRUCTIONS,
  editInstructions,
  instructionsPrompt,
  withRules,
} from "../src/domains/bots/domain/instructions.ts";
import { EMPTY_OWNER } from "../src/domains/bots/domain/owner.ts";
import { BotProfileStore } from "../src/domains/bots/infrastructure/bot-profiles.ts";
import { createSelfTools } from "../src/domains/bots/infrastructure/self-tools.ts";

const owner = {
  name: "Hana Girma",
  callMe: "",
  timeZone: "",
  about: "",
};

test("Raphie's built-in instructions are never saved with an owner profile", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-instructions-"));
  const store = new BotProfileStore(join(directory, "bots.sqlite"));
  try {
    const { id } = store.seedFirst()!;
    // A profile sent back with them, as an older client did, saves only the
    // owner's own fields.
    const sent = { ...owner, everyBotInstructions: "Changed." };
    expect(store.saveOwner(id, sent)).not.toHaveProperty(
      "everyBotInstructions",
    );
    expect(store.owner(id)).toMatchObject(owner);
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a bot's own instructions start empty and its change is a revision", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raphie-instructions-"));
  const store = new BotProfileStore(join(directory, "bots.sqlite"));
  try {
    const before = store.seedFirst()!;
    expect(before.instructions).toBe("");
    const saved = store.updateInstructions(before.id, " Calendar: Executor. ");
    expect(saved).toMatchObject({
      instructions: "Calendar: Executor.",
      changedBy: "bot",
      revision: before.revision + 1,
    });
    // The same text again saves nothing.
    expect(
      store.updateInstructions(before.id, "Calendar: Executor.").revision,
    ).toBe(saved.revision);
  } finally {
    store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

function tool(allowed: { personality: boolean; owner: boolean }) {
  let own = "";
  const extension = createSelfTools({
    profile: () =>
      ({
        selfUpdates: { ...allowed, skills: false },
        instructions: own,
      }) as never,
    updatePersonality: () => ({}) as never,
    updateInstructions: (next) => {
      own = next;
      return { revision: 2 } as never;
    },
    owner: () => EMPTY_OWNER,
    saveOwner: () => EMPTY_OWNER,
  });
  const update = extension.tools!.find(
    (t) => t.name === "update_instructions",
  )!;
  return {
    run: async (args: Record<string, unknown>) =>
      (
        (await update.execute(
          args as never,
          { commit: async () => true } as never,
          {} as never,
        )) as {
          isError: boolean;
        }
      ).isError,
    own: () => own,
    parameters: (update.parameters as { properties: object }).properties,
  };
}

test("update_instructions changes only what the owner allows, and only the bot's own", async () => {
  const off = tool({ personality: false, owner: true });
  expect(await off.run({ instructions: "Calendar: Executor." })).toBe(true);
  expect(off.own()).toBe("");

  const own = tool({ personality: true, owner: false });
  expect(await own.run({ instructions: " Calendar: Executor. " })).toBe(false);
  expect(own.own()).toBe("Calendar: Executor.");
  // There is no way to change the ones every bot follows.
  expect(own.parameters).not.toHaveProperty("everyBot");
});

test("a bot reads Raphie's built-in instructions, then its own when it has them", () => {
  const prompt = instructionsPrompt("Calendar: Executor.");
  expect(prompt.indexOf(BUILT_IN_INSTRUCTIONS)).toBeLessThan(
    prompt.indexOf("Calendar: Executor."),
  );
  expect(prompt).toContain("grant no capabilities");
  expect(prompt).toContain('never call them "the owner" in a reply');
  expect(prompt).toContain("in every conversation without being reminded");
  expect(instructionsPrompt(" ")).not.toContain("Your own instructions");
});

test("a bot adds to its instructions and replaces one passage, leaving the rest", async () => {
  const bot = tool({ personality: true, owner: true });
  expect(await bot.run({ add: "- Give times on a 12-hour clock." })).toBe(
    false,
  );
  expect(await bot.run({ add: "- Fizzy is my task board." })).toBe(false);
  expect(bot.own()).toBe(
    "- Give times on a 12-hour clock.\n- Fizzy is my task board.",
  );
  expect(
    await bot.run({
      replace: "Fizzy is my task board.",
      with: "Fizzy is my task board; show it by column.",
    }),
  ).toBe(false);
  expect(await bot.run({ replace: "- Give times on a 12-hour clock." })).toBe(
    false,
  );
  expect(bot.own()).toBe("- Fizzy is my task board; show it by column.");
  // Text that is not there, or two changes at once, is refused.
  expect(await bot.run({ replace: "Never use cards.", with: "x" })).toBe(true);
  expect(await bot.run({ add: "x", instructions: "y" })).toBe(true);
  expect(await bot.run({})).toBe(true);
});

test("an edit says why it cannot be made", () => {
  expect(editInstructions("a\na", { replace: "a", with: "b" })).toEqual({
    problem:
      "That text is in the instructions more than once. Give enough of it to tell which.",
  });
  expect("problem" in editInstructions("", { add: "x".repeat(16_001) })).toBe(
    true,
  );
  expect(
    editInstructions("one\n\ntwo\n\nthree", { replace: "two", with: "" }),
  ).toEqual({ text: "one\n\nthree" });
});

test("a bot's standing rules move to the top of its instructions, once; the owner's are dropped", async () => {
  expect(
    withRules("Calendar: Executor.", ["* Be  brief.", "Be brief.", " "]),
  ).toBe("## Rules\n- Be brief.\n\nCalendar: Executor.");
  expect(withRules("Same.", [])).toBe("Same.");

  const directory = await mkdtemp(join(tmpdir(), "raphie-instructions-"));
  const path = join(directory, "bots.sqlite");
  const seeded = new BotProfileStore(path);
  const { id } = seeded.seedFirst()!;
  seeded.close();
  // As an older runtime left them: rules beside the profile and the one
  // owner profile every bot shared.
  const db = new Database(path);
  db.exec(
    "CREATE TABLE owner_profile (id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL)",
  );
  db.query(
    "UPDATE bot_profiles SET value=json_set(value,'$.rules',json('[\"Link every source.\"]')) WHERE id=?",
  ).run(id);
  db.query("INSERT INTO owner_profile(id,value) VALUES(1,?)").run(
    JSON.stringify({
      ...owner,
      rules: ["Give times on a 12-hour clock."],
      updatedAt: 1,
    }),
  );
  db.close();
  for (let open = 0; open < 2; open++) {
    const store = new BotProfileStore(path);
    try {
      expect(store.read(id).instructions).toBe(
        "## Rules\n- Link every source.",
      );
      expect(store.owner(id)).toEqual({ ...owner, updatedAt: 1 });
    } finally {
      store.close();
    }
  }
  await rm(directory, { recursive: true, force: true });
});

import { test } from "bun:test";
import assert from "node:assert/strict";

import { renderToStaticMarkup } from "react-dom/server";

import {
  createRequest,
  newTeammate,
  RunsOn,
  WorkStep,
} from "../src/presentation/workspace/teammate-steps";

const draft = {
  name: "Scout",
  description: "",
  color: "#4f7cff",
  personality: "Be brief.",
};

const step = (props: Partial<Parameters<typeof WorkStep>[0]>) =>
  renderToStaticMarkup(
    <WorkStep
      botId="new-bot"
      draft={draft}
      presets={[]}
      onChange={() => {}}
      actions={null}
      {...props}
    />,
  );

test("a new teammate can start knowing what another bot knows of the owner", () => {
  const html = step({
    draft: { ...draft, ownerFrom: "juniper" },
    knows: [{ id: "juniper", name: "Juniper" }],
  });
  assert.match(html, /Start with what another bot knows about you/);
  assert.match(html, /Juniper/);
  assert.match(html, /copied once/);
  // Cards to choose from, not a dropdown: the chosen bot's is checked.
  assert.match(html, /role="radiogroup"/);
  assert.match(
    html,
    /role="radio"[^>]*aria-checked="true"[^>]*>(?:(?!<\/button>).)*Juniper/s,
  );
  assert.match(
    html,
    /role="radio"[^>]*aria-checked="false"[^>]*>(?:(?!<\/button>).)*Nothing/s,
  );
});

test("with no other bot, or when editing one, there is nothing to copy", () => {
  assert.doesNotMatch(step({ knows: [] }), /knows about you/);
  assert.doesNotMatch(step({}), /knows about you/);
});

test("a new teammate starts from the first bot, and the create asks for that copy", () => {
  const added = newTeammate(
    [{ id: "juniper" }, { id: "research" }],
    "Be brief.",
  );
  assert.equal(added.ownerFrom, "juniper");
  assert.deepEqual(createRequest({ ...added, name: " Scout " }), {
    name: "Scout",
    description: "",
    personality: "Be brief.",
    color: added.color,
    ownerFrom: "juniper",
  });
  // Nothing chosen, or no bot to copy from: nothing is asked for.
  assert.equal(
    "ownerFrom" in createRequest({ ...added, ownerFrom: "" }),
    false,
  );
  assert.equal(newTeammate([], "Be brief.").ownerFrom, "");
});

test("a new teammate's runtime is chosen from a segmented control, pills past three", () => {
  const runsOn = (count: number) =>
    renderToStaticMarkup(
      <RunsOn
        choices={Array.from({ length: count }, (_, at) => ({
          runtime: at ? `r${at}` : "",
          name: at ? `paired ${at}` : "homelab",
        }))}
        value="r1"
        onChange={() => {}}
      />,
    );
  const few = runsOn(2);
  assert.match(few, /Runs on/);
  assert.match(few, /role="radiogroup"/);
  assert.match(
    few,
    /role="radio"[^>]*aria-checked="true"[^>]*>(?:(?!<\/button>).)*paired 1/s,
  );
  assert.doesNotMatch(few, /data-many/);
  assert.match(runsOn(4), /data-many/);
});

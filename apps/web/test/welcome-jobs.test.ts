import { expect, test } from "bun:test";

import {
  firstSentence,
  skillTitle,
  welcomeJobs,
} from "../src/domains/conversations/application/welcome-jobs";

const skill = (name: string) => ({
  name,
  description: `Use ${name}. More detail here.`,
});

test("a bot without skills offers the general four", () => {
  expect(welcomeJobs([]).map((job) => job.kind)).toEqual([
    "briefing",
    "inbox",
    "research",
    "think",
  ]);
});

test("a bot's skills come first, topped up with general work", () => {
  expect(welcomeJobs([skill("review")]).map((job) => job.kind)).toEqual([
    "skill",
    "briefing",
    "inbox",
    "think",
  ]);
  const four = welcomeJobs(["a", "b", "c", "d"].map(skill));
  expect(four.map((job) => job.title)).toEqual([
    "A",
    "B",
    "C",
    "Help me think something through",
  ]);
});

test("a skill card invokes the skill and says what it does", () => {
  const [job] = welcomeJobs([skill("diagnosing-bugs")]);
  expect(job).toEqual({
    kind: "skill",
    title: "Diagnosing bugs",
    detail: "Use diagnosing-bugs",
    request: "/diagnosing-bugs ",
  });
});

test("names and descriptions read as a title and one line", () => {
  expect(skillTitle("weekly_report")).toBe("Weekly report");
  expect(firstSentence("Drafts replies, e.g. for work! Then more.")).toBe(
    "Drafts replies, e.g. for work!",
  );
  expect(firstSentence("  ")).toBe("A skill");
});

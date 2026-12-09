/**
 * Work a new conversation offers. Choosing one puts the request in the
 * composer to edit and send; nothing is sent until the owner sends it.
 */
export type WelcomeJob = {
  kind: "briefing" | "inbox" | "research" | "think" | "skill";
  title: string;
  detail: string;
  request: string;
};

/** A skill the bot can use: on, and without a problem. */
export type WelcomeSkill = { name: string; description: string };

const general: WelcomeJob[] = [
  {
    kind: "briefing",
    title: "Send me a morning briefing",
    detail: "Your day, every morning",
    request: "Send me a short briefing of my day every morning.",
  },
  {
    kind: "inbox",
    title: "Keep an eye on my inbox",
    detail: "Draft replies for my OK",
    request:
      "Keep an eye on my inbox and draft replies for me to check before anything is sent.",
  },
  {
    kind: "research",
    title: "Research something",
    detail: "And write it up",
    request: "Research this for me and write up what you find: ",
  },
];

const think: WelcomeJob = {
  kind: "think",
  title: "Help me think something through",
  detail: "No setup needed",
  request: "Help me think something through: ",
};

/** Cards shown: the bot's first skills, topped up with general work. */
const shown = 4;

/**
 * Four cards for this bot: up to three of its skills, in the order the bot
 * lists them, then general work to fill, and thinking something through
 * last. A bot without skills gets the general four.
 */
export function welcomeJobs(skills: readonly WelcomeSkill[]): WelcomeJob[] {
  const own = skills.slice(0, shown - 1).map((skill): WelcomeJob => ({
    kind: "skill",
    title: skillTitle(skill.name),
    detail: firstSentence(skill.description),
    request: `/${skill.name} `,
  }));
  return [...own, ...general.slice(0, shown - 1 - own.length), think];
}

/** "weekly-report" as "Weekly report". */
export function skillTitle(name: string) {
  const words = name.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * A description's first sentence, without its full stop. A sentence ends
 * where the next starts with a capital, so "e.g. for" stays whole.
 */
export function firstSentence(description: string) {
  const sentence = description.trim().split(/(?<=[.!?])\s+(?=[A-Z])/)[0] ?? "";
  return sentence.replace(/\.$/, "") || "A skill";
}

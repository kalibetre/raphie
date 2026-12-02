import type { SessionAsk, SessionCard } from "@raphie/contracts";
import { type ComponentProps, useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";

import type { Snapshot } from "../../../infrastructure/http/api-client";
import { ToolSteps } from "../../approvals/presentation/tool-steps";
import { useConnectionNames } from "../../settings/infrastructure/use-bot-automation";
import {
  activeRunLabel,
  formatDuration,
  runNotes,
  type ToolStep,
} from "../application/run-projection";
import { toolDoing } from "../application/tool-phrases";
import { AskMarker } from "./ask-marker";
import { ShownCard } from "./shown-card";
import { pendingUi } from "./ui-block";

type Markdown = Pick<
  ComponentProps<typeof ReactMarkdown>,
  "components" | "remarkPlugins"
>;

export function ActiveRun({
  turn,
  state,
  steps,
  asks = [],
  cards = [],
  title,
  markdown,
}: {
  turn: Snapshot["turns"][number];
  state: Snapshot;
  steps: ToolStep[];
  /** Questions this turn asked the owner. */
  asks?: SessionAsk[];
  /** Cards this turn has shown so far. */
  cards?: SessionCard[];
  /** Who asks its questions: the bot's name. */
  title: string;
  /** How the bot's words are drawn, as in its replies. */
  markdown?: Markdown;
}) {
  const names = useConnectionNames();
  // A UI block shows as a placeholder until the reply is complete.
  const words = {
    ...markdown,
    components: pendingUi(markdown?.components ?? undefined),
  };
  const [now, setNow] = useState(Date.now());
  const asking = asks.some((a) => a.status === "pending");
  const live = state.live[turn.conversationId];
  const notes = runNotes(turn.id, state.activity);
  // The step being written. Its words stay after it ends until the journal
  // has them as a note, so they never blink out in between. The last words
  // seen may be cut short, so any new note replaces them.
  const [writing, setWriting] = useState({ text: "", notes: 0 });
  if (
    live?.generating &&
    (live.text !== writing.text || notes.length !== writing.notes)
  )
    setWriting({ text: live.text, notes: notes.length });
  const current =
    writing.text.trim() && notes.length === writing.notes
      ? writing.text
      : undefined;
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div
      className="active-run"
      role="status"
      aria-label="Current agent activity"
    >
      {(notes.length > 0 || current) && (
        <div className="run-said">
          {notes.map((note, index) => (
            <div key={index} className="markdown run-note">
              <ReactMarkdown {...words}>{note}</ReactMarkdown>
            </div>
          ))}
          {current && (
            <div className="markdown run-writing">
              <ReactMarkdown {...words}>{current}</ReactMarkdown>
            </div>
          )}
        </div>
      )}
      {/* While it waits on a question the dock asks it: no spinner here. */}
      {asking ? (
        steps.length > 0 && (
          <ToolSteps
            steps={steps}
            working={false}
            decide={false}
            notes={false}
          />
        )
      ) : (
        <ToolSteps
          steps={steps}
          working
          decide={false}
          notes={false}
          activeLabel={activeRunLabel(
            live,
            steps,
            state.activity.filter((e) => e.runId === turn.id),
            (step) =>
              toolDoing(
                step,
                step.connection ? names.get(step.connection) : undefined,
              ),
          )}
          elapsed={formatDuration(now - turn.createdAt)}
        />
      )}
      {cards.map((shown) => (
        <ShownCard key={shown.id} shown={shown} />
      ))}
      {asks.map((ask) => (
        <AskMarker key={ask.id} ask={ask} title={title} />
      ))}
    </div>
  );
}

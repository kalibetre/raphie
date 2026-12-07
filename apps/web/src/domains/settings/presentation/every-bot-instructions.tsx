import { ScrollArea } from "../../../shared/ui/scroll-area";
import { useRuntimeInfo } from "../infrastructure/use-runtime-info";

/**
 * Raphie's instructions for every bot, as the runtime this bot runs on
 * ships them: read-only, and the same for every bot of that runtime.
 */
export function EveryBotInstructions() {
  const text = useRuntimeInfo().data?.everyBotInstructions;
  if (!text) return null;
  return (
    <section
      className="bot-editor-section"
      aria-label="Instructions for every bot"
    >
      <h2>Instructions for every bot</h2>
      <p>
        How every bot works with the tools Raphie gives them all, such as cards
        and questions. This bot follows these in every conversation, before its
        own instructions. They come with the Raphie it runs on and change as
        tools are added.
      </p>
      <div className="personality-editor">
        <div className="personality-editor-heading">
          <span>Read-only · updated with each release</span>
        </div>
        <ScrollArea
          className="every-bot-instructions-scroll"
          viewportLabel="Raphie’s instructions for every bot"
        >
          <div className="every-bot-instructions">{text}</div>
        </ScrollArea>
      </div>
    </section>
  );
}

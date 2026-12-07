import { ScrollArea } from "../../../shared/ui/scroll-area";
import { useRuntimeInfo } from "../infrastructure/use-runtime-info";

/**
 * Raphie's built-in instructions, as the runtime this bot runs on
 * ships them: read-only, and the same for every bot of that runtime.
 */
export function BuiltInInstructions() {
  const text = useRuntimeInfo().data?.builtInInstructions;
  if (!text) return null;
  return (
    <section className="bot-editor-section" aria-label="Built-in instructions">
      <h2>Built-in instructions</h2>
      <p>
        How every bot works with the tools Raphie gives them all, such as UI
        blocks and questions. This bot follows these in every conversation,
        before its own instructions. They come with the Raphie it runs on and
        change as tools are added.
      </p>
      <div className="personality-editor">
        <div className="personality-editor-heading">
          <span>Read-only · updated with each release</span>
        </div>
        <ScrollArea
          className="built-in-instructions-scroll"
          viewportLabel="Raphie’s built-in instructions"
        >
          <div className="built-in-instructions">{text}</div>
        </ScrollArea>
      </div>
    </section>
  );
}
